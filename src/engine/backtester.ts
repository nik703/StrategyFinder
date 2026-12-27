/**
 * Event-driven backtester.
 *
 * Execution model
 * ---------------
 * • Signals are evaluated on the CLOSE of candle `t` and executed at the OPEN of
 *   candle `t + 1`. Nothing in a decision can see data it would not have had live.
 * • Every fill pays the configured fee and suffers adverse slippage. Slippage is
 *   volatility-scaled: the larger of the fixed rate and `slippageAtrMult` × ATR(14)
 *   as a % of price, read on the last closed candle so it is known at the fill.
 * • Open positions pay perpetual funding (both sides) and short positions pay a
 *   borrow fee, per candle, when those run settings are non-zero.
 * • Stop-loss / take-profit orders are simulated intrabar from the entry candle
 *   onwards. A gap through the level fills at the open. When a candle touches
 *   both the stop and the target, the stop is assumed to fill first.
 * • ATR-based levels use the ATR of the signal candle, so they are known at entry.
 *   A trailing ATR stop is updated only after a candle has closed.
 * • Position size is a run setting: risk a fixed share of capital at the stop
 *   (default 2%, no compounding) or deploy 100% of equity. Exposure never exceeds 1×.
 * • The equity curve is marked to market at every close, and any position still
 *   open on the last candle is liquidated at that close (costs included).
 * • Drawdown uses the intrabar worst case: the low of every candle a long is
 *   open, the high for a short.
 */

import { type BacktestSettings, type Condition, type PerformanceMetrics } from '../types/trading';
import type { IndicatorCache } from './indicators';
import type { Rules, Strategy } from '../types/strategy';
import { compileCondition, seriesKey, type ExitSpec, type SeriesNode } from './strategyAst';

/* -------------------------------------------------------------------------- */
/*  Signal evaluation                                                         */
/* -------------------------------------------------------------------------- */

interface Operands {
  left: Float64Array;
  /** Right-hand series, or null when the right-hand side is the constant `level`. */
  right: Float64Array | null;
  level: number;
}

/** Values of a strategy-AST series node on every candle (memoised by the indicator cache). */
export function evaluateSeries(node: SeriesNode, ind: IndicatorCache): Float64Array {
  switch (node.k) {
    case 'price':
      return ind.data[node.field === 'close' ? 'c' : node.field === 'high' ? 'h' : node.field === 'low' ? 'l' : node.field === 'open' ? 'o' : 'v'];
    case 'const':
      return ind.derived(seriesKey(node), () => new Float64Array(ind.n).fill(node.value));
    case 'lag': {
      const of = node.of;
      if (of.k === 'ma') return ind.maLagged(of.type, of.period, node.bars);
      if (of.k === 'macd' && of.part === 'hist' && node.bars === 1) return ind.macdHistPrev(of.fast, of.slow, of.signal);
      return ind.derived(seriesKey(node), () => {
        const src = evaluateSeries(of, ind);
        const out = new Float64Array(ind.n).fill(NaN);
        for (let i = node.bars; i < ind.n; i++) out[i] = src[i - node.bars];
        return out;
      });
    }
    case 'ma':
      return ind.ma(node.type, node.period);
    case 'rsi':
      return ind.rsi(node.period);
    case 'macd':
      return node.part === 'line'
        ? ind.macdLine(node.fast, node.slow)
        : node.part === 'signal'
          ? ind.macdSignal(node.fast, node.slow, node.signal)
          : ind.macdHist(node.fast, node.slow, node.signal);
    case 'bb':
      switch (node.part) {
        case 'upper':
          return ind.bbUpper(node.period, node.mult);
        case 'lower':
          return ind.bbLower(node.period, node.mult);
        case 'pctb':
          return ind.bbPercentB(node.period, node.mult);
        case 'width':
          return ind.bbBandwidth(node.period, node.mult);
        case 'basis':
          return ind.sma(node.period);
      }
      break;
    case 'atr':
      return ind.atr(node.period);
    case 'atrPct':
      return ind.atrPercent(node.period);
    case 'stoch':
      return node.part === 'k' ? ind.stochK(node.kPeriod, node.smooth) : ind.stochD(node.kPeriod, node.smooth, node.dPeriod);
    case 'dmi':
      return node.part === 'adx' ? ind.adx(node.period) : node.part === 'plus' ? ind.plusDI(node.period) : ind.minusDI(node.period);
    case 'volRatio':
      return ind.volumeRatio(node.period);
    case 'supertrend':
      return ind.supertrend(node.period, node.mult);
    case 'cci':
      return ind.cci(node.period);
    case 'donchian':
      return node.part === 'upper' ? ind.donchianUpper(node.period) : ind.donchianLower(node.period);
    case 'keltner':
      return node.part === 'upper' ? ind.kcUpper(node.period, node.mult) : ind.kcLower(node.period, node.mult);
    case 'squeeze':
      return ind.squeeze(node.period, node.mult);
    case 'rangeExp':
      return ind.rangeExp(node.period, node.mult);
    case 'pullback':
      return ind.pullback(node.type, node.period);
  }
  throw new Error(`Unsupported series node: ${JSON.stringify(node)}`);
}

/**
 * Resolve a condition into `left <op> right` operands through its strategy-AST form (see
 * `strategyAst.ts`) – the same nodes the Pine exporter emits.
 */
export function resolveOperands(c: Condition, ind: IndicatorCache): Operands {
  const { left, right } = compileCondition(c);
  return {
    left: evaluateSeries(left, ind),
    right: right.k === 'const' ? null : evaluateSeries(right, ind),
    level: right.k === 'const' ? right.value : 0,
  };
}

/**
 * Evaluate one condition on the first `n` bars. `out[i]` is 1 when the condition is
 * true on the close of bar `i`. Comparisons against NaN (indicator warm-up) are false.
 */
export function evaluateCondition(c: Condition, ind: IndicatorCache, out: Uint8Array, n: number = out.length): void {
  const { left, right, level } = resolveOperands(c, ind);
  if (n === 0) return;
  switch (c.op) {
    case 'gt':
      if (right) for (let i = 0; i < n; i++) out[i] = left[i] > right[i] ? 1 : 0;
      else for (let i = 0; i < n; i++) out[i] = left[i] > level ? 1 : 0;
      return;
    case 'lt':
      if (right) for (let i = 0; i < n; i++) out[i] = left[i] < right[i] ? 1 : 0;
      else for (let i = 0; i < n; i++) out[i] = left[i] < level ? 1 : 0;
      return;
    case 'cross_above':
      out[0] = 0;
      if (right) for (let i = 1; i < n; i++) out[i] = left[i] > right[i] && left[i - 1] <= right[i - 1] ? 1 : 0;
      else for (let i = 1; i < n; i++) out[i] = left[i] > level && left[i - 1] <= level ? 1 : 0;
      return;
    case 'cross_below':
      out[0] = 0;
      if (right) for (let i = 1; i < n; i++) out[i] = left[i] < right[i] && left[i - 1] >= right[i - 1] ? 1 : 0;
      else for (let i = 1; i < n; i++) out[i] = left[i] < level && left[i - 1] >= level ? 1 : 0;
      return;
  }
}

/**
 * AND a further condition into `out` in place. Only bars that are still set are
 * looked at, so a sparse trigger makes the second condition almost free.
 */
function refineCondition(c: Condition, ind: IndicatorCache, out: Uint8Array, n: number): void {
  const { left, right, level } = resolveOperands(c, ind);
  if (n === 0) return;
  switch (c.op) {
    case 'gt':
      if (right) {
        for (let i = 0; i < n; i++) if (out[i] === 1 && !(left[i] > right[i])) out[i] = 0;
      } else {
        for (let i = 0; i < n; i++) if (out[i] === 1 && !(left[i] > level)) out[i] = 0;
      }
      return;
    case 'lt':
      if (right) {
        for (let i = 0; i < n; i++) if (out[i] === 1 && !(left[i] < right[i])) out[i] = 0;
      } else {
        for (let i = 0; i < n; i++) if (out[i] === 1 && !(left[i] < level)) out[i] = 0;
      }
      return;
    case 'cross_above':
      out[0] = 0;
      if (right) {
        for (let i = 1; i < n; i++) if (out[i] === 1 && !(left[i] > right[i] && left[i - 1] <= right[i - 1])) out[i] = 0;
      } else {
        for (let i = 1; i < n; i++) if (out[i] === 1 && !(left[i] > level && left[i - 1] <= level)) out[i] = 0;
      }
      return;
    case 'cross_below':
      out[0] = 0;
      if (right) {
        for (let i = 1; i < n; i++) if (out[i] === 1 && !(left[i] < right[i] && left[i - 1] >= right[i - 1])) out[i] = 0;
      } else {
        for (let i = 1; i < n; i++) if (out[i] === 1 && !(left[i] < level && left[i - 1] >= level)) out[i] = 0;
      }
      return;
  }
}

/* -------------------------------------------------------------------------- */
/*  Workspace                                                                 */
/* -------------------------------------------------------------------------- */

/** Why a trade was closed, as stored in `BacktestWorkspace.tradeExitReason`. */
export const EXIT_REASON = { stop: 1, target: 2, signal: 3, reversal: 4, time: 5, end: 6, wipedOut: 7, dayEnd: 8, protect: 9, payout: 10 } as const;

/**
 * Reusable scratch buffers for one dataset. The optimiser runs tens of
 * thousands of backtests, so nothing is allocated inside the hot loop.
 */
export class BacktestWorkspace {
  /**
   * Optional per-candle record of the open position's stop, target and fill price after each close
   * (NaN while flat) – off by default; `recordLevels()` switches it on (parity tests, diagnostics).
   */
  levels: { stop: Float64Array; target: Float64Array; entry: Float64Array; dir: Int8Array } | null = null;

  /** Record the open position's levels after every close in `levels`. */
  recordLevels(): this {
    this.levels = { stop: new Float64Array(this.n), target: new Float64Array(this.n), entry: new Float64Array(this.n), dir: new Int8Array(this.n) };
    return this;
  }

  readonly goLong: Uint8Array;
  readonly goShort: Uint8Array;
  readonly exitLong: Uint8Array;
  readonly exitShort: Uint8Array;
  readonly scratch: Uint8Array;
  /** Mark-to-market equity at the close of every bar. */
  readonly equity: Float64Array;
  /** Worst equity reached inside every bar (adverse extreme of the candle while a position is open). */
  readonly equityLow: Float64Array;
  readonly tradeEntryBar: Int32Array;
  readonly tradeExitBar: Int32Array;
  /** Net profit of each trade after all fees, slippage and funding. */
  readonly tradePnl: Float64Array;
  /** +1 for long trades, −1 for short trades. */
  readonly tradeDir: Int8Array;
  /** 1 when the trade was closed on a candle that touched both its stop and its target. */
  readonly tradeAmbiguous: Uint8Array;
  /** Equity at the trade's entry (before the entry fee) – the base its return is measured on. */
  readonly tradeEquity: Float64Array;
  /** Notional at entry as a share of `tradeEquity` (0–1): what a slippage shock is charged on. */
  readonly tradeExposure: Float64Array;
  /** Worst intrabar equity while the trade was open, relative to `tradeEquity` (≤ 0): its adverse excursion. */
  readonly tradeMae: Float64Array;
  /** Fill prices of each trade, slippage included. */
  readonly tradeEntryPrice: Float64Array;
  readonly tradeExitPrice: Float64Array;
  /** Stop and target set at the entry (±Infinity without a target). */
  readonly tradeStop: Float64Array;
  readonly tradeTarget: Float64Array;
  /** An `EXIT_REASON` code. */
  readonly tradeExitReason: Uint8Array;
  tradeCount = 0;
  /** Number of bars simulated by the last run. */
  bars = 0;
  /**
   * The position still open at the final close of the last run, captured before the
   * end-of-data liquidation (a bookkeeping step, not a real exit). Null when flat.
   * `stop` and `target` are the levels that apply to the NEXT candle (trailing stops included).
   */
  openPosition: {
    dir: 1 | -1;
    entryBar: number;
    entryPrice: number;
    stop: number;
    target: number;
    /** 1R: the initial stop distance, in price. */
    risk: number;
    /** True once the breakeven lock has moved the stop to the entry price. */
    breakevenLocked: boolean;
    /** Best price since entry (highest high of a long, lowest low of a short) – the trailing stop's anchor. */
    extreme: number;
  } | null = null;
  /** In-market flag per bar (1 when a position is open at the close). */
  readonly inMarket: Uint8Array;

  constructor(readonly n: number) {
    this.goLong = new Uint8Array(n);
    this.goShort = new Uint8Array(n);
    this.exitLong = new Uint8Array(n);
    this.exitShort = new Uint8Array(n);
    this.scratch = new Uint8Array(n);
    this.equity = new Float64Array(n);
    this.equityLow = new Float64Array(n);
    this.inMarket = new Uint8Array(n);
    // A trade can open and close inside a single candle, so at most one per bar (+1 for safety).
    this.tradeEntryBar = new Int32Array(n + 1);
    this.tradeExitBar = new Int32Array(n + 1);
    this.tradePnl = new Float64Array(n + 1);
    this.tradeDir = new Int8Array(n + 1);
    this.tradeAmbiguous = new Uint8Array(n + 1);
    this.tradeEquity = new Float64Array(n + 1);
    this.tradeExposure = new Float64Array(n + 1);
    this.tradeMae = new Float64Array(n + 1);
    this.tradeEntryPrice = new Float64Array(n + 1);
    this.tradeExitPrice = new Float64Array(n + 1);
    this.tradeStop = new Float64Array(n + 1);
    this.tradeTarget = new Float64Array(n + 1);
    this.tradeExitReason = new Uint8Array(n + 1);
  }
}

/* -------------------------------------------------------------------------- */
/*  Core simulation                                                           */
/* -------------------------------------------------------------------------- */

/** ATR lookback used to scale slippage with volatility. */
const SLIPPAGE_ATR_PERIOD = 14;

/**
 * Adverse slippage (as a fraction) of a fill on the candle after `closedIndex`: the larger of the
 * fixed rate and `slippageAtrMult` × ATR% of that last closed candle – the rule `runBacktest`
 * applies to every fill (its `slipAt`). Exposed so forecasts quote fills the same way.
 */
export function fillSlippage(settings: BacktestSettings, ind: IndicatorCache, closedIndex: number): number {
  const slip = settings.slippagePct / 100;
  const mult = settings.slippageAtrMult ?? 0;
  if (!(mult > 0)) return slip;
  const scaled = (mult * ind.atrPercent(SLIPPAGE_ATR_PERIOD)[Math.max(0, closedIndex)]) / 100;
  return scaled > slip ? scaled : slip;
}

/** Everything but the signals that the bar-by-bar simulation needs to know about a strategy. */
interface SimulationPlan {
  allowShort: boolean;
  hasLongExit: boolean;
  hasShortExit: boolean;
  spec: Omit<ExitSpec, 'stop'> & { stop: ExitSpec['stop'] | null };
}

/** Evaluate "any block whose conditions are all true" into the first `n` entries of `out`. */
export function evaluateRules(rules: Rules, ind: IndicatorCache, out: Uint8Array, scratch: Uint8Array, n: number = out.length): void {
  out.fill(0, 0, n);
  rules.forEach((block, index) => {
    if (block.length === 0) return;
    const into = index === 0 ? out : scratch;
    evaluateCondition(block[0], ind, into, n);
    for (let k = 1; k < block.length; k++) refineCondition(block[k], ind, into, n);
    if (index > 0) for (let i = 0; i < n; i++) out[i] |= scratch[i];
  });
}

/**
 * Evaluate a user strategy's rules into `ws.goLong / goShort / exitLong / exitShort` (first `n`
 * candles; raw signals, before conflicts between the sides are resolved) and return its plan.
 */
export function planStrategy(ind: IndicatorCache, strategy: Strategy, ws: BacktestWorkspace, n: number = ind.n): SimulationPlan {
  const { long, short } = strategy;
  // The long arrays are always read, so they are always written.
  evaluateRules(long?.entry ?? [], ind, ws.goLong, ws.scratch, n);
  if (short) evaluateRules(short.entry, ind, ws.goShort, ws.scratch, n);
  const hasLongExit = long !== null && long.exit.length > 0;
  const hasShortExit = short !== null && short.exit.length > 0;
  if (hasLongExit) evaluateRules(long.exit, ind, ws.exitLong, ws.scratch, n);
  if (hasShortExit) evaluateRules(short.exit, ind, ws.exitShort, ws.scratch, n);
  const { stop, target, trailing, breakevenR, timeStop } = strategy;
  return { allowShort: short !== null, hasLongExit, hasShortExit, spec: { stop, target, trailing, breakevenR, timeStop } };
}

/**
 * Simulate a user strategy over the first `bars` candles (default: all) and write the results into `ws`. Later candles are never
 * read. Candles before `startBar` only warm the indicators up: no position is opened before it.
 */
export function runStrategy(ind: IndicatorCache, strategy: Strategy, settings: BacktestSettings, ws: BacktestWorkspace, bars: number = ind.n, startBar = 0): void {
  const n = Math.max(0, Math.min(bars, ind.n));
  simulate(ind, planStrategy(ind, strategy, ws, n), settings, ws, n, startBar);
}

/** The bar-by-bar simulation of the signals in `ws`. */
function simulate(ind: IndicatorCache, plan: SimulationPlan, settings: BacktestSettings, ws: BacktestWorkspace, n: number, startBar: number): void {
  const { o: O, h: H, l: L, c: C } = ind.data;
  const fee = settings.feePct / 100;
  const slip = settings.slippagePct / 100;
  const funding = settings.fundingPctPerBar / 100;
  const borrow = (settings.borrowPctPerBar ?? 0) / 100;
  const slipAtrMult = settings.slippageAtrMult ?? 0;
  const slipAtrPct = slipAtrMult > 0 ? ind.atrPercent(SLIPPAGE_ATR_PERIOD) : null;
  /**
   * Adverse slippage (as a fraction) of a fill during candle `i`: the larger of the fixed rate and
   * k × ATR% of candle `i − 1`, the last candle that had closed. During the ATR warm-up (NaN) the
   * fixed rate applies.
   */
  const slipAt = (i: number): number => {
    if (slipAtrPct === null) return slip;
    const scaled = (slipAtrMult * slipAtrPct[i > 0 ? i - 1 : 0]) / 100;
    return scaled > slip ? scaled : slip;
  };
  const { allowShort, hasLongExit, hasShortExit, spec } = plan;

  const { goLong, goShort, exitLong, exitShort, equity: eq, equityLow: eqLow, inMarket } = ws;
  const { tradeEntryBar, tradeExitBar, tradePnl, tradeDir, tradeAmbiguous, tradeEquity, tradeExposure, tradeMae } = ws;
  const { tradeEntryPrice, tradeExitPrice, tradeStop, tradeTarget, tradeExitReason } = ws;

  /* ---- 1. Signal conflicts ------------------------------------------------- */
  // Resolve conflicts once: an entry is only actionable when the opposite entry
  // and the same-side exit signal are both silent on that candle.
  if (allowShort) {
    for (let i = 0; i < n; i++) {
      const l = goLong[i];
      const s = goShort[i];
      if (l === 0 && s === 0) continue;
      goLong[i] = l === 1 && s === 0 && !(hasLongExit && exitLong[i] === 1) ? 1 : 0;
      goShort[i] = s === 1 && l === 0 && !(hasShortExit && exitShort[i] === 1) ? 1 : 0;
    }
  } else if (hasLongExit) {
    for (let i = 0; i < n; i++) if (goLong[i] === 1 && exitLong[i] === 1) goLong[i] = 0;
  }

  /* ---- 2. Exit and sizing parameters -------------------------------------- */
  const trailing = spec.trailing !== null;
  const trailMult = spec.trailing?.mult ?? 0;
  const trailAtr = spec.trailing !== null ? ind.atr(spec.trailing.period) : null;
  // Without a stop of its own, a trailing stop starts at its own distance.
  const slAtr = spec.stop?.kind === 'atr' ? ind.atr(spec.stop.period) : spec.stop === null ? trailAtr : null;
  const slMult = spec.stop?.kind === 'atr' ? spec.stop.mult : spec.stop === null ? trailMult : 0;
  const slPct = spec.stop?.kind === 'percent' ? spec.stop.pct / 100 : 0;
  const hasStop = spec.stop !== null || trailing;
  const tpAtr = spec.target?.kind === 'atr' ? ind.atr(spec.target.period) : null;
  const tpMult = spec.target?.kind === 'atr' ? spec.target.mult : 0;
  const tpPct = spec.target?.kind === 'percent' ? spec.target.pct / 100 : 0;
  const breakevenR = spec.breakevenR ?? 0;
  const breakeven = spec.breakevenR !== null;
  const maxBars = spec.timeStop ?? 0;
  const levels = ws.levels;
  if (levels) {
    levels.stop.fill(NaN, 0, n);
    levels.target.fill(NaN, 0, n);
    levels.entry.fill(NaN, 0, n);
    levels.dir.fill(0, 0, n);
  }
  const riskSizing = settings.sizing.mode === 'risk';
  const riskFrac = settings.sizing.riskPct / 100;
  const compounding = settings.sizing.compounding;
  const startCapital = settings.initialCapital;

  /* ---- 3. Bar-by-bar simulation ------------------------------------------ */
  let equity = startCapital;
  let pos = 0; // +1 long, −1 short, 0 flat
  let qty = 0;
  let entryPrice = 0;
  let entryBar = 0;
  let equityBeforeEntry = 0;
  let equityAfterEntryFee = 0;
  let stop = 0;
  let target = 0;
  let entryStop = 0;
  let entryTarget = 0;
  let extreme = 0;
  /** 1R of the open trade: its initial stop distance. */
  let risk = 0;
  let locked = false;
  /** Worst intrabar equity of the open trade. */
  let tradeLow = 0;
  let trades = 0;
  let busted = false;
  /** Book a closed trade. */
  const record = (exitBar: number, pnl: number, ambiguous: number, price: number, reason: number): void => {
    tradeEntryBar[trades] = entryBar;
    tradeExitBar[trades] = exitBar;
    tradePnl[trades] = pnl;
    tradeDir[trades] = pos;
    tradeAmbiguous[trades] = ambiguous;
    tradeEquity[trades] = equityBeforeEntry;
    tradeExposure[trades] = equityBeforeEntry > 0 ? Math.min(1, (qty * entryPrice) / equityBeforeEntry) : 0;
    tradeMae[trades] = equityBeforeEntry > 0 ? Math.min(0, tradeLow / equityBeforeEntry - 1) : 0;
    tradeEntryPrice[trades] = entryPrice;
    tradeExitPrice[trades] = price;
    tradeStop[trades] = entryStop;
    tradeTarget[trades] = entryTarget;
    tradeExitReason[trades] = reason;
    trades++;
  };

  for (let i = 0; i < n; i++) {
    // Fast path: warming up, or flat and the previous candle gave no entry signal → nothing can happen on this bar.
    if (pos === 0 && (i === 0 || i < startBar || (goLong[i - 1] === 0 && (!allowShort || goShort[i - 1] === 0)))) {
      eq[i] = equity;
      eqLow[i] = equity;
      inMarket[i] = 0;
      continue;
    }
    const o = O[i];
    const h = H[i];
    const l = L[i];
    const c = C[i];
    // While a trade is open `equity` is still the value before its entry, so it says nothing about
    // this candle: the low comes from the candle's own worst price below.
    let worst = pos === 0 ? equity : Infinity;
    let exitedAtOpen = 0;

    if (i > 0 && !busted) {
      const p = i - 1; // signal candle

      /* -- 3a. Signal-driven exit, reversal or time stop at the open -------- */
      if (pos !== 0) {
        const timedOut = maxBars > 0 && i - entryBar >= maxBars;
        const leave =
          timedOut ||
          (pos === 1
            ? (allowShort && goShort[p] === 1) || (hasLongExit && exitLong[p] === 1)
            : goLong[p] === 1 || (hasShortExit && exitShort[p] === 1));
        if (leave) {
          const sl = slipAt(i);
          const px = pos === 1 ? o * (1 - sl) : o * (1 + sl);
          equity = equityAfterEntryFee + pos * qty * (px - entryPrice) - qty * px * fee;
          if (equity < tradeLow) tradeLow = equity;
          const reversed = pos === 1 ? allowShort && goShort[p] === 1 : goLong[p] === 1;
          record(i, equity - equityBeforeEntry, 0, px, reversed ? EXIT_REASON.reversal : timedOut ? EXIT_REASON.time : EXIT_REASON.signal);
          // A pure time-stop exit does not re-enter the SAME side on the same open; an opposite
          // entry signal still reverses the position.
          exitedAtOpen = timedOut ? pos : 0;
          pos = 0;
          worst = equity;
        }
      }

      /* -- 3b. Entries at the open ---------------------------------------- */
      if (pos === 0 && equity > 0) {
        const dir = goLong[p] === 1 ? 1 : allowShort && goShort[p] === 1 ? -1 : 0;
        if (dir !== 0 && dir !== exitedAtOpen) {
          // ATR-based levels need a valid ATR on the signal candle.
          if ((slAtr === null || slAtr[p] > 0) && (tpAtr === null || tpAtr[p] > 0)) {
            const sl = slipAt(i);
            const px = dir === 1 ? o * (1 + sl) : o * (1 - sl);
            const stopDist = slAtr !== null ? slMult * slAtr[p] : px * slPct;
            // Notional to deploy: risk-based or everything, never more than current equity.
            let notional = equity;
            if (riskSizing && stopDist > 0) {
              const riskCapital = compounding ? equity : startCapital;
              notional = (riskCapital * riskFrac * px) / stopDist;
              if (notional > equity) notional = equity;
            }
            equityBeforeEntry = equity;
            qty = notional / (px * (1 + fee));
            equityAfterEntryFee = equity - qty * px * fee;
            entryPrice = px;
            entryBar = i;
            pos = dir;
            extreme = px;
            risk = stopDist;
            locked = false;
            tradeLow = equityAfterEntryFee;
            if (dir === 1) {
              stop = hasStop ? px - stopDist : -Infinity;
              target = tpAtr !== null ? px + tpMult * tpAtr[p] : tpPct > 0 ? px * (1 + tpPct) : Infinity;
            } else {
              stop = hasStop ? px + stopDist : Infinity;
              target = tpAtr !== null ? px - tpMult * tpAtr[p] : tpPct > 0 ? px * (1 - tpPct) : -Infinity;
            }
            entryStop = stop;
            entryTarget = target;
          }
        }
      }
    }

    /* -- 3c. Intrabar stop-loss / take-profit ------------------------------ */
    if (pos !== 0) {
      let px = NaN;
      let ambiguous = 0;
      let hitStop: boolean;
      if (pos === 1) {
        hitStop = l <= stop;
        const hitTarget = h >= target;
        if (hitStop) px = (o < stop ? o : stop) * (1 - slipAt(i));
        else if (hitTarget) px = (o > target ? o : target) * (1 - slipAt(i));
        if (hitStop && hitTarget) ambiguous = 1;
      } else {
        hitStop = h >= stop;
        const hitTarget = l <= target;
        if (hitStop) px = (o > stop ? o : stop) * (1 + slipAt(i));
        else if (hitTarget) px = (o < target ? o : target) * (1 + slipAt(i));
        if (hitStop && hitTarget) ambiguous = 1;
      }

      // Worst mark while the position was open inside this candle.
      const adverse = equityAfterEntryFee + pos * qty * ((pos === 1 ? l : h) - entryPrice);

      if (px === px) {
        equity = equityAfterEntryFee + pos * qty * (px - entryPrice) - qty * px * fee;
        const low = hitStop ? equity : adverse < equity ? adverse : equity;
        if (low < tradeLow) tradeLow = low;
        record(i, equity - equityBeforeEntry, ambiguous, px, hitStop ? EXIT_REASON.stop : EXIT_REASON.target);
        // A stop realises the worst case; a target exit may still have dipped first.
        if (!hitStop && adverse < worst) worst = adverse;
        if (equity < worst) worst = equity;
        pos = 0;
      } else {
        if (adverse < worst) worst = adverse;
        if (adverse < tradeLow) tradeLow = adverse;
        /* -- 3d. Breakeven lock and trailing ATR stop, updated after the candle has closed -- */
        if (breakeven && !locked && risk > 0 && (pos === 1 ? h >= entryPrice + breakevenR * risk : l <= entryPrice - breakevenR * risk)) {
          // +1R reached: from the next candle on the trade can no longer turn into a full loss.
          locked = true;
          if (pos === 1 ? entryPrice > stop : entryPrice < stop) stop = entryPrice;
        }
        if (trailing && trailAtr !== null) {
          const a = trailAtr[i];
          if (a === a) {
            if (pos === 1) {
              if (h > extreme) extreme = h;
              const next = extreme - trailMult * a;
              if (next > stop) stop = next;
            } else {
              if (l < extreme) extreme = l;
              const next = extreme + trailMult * a;
              if (next < stop) stop = next;
            }
          }
        }
        /* -- 3e. Perpetual funding on the open notional, borrow fee on shorts -- */
        if (funding > 0) equityAfterEntryFee -= qty * c * funding;
        if (borrow > 0 && pos === -1) equityAfterEntryFee -= qty * c * borrow;
      }
    }

    /* -- 3f. Mark to market ------------------------------------------------ */
    let mark = pos === 0 ? equity : equityAfterEntryFee + pos * qty * (c - entryPrice);
    if (pos !== 0 && mark <= 0) {
      // Account wiped out (only reachable through an extreme gap).
      tradeLow = 0;
      record(i, -equityBeforeEntry, 0, c, EXIT_REASON.wipedOut);
      pos = 0;
      equity = 0;
      mark = 0;
      busted = true;
    }
    eq[i] = mark;
    if (levels && pos !== 0) {
      // The levels in force after this candle has closed (what the next candle's orders use).
      levels.stop[i] = stop;
      levels.target[i] = target;
      levels.entry[i] = entryPrice;
      levels.dir[i] = pos;
    }
    if (worst < 0) worst = 0;
    eqLow[i] = worst < mark ? worst : mark;
    inMarket[i] = pos !== 0 ? 1 : 0;
  }

  /* ---- 4. Liquidate whatever is still open at the final close ------------ */
  ws.openPosition =
    pos !== 0 && n > 0 ? { dir: pos === 1 ? 1 : -1, entryBar, entryPrice, stop, target, risk, breakevenLocked: locked, extreme } : null;
  if (pos !== 0 && n > 0) {
    const last = n - 1;
    // Market order on the final close: candle `last` has closed, so its own ATR is known.
    const sl = slipAt(last + 1);
    const px = pos === 1 ? C[last] * (1 - sl) : C[last] * (1 + sl);
    equity = equityAfterEntryFee + pos * qty * (px - entryPrice) - qty * px * fee;
    if (equity < 0) equity = 0;
    if (equity < tradeLow) tradeLow = equity;
    record(last, equity - equityBeforeEntry, 0, px, EXIT_REASON.end);
    eq[last] = equity;
    if (equity < eqLow[last]) eqLow[last] = equity;
  }

  ws.tradeCount = trades;
  ws.bars = n;
}

/* -------------------------------------------------------------------------- */
/*  Metrics                                                                   */
/* -------------------------------------------------------------------------- */

const MS_PER_YEAR = 365.25 * 86_400_000;

/** Empirical number of bars per calendar year (handles 24/7 crypto and session-based stocks alike). */
export function barsPerYear(t: Float64Array): number {
  const n = t.length;
  if (n < 2) return 252;
  const span = t[n - 1] - t[0];
  if (!(span > 0)) return 252;
  return ((n - 1) * MS_PER_YEAR) / span;
}

export function emptyMetrics(): PerformanceMetrics {
  return {
    netPnl: 0,
    roi: 0,
    cagr: 0,
    maxDrawdown: 0,
    sharpe: 0,
    sortino: 0,
    winRate: 0,
    profitFactor: 0,
    trades: 0,
    exposure: 0,
    bars: 0,
    sharpeRaw: 0,
    skew: 0,
    kurtosis: 3,
    maxConsecLosses: 0,
    payoffRatio: 0,
    breakevenWinRate: 0,
    tradeSkew: 0,
    ambiguousTrades: 0,
  };
}

/** Largest Sortino reported when a segment has gains but no losing bars at all. */
const SORTINO_CAP = 99;

/** What `segmentMetrics` reads of a run's trades. */
export type TradeLog = Pick<BacktestWorkspace, 'equityLow' | 'inMarket' | 'tradeCount'> &
  Record<'tradeEntryBar' | 'tradePnl' | 'tradeAmbiguous', ArrayLike<number>>;

/**
 * Metrics for the bars `[from, to)` of an equity curve.
 *
 * @param startEquity Equity immediately before bar `from` (the segment's capital base).
 * @param equityLow   Optional intrabar worst-case equity, used for the drawdown.
 * @param ws          Optional workspace – when provided, trade statistics are computed from
 *                    the trades opened inside the segment.
 */
export function segmentMetrics(
  equity: Float64Array,
  from: number,
  to: number,
  startEquity: number,
  periodsPerYear: number,
  ws: TradeLog | null,
  equityLow: Float64Array | null = ws ? ws.equityLow : null,
): PerformanceMetrics {
  const m = emptyMetrics();
  const bars = to - from;
  m.bars = Math.max(0, bars);
  if (bars <= 0 || !(startEquity > 0)) {
    if (!(startEquity > 0)) {
      m.roi = -100;
      m.cagr = -100;
      m.maxDrawdown = 100;
    }
    return m;
  }

  let prev = startEquity;
  let peak = startEquity;
  let maxDd = 0;
  let sum = 0;
  let sumSq = 0;
  let downSq = 0;
  let exposed = 0;
  for (let i = from; i < to; i++) {
    const value = equity[i];
    const r = prev > 0 ? value / prev - 1 : 0;
    sum += r;
    sumSq += r * r;
    if (r < 0) downSq += r * r;
    // Drawdown is measured from the highest close to the worst intrabar mark.
    const low = equityLow !== null && equityLow[i] < value ? equityLow[i] : value;
    if (peak > 0) {
      const dd = 1 - low / peak;
      if (dd > maxDd) maxDd = dd;
    }
    if (value > peak) peak = value;
    prev = value;
    if (ws !== null && ws.inMarket[i] === 1) exposed++;
  }

  const endEquity = equity[to - 1];
  const growth = endEquity / startEquity;
  const mean = sum / bars;
  const variance = Math.max(0, sumSq / bars - mean * mean);
  const std = Math.sqrt(variance);
  const downside = Math.sqrt(downSq / bars);
  const annualiser = Math.sqrt(periodsPerYear);
  const years = bars / periodsPerYear;

  // Higher moments of per-bar returns (needed by the deflated Sharpe ratio).
  if (std > 1e-12) {
    let m3 = 0;
    let m4 = 0;
    prev = startEquity;
    for (let i = from; i < to; i++) {
      const value = equity[i];
      const d = (prev > 0 ? value / prev - 1 : 0) - mean;
      m3 += d * d * d;
      m4 += d * d * d * d;
      prev = value;
    }
    m.skew = m3 / bars / (std * std * std);
    m.kurtosis = m4 / bars / (variance * variance);
  }

  m.netPnl = endEquity - startEquity;
  m.roi = (growth - 1) * 100;
  m.cagr = growth <= 0 ? -100 : years > 0 ? (Math.pow(growth, 1 / years) - 1) * 100 : m.roi;
  m.maxDrawdown = Math.min(100, maxDd * 100);
  m.sharpeRaw = std > 1e-12 ? mean / std : 0;
  m.sharpe = m.sharpeRaw * annualiser;
  m.sortino =
    downside > 1e-12
      ? Math.max(-SORTINO_CAP, Math.min(SORTINO_CAP, (mean / downside) * annualiser))
      : mean > 0
        ? SORTINO_CAP
        : 0;

  if (ws !== null) {
    let trades = 0;
    let wins = 0;
    let grossProfit = 0;
    let grossLoss = 0;
    let streak = 0;
    let worstStreak = 0;
    let ambiguous = 0;
    let pnlSum = 0;
    let pnlSq = 0;
    let pnlCube = 0;
    for (let k = 0; k < ws.tradeCount; k++) {
      const entry = ws.tradeEntryBar[k];
      if (entry < from || entry >= to) continue;
      trades++;
      const pnl = ws.tradePnl[k];
      pnlSum += pnl;
      pnlSq += pnl * pnl;
      pnlCube += pnl * pnl * pnl;
      ambiguous += ws.tradeAmbiguous[k];
      if (pnl > 0) {
        wins++;
        grossProfit += pnl;
        streak = 0;
      } else {
        grossLoss -= pnl;
        streak++;
        if (streak > worstStreak) worstStreak = streak;
      }
    }
    const losses = trades - wins;
    m.trades = trades;
    m.winRate = trades > 0 ? (wins / trades) * 100 : 0;
    m.profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0;
    m.exposure = (exposed / bars) * 100;
    m.maxConsecLosses = worstStreak;
    m.ambiguousTrades = ambiguous;
    const avgWin = wins > 0 ? grossProfit / wins : 0;
    const avgLoss = losses > 0 ? grossLoss / losses : 0;
    m.payoffRatio = avgLoss > 0 ? avgWin / avgLoss : avgWin > 0 ? Infinity : 0;
    m.breakevenWinRate = m.payoffRatio === Infinity ? 0 : m.payoffRatio > 0 ? 100 / (1 + m.payoffRatio) : 100;
    if (trades > 2) {
      const tm = pnlSum / trades;
      const tv = Math.max(0, pnlSq / trades - tm * tm);
      const ts = Math.sqrt(tv);
      if (ts > 1e-12) m.tradeSkew = (pnlCube / trades - 3 * tm * tv - tm * tm * tm) / (ts * ts * ts);
    }
  }
  return m;
}

/* -------------------------------------------------------------------------- */
/*  Buy & Hold benchmark                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Buy & Hold equity over the first `bars` candles: the whole account buys at the
 * first candle's open (paying the same fee and slippage as the strategies) and
 * is marked to market at every close.
 */
export function benchmarkEquity(
  data: { o: Float64Array; c: Float64Array },
  settings: BacktestSettings,
  bars: number = data.c.length,
): Float64Array {
  const n = Math.max(0, Math.min(bars, data.c.length));
  const equity = new Float64Array(n);
  if (n === 0) return equity;
  const entryPrice = data.o[0] * (1 + settings.slippagePct / 100);
  const units = settings.initialCapital / (entryPrice * (1 + settings.feePct / 100));
  for (let i = 0; i < n; i++) equity[i] = units * data.c[i];
  return equity;
}

