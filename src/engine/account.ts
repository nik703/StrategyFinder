/**
 * One trading account over one or more markets: the single entry point for simulating a user
 * strategy. The Backtest page, the optimiser and walk-forward testing all call `runAccount`.
 */

import type { Strategy } from '../types/strategy';
import type { BacktestSettings, PerformanceMetrics } from '../types/trading';
import { BacktestWorkspace, barsPerYear, benchmarkEquity, runStrategy, segmentMetrics } from './backtester';
import type { IndicatorCache } from './indicators';
import { runPortfolio } from './portfolio';
import type { PayoutRule, PropRules } from './propLimits';

/** One market the strategy trades. Capital and sizing are the same in every asset's settings; costs may differ. */
export interface AccountAsset {
  symbol: string;
  /** Candles (`ind.data`) with memoised indicators, including warm-up candles before the test. */
  ind: IndicatorCache;
  settings: BacktestSettings;
}

export interface AccountOptions {
  /** Candles opening in `[start, end)` are traded; earlier ones only warm the indicators up. In ms. */
  start: number;
  end: number;
  /** Most positions open at the same time across all assets (1 for a single asset). */
  maxPositions: number;
  /** Prop firm account: its `closeDaily` and `protect` settings change how it trades. A breach does not end the run. */
  prop?: PropRules | null;
  /** Take payouts from the account by this rule (a funded prop firm account). */
  payout?: PayoutRule | null;
  /** Also return the stop and target in force during every candle (for the price chart). */
  levels?: boolean;
}

export interface AccountTrade {
  /** Index into the assets. */
  asset: number;
  dir: 1 | -1;
  /** Candle indices into the asset's own data. */
  entryBar: number;
  exitBar: number;
  /** Fill prices, slippage included. */
  entryPrice: number;
  exitPrice: number;
  /** Levels set at the entry (null = none). */
  stop: number | null;
  target: number | null;
  /** An `EXIT_REASON` code. */
  reason: number;
  /** Closed on a candle that touched both the stop and the target. */
  ambiguous: boolean;
  /** Net profit after every cost. */
  pnl: number;
  /** Account value just before the entry, and the share of it put into the trade (0–1). */
  accountBefore: number;
  exposure: number;
  /** Worst open loss as a share of `accountBefore` (≤ 0). */
  mae: number;
}

export interface AccountRun {
  /** Open time of every candle of the test (the union over the assets), ascending. */
  time: Float64Array;
  /** Account value at the close of each of those candles, and the worst value inside it. */
  equity: Float64Array;
  equityLow: Float64Array;
  /** 1 while any position is open at the close. */
  inMarket: Uint8Array;
  /** In order of exit. */
  trades: AccountTrade[];
  /** Per asset, over its own candles (NaN while flat or without a level); null unless asked for. */
  levels: { stop: Float64Array; target: Float64Array }[] | null;
  /** Money taken out at the close of candle `index`, after that candle's `equity` was noted. */
  payouts: { index: number; time: number; amount: number }[];
  /** Since when a protected account has had too little left above its max limit to open a trade (null = it can trade). */
  frozenAt: number | null;
}

/** Candle range `[from, to)` of `t` that opens inside `[start, end)`. */
export function barRange(t: Float64Array, start: number, end: number): [from: number, to: number] {
  const first = (time: number): number => {
    let lo = 0;
    let hi = t.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (t[mid] < time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const from = first(start);
  return [from, Math.max(from, first(end))];
}

const level = (value: number): number | null => (Number.isFinite(value) ? value : null);

export function runAccount(assets: readonly AccountAsset[], strategy: Strategy, options: AccountOptions): AccountRun {
  if (assets.length !== 1 || options.prop?.closeDaily || options.prop?.protect || options.payout) return runPortfolio(assets, strategy, options);
  const { ind, settings } = assets[0];
  const { t } = ind.data;
  const [from, to] = barRange(t, options.start, options.end);
  const ws = new BacktestWorkspace(to);
  if (options.levels) ws.recordLevels();
  runStrategy(ind, strategy, settings, ws, to, from);

  const trades: AccountTrade[] = [];
  for (let k = 0; k < ws.tradeCount; k++) {
    trades.push({
      asset: 0,
      dir: ws.tradeDir[k] === 1 ? 1 : -1,
      entryBar: ws.tradeEntryBar[k],
      exitBar: ws.tradeExitBar[k],
      entryPrice: ws.tradeEntryPrice[k],
      exitPrice: ws.tradeExitPrice[k],
      stop: level(ws.tradeStop[k]),
      target: level(ws.tradeTarget[k]),
      reason: ws.tradeExitReason[k],
      ambiguous: ws.tradeAmbiguous[k] === 1,
      pnl: ws.tradePnl[k],
      accountBefore: ws.tradeEquity[k],
      exposure: ws.tradeExposure[k],
      mae: ws.tradeMae[k],
    });
  }
  let levels: AccountRun['levels'] = null;
  if (ws.levels) {
    const stop = new Float64Array(t.length).fill(NaN);
    const target = new Float64Array(t.length).fill(NaN);
    for (const trade of trades) {
      for (let i = trade.entryBar; i <= trade.exitBar; i++) {
        // A candle trades against the levels set when the previous one closed.
        stop[i] = i === trade.entryBar ? (trade.stop ?? NaN) : (level(ws.levels.stop[i - 1]) ?? NaN);
        target[i] = trade.target ?? NaN;
      }
    }
    levels = [{ stop, target }];
  }
  return {
    time: t.slice(from, to),
    equity: ws.equity.slice(from, to),
    equityLow: ws.equityLow.slice(from, to),
    inMarket: ws.inMarket.slice(from, to),
    trades,
    levels,
    payouts: [],
    frozenAt: null,
  };
}

/** Headline metrics of a run that started with `capital`. */
export function accountMetrics(run: AccountRun, capital: number): PerformanceMetrics {
  const { trades } = run;
  return segmentMetrics(run.equity, 0, run.equity.length, capital, barsPerYear(run.time), {
    equityLow: run.equityLow,
    inMarket: run.inMarket,
    tradeCount: trades.length,
    tradeEntryBar: new Int32Array(trades.length), // every trade belongs to the one segment
    tradePnl: trades.map((trade) => trade.pnl),
    tradeAmbiguous: trades.map((trade) => (trade.ambiguous ? 1 : 0)),
  });
}

/**
 * Buy & Hold on the timeline `time` of a run: the capital is split equally over the assets and each
 * share buys at that asset's first open in the period, after the same fee and slippage.
 */
export function accountBenchmark(assets: readonly AccountAsset[], time: Float64Array): { equity: Float64Array; metrics: PerformanceMetrics } {
  const n = time.length;
  const equity = new Float64Array(n);
  const low = new Float64Array(n);
  const capital = assets[0].settings.initialCapital;
  for (const { ind, settings } of assets) {
    const { t, o, l, c } = ind.data;
    const [from, to] = barRange(t, time[0], time[n - 1] + 1);
    const hold = benchmarkEquity({ o: o.slice(from, to), c: c.slice(from, to) }, { ...settings, initialCapital: capital / assets.length });
    let value = capital / assets.length;
    let bar = from;
    for (let i = 0; i < n; i++) {
      let worst = value;
      if (bar < to && t[bar] === time[i]) {
        value = hold[bar - from];
        worst = (l[bar] / c[bar]) * value;
        bar++;
      }
      equity[i] += value;
      low[i] += worst;
    }
  }
  return { equity, metrics: segmentMetrics(equity, 0, n, capital, barsPerYear(time), null, low) };
}
