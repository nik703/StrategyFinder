/**
 * Tuning and testing a user strategy:
 *   • `runGrid` tries every combination of one to three settings;
 *   • `walkForward` tunes on one stretch of time, trades the next one with those settings, and
 *     repeats, so every result it reports comes from prices the tuning never saw;
 *   • `nearbyResults` nudges each number of a finished strategy to see how much depends on it.
 */

import type { Strategy } from '../types/strategy';
import type { PerformanceMetrics } from '../types/trading';
import { accountBenchmark, accountMetrics, barRange, runAccount, type AccountAsset } from './account';
import { barsPerYear, segmentMetrics } from './backtester';
import type { PropRules } from './propLimits';
import { checkStrategy, strategyParameters, withParameter } from './ruleCatalog';

export interface SettingRange {
  /** A `strategyParameters` id. */
  id: string;
  from: number;
  to: number;
  step: number;
}

/** What "best" means. */
export type Goal = 'sharpe' | 'return' | 'drawdown';

export interface TestPeriod {
  start: number;
  end: number;
  maxPositions: number;
  /** Prop firm account whose settings change how it trades. */
  prop?: PropRules | null;
}

export interface GridCell {
  /** One value per range, in order. */
  values: number[];
  /** Null when the combination makes no sense (e.g. a fast average slower than the slow one). */
  result: Pick<PerformanceMetrics, 'roi' | 'cagr' | 'maxDrawdown' | 'sharpe' | 'trades'> | null;
}

export interface WalkForwardStep {
  tuneStart: number;
  testStart: number;
  testEnd: number;
  /** Settings chosen on the tuning stretch (null = nothing there traded enough, so it stayed out). */
  values: number[] | null;
  /** Return per year on the tuning stretch, and what the next stretch then really gave, in percent. */
  tunedCagr: number;
  roi: number;
  benchmarkRoi: number;
  trades: number;
}

export interface WalkForwardResult {
  steps: WalkForwardStep[];
  /** The test stretches joined into one account. */
  time: Float64Array;
  equity: Float64Array;
  benchmarkEquity: Float64Array;
  metrics: PerformanceMetrics;
  benchmark: PerformanceMetrics;
}

export const MAX_RANGES = 3;
export const MAX_VALUES = 25;
export const MAX_COMBINATIONS = 1_000;
/** Combinations that traded less than this are never picked: their result is chance. */
export const MIN_TRADES = 5;
/** Length of the tuning stretch, measured in test stretches. */
export const TUNE_PARTS = 3;

/** The values a range covers, `to` included when a step lands on it. */
export function rangeValues({ from, to, step }: SettingRange): number[] {
  if (!(step > 0) || !(to >= from)) return [];
  const count = Math.floor((to - from) / step + 1e-9) + 1;
  return Array.from({ length: Math.min(count, 10_000) }, (_, i) => Number((from + i * step).toFixed(6)));
}

/** Why these ranges cannot be run, or null. */
export function rangeError(ranges: readonly SettingRange[]): string | null {
  if (ranges.length === 0) return 'Choose at least one setting to tune.';
  if (ranges.length > MAX_RANGES) return `Tune at most ${MAX_RANGES} settings at once.`;
  if (new Set(ranges.map((range) => range.id)).size < ranges.length) return 'Each setting can only be tuned once.';
  const counts = ranges.map((range) => rangeValues(range).length);
  if (counts.some((count) => count < 2)) return 'Every setting needs at least two values: check from, to and step.';
  if (counts.some((count) => count > MAX_VALUES)) return `Try at most ${MAX_VALUES} values per setting: use a larger step.`;
  const total = counts.reduce((product, count) => product * count, 1);
  return total > MAX_COMBINATIONS ? `That is ${total.toLocaleString('en-US')} combinations; the limit is ${MAX_COMBINATIONS.toLocaleString('en-US')}. Use larger steps.` : null;
}

/** All combinations; the last range changes fastest. */
export const combinations = (ranges: readonly SettingRange[]): number[][] =>
  ranges.reduce<number[][]>((rows, range) => rows.flatMap((row) => rangeValues(range).map((value) => [...row, value])), [[]]);

export const applyValues = (strategy: Strategy, ranges: readonly SettingRange[], values: readonly number[]): Strategy =>
  ranges.reduce((next, range, i) => withParameter(next, range.id, values[i]), strategy);

function measure(assets: readonly AccountAsset[], strategy: Strategy, period: TestPeriod): GridCell['result'] {
  const { roi, cagr, maxDrawdown, sharpe, trades } = accountMetrics(runAccount(assets, strategy, period), assets[0].settings.initialCapital);
  return { roi, cagr, maxDrawdown, sharpe, trades };
}

export function runGrid(assets: readonly AccountAsset[], strategy: Strategy, ranges: readonly SettingRange[], period: TestPeriod, onCell?: () => void): GridCell[] {
  return combinations(ranges).map((values) => {
    const candidate = applyValues(strategy, ranges, values);
    const result = checkStrategy(candidate).errors.length > 0 ? null : measure(assets, candidate, period);
    onCell?.();
    return { values, result };
  });
}

export function goalValue(result: NonNullable<GridCell['result']>, goal: Goal): number {
  if (goal === 'sharpe') return result.sharpe;
  // A tiny drawdown would make any return look infinitely good, so it counts as at least 1%.
  return goal === 'return' ? result.cagr : result.cagr / Math.max(1, result.maxDrawdown);
}

/**
 * Index of the best combination, or -1. Each one is scored by the average of itself and its direct
 * neighbours, so a good area wins over a single lucky spike. Where there is no neighbour (the edge
 * of the grid, an impossible combination) its own value stands in, so edges get no head start.
 */
export function pickBest(cells: readonly GridCell[], ranges: readonly SettingRange[], goal: Goal): number {
  const sizes = ranges.map((range) => rangeValues(range).length);
  const position = (index: number): number[] => {
    const out: number[] = [];
    for (let d = sizes.length - 1; d >= 0; d--) {
      out[d] = index % sizes[d];
      index = Math.floor(index / sizes[d]);
    }
    return out;
  };
  const offsets = sizes.reduce<number[][]>((rows) => rows.flatMap((row) => [-1, 0, 1].map((o) => [...row, o])), [[]]);
  let best = -1;
  let bestScore = -Infinity;
  cells.forEach((cell, index) => {
    if (!cell.result || cell.result.trades < MIN_TRADES) return;
    const at = position(index);
    const own = goalValue(cell.result, goal);
    let sum = 0;
    for (const offset of offsets) {
      const near = at.map((p, d) => p + offset[d]);
      const outside = near.some((p, d) => p < 0 || p >= sizes[d]);
      const result = outside ? null : cells[near.reduce((flat, p, d) => flat * sizes[d] + p, 0)].result;
      sum += result ? goalValue(result, goal) : own;
    }
    if (sum > bestScore) {
      bestScore = sum;
      best = index;
    }
  });
  return best;
}

/** Candles of the busiest market inside a stretch of time. */
const candlesIn = (assets: readonly AccountAsset[], start: number, end: number): number =>
  Math.max(...assets.map(({ ind }) => { const [from, to] = barRange(ind.data.t, start, end); return to - from; }));

/** Fewest candles a test stretch may have. */
const MIN_STEP_CANDLES = 20;

/** Tune on `TUNE_PARTS` parts, trade the next part, move on by one part; `steps` times. */
export function walkForward(
  assets: readonly AccountAsset[],
  strategy: Strategy,
  ranges: readonly SettingRange[],
  period: TestPeriod,
  goal: Goal,
  steps: number,
  onCell?: () => void,
): WalkForwardResult {
  const { maxPositions, prop } = period;
  const capital = assets[0].settings.initialCapital;
  // The dates may start before the first candle exists; split what is really there.
  const first = Math.max(period.start, Math.min(...assets.map(({ ind }) => ind.data.t[0])));
  const part = (period.end - first) / (TUNE_PARTS + steps);
  const out: WalkForwardStep[] = [];
  const time: number[] = [];
  const equity: number[] = [];
  const low: number[] = [];
  const hold: number[] = [];
  const inMarket: number[] = [];
  const pnl: number[] = [];
  const ambiguous: number[] = [];
  let account = capital;
  let holding = capital;
  for (let s = 0; s < steps; s++) {
    const tuneStart = first + s * part;
    const testStart = first + (s + TUNE_PARTS) * part;
    const testEnd = s === steps - 1 ? period.end : testStart + part;
    if (candlesIn(assets, testStart, testEnd) < MIN_STEP_CANDLES) throw new Error('There are too few candles for this many test periods. Use longer dates, faster candles or fewer periods.');
    const cells = runGrid(assets, strategy, ranges, { start: tuneStart, end: testStart, maxPositions, prop }, onCell);
    const best = pickBest(cells, ranges, goal);
    // Every stretch starts with the money the previous one ended with.
    const funded = assets.map((asset) => ({ ...asset, settings: { ...asset.settings, initialCapital: account } }));
    const values = best >= 0 ? cells[best].values : null;
    const window = { start: testStart, end: testEnd, maxPositions, prop };
    const run = runAccount(funded, values ? applyValues(strategy, ranges, values) : { ...strategy, long: strategy.long && { entry: [], exit: [] }, short: strategy.short && { entry: [], exit: [] } }, window);
    const bench = accountBenchmark(assets, run.time).equity;
    const after = run.equity[run.equity.length - 1];
    const benchGrowth = bench[bench.length - 1] / capital;
    out.push({
      tuneStart,
      testStart,
      testEnd,
      values,
      tunedCagr: best >= 0 ? (cells[best].result?.cagr ?? 0) : 0,
      roi: (after / account - 1) * 100,
      benchmarkRoi: (benchGrowth - 1) * 100,
      trades: run.trades.length,
    });
    for (let i = 0; i < run.time.length; i++) {
      time.push(run.time[i]);
      equity.push(run.equity[i]);
      low.push(run.equityLow[i]);
      hold.push((bench[i] / capital) * holding);
      inMarket.push(run.inMarket[i]);
    }
    for (const trade of run.trades) {
      pnl.push(trade.pnl);
      ambiguous.push(trade.ambiguous ? 1 : 0);
    }
    account = after;
    holding *= benchGrowth;
    if (!(account > 0)) break;
  }
  const curve = Float64Array.from(equity);
  const benchmarkEquity = Float64Array.from(hold);
  const times = Float64Array.from(time);
  const perYear = barsPerYear(times);
  return {
    steps: out,
    time: times,
    equity: curve,
    benchmarkEquity,
    metrics: segmentMetrics(curve, 0, curve.length, capital, perYear, {
      equityLow: Float64Array.from(low),
      inMarket: Uint8Array.from(inMarket),
      tradeCount: pnl.length,
      tradeEntryBar: new Int32Array(pnl.length),
      tradePnl: pnl,
      tradeAmbiguous: ambiguous,
    }),
    benchmark: segmentMetrics(benchmarkEquity, 0, curve.length, capital, perYear, null),
  };
}

/* -------------------------------------------------------------------------- */
/*  Sensitivity to small changes                                              */
/* -------------------------------------------------------------------------- */

export interface NearbyResult {
  /** The number that was changed, and what it was changed to. */
  context: string;
  label: string;
  value: number;
  roi: number;
}

/** The strategy's result with each of its numbers moved by about 10% and 20% either way, one at a time. */
export function nearbyResults(assets: readonly AccountAsset[], strategy: Strategy, period: TestPeriod): NearbyResult[] {
  const out: NearbyResult[] = [];
  for (const { id, context, label, value, min, max, step } of strategyParameters(strategy)) {
    // Levels such as MACD zero or CCI 0 have no 10% of themselves: use their range instead.
    const scale = Math.abs(value) > 0 ? Math.abs(value) : (max - min) / 10;
    const tried = new Set([value]);
    for (const change of [-0.2, -0.1, 0.1, 0.2]) {
      const moved = Math.sign(change) * Math.max(step, Math.round((Math.abs(change) * scale) / step) * step);
      const next = Number((value + moved).toFixed(6));
      if (next < min || next > max || tried.has(next)) continue;
      tried.add(next);
      const candidate = withParameter(strategy, id, next);
      if (checkStrategy(candidate).errors.length > 0) continue;
      out.push({ context, label, value: next, roi: measure(assets, candidate, period)?.roi ?? 0 });
    }
  }
  return out;
}
