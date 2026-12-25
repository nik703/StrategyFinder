/**
 * The Backtest page's report: one strategy over one date range, the way a traditional backtester
 * shows it – headline numbers, every trade, the equity and drawdown curves, monthly returns and the
 * levels to draw on the price chart. Pure functions; the simulation itself is `runBacktest`.
 */

import {
  BacktestWorkspace,
  barsPerYear,
  benchmarkEquity,
  evaluateSeries,
  EXIT_REASON,
  runBacktest,
  segmentMetrics,
} from '../engine/backtester';
import { IndicatorCache } from '../engine/indicators';
import { compileCondition, seriesKey, type SeriesNode } from '../engine/strategyAst';
import type { BacktestSettings, OHLCV, PerformanceMetrics, StrategyGenome } from '../types/trading';

export type ExitReason = 'Stop' | 'Trailing stop' | 'Breakeven stop' | 'Target' | 'Opposite signal' | 'Reversed' | 'Time stop' | 'Still open at the end' | 'Account wiped out';

export interface TradeRow {
  n: number;
  dir: 1 | -1;
  /** Bar indices into the report's candles. */
  entryBar: number;
  exitBar: number;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  stop: number;
  /** Null without a fixed target. */
  target: number | null;
  reason: ExitReason;
  /** Net profit after every cost, in account currency. */
  pnl: number;
  /** Net profit as a share of the money put into the trade, in percent. */
  returnPct: number;
  /** Account value after the trade. */
  equity: number;
  bars: number;
  /** Worst open loss during the trade, in percent of the account. */
  maePct: number;
}

export interface MonthlyRow {
  year: number;
  /** January first, in percent; null for months outside the test. */
  months: (number | null)[];
  total: number;
}

export interface Overlay {
  label: string;
  /** One value per candle (NaN while warming up). */
  values: Float64Array;
}

export interface BacktestReport {
  /** The tested candles only: warm-up candles are cut off. */
  data: OHLCV;
  metrics: PerformanceMetrics;
  /** Buy & Hold over the same candles with the same costs and intrabar drawdown. */
  benchmark: PerformanceMetrics;
  trades: TradeRow[];
  equity: Float64Array;
  benchmarkEquity: Float64Array;
  /** Fall from the highest close so far to each candle's worst mark, in percent (≤ 0). */
  drawdown: Float64Array;
  monthly: MonthlyRow[];
  /** Price-scale indicators of the entry rules. */
  overlays: Overlay[];
  /** Stop and target in force during each candle (NaN while flat or without one). */
  stops: Float64Array;
  targets: Float64Array;
  averageTradePct: number;
  averageBars: number;
  bestTradePct: number;
  worstTradePct: number;
  /** Candles before the first tested one that were available to warm the indicators up. */
  warmupBars: number;
}

const REASON: Record<number, ExitReason> = {
  [EXIT_REASON.stop]: 'Stop',
  [EXIT_REASON.target]: 'Target',
  [EXIT_REASON.signal]: 'Opposite signal',
  [EXIT_REASON.reversal]: 'Reversed',
  [EXIT_REASON.time]: 'Time stop',
  [EXIT_REASON.end]: 'Still open at the end',
  [EXIT_REASON.wipedOut]: 'Account wiped out',
};

/** Calendar-month returns (UTC, by candle open time) from an equity curve that starts at `capital`. */
export function monthlyReturns(t: ArrayLike<number>, equity: ArrayLike<number>, capital: number): MonthlyRow[] {
  const rows: MonthlyRow[] = [];
  let monthStart = capital;
  let yearStart = capital;
  for (let i = 0; i < t.length; i++) {
    const date = new Date(t[i]);
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth();
    const next = i + 1 < t.length ? new Date(t[i + 1]) : null;
    let row = rows[rows.length - 1];
    if (row === undefined || row.year !== year) {
      row = { year, months: new Array<number | null>(12).fill(null), total: 0 };
      rows.push(row);
    }
    const yearEnds = next === null || next.getUTCFullYear() !== year;
    if (yearEnds || next.getUTCMonth() !== month) {
      row.months[month] = monthStart > 0 ? (equity[i] / monthStart - 1) * 100 : 0;
      monthStart = equity[i];
    }
    if (yearEnds) {
      row.total = yearStart > 0 ? (equity[i] / yearStart - 1) * 100 : 0;
      yearStart = equity[i];
    }
  }
  return rows;
}

/** Chart label of an indicator that lives on the price scale, or null for oscillators and constants. */
function overlayLabel(node: SeriesNode): string | null {
  switch (node.k) {
    case 'ma':
      return `${node.type} ${node.period}`;
    case 'bb':
      return node.part === 'upper' || node.part === 'lower' ? `Bollinger ${node.part} ${node.period}, ${node.mult}` : null;
    case 'donchian':
      return `${node.period}-candle ${node.part === 'upper' ? 'high' : 'low'}`;
    case 'keltner':
      return `Keltner ${node.part} ${node.period}, ${node.mult}`;
    case 'supertrend':
      return `Supertrend ${node.period}, ${node.mult}`;
    default:
      return null;
  }
}

function overlaysOf(genome: StrategyGenome, ind: IndicatorCache, from: number): Overlay[] {
  const out = new Map<string, Overlay>();
  for (const condition of [...genome.longEntry.conditions, ...(genome.shortEntry?.conditions ?? [])]) {
    const { left, right } = compileCondition(condition);
    // A pullback is a single flag series, but its moving average belongs on the chart.
    const nodes: SeriesNode[] = left.k === 'pullback' ? [{ k: 'ma', type: left.type, period: left.period }] : [left, right];
    for (const node of nodes) {
      const label = overlayLabel(node);
      if (label !== null) out.set(seriesKey(node), { label, values: evaluateSeries(node, ind).slice(from) });
    }
  }
  return [...out.values()];
}

/**
 * Backtest `genome` on the candles opening at or after `start`. Earlier candles in `data` only warm
 * the indicators up.
 */
export function buildReport(data: OHLCV, genome: StrategyGenome, settings: BacktestSettings, start: number): BacktestReport {
  const n = data.t.length;
  let from = 0;
  while (from < n && data.t[from] < start) from++;
  const bars = n - from;
  if (bars < 2) throw new Error('There are no candles in these dates.');

  const ind = new IndicatorCache(data);
  const ws = new BacktestWorkspace(n).recordLevels();
  runBacktest(ind, genome, settings, ws, n, from);

  const cut = (values: Float64Array): Float64Array => values.slice(from);
  const window: OHLCV = { t: cut(data.t), o: cut(data.o), h: cut(data.h), l: cut(data.l), c: cut(data.c), v: cut(data.v) };
  const perYear = barsPerYear(window.t);
  const capital = settings.initialCapital;
  const metrics = segmentMetrics(ws.equity, from, n, capital, perYear, ws);

  const hold = benchmarkEquity(window, settings);
  const holdLow = window.l.map((low, i) => (low / window.c[i]) * hold[i]);
  const benchmark = segmentMetrics(hold, 0, bars, capital, perYear, null, holdLow);

  const levels = ws.levels as NonNullable<typeof ws.levels>;
  const stops = new Float64Array(bars).fill(NaN);
  const targets = new Float64Array(bars).fill(NaN);
  const breakeven = genome.exit.breakeven === true;
  const trades: TradeRow[] = [];
  for (let k = 0; k < ws.tradeCount; k++) {
    const entry = ws.tradeEntryBar[k];
    const exit = ws.tradeExitBar[k];
    const entryPrice = ws.tradeEntryPrice[k];
    const target = ws.tradeTarget[k];
    for (let i = entry; i <= exit; i++) {
      // A candle trades against the levels set when the previous one closed.
      stops[i - from] = i === entry ? ws.tradeStop[k] : levels.stop[i - 1];
      if (Number.isFinite(target)) targets[i - from] = target;
    }
    let reason = REASON[ws.tradeExitReason[k]];
    const lastStop = stops[exit - from];
    if (reason === 'Stop' && lastStop !== ws.tradeStop[k]) reason = breakeven && lastStop === entryPrice ? 'Breakeven stop' : 'Trailing stop';
    const pnl = ws.tradePnl[k];
    const invested = ws.tradeEquity[k] * ws.tradeExposure[k];
    trades.push({
      n: k + 1,
      dir: ws.tradeDir[k] === 1 ? 1 : -1,
      entryBar: entry - from,
      exitBar: exit - from,
      entryTime: data.t[entry],
      exitTime: data.t[exit],
      entryPrice,
      exitPrice: ws.tradeExitPrice[k],
      stop: ws.tradeStop[k],
      target: Number.isFinite(target) ? target : null,
      reason,
      pnl,
      returnPct: invested > 0 ? (pnl / invested) * 100 : 0,
      equity: ws.tradeEquity[k] + pnl,
      bars: exit - entry + 1,
      maePct: ws.tradeMae[k] * 100,
    });
  }

  const equity = cut(ws.equity);
  const drawdown = new Float64Array(bars);
  let peak = capital;
  for (let i = 0; i < bars; i++) {
    drawdown[i] = peak > 0 ? Math.min(0, ws.equityLow[i + from] / peak - 1) * 100 : 0;
    if (equity[i] > peak) peak = equity[i];
  }

  const returns = trades.map((trade) => trade.returnPct);
  const mean = (values: number[]): number => (values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
  return {
    data: window,
    metrics,
    benchmark,
    trades,
    equity,
    benchmarkEquity: hold,
    drawdown,
    monthly: monthlyReturns(window.t, equity, capital),
    overlays: overlaysOf(genome, ind, from),
    stops,
    targets,
    averageTradePct: mean(returns),
    averageBars: mean(trades.map((trade) => trade.bars)),
    bestTradePct: returns.reduce((best, value) => Math.max(best, value), -Infinity),
    worstTradePct: returns.reduce((worst, value) => Math.min(worst, value), Infinity),
    warmupBars: from,
  };
}

const CSV_COLUMNS = ['#', 'Direction', 'Entry time (UTC)', 'Entry price', 'Exit time (UTC)', 'Exit price', 'Exit reason', 'Initial stop', 'Target', 'Net profit', 'Return %', 'Account after', 'Candles', 'Worst open loss % of account'];

/** The trade list as CSV (one header row; times are ISO 8601 candle open times). */
export function tradesToCsv(trades: readonly TradeRow[]): string {
  const num = (value: number, digits: number): string => String(Number(value.toFixed(digits)));
  const price = (value: number): string => String(Number(value.toPrecision(10)));
  const rows = trades.map((trade) => [
    trade.n,
    trade.dir === 1 ? 'Long' : 'Short',
    new Date(trade.entryTime).toISOString(),
    price(trade.entryPrice),
    new Date(trade.exitTime).toISOString(),
    price(trade.exitPrice),
    trade.reason,
    price(trade.stop),
    trade.target === null ? '' : price(trade.target),
    num(trade.pnl, 2),
    num(trade.returnPct, 3),
    num(trade.equity, 2),
    trade.bars,
    num(trade.maePct, 3),
  ]);
  return [CSV_COLUMNS, ...rows].map((row) => row.join(',')).join('\r\n') + '\r\n';
}
