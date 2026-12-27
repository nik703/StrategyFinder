/**
 * The Backtest page's report: one strategy over one date range, the way a traditional backtester
 * shows it – headline numbers, every trade, the equity and drawdown curves, monthly returns and the
 * levels to draw on the price chart. Pure functions; the simulation itself is `runBacktest`.
 */

import { accountBenchmark, accountMetrics, barRange, runAccount, type AccountAsset, type AccountOptions } from '../engine/account';
import { evaluateSeries, EXIT_REASON } from '../engine/backtester';
import type { IndicatorCache } from '../engine/indicators';
import { compileCondition, seriesKey, type SeriesNode } from '../engine/strategyAst';
import type { Strategy } from '../types/strategy';
import type { OHLCV, PerformanceMetrics } from '../types/trading';

export type ExitReason = 'Stop' | 'Trailing stop' | 'Breakeven stop' | 'Target' | 'Exit rule' | 'Reversed' | 'Time limit' | 'Still open at the end' | 'Account wiped out' | 'End of day' | 'Limit stop' | 'Payout';

export interface TradeRow {
  n: number;
  /** Index into the report's assets, and its ticker. */
  asset: number;
  symbol: string;
  dir: 1 | -1;
  /** Bar indices into the asset's `data`. */
  entryBar: number;
  exitBar: number;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  /** Levels set at the entry; null when the strategy has none. */
  stop: number | null;
  target: number | null;
  reason: ExitReason;
  /** Net profit after every cost, in account currency. */
  pnl: number;
  /** Net profit as a share of the money put into the trade, in percent. */
  returnPct: number;
  /** Starting capital plus every closed profit and loss up to and including this trade. */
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

/** One market of the report, over its tested candles only (warm-up candles are cut off). */
export interface ReportAsset {
  symbol: string;
  data: OHLCV;
  /** Price-scale indicators of the entry rules. */
  overlays: Overlay[];
  /** Stop and target in force during each candle (NaN while flat or without one). */
  stops: Float64Array;
  targets: Float64Array;
  /** Candles before the first tested one that were available to warm the indicators up. */
  warmupBars: number;
}

export interface BacktestReport {
  assets: ReportAsset[];
  /** Open time of every candle of the account curves below. */
  time: Float64Array;
  metrics: PerformanceMetrics;
  /** Buy & Hold of the same markets in equal parts, with the same costs and intrabar drawdown. */
  benchmark: PerformanceMetrics;
  trades: TradeRow[];
  equity: Float64Array;
  /** Worst account value inside each candle. */
  equityLow: Float64Array;
  benchmarkEquity: Float64Array;
  /** Fall from the highest close so far to each candle's worst mark, in percent (≤ 0). */
  drawdown: Float64Array;
  monthly: MonthlyRow[];
  /** When a protected prop firm account stopped opening trades (else null). */
  frozenAt: number | null;
  averageTradePct: number;
  averageBars: number;
  bestTradePct: number;
  worstTradePct: number;
}

const REASON: Record<number, ExitReason> = {
  [EXIT_REASON.stop]: 'Stop',
  [EXIT_REASON.target]: 'Target',
  [EXIT_REASON.signal]: 'Exit rule',
  [EXIT_REASON.reversal]: 'Reversed',
  [EXIT_REASON.time]: 'Time limit',
  [EXIT_REASON.end]: 'Still open at the end',
  [EXIT_REASON.wipedOut]: 'Account wiped out',
  [EXIT_REASON.dayEnd]: 'End of day',
  [EXIT_REASON.protect]: 'Limit stop',
  [EXIT_REASON.payout]: 'Payout',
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

function overlaysOf(strategy: Strategy, ind: IndicatorCache, from: number, to: number): Overlay[] {
  const out = new Map<string, Overlay>();
  for (const condition of [...(strategy.long?.entry ?? []), ...(strategy.short?.entry ?? [])].flat()) {
    const { left, right } = compileCondition(condition);
    // A pullback is a single flag series, but its moving average belongs on the chart.
    const nodes: SeriesNode[] = left.k === 'pullback' ? [{ k: 'ma', type: left.type, period: left.period }] : [left, right];
    for (const node of nodes) {
      const label = overlayLabel(node);
      if (label !== null) out.set(seriesKey(node), { label, values: evaluateSeries(node, ind).slice(from, to) });
    }
  }
  return [...out.values()];
}

/** Backtest `strategy` with one account over `assets` and collect everything the page shows. */
export function buildReport(assets: readonly AccountAsset[], strategy: Strategy, options: Omit<AccountOptions, 'levels'>): BacktestReport {
  const ranges = assets.map(({ ind }) => barRange(ind.data.t, options.start, options.end));
  if (ranges.some(([from, to]) => to - from < 2)) {
    const index = ranges.findIndex(([from, to]) => to - from < 2);
    throw new Error(`There are no candles for ${assets[index].symbol} in these dates.`);
  }
  const run = runAccount(assets, strategy, { ...options, levels: true });
  const capital = assets[0].settings.initialCapital;
  const benchmark = accountBenchmark(assets, run.time);

  const views = assets.map(({ symbol, ind }, a): ReportAsset => {
    const [from, to] = ranges[a];
    const cut = (values: Float64Array): Float64Array => values.slice(from, to);
    const { t, o, h, l, c, v } = ind.data;
    return {
      symbol,
      data: { t: cut(t), o: cut(o), h: cut(h), l: cut(l), c: cut(c), v: cut(v) },
      overlays: overlaysOf(strategy, ind, from, to),
      stops: cut((run.levels as NonNullable<typeof run.levels>)[a].stop),
      targets: cut((run.levels as NonNullable<typeof run.levels>)[a].target),
      warmupBars: from,
    };
  });

  let account = capital;
  const trades = run.trades.map((trade, k): TradeRow => {
    const { asset, entryPrice, pnl } = trade;
    const view = views[asset];
    const entryBar = trade.entryBar - ranges[asset][0];
    const exitBar = trade.exitBar - ranges[asset][0];
    let reason = REASON[trade.reason];
    const lastStop = view.stops[exitBar];
    if (reason === 'Stop' && lastStop !== trade.stop) reason = strategy.breakevenR !== null && lastStop === entryPrice ? 'Breakeven stop' : 'Trailing stop';
    const invested = trade.accountBefore * trade.exposure;
    account += pnl;
    return {
      n: k + 1,
      asset,
      symbol: view.symbol,
      dir: trade.dir,
      entryBar,
      exitBar,
      entryTime: view.data.t[entryBar],
      exitTime: view.data.t[exitBar],
      entryPrice,
      exitPrice: trade.exitPrice,
      stop: trade.stop,
      target: trade.target,
      reason,
      pnl,
      returnPct: invested > 0 ? (pnl / invested) * 100 : 0,
      equity: account,
      bars: exitBar - entryBar + 1,
      maePct: trade.mae * 100,
    };
  });

  const bars = run.time.length;
  const drawdown = new Float64Array(bars);
  let peak = capital;
  for (let i = 0; i < bars; i++) {
    drawdown[i] = peak > 0 ? Math.min(0, run.equityLow[i] / peak - 1) * 100 : 0;
    if (run.equity[i] > peak) peak = run.equity[i];
  }

  const returns = trades.map((trade) => trade.returnPct);
  const mean = (values: number[]): number => (values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
  return {
    assets: views,
    time: run.time,
    metrics: accountMetrics(run, capital),
    benchmark: benchmark.metrics,
    trades,
    equity: run.equity,
    equityLow: run.equityLow,
    benchmarkEquity: benchmark.equity,
    drawdown,
    frozenAt: run.frozenAt,
    monthly: monthlyReturns(run.time, run.equity, capital),
    averageTradePct: mean(returns),
    averageBars: mean(trades.map((trade) => trade.bars)),
    bestTradePct: returns.reduce((best, value) => Math.max(best, value), -Infinity),
    worstTradePct: returns.reduce((worst, value) => Math.min(worst, value), Infinity),
  };
}

const CSV_COLUMNS = ['#', 'Ticker', 'Direction', 'Entry time (UTC)', 'Entry price', 'Exit time (UTC)', 'Exit price', 'Exit reason', 'Initial stop', 'Target', 'Net profit', 'Return %', 'Account after', 'Candles', 'Worst open loss % of account'];

/** The trade list as CSV (one header row; times are ISO 8601 candle open times). */
export function tradesToCsv(trades: readonly TradeRow[]): string {
  const num = (value: number, digits: number): string => String(Number(value.toFixed(digits)));
  const price = (value: number): string => String(Number(value.toPrecision(10)));
  const rows = trades.map((trade) => [
    trade.n,
    trade.symbol,
    trade.dir === 1 ? 'Long' : 'Short',
    new Date(trade.entryTime).toISOString(),
    price(trade.entryPrice),
    new Date(trade.exitTime).toISOString(),
    price(trade.exitPrice),
    trade.reason,
    trade.stop === null ? '' : price(trade.stop),
    trade.target === null ? '' : price(trade.target),
    num(trade.pnl, 2),
    num(trade.returnPct, 3),
    num(trade.equity, 2),
    trade.bars,
    num(trade.maePct, 3),
  ]);
  return [CSV_COLUMNS, ...rows].map((row) => row.join(',')).join('\r\n') + '\r\n';
}
