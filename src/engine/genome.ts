/**
 * Strategy genome: market hypotheses, parameter grids, random generation,
 * mutation, crossover and repair.
 *
 * The search space is coherent but expressive enough to hold real multi-condition strategies:
 *
 *   • every run tests ONE market hypothesis (see `HYPOTHESES`), which lists the
 *     primitives each slot of an entry may use and fixes their direction;
 *   • PARSIMONY: an entry is ONE required ENTRY TRIGGER – a discrete event (a
 *     crossover, a channel breakout, an oscillator crossing back out of its
 *     extreme zone) that fires once per setup, so a strategy cannot re-enter
 *     the same trend leg on every candle – plus at most ONE filter, a state:
 *     a slow regime (price above a slow EMA, a rising slow EMA) or a
 *     confirmation (trend strength, volume). About 60% of random strategies
 *     are the trigger alone. The filter must come from a different indicator
 *     family than the trigger (no two moving-average rules, no two oscillators);
 *   • at most 5 tunable numbers in total, exits included – ATR period, MACD
 *     signal and filter periods are fixed at textbook values; static stop /
 *     target grids are scaled to the candle timeframe;
 *   • exits: fixed or ATR brackets, a trailing ATR stop, a breakeven lock (the stop moves to the
 *     entry price once the trade is 1R in profit), a time stop and an opposite-signal exit (the
 *     mirrored trigger closes the trade);
 *   • every strategy follows its hypothesis's archetype (TREND or MEAN_REVERSION);
 *   • direction modes: Long-Only (no shorts), Mirrored L/S (shorts are the mirror image of the long
 *     rules) and Asymmetric L/S (shorts use the mirrored trigger but only inside their own,
 *     independently tuned bear-regime filter – see `shortRegime`);
 *   • every number comes from a coarse, round-number grid;
 *   • a strategy may tune at most `MAX_PARAMETERS` numbers in total;
 *   • position sizing is a run setting, not a gene.
 */

import type {
  Archetype,
  CmpOp,
  Condition,
  ConditionRole,
  DynamicExit,
  ExitGene,
  Hypothesis,
  MaPeriodSearch,
  MaType,
  RuleGroup,
  StrategyGenome,
  TradeMode,
} from '../types/trading';

/* -------------------------------------------------------------------------- */
/*  Random number generation                                                  */
/* -------------------------------------------------------------------------- */

export type Rng = () => number;

/** Small, fast, seedable PRNG (uniform in [0, 1)). */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal sample (Box–Muller). */
export function gaussian(rng: Rng): number {
  let u = rng();
  if (u < 1e-12) u = 1e-12;
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

function pick<T>(rng: Rng, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)];
}

function pickWeighted<T>(rng: Rng, items: readonly (readonly [T, number])[]): T {
  let total = 0;
  for (const [, w] of items) total += w;
  let r = rng() * total;
  for (const [item, w] of items) {
    r -= w;
    if (r < 0) return item;
  }
  return items[items.length - 1][0];
}

/* -------------------------------------------------------------------------- */
/*  Parameter grids                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Every indicator lookback comes from this list: a geometric grid in steps of about √2, so one
 * grid step is the same relative change everywhere and no two values are near-duplicates.
 */
export const LOOKBACK_GRID: readonly number[] = [5, 7, 10, 14, 20, 28, 40, 56, 80, 112, 160, 200];
/**
 * Static stop-loss / take-profit percentages, scaled to the candle timeframe: a 10% stop on a 15m
 * chart is never hit, so the trade is closed by something else and the capital sits idle.
 *
 *   intraday (≤ 1h candles)  stop 0.5–3.5%   target 1–10%
 *   swing    (≤ 4h candles)  stop 1–6%       target 2–15%
 *   daily                    stop 1.5–10%    target 3–20%
 */
export type StaticTier = 'intraday' | 'swing' | 'daily';
export const STATIC_GRIDS: Readonly<Record<StaticTier, { stopLossPct: readonly number[]; takeProfitPct: readonly number[] }>> = {
  intraday: { stopLossPct: [0.5, 0.75, 1, 1.5, 2, 2.5, 3, 3.5], takeProfitPct: [1, 1.5, 2, 3, 4, 5, 7.5, 10] },
  swing: { stopLossPct: [1, 1.5, 2, 3, 4, 5, 6], takeProfitPct: [2, 3, 4, 5, 7.5, 10, 15] },
  daily: { stopLossPct: [1.5, 2, 3, 4, 5, 7.5, 10], takeProfitPct: [3, 4, 5, 7.5, 10, 15, 20] },
};
/** Every static stop / target value of any tier. */
export const STATIC_PCT_GRID: readonly number[] = [...new Set(Object.values(STATIC_GRIDS).flatMap((g) => [...g.stopLossPct, ...g.takeProfitPct]))].sort((a, b) => a - b);

/** The static-exit tier of candles `barMs` long. */
export function staticTier(barMs: number): StaticTier {
  if (barMs <= 3_600_000 + 1) return 'intraday';
  if (barMs <= 4 * 3_600_000 + 1) return 'swing';
  return 'daily';
}

/** Static stop / target grids for the data's timeframe. */
export function staticGrids(limits: GenomeLimits): { stopLossPct: readonly number[]; takeProfitPct: readonly number[] } {
  return STATIC_GRIDS[staticTier(limits.barMs ?? 86_400_000)];
}
export const TIME_STOP_GRID: readonly number[] = [5, 10, 20, 40];

const range = (from: number, to: number, step: number): number[] => {
  const out: number[] = [];
  for (let v = from; v <= to + 1e-9; v += step) out.push(Number(v.toFixed(6)));
  return out;
};

/** Fixed (non-tunable) settings: they would add parameters without adding an idea. */
export const FIXED_ATR_PERIOD = 14;
export const FIXED_MACD_SIGNAL = 10;
export const FIXED_FILTER_PERIOD = { ADX: 14, VOLUME: 20 } as const;

export const GRIDS = {
  /** The exit ATR period is fixed – one ATR, the same that scales slippage. */
  atrPeriod: [FIXED_ATR_PERIOD],
  stopAtrMult: range(1, 4, 0.5),
  takeProfitAtrMult: range(1.5, 8, 0.5),
  macdSignal: [5, 7, 10, 14],
  bbMult: range(1.5, 3, 0.5),
  supertrendMult: range(1, 5, 0.5),
  /** Oscillator levels move in steps of 5; the low zone is "oversold", the high zone "overbought". */
  rsiLow: range(10, 45, 5),
  rsiHigh: range(55, 90, 5),
  stochLow: range(5, 45, 5),
  stochHigh: range(55, 95, 5),
  cciLow: [-200, -150, -100, -50],
  cciHigh: [50, 100, 150, 200],
  percentBLow: range(0, 0.4, 0.05),
  percentBHigh: range(0.6, 1, 0.05),
  bandwidth: [2, 3, 4, 5, 7.5, 10, 15, 20, 30, 40],
  atrPercent: [0.5, 1, 1.5, 2, 3, 4, 5, 7.5, 10],
  adxLevel: range(15, 40, 5),
  volumeRatio: [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3],
  /** Keltner channel width in ATRs. */
  kcMult: [1, 1.5, 2, 2.5, 3],
  /** Keltner width of the squeeze test (Bollinger is fixed at 2σ): 1.5 is the TTM classic. */
  squeezeKc: [1, 1.25, 1.5, 2],
  /** True range / ATR ratio that counts as a range expansion. */
  rangeExp: [1.5, 2, 2.5, 3],
} as const;

/** One entry trigger plus at most ONE filter. */
export const MAX_CONDITIONS = 2;
/** Hard cap on the number of tunable numbers in a strategy (an Asymmetric short regime filter gets one more). */
export const MAX_PARAMETERS = 5;
/** "Short-term" triggers look back at most this many bars; regime filters at least `SLOW_LOOKBACK`. */
export const SHORT_LOOKBACK = 30;
export const SLOW_LOOKBACK = 100;
/** Shortest EMA whose slope may serve as a regime filter. */
export const MIN_SLOPE_LOOKBACK = 56;

/** Stochastic smoothing is fixed at the textbook 3 / 3 so it is not a tunable parameter. */
const STOCH_SMOOTH = 3;
const STOCH_D = 3;

/** Dataset-dependent limits for the search space. */
export interface GenomeLimits {
  /** Longest indicator lookback allowed (keeps warm-up short relative to the sample). */
  maxLookback: number;
  /** False when the dataset has no usable volume (volume conditions are then excluded). */
  hasVolume: boolean;
  /** Candle length in ms – sets the static stop / target grids (default: daily). */
  barMs?: number;
  /**
   * How EMA / SMA lengths (and the Bollinger basis, an SMA) are searched:
   *   'integer' every whole number in range – the search fine-tunes the exact length
   *   'grid'    the coarse geometric LOOKBACK_GRID (default)
   */
  maPeriods?: MaPeriodSearch;
}

export const DEFAULT_LIMITS: GenomeLimits = { maxLookback: 200, hasVolume: true, barMs: 86_400_000 };

function lookbacks(min: number, max: number, limits: GenomeLimits): number[] {
  const cap = Math.min(max, Math.max(SHORT_LOOKBACK, limits.maxLookback));
  return LOOKBACK_GRID.filter((v) => v >= min && v <= cap);
}

/**
 * Lengths of EMA / SMA based indicators (moving averages, their crosses and slopes, and the
 * Bollinger basis): every integer in range when `limits.maPeriods` is 'integer', otherwise the
 * coarse geometric grid. Same bounds either way.
 */
function maLookbacks(min: number, max: number, limits: GenomeLimits): number[] {
  if (limits.maPeriods !== 'integer') return lookbacks(min, max, limits);
  const cap = Math.min(max, Math.max(SHORT_LOOKBACK, limits.maxLookback));
  const out: number[] = [];
  for (let v = min; v <= cap; v++) out.push(v);
  return out;
}

/** True when moving-average lengths are searched over every integer. */
const fineMa = (limits: GenomeLimits): boolean => limits.maPeriods === 'integer';

/** Nearest value of `grid` to `value`. */
export function snap(value: number, grid: readonly number[]): number {
  let best = grid[0];
  let distance = Infinity;
  for (const g of grid) {
    const d = Math.abs(g - value);
    if (d < distance) {
      distance = d;
      best = g;
    }
  }
  return best;
}

/* -------------------------------------------------------------------------- */
/*  Condition semantics                                                       */
/* -------------------------------------------------------------------------- */


export function flipOp(op: CmpOp): CmpOp {
  switch (op) {
    case 'gt':
      return 'lt';
    case 'lt':
      return 'gt';
    case 'cross_above':
      return 'cross_below';
    case 'cross_below':
      return 'cross_above';
  }
}

/** Direction-agnostic conditions: volatility, volume and trend strength. */
export function isFilter(c: Condition): boolean {
  return (
    c.ind === 'ATR' ||
    c.ind === 'VOLUME' ||
    (c.ind === 'ADX' && c.variant === 'strength') ||
    (c.ind === 'BB' && c.variant === 'bandwidth')
  );
}

/** Midpoint that separates the "low" (oversold) from the "high" (overbought) zone of an oscillator. */
function oscillatorMid(c: Condition): number | null {
  if (c.ind === 'RSI') return 50;
  if (c.ind === 'STOCH' && c.variant === 'level') return 50;
  if (c.ind === 'CCI') return 0;
  if (c.ind === 'BB' && c.variant === 'pctb') return 0.5;
  return null;
}

/**
 * What a condition says about the market.
 *
 *   FILTER      ATR %, volume ratio, ADX strength, Bollinger bandwidth
 *   OVERSOLD    an oscillator in its low zone, or price at the lower Bollinger band
 *   OVERBOUGHT  an oscillator in its high zone, or price at the upper Bollinger band
 *   TREND_UP    price / momentum above its reference (`>` or `crosses above`)
 *   TREND_DOWN  price / momentum below its reference (`<` or `crosses below`)
 */
export function conditionRole(c: Condition): ConditionRole {
  if (isFilter(c)) return 'FILTER';
  if (c.ind === 'SQUEEZE' || c.ind === 'RANGE_EXP') return c.level > 0 ? 'TREND_UP' : 'TREND_DOWN';
  if (c.ind === 'PULLBACK') return c.level > 0 ? 'OVERSOLD' : 'OVERBOUGHT';
  if (c.ind === 'KELTNER') {
    const up = c.op === 'gt' || c.op === 'cross_above';
    if (c.variant === 'lower') return up ? 'OVERSOLD' : 'TREND_DOWN';
    return up ? 'TREND_UP' : 'OVERBOUGHT';
  }
  const mid = oscillatorMid(c);
  if (mid !== null) return (c as { level: number }).level < mid ? 'OVERSOLD' : 'OVERBOUGHT';
  if (c.ind === 'BB') return c.variant === 'lower' ? 'OVERSOLD' : 'OVERBOUGHT';
  return c.op === 'gt' || c.op === 'cross_above' ? 'TREND_UP' : 'TREND_DOWN';
}

/** The lookback that decides whether a trend condition is short-term or slow. */
export function conditionLookback(c: Condition): number {
  switch (c.ind) {
    case 'MACD':
      return c.slow;
    case 'MA_CROSS':
      return c.slowPeriod;
    case 'STOCH':
      return c.kPeriod;
    default:
      return c.period;
  }
}

/**
 * Mirror a condition into its opposite (bullish ↔ bearish, oversold ↔ overbought).
 * Direction-agnostic filters are returned unchanged.
 */
export function mirrorCondition(c: Condition): Condition {
  switch (c.ind) {
    case 'RSI':
      return { ...c, op: flipOp(c.op), level: 100 - c.level };
    case 'MACD':
    case 'PRICE_MA':
    case 'MA_CROSS':
    case 'SUPERTREND':
      return { ...c, op: flipOp(c.op) };
    case 'BB':
      if (c.variant === 'pctb') return { ...c, op: flipOp(c.op), level: Number((1 - c.level).toFixed(2)) };
      if (c.variant === 'upper') return { ...c, variant: 'lower', op: flipOp(c.op) };
      if (c.variant === 'lower') return { ...c, variant: 'upper', op: flipOp(c.op) };
      return { ...c };
    case 'STOCH':
      return c.variant === 'level' ? { ...c, op: flipOp(c.op), level: 100 - c.level } : { ...c, op: flipOp(c.op) };
    case 'ADX':
      return c.variant === 'di' ? { ...c, op: flipOp(c.op) } : { ...c };
    case 'CCI':
      return { ...c, op: flipOp(c.op), level: -c.level };
    case 'ATR':
    case 'VOLUME':
      return { ...c };
    case 'DONCHIAN':
      return { ...c, variant: c.variant === 'upper' ? 'lower' : 'upper', op: flipOp(c.op) };
    case 'MA_SLOPE':
      return { ...c, op: flipOp(c.op) };
    case 'KELTNER':
      return { ...c, variant: c.variant === 'upper' ? 'lower' : 'upper', op: flipOp(c.op) };
    case 'SQUEEZE':
    case 'RANGE_EXP':
    case 'PULLBACK':
      return { ...c, op: flipOp(c.op), level: -c.level };
  }
}

export function mirrorGroup(group: RuleGroup): RuleGroup {
  return { logic: 'AND', conditions: group.conditions.map(mirrorCondition) };
}

/* -------------------------------------------------------------------------- */
/*  Slots, parameter specs and normalisation                                  */
/* -------------------------------------------------------------------------- */

/** Where a condition sits inside an entry – this decides which lookbacks it may use. */
type Slot = 'trend-trigger' | 'reversion-trigger' | 'filter' | 'regime';

function slotOf(archetype: Archetype, index: number, c: Condition): Slot {
  if (index === 0) return archetype === 'TREND' ? 'trend-trigger' : 'reversion-trigger';
  return isFilter(c) ? 'filter' : 'regime';
}

/** A tunable number: its field, its grid, and whether it is a fine (every-integer) axis. */
type Spec = readonly [key: string, grid: readonly number[], fine?: boolean];

/** Lookback window allowed for trend-style indicators in a given slot. */
function trendWindow(slot: Slot, min: number): readonly [number, number] {
  if (slot === 'reversion-trigger') return [min, SHORT_LOOKBACK];
  if (slot === 'regime') return [SLOW_LOOKBACK, 200];
  return [min, 200];
}

/** The tunable numeric parameters of a condition, each with the grid it lives on. */
function conditionSpecs(c: Condition, slot: Slot, limits: GenomeLimits): Spec[] {
  switch (c.ind) {
    case 'RSI':
      return [
        ['period', lookbacks(5, 30, limits)],
        ['level', c.level < 50 ? GRIDS.rsiLow : GRIDS.rsiHigh],
      ];
    case 'MACD': {
      const [, max] = trendWindow(slot, 14);
      const slowGrid = lookbacks(slot === 'reversion-trigger' ? 14 : 20, Math.min(max, 100), limits);
      const specs: Spec[] = [
        ['fast', lookbacks(5, 26, limits)],
        ['slow', slowGrid],
      ];
      return specs;
    }
    case 'PRICE_MA': {
      const [min, max] = trendWindow(slot, 5);
      return [['period', maLookbacks(min, max, limits), fineMa(limits)]];
    }
    case 'MA_CROSS': {
      const [min, max] = trendWindow(slot, 10);
      return [
        ['fastPeriod', maLookbacks(5, 50, limits), fineMa(limits)],
        ['slowPeriod', maLookbacks(min, max, limits), fineMa(limits)],
      ];
    }
    case 'BB': {
      // The band's middle line is an SMA, so its length is searched like the other averages.
      const specs: Spec[] = [
        ['period', maLookbacks(10, 50, limits), fineMa(limits)],
        ['mult', GRIDS.bbMult],
      ];
      if (c.variant === 'pctb') specs.push(['level', c.level < 0.5 ? GRIDS.percentBLow : GRIDS.percentBHigh]);
      if (c.variant === 'bandwidth') specs.push(['level', GRIDS.bandwidth]);
      return specs;
    }
    case 'ATR':
      return [
        ['period', lookbacks(7, 30, limits)],
        ['level', GRIDS.atrPercent],
      ];
    case 'STOCH': {
      const specs: Spec[] = [['kPeriod', lookbacks(5, 21, limits)]];
      if (c.variant === 'level') specs.push(['level', c.level < 50 ? GRIDS.stochLow : GRIDS.stochHigh]);
      return specs;
    }
    case 'ADX':
      // As a filter only the level is tuned; the period is the textbook 14.
      return c.variant === 'strength' ? [['level', GRIDS.adxLevel]] : [['period', lookbacks(7, 30, limits)]];
    case 'VOLUME':
      return [['level', GRIDS.volumeRatio]];
    case 'SUPERTREND':
      return [
        ['period', lookbacks(7, 21, limits)],
        ['mult', GRIDS.supertrendMult],
      ];
    case 'CCI':
      return [
        ['period', lookbacks(10, 50, limits)],
        ['level', c.level < 0 ? GRIDS.cciLow : GRIDS.cciHigh],
      ];
    case 'DONCHIAN':
      return [['period', lookbacks(10, 112, limits)]];
    case 'MA_SLOPE':
      return [['period', maLookbacks(MIN_SLOPE_LOOKBACK, 200, limits), fineMa(limits)]];
    case 'KELTNER':
      return [
        ['period', lookbacks(10, 56, limits)],
        ['mult', GRIDS.kcMult],
      ];
    case 'SQUEEZE':
      return [
        ['period', lookbacks(10, 40, limits)],
        ['mult', GRIDS.squeezeKc],
      ];
    case 'RANGE_EXP':
      return [
        ['period', lookbacks(7, 30, limits)],
        ['mult', GRIDS.rangeExp],
      ];
    case 'PULLBACK':
      // A short-term average that acts as dynamic support inside the trend.
      return [['period', maLookbacks(5, SHORT_LOOKBACK, limits), fineMa(limits)]];
  }
}

/** True for the signed event series (+1 / −1 / 0) that are compared against ±0.5. */
export const isSignedEvent = (c: Condition): c is Extract<Condition, { ind: 'SQUEEZE' | 'RANGE_EXP' | 'PULLBACK' }> =>
  c.ind === 'SQUEEZE' || c.ind === 'RANGE_EXP' || c.ind === 'PULLBACK';

/**
 * True when a condition is a discrete EVENT (true on the candle something happens, not on every
 * candle a state holds): a crossover, or one of the signed one-candle events (a squeeze release,
 * a range expansion, a pullback that holds its average). Every entry trigger is one.
 */
export const isEventCondition = (c: Condition): boolean => c.op === 'cross_above' || c.op === 'cross_below' || isSignedEvent(c);

type Fields = Record<string, number | string>;

/** Snap every parameter onto its grid and make the operator consistent with the condition's kind. */
function normalizeCondition(input: Condition, slot: Slot, limits: GenomeLimits): Condition {
  const c = { ...input } as Condition;
  const fields = c as unknown as Fields;

  // Operators.
  if (isSignedEvent(c)) {
    // A one-candle event: "is +1" (long) or "is −1" (short).
    const up = c.op === 'gt' || c.op === 'cross_above';
    c.op = up ? 'gt' : 'lt';
    c.level = up ? 0.5 : -0.5;
  } else if (isFilter(c)) {
    if (c.op === 'cross_above') c.op = 'gt';
    if (c.op === 'cross_below') c.op = 'lt';
  } else {
    const mid = oscillatorMid(c);
    if (mid !== null) {
      // Low zone: "< level" (or a cross of that level). High zone: "> level".
      const low = (fields.level as number) < mid;
      if (low && c.op === 'gt') c.op = 'lt';
      if (!low && c.op === 'lt') c.op = 'gt';
    } else if (c.ind === 'BB' || c.ind === 'DONCHIAN' || c.ind === 'KELTNER') {
      if (c.variant === 'lower' && c.op === 'gt') c.op = 'lt';
      if (c.variant === 'upper' && c.op === 'lt') c.op = 'gt';
    }
  }
  if (slot === 'regime' && !isSignedEvent(c)) c.op = c.op === 'lt' || c.op === 'cross_below' ? 'lt' : 'gt';

  // Fixed, non-tunable fields.
  if (c.ind === 'STOCH') {
    c.smooth = STOCH_SMOOTH;
    c.dPeriod = STOCH_D;
    if (c.variant === 'kd') c.level = 50;
  }
  if (c.ind === 'BB' && (c.variant === 'upper' || c.variant === 'lower')) c.level = 0;
  if (c.ind === 'ADX' && c.variant === 'di') c.level = 25;
  if (c.ind === 'MACD') c.signal = FIXED_MACD_SIGNAL;
  if (c.ind === 'ADX' && c.variant === 'strength') c.period = FIXED_FILTER_PERIOD.ADX;
  if (c.ind === 'VOLUME') c.period = FIXED_FILTER_PERIOD.VOLUME;

  for (const [key, grid] of conditionSpecs(c, slot, limits)) {
    if (grid.length > 0) fields[key] = snap(fields[key] as number, grid);
  }

  // Fast must stay below slow.
  if (c.ind === 'MACD' && c.fast >= c.slow) {
    const below = lookbacks(5, 26, limits).filter((v) => v < c.slow);
    c.fast = below.length > 0 ? below[below.length - 1] : 5;
  }
  if (c.ind === 'MA_CROSS' && c.fastPeriod >= c.slowPeriod) {
    const below = maLookbacks(5, 50, limits).filter((v) => v < c.slowPeriod);
    c.fastPeriod = below.length > 0 ? below[below.length - 1] : 5;
  }
  return c;
}

function isValidTrigger(c: Condition, archetype: Archetype, limits: GenomeLimits): boolean {
  if (c.ind === 'VOLUME' && !limits.hasVolume) return false;
  const role = conditionRole(c);
  if (archetype === 'TREND') return role === 'TREND_UP';
  return role === 'OVERSOLD' || (role === 'TREND_DOWN' && conditionLookback(c) <= SHORT_LOOKBACK);
}

function isValidSecond(c: Condition, archetype: Archetype, limits: GenomeLimits): boolean {
  if (c.ind === 'VOLUME' && !limits.hasVolume) return false;
  if (isFilter(c)) return true;
  if (archetype === 'TREND') return false;
  // Mean reversion may be gated by a slow up-trend regime.
  return (
    (c.ind === 'PRICE_MA' || c.ind === 'MA_CROSS' || c.ind === 'MA_SLOPE') &&
    c.op === 'gt' &&
    conditionLookback(c) >= SLOW_LOOKBACK &&
    limits.maxLookback >= SLOW_LOOKBACK
  );
}

/**
 * True when the long entry obeys the genome's hypothesis (see `conformsTo`), or – for a hand-built
 * genome without one – its archetype.
 */
export function isCoherent(g: StrategyGenome, limits: GenomeLimits = DEFAULT_LIMITS): boolean {
  if (g.hypothesis !== undefined) return conformsTo(g, limits);
  const { conditions } = g.longEntry;
  if (conditions.length < 1 || conditions.length > MAX_CONDITIONS) return false;
  if (!isValidTrigger(conditions[0], g.archetype, limits)) return false;
  return conditions.slice(1).every((c) => isValidSecond(c, g.archetype, limits));
}

/* -------------------------------------------------------------------------- */
/*  Market hypotheses                                                         */
/* -------------------------------------------------------------------------- */

export interface HypothesisInfo {
  id: Hypothesis;
  label: string;
  /** One-word name for compact UI. */
  short: string;
  archetype: Archetype;
  /** Why the effect should exist at all. */
  rationale: string;
  /** The entry-trigger events the search may use. */
  trigger: string;
  /** The regime and confirmation filters (and their fixed direction). */
  filter: string;
  /** True when every strategy must carry a regime filter. */
  filterRequired: boolean;
  /** What the slots replace – collinear indicators that measure the same thing. */
  replaces: string;
}

/** Entry slot a primitive fills. */
export type EntrySlot = 'trigger' | 'regime' | 'confirm';

/** One building block of an entry: a template the search tunes, and the test that recognises it. */
interface Primitive {
  id: string;
  slot: EntrySlot;
  /** Template condition (its numbers are redrawn from the grids), or null when the data cannot support it. */
  template: (limits: GenomeLimits) => Condition | null;
  matches: (c: Condition, limits: GenomeLimits) => boolean;
}

const hasGrid = (min: number, max: number, limits: GenomeLimits): boolean => lookbacks(min, max, limits).length > 0;

const PRIMITIVES = {
  // ---- Entry triggers: discrete events ----------------------------------------------------------
  MA_CROSS: {
    id: 'MA_CROSS',
    slot: 'trigger',
    // EMA or SMA crossover; both averages are the same type so the rule stays one idea.
    template: () => ({ ind: 'MA_CROSS', fastType: 'EMA', fastPeriod: 20, slowType: 'EMA', slowPeriod: 56, op: 'cross_above' }),
    matches: (c) => c.ind === 'MA_CROSS' && c.fastType === c.slowType && c.op === 'cross_above',
  },
  PRICE_MA_CROSS: {
    id: 'PRICE_MA_CROSS',
    slot: 'trigger',
    // The close crossing above an EMA or SMA.
    template: () => ({ ind: 'PRICE_MA', maType: 'EMA', period: 50, op: 'cross_above' }),
    matches: (c) => c.ind === 'PRICE_MA' && c.op === 'cross_above',
  },
  DONCHIAN_BREAKOUT: {
    id: 'DONCHIAN_BREAKOUT',
    slot: 'trigger',
    template: () => ({ ind: 'DONCHIAN', period: 20, variant: 'upper', op: 'cross_above' }),
    matches: (c) => c.ind === 'DONCHIAN' && c.variant === 'upper' && c.op === 'cross_above',
  },
  MACD_CROSS: {
    id: 'MACD_CROSS',
    slot: 'trigger',
    template: () => ({ ind: 'MACD', fast: 14, slow: 28, signal: 10, variant: 'signal', op: 'cross_above' }),
    matches: (c) => c.ind === 'MACD' && c.variant === 'signal' && c.op === 'cross_above',
  },
  BB_BREAKOUT: {
    id: 'BB_BREAKOUT',
    slot: 'trigger',
    template: () => ({ ind: 'BB', period: 20, mult: 2, variant: 'upper', op: 'cross_above', level: 0 }),
    matches: (c) => c.ind === 'BB' && c.variant === 'upper' && c.op === 'cross_above',
  },
  RSI_REJECTION: {
    id: 'RSI_REJECTION',
    slot: 'trigger',
    template: () => ({ ind: 'RSI', period: 14, op: 'cross_above', level: 30 }),
    matches: (c) => c.ind === 'RSI' && c.op === 'cross_above' && c.level < 50,
  },
  BB_REJECTION: {
    id: 'BB_REJECTION',
    slot: 'trigger',
    template: () => ({ ind: 'BB', period: 20, mult: 2, variant: 'lower', op: 'cross_above', level: 0 }),
    matches: (c) => c.ind === 'BB' && c.variant === 'lower' && c.op === 'cross_above',
  },
  KC_BREAKOUT: {
    id: 'KC_BREAKOUT',
    slot: 'trigger',
    // Close breaks above the Keltner channel: a move larger than the recent ATR envelope.
    template: () => ({ ind: 'KELTNER', period: 20, mult: 2, variant: 'upper', op: 'cross_above' }),
    matches: (c) => c.ind === 'KELTNER' && c.variant === 'upper' && c.op === 'cross_above',
  },
  KC_REJECTION: {
    id: 'KC_REJECTION',
    slot: 'trigger',
    // Close back above the lower Keltner channel after a stretch below it.
    template: () => ({ ind: 'KELTNER', period: 20, mult: 2, variant: 'lower', op: 'cross_above' }),
    matches: (c) => c.ind === 'KELTNER' && c.variant === 'lower' && c.op === 'cross_above',
  },
  SQUEEZE_RELEASE: {
    id: 'SQUEEZE_RELEASE',
    slot: 'trigger',
    // Bollinger bands leave the Keltner channel after a squeeze, closing above the basis.
    template: () => ({ ind: 'SQUEEZE', period: 20, mult: 1.5, op: 'gt', level: 0.5 }),
    matches: (c) => c.ind === 'SQUEEZE' && c.op === 'gt',
  },
  RANGE_EXPANSION: {
    id: 'RANGE_EXPANSION',
    slot: 'trigger',
    // A wide-range up candle: true range of 2+ ATRs closing higher.
    template: () => ({ ind: 'RANGE_EXP', period: 14, mult: 2, op: 'gt', level: 0.5 }),
    matches: (c) => c.ind === 'RANGE_EXP' && c.op === 'gt',
  },
  MA_PULLBACK: {
    id: 'MA_PULLBACK',
    slot: 'trigger',
    // Price dips to a short EMA/SMA and closes back above it: dynamic support held.
    template: () => ({ ind: 'PULLBACK', maType: 'EMA', period: 20, op: 'gt', level: 0.5 }),
    matches: (c) => c.ind === 'PULLBACK' && c.op === 'gt' && c.period <= SHORT_LOOKBACK,
  },
  // ---- Regime filters: slow states ---------------------------------------------------------------
  ABOVE_SLOW_MA: {
    id: 'ABOVE_SLOW_MA',
    slot: 'regime',
    template: (limits) => (hasGrid(SLOW_LOOKBACK, 200, limits) ? { ind: 'PRICE_MA', maType: 'EMA', period: 200, op: 'gt' } : null),
    matches: (c) => c.ind === 'PRICE_MA' && c.op === 'gt' && c.period >= SLOW_LOOKBACK,
  },
  SLOW_MA_RISING: {
    id: 'SLOW_MA_RISING',
    slot: 'regime',
    template: (limits) => (hasGrid(MIN_SLOPE_LOOKBACK, 200, limits) ? { ind: 'MA_SLOPE', maType: 'EMA', period: 112, op: 'gt' } : null),
    matches: (c) => c.ind === 'MA_SLOPE' && c.op === 'gt' && c.period >= MIN_SLOPE_LOOKBACK,
  },
  // ---- Short-side regime filters (Asymmetric L/S): the bear-market mirror of the two above ------
  BELOW_SLOW_MA: {
    id: 'BELOW_SLOW_MA',
    slot: 'regime',
    template: (limits) => (hasGrid(SLOW_LOOKBACK, 200, limits) ? { ind: 'PRICE_MA', maType: 'EMA', period: 200, op: 'lt' } : null),
    matches: (c) => c.ind === 'PRICE_MA' && c.op === 'lt' && c.period >= SLOW_LOOKBACK,
  },
  SLOW_MA_FALLING: {
    id: 'SLOW_MA_FALLING',
    slot: 'regime',
    template: (limits) => (hasGrid(MIN_SLOPE_LOOKBACK, 200, limits) ? { ind: 'MA_SLOPE', maType: 'EMA', period: 112, op: 'lt' } : null),
    matches: (c) => c.ind === 'MA_SLOPE' && c.op === 'lt' && c.period >= MIN_SLOPE_LOOKBACK,
  },
  // ---- Confirmation filters: fast states ---------------------------------------------------------
  ADX_TRENDING: {
    id: 'ADX_TRENDING',
    slot: 'confirm',
    template: () => ({ ind: 'ADX', period: 14, variant: 'strength', op: 'gt', level: 20 }),
    matches: (c) => c.ind === 'ADX' && c.variant === 'strength' && c.op === 'gt',
  },
  ADX_RANGING: {
    id: 'ADX_RANGING',
    slot: 'confirm',
    template: () => ({ ind: 'ADX', period: 14, variant: 'strength', op: 'lt', level: 20 }),
    matches: (c) => c.ind === 'ADX' && c.variant === 'strength' && c.op === 'lt',
  },
  VOLUME_SURGE: {
    id: 'VOLUME_SURGE',
    slot: 'confirm',
    template: (limits) => (limits.hasVolume ? { ind: 'VOLUME', period: 20, op: 'gt', level: 1.5 } : null),
    matches: (c, limits) => c.ind === 'VOLUME' && c.op === 'gt' && limits.hasVolume,
  },
} satisfies Record<string, Primitive>;

type PrimitiveId = keyof typeof PRIMITIVES;

interface HypothesisSlots {
  triggers: readonly PrimitiveId[];
  regimes: readonly PrimitiveId[];
  confirms: readonly PrimitiveId[];
}

/** The primitives each hypothesis may put in each entry slot. */
const SLOTS: Readonly<Record<Hypothesis, HypothesisSlots>> = {
  TREND_FOLLOWING: { triggers: ['MA_CROSS', 'PRICE_MA_CROSS', 'DONCHIAN_BREAKOUT', 'MACD_CROSS'], regimes: ['ABOVE_SLOW_MA', 'SLOW_MA_RISING'], confirms: ['ADX_TRENDING'] },
  VOL_BREAKOUT: {
    triggers: ['DONCHIAN_BREAKOUT', 'BB_BREAKOUT', 'KC_BREAKOUT', 'SQUEEZE_RELEASE', 'RANGE_EXPANSION'],
    regimes: ['ABOVE_SLOW_MA', 'SLOW_MA_RISING'],
    confirms: ['VOLUME_SURGE'],
  },
  DIP_IN_UPTREND: { triggers: ['RSI_REJECTION', 'BB_REJECTION', 'KC_REJECTION', 'MA_PULLBACK'], regimes: ['ABOVE_SLOW_MA', 'SLOW_MA_RISING'], confirms: [] },
  RANGE_REVERSION: { triggers: ['RSI_REJECTION', 'BB_REJECTION', 'KC_REJECTION'], regimes: [], confirms: ['ADX_RANGING'] },
};

/** The bear-regime filters an Asymmetric L/S short side may use. */
const SHORT_REGIMES: readonly PrimitiveId[] = ['BELOW_SLOW_MA', 'SLOW_MA_FALLING'];

/**
 * The market hypotheses a run can test. Each is a distinct, economically motivated idea; its
 * slots list the event triggers that express it and the state filters that say when it applies:
 *
 *   TREND_FOLLOWING  EMA/SMA cross · close crosses above an EMA/SMA · Donchian breakout · MACD cross
 *                    | one of: close > slow EMA/SMA · slow EMA/SMA rising · ADX > level
 *   VOL_BREAKOUT     Donchian breakout · upper Bollinger / Keltner break · Bollinger-in-Keltner squeeze
 *                    release · ATR range expansion
 *                    | one of: close > slow EMA/SMA · slow EMA/SMA rising · volume surge
 *   DIP_IN_UPTREND   RSI back above oversold · back inside the lower Bollinger / Keltner band · pullback
 *                    that holds a short EMA/SMA | REQUIRED: close > slow EMA/SMA or slow EMA/SMA rising
 *   RANGE_REVERSION  RSI back above oversold · back inside the lower Bollinger / Keltner band | optional: ADX < level
 *
 *   The filter is always from another indicator family than the trigger, so a moving-average or MACD
 *   trigger can only be filtered by ADX.
 */
export const HYPOTHESES: Readonly<Record<Hypothesis, HypothesisInfo>> = {
  TREND_FOLLOWING: {
    id: 'TREND_FOLLOWING',
    label: 'Trend following',
    short: 'Trend',
    archetype: 'TREND',
    rationale:
      'Time-series momentum: markets that have been rising tend to keep rising for a while, because information spreads slowly and money chases performance.',
    trigger:
      'An EMA or SMA crossover, the close crossing above an EMA or SMA, a Donchian-channel breakout or a MACD signal cross (one event per setup).',
    filter: 'Optional, one only: ADX above a level, or – with a breakout trigger – close above a slow EMA/SMA or a rising slow EMA/SMA.',
    filterRequired: false,
    replaces: 'Supertrend, +DI/−DI and price-vs-MA states, which all measure the same trend.',
  },
  VOL_BREAKOUT: {
    id: 'VOL_BREAKOUT',
    label: 'Volatility breakout',
    short: 'Breakout',
    archetype: 'TREND',
    rationale:
      'Volatility clusters: after a quiet squeeze, a close beyond the recent range or volatility envelope starts a move the old range no longer contains; heavy volume shows real participation behind it.',
    trigger:
      'Close breaks above the prior Donchian high or the upper Bollinger / Keltner band, a Bollinger-inside-Keltner squeeze releases upwards, or a wide-range candle (true range of several ATRs) closes higher.',
    filter: 'Optional, one only: close above a slow EMA/SMA, a rising slow EMA/SMA, or volume above its average.',
    filterRequired: false,
    replaces: 'Band-width and ATR-percent filters, which describe the same volatility state as the squeeze.',
  },
  DIP_IN_UPTREND: {
    id: 'DIP_IN_UPTREND',
    label: 'Trend pullback',
    short: 'Pullback',
    archetype: 'MEAN_REVERSION',
    rationale:
      'Short-term overreaction: sharp pullbacks inside a long-term uptrend tend to be partly reversed, as buyers are paid to absorb forced selling.',
    trigger:
      'Pullback rejection: RSI crosses back above an oversold level, the close crosses back above the lower Bollinger or Keltner band, or price dips to a short EMA/SMA and closes back above it.',
    filter: 'Required, and the only one: close above a slow EMA/SMA or a rising slow EMA/SMA.',
    filterRequired: true,
    replaces: 'Stochastic, CCI and %B, which all measure "short-horizon oversold".',
  },
  RANGE_REVERSION: {
    id: 'RANGE_REVERSION',
    label: 'Range reversion',
    short: 'Range',
    archetype: 'MEAN_REVERSION',
    rationale: 'In trendless markets prices oscillate around a mean, so oversold readings tend to revert.',
    trigger: 'RSI crosses back above an oversold level, or the close crosses back above the lower Bollinger or Keltner band.',
    filter: 'Optional, one only: ADX below a level – only trade when no trend is present.',
    filterRequired: false,
    replaces: 'Stochastic, CCI and %B, which all measure "short-horizon oversold".',
  },
};

/** Every hypothesis may close a trade on the opposite signal (the mirrored trigger); hand-built MEAN_REVERSION genomes may not. */
export function allowsReversalExit(h: Hypothesis | undefined, archetype: Archetype): boolean {
  return h === undefined ? archetype === 'TREND' : true;
}

/** Why `h` cannot be tested on data with these limits, or null when it can. */
export function hypothesisUnsupported(h: Hypothesis, limits: GenomeLimits): string | null {
  if (HYPOTHESES[h].filterRequired && SLOTS[h].regimes.every((id) => PRIMITIVES[id].template(limits) === null)) {
    return `${HYPOTHESES[h].label} needs a slow trend filter of ${MIN_SLOPE_LOOKBACK}+ candles, which needs at least about ${MIN_SLOPE_LOOKBACK * 5} candles of history.`;
  }
  return null;
}

function slotPrimitive(c: Condition, ids: readonly PrimitiveId[], limits: GenomeLimits): PrimitiveId | null {
  return ids.find((id) => PRIMITIVES[id].matches(c, limits)) ?? null;
}

/** True when `c` is one of the entry-trigger events of `h`. */
export function triggerConforms(c: Condition, h: Hypothesis, limits: GenomeLimits = DEFAULT_LIMITS): boolean {
  return slotPrimitive(c, SLOTS[h].triggers, limits) !== null;
}

/** The filter slot `c` fills in `h` (regime or confirmation), or null when it is not one of its filters. */
export function filterSlot(c: Condition, h: Hypothesis, limits: GenomeLimits): 'regime' | 'confirm' | null {
  if (slotPrimitive(c, SLOTS[h].regimes, limits) !== null) return 'regime';
  if (slotPrimitive(c, SLOTS[h].confirms, limits) !== null) return 'confirm';
  return null;
}

/** True when `c` is a regime or confirmation filter of `h`, pointing in the hypothesis's direction. */
export function filterConforms(c: Condition, h: Hypothesis, limits: GenomeLimits): boolean {
  return filterSlot(c, h, limits) !== null;
}

/**
 * True when a genome is built exactly from its hypothesis: one entry-trigger event, and at most one
 * filter of the hypothesis from a different indicator family than the trigger.
 */
export function conformsTo(g: StrategyGenome, limits: GenomeLimits = DEFAULT_LIMITS): boolean {
  const h = g.hypothesis;
  if (h === undefined) return false;
  const spec = HYPOTHESES[h];
  const { conditions } = g.longEntry;
  if (g.archetype !== spec.archetype || conditions.length < 1 || conditions.length > MAX_CONDITIONS) return false;
  const [trigger, filter] = conditions;
  if (!triggerConforms(trigger, h, limits)) return false;
  if (filter !== undefined) {
    const slot = filterSlot(filter, h, limits);
    if (slot === null || !orthogonal(trigger, filter)) return false;
    if (spec.filterRequired && slot !== 'regime') return false;
  } else if (spec.filterRequired) {
    return false;
  }
  if (g.exit.mode === 'dynamic' && g.exit.reversalExit && !allowsReversalExit(h, g.archetype)) return false;
  if (g.shortRegime && !isShortRegime(g.shortRegime, limits)) return false;
  return true;
}

/**
 * The hypothesis a hand-built genome (one without `hypothesis`) belongs to: the first one of its
 * archetype whose triggers it already uses, else the archetype's default.
 */
export function inferHypothesis(g: StrategyGenome): Hypothesis {
  const trigger = g.longEntry.conditions[0];
  const filters = g.longEntry.conditions.slice(1);
  const candidates: Hypothesis[] =
    g.archetype === 'TREND' ? ['TREND_FOLLOWING', 'VOL_BREAKOUT'] : ['DIP_IN_UPTREND', 'RANGE_REVERSION'];
  if (trigger) {
    for (const h of candidates) {
      if (!triggerConforms(trigger, h)) continue;
      // An oversold rejection inside a slow uptrend filter is the dip-buy idea.
      if (h === 'DIP_IN_UPTREND' && !filters.some((c) => filterSlot(c, h, DEFAULT_LIMITS) === 'regime')) continue;
      return h;
    }
  }
  if (g.archetype === 'TREND') return 'TREND_FOLLOWING';
  // A mean-reversion entry gated by a slow up-trend is the dip-buy idea, whatever oscillator it used.
  const slowUptrend = filters.some(
    (c) => (c.ind === 'PRICE_MA' || c.ind === 'MA_CROSS' || c.ind === 'MA_SLOPE') && c.op === 'gt' && conditionLookback(c) >= SLOW_LOOKBACK,
  );
  return slowUptrend ? 'DIP_IN_UPTREND' : 'RANGE_REVERSION';
}

/** A whole number drawn log-uniformly from [lo, hi] (as many short lengths as long ones, like the geometric grid). */
function logUniformInt(rng: Rng, lo: number, hi: number): number {
  if (hi <= lo) return lo;
  const v = Math.round(Math.exp(Math.log(lo) + rng() * (Math.log(hi) - Math.log(lo))));
  return Math.max(lo, Math.min(hi, v));
}

/** Draw every tunable parameter of `c` from its grid (fine integer axes log-uniformly). */
function randomizeParams(rng: Rng, c: Condition, slot: Slot, limits: GenomeLimits): Condition {
  const fields = c as unknown as Fields;
  for (const [key, grid, fine] of conditionSpecs(c, slot, limits)) {
    if (grid.length === 0) continue;
    fields[key] = fine ? logUniformInt(rng, grid[0], grid[grid.length - 1]) : pick(rng, grid);
  }
  return normalizeCondition(c, slot, limits);
}

const MA_TYPES: readonly MaType[] = ['EMA', 'SMA'];

/** True for conditions built on an EMA / SMA whose type the search may switch. */
function hasMaType(c: Condition): c is Extract<Condition, { ind: 'PRICE_MA' | 'MA_CROSS' | 'MA_SLOPE' }> {
  return c.ind === 'PRICE_MA' || c.ind === 'MA_CROSS' || c.ind === 'MA_SLOPE';
}

/** Set the moving-average type of `c` (both averages of a crossover together). */
function setMaType(c: Condition, type: MaType): void {
  if (c.ind === 'MA_CROSS') {
    c.fastType = type;
    c.slowType = type;
  } else if (c.ind === 'PRICE_MA' || c.ind === 'MA_SLOPE') {
    c.maType = type;
  }
}

/** A random instance of primitive `id` with its numbers drawn from the grids, or null when the data cannot support it. */
function drawPrimitive(rng: Rng, id: PrimitiveId, archetype: Archetype, limits: GenomeLimits): Condition | null {
  const primitive: Primitive = PRIMITIVES[id];
  const template = primitive.template(limits);
  if (template === null) return null;
  const slot: Slot = primitive.slot === 'trigger' ? (archetype === 'TREND' ? 'trend-trigger' : 'reversion-trigger') : primitive.slot === 'regime' ? 'regime' : 'filter';
  for (let attempt = 0; attempt < 8; attempt++) {
    const c = randomizeParams(rng, { ...template } as Condition, slot, limits);
    // EMA or SMA, 50 / 50.
    if (hasMaType(c)) setMaType(c, pick(rng, MA_TYPES));
    if (primitive.matches(c, limits)) return c;
  }
  return normalizeCondition(template, slot, limits);
}

/** A random entry trigger of `h` (optionally a different primitive from `avoid`). */
export function hypothesisTrigger(rng: Rng, h: Hypothesis, limits: GenomeLimits, avoid: Condition | null = null): Condition {
  const archetype = HYPOTHESES[h].archetype;
  let ids = SLOTS[h].triggers;
  if (avoid !== null && ids.length > 1) {
    const current = slotPrimitive(avoid, ids, limits);
    ids = ids.filter((id) => id !== current);
  }
  const shuffled = [...ids].sort(() => rng() - 0.5);
  for (const id of shuffled) {
    const c = drawPrimitive(rng, id, archetype, limits);
    if (c) return c;
  }
  throw new Error(`No entry trigger of ${h} fits this data.`);
}

/**
 * Indicator family of a condition. Two conditions of the same family measure the same thing – two
 * moving-average rules, two momentum oscillators, two bands – so an entry may not pair them.
 */
export type IndicatorClass = 'moving-average' | 'oscillator' | 'band' | 'volatility' | 'trend-strength' | 'volume' | 'pullback';

export function indicatorClass(c: Condition): IndicatorClass {
  switch (c.ind) {
    case 'PRICE_MA':
    case 'MA_CROSS':
    case 'MA_SLOPE':
    case 'MACD':
    case 'SUPERTREND':
      return 'moving-average';
    case 'RSI':
    case 'STOCH':
    case 'CCI':
      return 'oscillator';
    case 'BB':
      return c.variant === 'bandwidth' ? 'volatility' : c.variant === 'pctb' ? 'oscillator' : 'band';
    case 'DONCHIAN':
      return 'band';
    case 'ATR':
      return 'volatility';
    case 'ADX':
      return c.variant === 'strength' ? 'trend-strength' : 'moving-average';
    case 'VOLUME':
      return 'volume';
    case 'KELTNER':
      return 'band';
    case 'SQUEEZE':
    case 'RANGE_EXP':
      return 'volatility';
    case 'PULLBACK':
      // A price-action event at a SHORT average (≤ 30 candles): orthogonal to a slow (100+) regime average.
      return 'pullback';
  }
}

/** True when two conditions come from different indicator families. */
export function orthogonal(a: Condition, b: Condition): boolean {
  return indicatorClass(a) !== indicatorClass(b);
}

/** A random filter of `h` for `slot` (orthogonal to `trigger` when given), or null when there is none. */
export function hypothesisSlotFilter(
  rng: Rng,
  h: Hypothesis,
  slot: 'regime' | 'confirm',
  limits: GenomeLimits,
  trigger: Condition | null = null,
): Condition | null {
  const ids = slot === 'regime' ? SLOTS[h].regimes : SLOTS[h].confirms;
  const shuffled = [...ids].sort(() => rng() - 0.5);
  for (const id of shuffled) {
    const c = drawPrimitive(rng, id, HYPOTHESES[h].archetype, limits);
    if (c && (trigger === null || orthogonal(trigger, c))) return c;
  }
  return null;
}

/**
 * A random filter of `h` orthogonal to `trigger`: its regime filter when one is required,
 * otherwise a regime or confirmation filter. Null when no filter of `h` fits.
 */
export function hypothesisFilter(rng: Rng, h: Hypothesis, limits: GenomeLimits, trigger: Condition | null = null): Condition | null {
  if (HYPOTHESES[h].filterRequired) return hypothesisSlotFilter(rng, h, 'regime', limits, trigger);
  const first: 'regime' | 'confirm' = SLOTS[h].regimes.length > 0 && rng() < 0.5 ? 'regime' : 'confirm';
  return (
    hypothesisSlotFilter(rng, h, first, limits, trigger) ??
    hypothesisSlotFilter(rng, h, first === 'regime' ? 'confirm' : 'regime', limits, trigger)
  );
}

/* -------------------------------------------------------------------------- */
/*  Asymmetric L/S: the short side's own bear-regime filter                  */
/* -------------------------------------------------------------------------- */

/** True when `c` is a short-side regime filter: close below a slow EMA/SMA, or a falling slow EMA/SMA. */
export function isShortRegime(c: Condition, limits: GenomeLimits = DEFAULT_LIMITS): boolean {
  return slotPrimitive(c, SHORT_REGIMES, limits) !== null;
}

/** A random short-side regime filter, or null when the history is too short for a slow average. */
export function drawShortRegime(rng: Rng, limits: GenomeLimits): Condition | null {
  const shuffled = [...SHORT_REGIMES].sort(() => rng() - 0.5);
  for (const id of shuffled) {
    const c = drawPrimitive(rng, id, 'TREND', limits);
    if (c && isShortRegime(c, limits)) return c;
  }
  return null;
}

/**
 * Deterministic short regime for a genome that has none yet: the mirror of the long side's regime
 * filter when it has one (close above a slow EMA → close below it), else close below the slowest
 * EMA the data supports. Null when no slow average fits the history.
 */
function defaultShortRegime(longConditions: readonly Condition[], limits: GenomeLimits): Condition | null {
  for (const c of longConditions.slice(1)) {
    const mirrored = normalizeCondition(mirrorCondition(c), 'regime', limits);
    if (isShortRegime(mirrored, limits)) return mirrored;
  }
  for (const id of SHORT_REGIMES) {
    const template = PRIMITIVES[id].template(limits);
    if (template === null) continue;
    const c = normalizeCondition(template, 'regime', limits);
    if (isShortRegime(c, limits)) return c;
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/*  Exits                                                                     */
/* -------------------------------------------------------------------------- */

/** Share of random strategies whose exit carries a breakeven lock (stop to entry after +1R). */
const BREAKEVEN_RATE = 0.3;

function randomStaticExit(rng: Rng, limits: GenomeLimits): ExitGene {
  const grids = staticGrids(limits);
  return {
    mode: 'static',
    stopLossPct: pick(rng, grids.stopLossPct),
    takeProfitPct: pick(rng, grids.takeProfitPct),
    breakeven: rng() < BREAKEVEN_RATE,
  };
}

/** Share of random strategies with ATR-based exits (they scale with volatility on every timeframe). */
const ATR_EXIT_RATE = 0.7;

function randomDynamicExit(rng: Rng, allowReversal: boolean): DynamicExit {
  // Half of the ATR exits trail the stop, and most trailing exits have no fixed target, so winners
  // can ride a trend instead of being capped at a few ATRs.
  const trailing = rng() < 0.5;
  const reversalExit = allowReversal && rng() < 0.35;
  return {
    mode: 'dynamic',
    atrPeriod: FIXED_ATR_PERIOD,
    stopAtrMult: pick(rng, GRIDS.stopAtrMult),
    trailing,
    takeProfitAtrMult: (trailing && rng() < 0.6) || (reversalExit && rng() < 0.45) ? null : pick(rng, GRIDS.takeProfitAtrMult),
    reversalExit,
    longExit: null,
    shortExit: null,
    breakeven: rng() < BREAKEVEN_RATE,
  };
}

/** Reward-to-risk ratio implied by the exit, or null when there is no fixed target. */
export function rewardToRisk(g: StrategyGenome): number | null {
  if (g.exit.mode === 'static') return g.exit.takeProfitPct / g.exit.stopLossPct;
  return g.exit.takeProfitAtrMult === null ? null : g.exit.takeProfitAtrMult / g.exit.stopAtrMult;
}

/* -------------------------------------------------------------------------- */
/*  Whole-genome helpers                                                      */
/* -------------------------------------------------------------------------- */

function cloneGroup(group: RuleGroup): RuleGroup {
  return { logic: group.logic, conditions: group.conditions.map((c) => ({ ...c })) };
}

export function cloneGenome(g: StrategyGenome): StrategyGenome {
  const exit: ExitGene =
    g.exit.mode === 'static'
      ? { ...g.exit }
      : {
          ...g.exit,
          longExit: g.exit.longExit ? cloneGroup(g.exit.longExit) : null,
          shortExit: g.exit.shortExit ? cloneGroup(g.exit.shortExit) : null,
        };
  return {
    archetype: g.archetype,
    ...(g.hypothesis !== undefined ? { hypothesis: g.hypothesis } : {}),
    longEntry: cloneGroup(g.longEntry),
    shortEntry: g.shortEntry ? cloneGroup(g.shortEntry) : null,
    ...(g.shortRegime ? { shortRegime: { ...g.shortRegime } } : {}),
    exit,
    maxBarsInTrade: g.maxBarsInTrade,
  };
}

/** A tunable number inside a genome, with the grid it lives on. */
interface Handle {
  /** Human-readable name, e.g. "RSI level" or "Stop × ATR". */
  label: string;
  grid: readonly number[];
  /** Every-integer axis (EMA / SMA lengths in 'integer' mode). */
  fine: boolean;
  /** The part of the strategy the number belongs to (for the builder UI). */
  group: ParameterGroup;
  get: () => number;
  set: (value: number) => void;
}

/** The part of a strategy a tunable number belongs to. */
export type ParameterGroup = 'trigger' | 'filter' | 'short' | 'exit' | 'time';

/** Handles for every tunable number of `g`. They read and write `g` in place. */
function parameterHandles(g: StrategyGenome, limits: GenomeLimits): Handle[] {
  const handles: Handle[] = [];
  g.longEntry.conditions.forEach((c, index) => {
    const fields = c as unknown as Fields;
    for (const [key, grid, fine] of conditionSpecs(c, slotOf(g.archetype, index, c), limits)) {
      if (grid.length === 0) continue;
      handles.push({
        label: parameterLabel(c, key, index),
        grid,
        fine: fine === true,
        group: index === 0 ? 'trigger' : 'filter',
        get: () => fields[key] as number,
        set: (v) => (fields[key] = v),
      });
    }
  });
  // Asymmetric L/S: the short side's own regime filter is tuned independently.
  const shortRegime = g.shortRegime;
  if (shortRegime) {
    const fields = shortRegime as unknown as Fields;
    for (const [key, grid, fine] of conditionSpecs(shortRegime, 'regime', limits)) {
      if (grid.length === 0) continue;
      handles.push({
        label: `Short ${parameterLabel(shortRegime, key, 1).replace(/^Regime /, 'regime ')}`,
        grid,
        fine: fine === true,
        group: 'short',
        get: () => fields[key] as number,
        set: (v) => (fields[key] = v),
      });
    }
  }
  const exit = g.exit;
  if (exit.mode === 'static') {
    const grids = staticGrids(limits);
    handles.push({ label: 'Stop loss %', grid: grids.stopLossPct, fine: false, group: 'exit', get: () => exit.stopLossPct, set: (v) => (exit.stopLossPct = v) });
    handles.push({ label: 'Take profit %', grid: grids.takeProfitPct, fine: false, group: 'exit', get: () => exit.takeProfitPct, set: (v) => (exit.takeProfitPct = v) });
  } else {
    handles.push({ label: 'Stop × ATR', grid: GRIDS.stopAtrMult, fine: false, group: 'exit', get: () => exit.stopAtrMult, set: (v) => (exit.stopAtrMult = v) });
    if (exit.takeProfitAtrMult !== null) {
      handles.push({
        label: 'Target × ATR',
        grid: GRIDS.takeProfitAtrMult,
        fine: false,
        group: 'exit',
        get: () => exit.takeProfitAtrMult as number,
        set: (v) => (exit.takeProfitAtrMult = v),
      });
    }
  }
  if (g.maxBarsInTrade !== null) {
    handles.push({ label: 'Time stop (candles)', grid: TIME_STOP_GRID, fine: false, group: 'time', get: () => g.maxBarsInTrade as number, set: (v) => (g.maxBarsInTrade = v) });
  }
  return handles;
}

const KEY_NAMES: Record<string, string> = {
  period: 'period',
  level: 'level',
  mult: 'width (σ)',
  fast: 'fast period',
  slow: 'slow period',
  signal: 'signal period',
  fastPeriod: 'fast period',
  slowPeriod: 'slow period',
  kPeriod: '%K period',
};

/** "RSI level", "EMA period", "Filter ADX level", … */
function parameterLabel(c: Condition, key: string, index: number): string {
  const name =
    c.ind === 'PRICE_MA'
      ? c.maType
      : c.ind === 'MA_SLOPE'
        ? `${c.maType} slope`
        : c.ind === 'DONCHIAN'
          ? 'Channel'
          : c.ind === 'BB'
            ? 'Band'
            : c.ind === 'VOLUME'
              ? 'Volume'
              : c.ind === 'MA_CROSS'
                ? 'MA'
                : c.ind === 'KELTNER'
                  ? 'Keltner'
                  : c.ind === 'SQUEEZE'
                    ? 'Squeeze'
                    : c.ind === 'RANGE_EXP'
                      ? 'Range expansion'
                      : c.ind === 'PULLBACK'
                        ? `${c.maType} pullback`
                        : c.ind;
  const what =
    c.ind === 'VOLUME' && key === 'level'
      ? 'ratio'
      : (c.ind === 'KELTNER' || c.ind === 'SQUEEZE') && key === 'mult'
        ? 'width (× ATR)'
        : c.ind === 'RANGE_EXP' && key === 'mult'
          ? '× ATR'
          : (KEY_NAMES[key] ?? key);
  return `${index > 0 ? (isFilter(c) ? 'Confirm ' : 'Regime ') : ''}${name} ${what}`;
}

/** One tunable parameter of a genome: its name, its grid and its current value. */
export interface ParameterAxis {
  label: string;
  /**
   * The values to inspect around the current one. For a fine (every-integer) axis this is a
   * ladder of ×√2 steps through the current length – the same relative spacing as the coarse
   * grid – so stability maps and plateau checks look equally far away in both modes.
   */
  grid: readonly number[];
  value: number;
  /** True when the search tunes this parameter over every integer. */
  fine: boolean;
}

/** Relative step that counts as "one step" on a fine axis: the spacing of the geometric grid. */
export const FINE_STEP = Math.SQRT2;

/** The ×√2 ladder through `value`, within the bounds of an integer grid. */
export function fineLadder(value: number, grid: readonly number[], radius = 6): number[] {
  const lo = grid[0];
  const hi = grid[grid.length - 1];
  const ladder = new Set<number>([value]);
  for (let k = 1; k <= radius; k++) {
    const up = Math.round(value * FINE_STEP ** k);
    const down = Math.round(value / FINE_STEP ** k);
    if (up <= hi) ladder.add(up);
    if (down >= lo) ladder.add(down);
  }
  return [...ladder].sort((a, b) => a - b);
}

/** One ×√2 step up (`dir` = 1) or down (−1) from `value` on a fine axis, or null outside its bounds. */
function fineStep(value: number, grid: readonly number[], dir: 1 | -1): number | null {
  const lo = grid[0];
  const hi = grid[grid.length - 1];
  let next = Math.round(dir === 1 ? value * FINE_STEP : value / FINE_STEP);
  if (next === value) next = value + dir;
  return next < lo || next > hi ? null : next;
}

/** Every tunable parameter of `g`, in a stable order (entry conditions, then exit, then time stop). */
export function parameterAxes(g: StrategyGenome, limits: GenomeLimits): ParameterAxis[] {
  return parameterHandles(cloneGenome(g), limits).map((h) => {
    const value = snap(h.get(), h.grid);
    return { label: h.label, grid: h.fine ? fineLadder(value, h.grid) : h.grid, value, fine: h.fine };
  });
}

/**
 * `g` with some parameters (by `parameterAxes` index) set to other grid values, normalised.
 * Null when the result is not a coherent strategy or normalisation would move a requested value.
 */
export function withParameterValues(
  g: StrategyGenome,
  mode: TradeMode,
  limits: GenomeLimits,
  values: readonly (readonly [index: number, value: number])[],
): StrategyGenome | null {
  const copy = cloneGenome(g);
  const handles = parameterHandles(copy, limits);
  for (const [index, value] of values) {
    if (!handles[index]) return null;
    handles[index].set(value);
  }
  const result = normalizeGenome(copy, mode, limits);
  if (!isCoherent(result, limits)) return null;
  const after = parameterHandles(cloneGenome(result), limits);
  for (const [index, value] of values) if (!after[index] || after[index].get() !== value) return null;
  return result;
}

/**
 * Number of tunable numeric values in a strategy: every lookback, threshold and
 * multiplier of the long entry, the exit distances and the time stop. Mirrored
 * short rules and derived reversal exits reuse the same numbers and are not
 * counted twice.
 */
export function countParameters(g: StrategyGenome, limits: GenomeLimits = DEFAULT_LIMITS): number {
  return parameterHandles(g, limits).length;
}

/**
 * Deterministic clean-up: snap every number onto its grid, derive the short rules (mirrored, or
 * the mirrored trigger plus the short regime filter in Asymmetric mode) and the reversal exits,
 * and enforce the exit sanity rules and the parameter cap. Does NOT fix an entry that violates its
 * archetype – see `repairGenome`.
 */
export function normalizeGenome(input: StrategyGenome, mode: TradeMode, limits: GenomeLimits): StrategyGenome {
  const hypothesis = input.hypothesis;
  const archetype: Archetype =
    hypothesis !== undefined ? HYPOTHESES[hypothesis].archetype : input.archetype === 'MEAN_REVERSION' ? 'MEAN_REVERSION' : 'TREND';
  const conditions = input.longEntry.conditions
    .slice(0, MAX_CONDITIONS)
    .map((c, index) => normalizeCondition(c, slotOf(archetype, index, c), limits));
  const longEntry: RuleGroup = { logic: 'AND', conditions };

  let maxBarsInTrade = input.maxBarsInTrade === null ? null : snap(input.maxBarsInTrade, TIME_STOP_GRID);

  let exit: ExitGene;
  if (input.exit.mode === 'static') {
    const stopLossPct = snap(input.exit.stopLossPct, staticGrids(limits).stopLossPct);
    const takeProfitPct = snap(input.exit.takeProfitPct, staticGrids(limits).takeProfitPct);
    exit = {
      mode: 'static',
      stopLossPct,
      takeProfitPct,
      // A breakeven lock at +1R only matters when the target lies beyond 1R.
      breakeven: input.exit.breakeven === true && takeProfitPct > stopLossPct,
    };
  } else {
    const stopAtrMult = snap(input.exit.stopAtrMult, GRIDS.stopAtrMult);
    let takeProfitAtrMult =
      input.exit.takeProfitAtrMult === null ? null : snap(input.exit.takeProfitAtrMult, GRIDS.takeProfitAtrMult);
    let trailing = input.exit.trailing;
    const reversalExit = allowsReversalExit(hypothesis, archetype) && input.exit.reversalExit && conditions.length > 0;
    // A trail can only lock in profit if the target sits at least 1 ATR beyond the stop distance.
    if (trailing && takeProfitAtrMult !== null && takeProfitAtrMult < stopAtrMult + 1) trailing = false;
    // Without a target there must be another way out with a profit.
    if (takeProfitAtrMult === null && !trailing && !reversalExit && maxBarsInTrade === null) {
      takeProfitAtrMult = snap(stopAtrMult * 2, GRIDS.takeProfitAtrMult);
    }
    exit = {
      mode: 'dynamic',
      atrPeriod: FIXED_ATR_PERIOD,
      stopAtrMult,
      trailing,
      takeProfitAtrMult,
      reversalExit,
      longExit: null,
      shortExit: null,
      breakeven: input.exit.breakeven === true && (takeProfitAtrMult === null || takeProfitAtrMult > stopAtrMult),
    };
  }

  // Asymmetric L/S: the short side's own bear-regime filter (kept when valid, otherwise a default).
  let shortRegime: Condition | null = null;
  if (mode === 'asymmetric' && conditions.length > 0) {
    const given = input.shortRegime ? normalizeCondition(input.shortRegime, 'regime', limits) : null;
    shortRegime = given !== null && isShortRegime(given, limits) ? given : defaultShortRegime(conditions, limits);
  }

  const genome: StrategyGenome = {
    archetype,
    ...(hypothesis !== undefined ? { hypothesis } : {}),
    longEntry,
    shortEntry: null,
    ...(shortRegime ? { shortRegime } : {}),
    exit,
    maxBarsInTrade,
  };

  // Parameter cap: shed the least essential pieces first. The short regime filter of an Asymmetric
  // strategy is a separate side's gate and gets one slot of its own on top of the cap.
  const cap = MAX_PARAMETERS + (shortRegime ? 1 : 0);
  while (countParameters(genome, limits) > cap) {
    if (genome.maxBarsInTrade !== null && (genome.exit.mode === 'static' || genome.exit.takeProfitAtrMult !== null)) {
      genome.maxBarsInTrade = null;
      maxBarsInTrade = null;
    } else if (genome.longEntry.conditions.length > 1) {
      genome.longEntry.conditions.pop();
    } else {
      break;
    }
  }

  // Derived parts.
  const trigger = genome.longEntry.conditions[0];
  if (mode === 'long-short') genome.shortEntry = mirrorGroup(genome.longEntry);
  // Asymmetric: the mirrored trigger, only inside the short regime. Without a slow average to
  // define a bear regime (very short history) the short side stays off rather than trade unfiltered.
  if (mode === 'asymmetric' && trigger !== undefined && shortRegime) {
    genome.shortEntry = { logic: 'AND', conditions: [mirrorCondition(trigger), { ...shortRegime }] };
  }
  if (genome.exit.mode === 'dynamic' && genome.exit.reversalExit && trigger !== undefined) {
    genome.exit.longExit = { logic: 'AND', conditions: [mirrorCondition(trigger)] };
    // The short entry trigger is the mirrored long trigger, so its reversal is the long trigger itself.
    genome.exit.shortExit = genome.shortEntry !== null ? { logic: 'AND', conditions: [{ ...trigger }] } : null;
  }
  return genome;
}

/**
 * Enforce every invariant, including the hypothesis: a trigger that is not the hypothesis's
 * primitive is redrawn, a filter that is not its filter (or points the wrong way) is dropped, and a
 * required filter is added. A hand-built genome without a hypothesis is assigned one first (see
 * `inferHypothesis`), so everything that leaves this function conforms to exactly one hypothesis.
 */
export function repairGenome(g: StrategyGenome, mode: TradeMode, limits: GenomeLimits, rng: Rng): StrategyGenome {
  const hypothesis = g.hypothesis ?? inferHypothesis(g);
  const spec = HYPOTHESES[hypothesis];
  let genome = normalizeGenome({ ...g, hypothesis, archetype: spec.archetype }, mode, limits);
  const { conditions } = genome.longEntry;
  const slots = entrySlots(genome, limits);
  const trigger = slots.trigger ?? hypothesisTrigger(rng, hypothesis, limits);
  let filter = slots.filter !== null && orthogonal(trigger, slots.filter) ? slots.filter : null;
  if (spec.filterRequired && (filter === null || filterSlot(filter, hypothesis, limits) !== 'regime')) {
    filter = hypothesisFilter(rng, hypothesis, limits, trigger);
  }
  const next = [trigger, filter].filter((c): c is Condition => c !== null);
  if (next.length !== conditions.length || next.some((c, k) => c !== conditions[k])) {
    genome.longEntry = { logic: 'AND', conditions: next };
    genome = normalizeGenome(genome, mode, limits);
  }
  return genome;
}

/**
 * The entry slots of a genome built from a hypothesis: its trigger (when it is one of the
 * hypothesis's events) and its first filter of the hypothesis. Anything else is dropped.
 */
export function entrySlots(g: StrategyGenome, limits: GenomeLimits): { trigger: Condition | null; filter: Condition | null } {
  const h = g.hypothesis ?? inferHypothesis(g);
  const [first, ...rest] = g.longEntry.conditions;
  const filter = rest.find((c) => filterSlot(c, h, limits) !== null) ?? null;
  return { trigger: first !== undefined && triggerConforms(first, h, limits) ? first : null, filter };
}

/**
 * Probability that a random strategy carries its (optional) filter. Simple strategies trade more
 * often and leave less room to fit noise, so about 60% of candidates are a single indicator and
 * about 40% a trigger plus one orthogonal filter.
 */
export const FILTER_RATE = 0.4;

/** A random strategy built from hypothesis `h`: one entry trigger, and sometimes one orthogonal filter. */
export function randomGenome(rng: Rng, mode: TradeMode, limits: GenomeLimits, h: Hypothesis): StrategyGenome {
  const spec = HYPOTHESES[h];
  const trigger = hypothesisTrigger(rng, h, limits);
  const conditions = [trigger];
  if (spec.filterRequired || rng() < FILTER_RATE) {
    const filter = hypothesisFilter(rng, h, limits, trigger);
    if (filter) conditions.push(filter);
  }
  const shortRegime = mode === 'asymmetric' ? drawShortRegime(rng, limits) : null;
  const genome: StrategyGenome = {
    archetype: spec.archetype,
    hypothesis: h,
    longEntry: { logic: 'AND', conditions },
    shortEntry: null,
    ...(shortRegime ? { shortRegime } : {}),
    exit: rng() < ATR_EXIT_RATE ? randomDynamicExit(rng, allowsReversalExit(h, spec.archetype)) : randomStaticExit(rng, limits),
    maxBarsInTrade: rng() < 0.15 ? pick(rng, TIME_STOP_GRID) : null,
  };
  return repairGenome(genome, mode, limits, rng);
}

/* -------------------------------------------------------------------------- */
/*  Mutation and crossover                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Mutations stay inside the hypothesis: they tune numbers, swap or redraw the entry trigger, add /
 * drop / swap the regime or confirmation filter, or change the exit. They never flip a filter's
 * direction or change the archetype.
 */
type MutationKind = 'tweak' | 'trigger' | 'filter' | 'exit' | 'time' | 'short';

const MUTATION_WEIGHTS: readonly (readonly [MutationKind, number])[] = [
  ['tweak', 0.45],
  ['trigger', 0.12],
  ['filter', 0.18],
  ['exit', 0.15],
  ['time', 0.1],
];
/** Asymmetric L/S genomes also redraw their short regime filter now and then. */
const ASYMMETRIC_MUTATION_WEIGHTS: readonly (readonly [MutationKind, number])[] = [...MUTATION_WEIGHTS, ['short', 0.08]];
/**
 * A filter mutation removes an existing optional filter with probability `FILTER_DROP_RATE`, and adds
 * one to a single-indicator strategy with probability `FILTER_ADD_RATE` (otherwise it tunes a number).
 * The single-indicator share then settles at drop / (add + drop) = 60%, the same 60 / 40 mix as the
 * random population.
 */
const FILTER_DROP_RATE = 0.75;
const FILTER_ADD_RATE = 0.5;

/** Attempts at a random mutation before falling back to a guaranteed-distinct neighbour. */
const MUTATION_ATTEMPTS = 16;

/**
 * A new length for a fine (every-integer) axis: most of the time a small ±1–3 refinement,
 * otherwise a relative jump of 10–35% so the search still crosses the range quickly.
 */
function fineMove(rng: Rng, value: number, grid: readonly number[]): number {
  const lo = grid[0];
  const hi = grid[grid.length - 1];
  let next: number;
  if (rng() < 0.6) {
    const by = 1 + Math.floor(rng() * 3);
    next = value + (rng() < 0.5 ? -by : by);
  } else {
    next = Math.round(value * Math.exp((rng() < 0.5 ? -1 : 1) * (0.1 + 0.25 * rng())));
  }
  next = Math.max(lo, Math.min(hi, next));
  if (next === value) next = value < hi ? value + 1 : value - 1;
  return next;
}

/** Share of tweaks that switch an EMA-based rule to SMA (or back) instead of moving a number. */
const MA_TYPE_SWITCH_RATE = 0.15;

/** Move one parameter to a neighbouring grid value (or, on a fine axis, a nearby integer). */
function tweak(rng: Rng, g: StrategyGenome, limits: GenomeLimits): void {
  const averages = g.longEntry.conditions.filter(hasMaType);
  if (averages.length > 0 && rng() < MA_TYPE_SWITCH_RATE) {
    const c = pick(rng, averages);
    const current = c.ind === 'MA_CROSS' ? c.fastType : c.maType;
    setMaType(c, current === 'EMA' ? 'SMA' : 'EMA');
    return;
  }
  const handles = parameterHandles(g, limits).filter((h) => h.grid.length > 1);
  if (handles.length === 0) return;
  const handle = pick(rng, handles);
  if (handle.fine) {
    handle.set(fineMove(rng, snap(handle.get(), handle.grid), handle.grid));
    return;
  }
  const at = handle.grid.indexOf(snap(handle.get(), handle.grid));
  const stride = rng() < 0.85 ? 1 : 2;
  let next = at + (rng() < 0.5 ? -stride : stride);
  if (next < 0 || next >= handle.grid.length) next = at + (next < 0 ? stride : -stride);
  handle.set(handle.grid[Math.max(0, Math.min(handle.grid.length - 1, next))]);
}

function mutateExit(rng: Rng, g: StrategyGenome, allowReversal: boolean, limits: GenomeLimits): void {
  const exit = g.exit;
  if (exit.mode === 'static') {
    // Mostly switch to ATR exits; sometimes toggle the breakeven lock of the fixed bracket.
    if (rng() < 0.3) exit.breakeven = !exit.breakeven;
    else g.exit = randomDynamicExit(rng, allowReversal);
    return;
  }
  const r = rng();
  const options = allowReversal ? 5 : 4;
  const k = Math.floor(r * options);
  if (k === 0) g.exit = randomStaticExit(rng, limits);
  else if (k === 1) exit.trailing = !exit.trailing;
  else if (k === 2) exit.takeProfitAtrMult = exit.takeProfitAtrMult === null ? pick(rng, GRIDS.takeProfitAtrMult) : null;
  else if (k === 3) exit.breakeven = !exit.breakeven;
  else exit.reversalExit = !exit.reversalExit;
}

function applyMutation(rng: Rng, g: StrategyGenome, h: Hypothesis, limits: GenomeLimits): void {
  const kind = pickWeighted(rng, g.shortRegime ? ASYMMETRIC_MUTATION_WEIGHTS : MUTATION_WEIGHTS);
  const spec = HYPOTHESES[h];
  const slots = entrySlots(g, limits);
  const rebuild = (): void => {
    const trigger = slots.trigger ?? hypothesisTrigger(rng, h, limits);
    g.longEntry = { logic: 'AND', conditions: [trigger, slots.filter].filter((c): c is Condition => c !== null) };
  };
  switch (kind) {
    case 'tweak':
      tweak(rng, g, limits);
      return;
    case 'trigger':
      // Half the time another event of the hypothesis, otherwise fresh numbers for any of them.
      // A filter that is no longer orthogonal to the new trigger is dropped by repair.
      slots.trigger = hypothesisTrigger(rng, h, limits, rng() < 0.5 ? slots.trigger : null);
      rebuild();
      return;
    case 'filter': {
      if (slots.filter !== null && !spec.filterRequired && rng() < FILTER_DROP_RATE) {
        slots.filter = null;
      } else if (slots.filter === null && rng() >= FILTER_ADD_RATE) {
        tweak(rng, g, limits);
        return;
      } else {
        const filter = hypothesisFilter(rng, h, limits, slots.trigger);
        if (filter === null) {
          tweak(rng, g, limits);
          return;
        }
        slots.filter = filter;
      }
      rebuild();
      return;
    }
    case 'exit':
      mutateExit(rng, g, allowsReversalExit(h, spec.archetype), limits);
      return;
    case 'time': {
      if (g.maxBarsInTrade === null) g.maxBarsInTrade = pick(rng, TIME_STOP_GRID);
      else if (rng() < 0.5) g.maxBarsInTrade = null;
      else g.maxBarsInTrade = pick(rng, TIME_STOP_GRID.filter((v) => v !== g.maxBarsInTrade));
      return;
    }
    case 'short': {
      // A fresh short regime: the other filter type, or new numbers for the same one.
      const next = drawShortRegime(rng, limits);
      if (next) g.shortRegime = next;
      else tweak(rng, g, limits);
      return;
    }
  }
}

/**
 * Produce a mutated child that is GUARANTEED to differ from its parent: random mutations are
 * retried until repair no longer maps the child back onto the parent, then a random one-grid-step
 * neighbour is used, and as a last resort the exit mode is switched. A no-op mutation would cost a
 * full evaluation and teach the search nothing. `intensity` (≥ 1) adds extra mutation steps so the
 * search can take larger jumps when it is stagnating.
 */
export function mutateGenome(
  rng: Rng,
  parent: StrategyGenome,
  mode: TradeMode,
  limits: GenomeLimits,
  intensity = 1,
): StrategyGenome {
  const h = parent.hypothesis;
  if (h === undefined) throw new Error('Only genomes built from a market hypothesis can be mutated.');
  const parentSignature = genomeSignature(normalizeGenome(parent, mode, limits));
  for (let attempt = 0; attempt < MUTATION_ATTEMPTS; attempt++) {
    let child = cloneGenome(parent);
    let steps = 1 + (rng() < 0.3 ? 1 : 0) + (rng() < 0.1 ? 1 : 0);
    steps += Math.max(0, Math.round(intensity) - 1);
    for (let i = 0; i < steps; i++) {
      applyMutation(rng, child, h, limits);
      // Repair after every step so later steps always see a coherent genome.
      child = repairGenome(child, mode, limits, rng);
    }
    if (genomeSignature(child) !== parentSignature) return child;
  }
  const neighbours = stepNeighbours(parent, mode, limits);
  if (neighbours.length > 0) return neighbours[Math.floor(rng() * neighbours.length)];
  const child = cloneGenome(parent);
  child.exit = parent.exit.mode === 'static' ? randomDynamicExit(rng, allowsReversalExit(h, parent.archetype)) : randomStaticExit(rng, limits);
  return repairGenome(child, mode, limits, rng);
}

/** Block-level crossover: the entry of one parent with the exit of the other (both share the run's hypothesis). */
export function crossoverGenomes(
  rng: Rng,
  a: StrategyGenome,
  b: StrategyGenome,
  mode: TradeMode,
  limits: GenomeLimits,
): StrategyGenome {
  const entryFromA = rng() < 0.5;
  const entrySource = cloneGenome(entryFromA ? a : b);
  const exitSource = cloneGenome(entryFromA ? b : a);
  const shortRegime = rng() < 0.5 ? entrySource.shortRegime : exitSource.shortRegime;
  const child: StrategyGenome = {
    archetype: entrySource.archetype,
    ...(entrySource.hypothesis !== undefined ? { hypothesis: entrySource.hypothesis } : {}),
    longEntry: entrySource.longEntry,
    shortEntry: null,
    ...(shortRegime ? { shortRegime } : {}),
    exit: exitSource.exit,
    maxBarsInTrade: rng() < 0.5 ? entrySource.maxBarsInTrade : exitSource.maxBarsInTrade,
  };
  return repairGenome(child, mode, limits, rng);
}

/**
 * The one-step parameter neighbourhood of a strategy – the single definition of "nearby settings"
 * used by the ranking (`plateauFitness`) and the neighbourhood gate. Each tunable parameter is moved
 * one grid step down and one up while every other parameter stays put; on an every-integer EMA / SMA
 * axis one step is the geometric grid's spacing (×√2), not ±1, because EMA(50) vs EMA(51) would
 * always look stable and let a fine-tuned spike through. Variants that would break the archetype, or
 * that normalise back to an already listed genome, are skipped.
 */
export function stepNeighbours(g: StrategyGenome, mode: TradeMode, limits: GenomeLimits): StrategyGenome[] {
  const base = normalizeGenome(g, mode, limits);
  const seen = new Set<string>([genomeSignature(base)]);
  const variants: StrategyGenome[] = [];
  const count = parameterHandles(cloneGenome(base), limits).length;
  for (let index = 0; index < count; index++) {
    for (const dir of [-1, 1] as const) {
      const copy = cloneGenome(base);
      const handle = parameterHandles(copy, limits)[index];
      if (!handle || handle.grid.length < 2) continue;
      const current = snap(handle.get(), handle.grid);
      let next: number | null;
      if (handle.fine) {
        next = fineStep(current, handle.grid, dir);
      } else {
        const at = handle.grid.indexOf(current) + dir;
        next = at >= 0 && at < handle.grid.length ? handle.grid[at] : null;
      }
      if (next === null) continue;
      handle.set(next);
      const variant = normalizeGenome(copy, mode, limits);
      const signature = genomeSignature(variant);
      if (seen.has(signature) || !isCoherent(variant, limits)) continue;
      seen.add(signature);
      variants.push(variant);
    }
  }
  return variants;
}

/* -------------------------------------------------------------------------- */
/*  Identity                                                                  */
/* -------------------------------------------------------------------------- */

function conditionKey(c: Condition): string {
  const record = c as unknown as Fields;
  return Object.keys(record)
    .sort()
    .map((k) => `${k}=${record[k]}`)
    .join(',');
}

/** Canonical string identity of a genome (derived parts are implied and not included). */
export function genomeSignature(g: StrategyGenome): string {
  const exit =
    (g.exit.mode === 'static'
      ? `S:${g.exit.stopLossPct}:${g.exit.takeProfitPct}`
      : `D:${g.exit.atrPeriod}:${g.exit.stopAtrMult}:${g.exit.trailing ? 1 : 0}:${g.exit.takeProfitAtrMult ?? 'x'}:${g.exit.reversalExit ? 1 : 0}`) +
    (g.exit.breakeven ? ':BE' : '');
  const shorts = g.shortEntry === null ? 'L' : g.shortRegime ? `AS(${conditionKey(g.shortRegime)})` : 'LS';
  return `${g.hypothesis ?? '-'}|${g.archetype}|${g.longEntry.conditions.map(conditionKey).join(';')}|${shorts}|${exit}|${g.maxBarsInTrade ?? 'x'}`;
}

/**
 * Structural "niche" of a genome: archetype, indicator families and exit mode.
 * The leaderboard caps the number of strategies per niche.
 */
export function genomeNiche(g: StrategyGenome): string {
  // Within one hypothesis the structure is: filter or not, state or event trigger, and the exit design.
  const families = g.longEntry.conditions.map((c) => c.ind).sort();
  const trigger = g.longEntry.conditions[0]?.op ?? '';
  const exit =
    (g.exit.mode === 'static'
      ? 'S'
      : `D${g.exit.trailing ? 't' : ''}${g.exit.takeProfitAtrMult !== null ? 'p' : ''}${g.exit.reversalExit ? 'r' : ''}`) +
    (g.exit.breakeven ? 'b' : '');
  return `${g.hypothesis ?? g.archetype}|${families.join('+')}|${trigger}|${exit}${g.maxBarsInTrade === null ? '' : 'T'}`;
}

/* -------------------------------------------------------------------------- */
/*  Hand-built strategies ("Test my own strategy")                            */
/* -------------------------------------------------------------------------- */

/**
 * A hand-built strategy uses exactly the vocabulary of the search: one of a hypothesis's entry
 * triggers, at most one of its filters, an exit design and an optional time stop, every number on
 * its grid. That keeps it comparable with found strategies – the same parameter cap, the same
 * neighbourhood and stability checks, the same Pine Script export. Nothing here changes how a
 * strategy is scored; these helpers only build and edit genomes for the builder UI.
 */

/** Plain-English names of the entry building blocks. */
const PRIMITIVE_LABEL: Record<PrimitiveId, string> = {
  MA_CROSS: 'Moving-average crossover',
  PRICE_MA_CROSS: 'Close crosses above a moving average',
  DONCHIAN_BREAKOUT: 'Donchian channel breakout',
  MACD_CROSS: 'MACD crosses above its signal line',
  BB_BREAKOUT: 'Close breaks above the upper Bollinger band',
  RSI_REJECTION: 'RSI crosses back above an oversold level',
  BB_REJECTION: 'Close back above the lower Bollinger band',
  KC_BREAKOUT: 'Close breaks above the upper Keltner channel',
  KC_REJECTION: 'Close back above the lower Keltner channel',
  SQUEEZE_RELEASE: 'Squeeze release (Bollinger leaves Keltner, upwards)',
  RANGE_EXPANSION: 'Wide-range up candle (ATR range expansion)',
  MA_PULLBACK: 'Pullback that holds a short moving average',
  ABOVE_SLOW_MA: 'Close above a slow moving average',
  SLOW_MA_RISING: 'Slow moving average rising',
  BELOW_SLOW_MA: 'Close below a slow moving average',
  SLOW_MA_FALLING: 'Slow moving average falling',
  ADX_TRENDING: 'ADX above a level (market is trending)',
  ADX_RANGING: 'ADX below a level (no trend)',
  VOLUME_SURGE: 'Volume above its average',
};

/** One entry building block the builder offers. */
export interface BuilderPart {
  id: string;
  label: string;
  /** Template condition with default numbers (snapped onto the grids by `normalizeGenome`). */
  condition: Condition;
}

function builderPart(id: PrimitiveId, limits: GenomeLimits): BuilderPart | null {
  const condition = PRIMITIVES[id].template(limits);
  return condition ? { id, label: PRIMITIVE_LABEL[id], condition } : null;
}

/** The entry triggers hypothesis `h` allows on data with these limits. */
export function builderTriggers(h: Hypothesis, limits: GenomeLimits): BuilderPart[] {
  return SLOTS[h].triggers.map((id) => builderPart(id, limits)).filter((part): part is BuilderPart => part !== null);
}

/**
 * The filters that can go with `trigger` in hypothesis `h` – the hypothesis's regime and
 * confirmation filters, minus those from the trigger's own indicator family (see `conformsTo`).
 */
export function builderFilters(h: Hypothesis, trigger: Condition, mode: TradeMode, limits: GenomeLimits): BuilderPart[] {
  const out: BuilderPart[] = [];
  for (const id of [...SLOTS[h].regimes, ...SLOTS[h].confirms]) {
    const part = builderPart(id, limits);
    if (!part) continue;
    const probe = normalizeGenome(
      { archetype: HYPOTHESES[h].archetype, hypothesis: h, longEntry: { logic: 'AND', conditions: [trigger, part.condition] }, shortEntry: null, exit: DEFAULT_MANUAL_EXIT, maxBarsInTrade: null },
      mode,
      limits,
    );
    if (probe.longEntry.conditions.length === 2 && conformsTo(probe, limits)) out.push(part);
  }
  return out;
}

/** Which building block a condition is (its trigger or filter id in `h`), or null. */
export function builderPartId(c: Condition, h: Hypothesis, slot: 'trigger' | 'filter', limits: GenomeLimits): string | null {
  return slot === 'trigger' ? slotPrimitive(c, SLOTS[h].triggers, limits) : slotPrimitive(c, [...SLOTS[h].regimes, ...SLOTS[h].confirms], limits);
}

/** The builder's starting exit: a 2 × ATR stop and a 4 × ATR target. */
const DEFAULT_MANUAL_EXIT: ExitGene = {
  mode: 'dynamic',
  atrPeriod: FIXED_ATR_PERIOD,
  stopAtrMult: 2,
  trailing: false,
  takeProfitAtrMult: 4,
  reversalExit: false,
  longExit: null,
  shortExit: null,
  breakeven: false,
};

/** A starting point for the builder: the hypothesis's first trigger (and its first filter when one is required). */
export function defaultManualGenome(h: Hypothesis, mode: TradeMode, limits: GenomeLimits): StrategyGenome | null {
  const trigger = builderTriggers(h, limits)[0];
  if (!trigger) return null;
  const conditions: Condition[] = [trigger.condition];
  if (HYPOTHESES[h].filterRequired) {
    const filter = builderFilters(h, trigger.condition, mode, limits)[0];
    if (!filter) return null;
    conditions.push(filter.condition);
  }
  return normalizeGenome(
    { archetype: HYPOTHESES[h].archetype, hypothesis: h, longEntry: { logic: 'AND', conditions }, shortEntry: null, exit: { ...DEFAULT_MANUAL_EXIT }, maxBarsInTrade: null },
    mode,
    limits,
  );
}

/** One tunable number of a hand-built strategy, with every value it may take. */
export interface BuilderParameter {
  /** Index for `withParameterValues`. */
  index: number;
  label: string;
  options: readonly number[];
  value: number;
  /** Every integer in range (a fine moving-average length): edit as a number, not from a list. */
  fine: boolean;
  group: ParameterGroup;
}

/** Every tunable number of `g`, each with its full grid (every integer on a fine moving-average axis). */
export function builderParameters(g: StrategyGenome, limits: GenomeLimits): BuilderParameter[] {
  return parameterHandles(cloneGenome(g), limits).map((h, index) => ({ index, label: h.label, options: h.grid, value: h.get(), fine: h.fine, group: h.group }));
}

/** The parameter cap of a genome: `MAX_PARAMETERS`, plus one for an Asymmetric short regime filter. */
export function parameterCap(g: StrategyGenome): number {
  return MAX_PARAMETERS + (g.shortRegime ? 1 : 0);
}

/** Outcome of a builder edit. */
export type ManualEdit =
  | { ok: true; genome: StrategyGenome; adjusted: boolean }
  | { ok: false; reason: string };

/**
 * Apply `edit` to a copy of `g` and normalise it. Refused when it would exceed the parameter cap
 * (normalisation would otherwise silently drop the time stop or the filter) or break the
 * hypothesis's rules. `adjusted` is true when normalisation changed something the edit asked for
 * (for example a trailing stop that needs a wider target).
 */
export function editManualGenome(g: StrategyGenome, mode: TradeMode, limits: GenomeLimits, edit: (draft: StrategyGenome) => void): ManualEdit {
  const draft = cloneGenome(g);
  edit(draft);
  const parameters = countParameters(draft, limits);
  const cap = parameterCap(draft);
  if (parameters > cap) {
    return { ok: false, reason: `That would make ${parameters} tunable values; the limit is ${cap}. Remove the filter or the time stop first, or pick simpler exits.` };
  }
  const genome = normalizeGenome(draft, mode, limits);
  if (!conformsTo(genome, limits)) {
    return { ok: false, reason: `That combination is not one ${HYPOTHESES[g.hypothesis ?? 'TREND_FOLLOWING'].label.toLowerCase()} strategy the engine can test.` };
  }
  return { ok: true, genome, adjusted: manualShape(draft) !== manualShape(genome) };
}

/** What the user set in a hand-built genome (the derived parts left out), for spotting normalisation changes. */
function manualShape(g: StrategyGenome): string {
  const e = g.exit;
  const exit =
    e.mode === 'static'
      ? `S:${e.stopLossPct}:${e.takeProfitPct}`
      : `D:${e.stopAtrMult}:${e.takeProfitAtrMult ?? 'x'}:${e.trailing ? 1 : 0}:${e.reversalExit ? 1 : 0}`;
  return `${g.longEntry.conditions.map(conditionKey).join(';')}|${exit}:${e.breakeven === true ? 1 : 0}|${g.maxBarsInTrade ?? 'x'}`;
}
