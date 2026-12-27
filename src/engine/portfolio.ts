/**
 * Several markets traded with one strategy from one shared account.
 *
 * Every market follows the rules of `simulate` in `backtester.ts` (signals on the close, fills at that
 * market's next open, stop before target, levels updated after the close); with a single market the
 * trades and the equity curve are the same. What is added here is the sharing. The candles are walked
 * over the union of the markets' open times, and at each time:
 *
 *   1. exits at the open: signals, reversals, time stops and gaps through a stop;
 *   2. entries at the open, in the order of the asset list while slots are free. They are sized on the
 *      account marked at this open, so nothing that happens later in the candle can pay for them;
 *   3. stops and targets inside the candle. A gap through a TARGET is settled here too: its price is
 *      the open, but whether the stop is assumed to come first is only known from the whole candle;
 *   4. the mark to market at the close. A market without a candle keeps its last close.
 *
 * For a prop firm account two more things can happen. `protect`: between 2 and 3 the stops of the open
 * positions are pulled in until all of them together cannot lose more than what is left above the
 * account's limits, and an entry is sized to fit in there as well. `closeDaily`: positions that survive
 * the last candle of a UTC day are closed at its close.
 *
 * With a `payout` rule money leaves the account after the mark at the close, once no trade is open.
 *
 * A market whose data ends early holds its position (and its slot) at the last close until the end of the test.
 */

import type { Strategy } from '../types/strategy';
import type { BacktestSettings } from '../types/trading';
import { barRange, type AccountAsset, type AccountOptions, type AccountRun, type AccountTrade } from './account';
import { BacktestWorkspace, EXIT_REASON, fillSlippage, planStrategy } from './backtester';
import type { IndicatorCache } from './indicators';
import { dayOf, LimitTracker, payoutFrom } from './propLimits';

/** An entry is skipped when less than this part of its full share of the account is still free. */
const MIN_ROOM = 0.01;
/** Protected accounts stay this part of the account size above their limits, for slippage and gaps, */
const PROTECT_BUFFER = 0.005;
/** and open nothing with less than this part left to lose. */
const PROTECT_MIN = 0.0025;

/** One market: its signals and level inputs, where the walk is, and its position. */
interface Market {
  index: number;
  ind: IndicatorCache;
  settings: BacktestSettings;
  fee: number;
  funding: number;
  borrow: number;
  /** Signals with conflicts resolved; all zero for a side or an exit the strategy does not have. */
  goLong: Uint8Array;
  goShort: Uint8Array;
  exitLong: Uint8Array;
  exitShort: Uint8Array;
  stopAtr: Float64Array | null;
  targetAtr: Float64Array | null;
  trailAtr: Float64Array | null;
  /** Next candle to trade, and the end of the traded range. */
  bar: number;
  to: number;
  /** Whether the market has a candle at the current time. */
  open: boolean;

  /** +1 long, −1 short, 0 flat. The fields below only mean something while a position is open. */
  pos: number;
  qty: number;
  entryPrice: number;
  entryBar: number;
  accountBefore: number;
  /** Entry fee and funding paid so far (≤ 0). */
  carry: number;
  stop: number;
  /** Tighter stop of a protected account for this candle (∓Infinity = none). */
  guard: number;
  target: number;
  entryStop: number;
  entryTarget: number;
  /** 1R: the initial stop distance. */
  risk: number;
  locked: boolean;
  extreme: number;
  /** Worst open result of the trade (≤ 0). */
  tradeLow: number;
  /** Latest known price. */
  mark: number;

  /** This candle: the result booked at its open, and the worst total result inside it. */
  booked: number;
  low: number;
  /** Direction that may not be entered at this open (2 = neither). */
  blocked: number;
}

/** Signals of one asset with conflicts resolved. A signal only depends on candles up to its own. */
export type MarketSignals = Pick<Market, 'goLong' | 'goShort' | 'exitLong' | 'exitShort'>;

/** Signals of every asset before `end`. Runs that end no later can share them. */
export const prepareSignals = (assets: readonly AccountAsset[], strategy: Strategy, end: number): MarketSignals[] => assets.map(({ ind }) => signalsOf(ind, strategy, end));

function signalsOf(ind: IndicatorCache, strategy: Strategy, end: number): MarketSignals {
  const [, to] = barRange(ind.data.t, -Infinity, end);
  const ws = new BacktestWorkspace(to);
  planStrategy(ind, strategy, ws, to);
  const { goLong, goShort, exitLong, exitShort } = ws;
  // An entry needs the opposite entry and its own side's exit to be silent (as in `simulate`).
  for (let i = 0; i < to; i++) {
    const long = goLong[i];
    const short = goShort[i];
    if (long === 0 && short === 0) continue;
    goLong[i] = long === 1 && short === 0 && exitLong[i] === 0 ? 1 : 0;
    goShort[i] = short === 1 && long === 0 && exitShort[i] === 0 ? 1 : 0;
  }
  return { goLong, goShort, exitLong, exitShort };
}

/** One asset at the start of the test, with its signals and level inputs. */
function prepare({ ind, settings }: AccountAsset, index: number, spec: Strategy, { start, end }: AccountOptions, signals: MarketSignals): Market {
  const [from, to] = barRange(ind.data.t, start, end);
  const trailAtr = spec.trailing ? ind.atr(spec.trailing.period) : null;
  return {
    index,
    ind,
    settings,
    fee: settings.feePct / 100,
    funding: settings.fundingPctPerBar / 100,
    borrow: (settings.borrowPctPerBar ?? 0) / 100,
    ...signals,
    // Without a stop of its own, a trailing stop starts at its own distance.
    stopAtr: spec.stop === null ? trailAtr : spec.stop.kind === 'atr' ? ind.atr(spec.stop.period) : null,
    targetAtr: spec.target?.kind === 'atr' ? ind.atr(spec.target.period) : null,
    trailAtr,
    bar: from,
    to,
    open: false,
    pos: 0,
    qty: 0,
    entryPrice: 0,
    entryBar: 0,
    accountBefore: 0,
    carry: 0,
    stop: 0,
    guard: 0,
    target: 0,
    entryStop: 0,
    entryTarget: 0,
    risk: 0,
    locked: false,
    extreme: 0,
    tradeLow: 0,
    mark: 0,
    booked: 0,
    low: 0,
    blocked: 0,
  };
}

/** Result of the open position at `price`, before exit costs. */
const openPnl = (m: Market, price: number): number => m.carry + m.pos * m.qty * (price - m.entryPrice);

/** Whether candle `i` is its market's last one of a UTC day. */
function endsDay({ ind }: Market, i: number): boolean {
  const { t } = ind.data;
  // Trading hours are known in advance, so the time (not the price) of the next candle may be used.
  const next = i + 1 < t.length ? t[i + 1] : 2 * t[i] - t[i - 1];
  return dayOf(next) !== dayOf(t[i]);
}

const level = (value: number): number | null => (Number.isFinite(value) ? value : null);

/** Losses cannot take the account below zero: give `excess` back to `trades` in proportion to their losses. */
function forgive(trades: AccountTrade[], excess: number): void {
  const losses = trades.reduce((sum, trade) => sum + Math.max(0, -trade.pnl), 0);
  for (const trade of trades) {
    trade.pnl += excess * (losses > 0 ? Math.max(0, -trade.pnl) / losses : 1 / trades.length);
    trade.mae = Math.max(trade.mae, -1);
  }
}

export function runPortfolio(assets: readonly AccountAsset[], strategy: Strategy, options: AccountOptions, signals: readonly MarketSignals[] = prepareSignals(assets, strategy, options.end)): AccountRun {
  if (assets.length === 0) throw new Error('Pick at least one market to test.');
  const markets = assets.map((asset, index) => prepare(asset, index, strategy, options, signals[index]));
  const { initialCapital, sizing } = assets[0].settings;
  const slots = Math.max(1, Math.floor(options.maxPositions));
  const riskFrac = sizing.riskPct / 100;

  const { stop: stopSpec, target: targetSpec, trailing, breakevenR } = strategy;
  const hasStop = stopSpec !== null || trailing !== null;
  const stopMult = stopSpec === null ? (trailing?.mult ?? 0) : stopSpec.kind === 'atr' ? stopSpec.mult : 0;
  const stopPct = stopSpec?.kind === 'percent' ? stopSpec.pct / 100 : 0;
  const targetMult = targetSpec?.kind === 'atr' ? targetSpec.mult : 0;
  const targetPct = targetSpec?.kind === 'percent' ? targetSpec.pct / 100 : 0;
  const maxBars = strategy.timeStop ?? 0;

  const size = markets.reduce((sum, m) => sum + m.to - m.bar, 0);
  const time = new Float64Array(size);
  const equity = new Float64Array(size);
  const equityLow = new Float64Array(size);
  const inMarket = new Uint8Array(size);
  const levels = options.levels
    ? assets.map(({ ind }) => ({ stop: new Float64Array(ind.n).fill(NaN), target: new Float64Array(ind.n).fill(NaN) }))
    : null;
  const trades: AccountTrade[] = [];

  const prop = options.prop ?? null;
  const limits = prop?.protect ? new LimitTracker(prop, initialCapital) : null;
  let frozenAt: number | null = null;
  const payout = options.payout ?? null;
  const payouts: AccountRun['payouts'] = [];

  /** Account value without the results of the open positions. */
  let settled = initialCapital;
  let positions = 0;

  const accountValue = (): number => {
    let value = settled;
    for (const m of markets) if (m.pos !== 0) value += openPnl(m, m.mark);
    return value;
  };

  /** Close a position at `price` (slippage included) and return its net result. */
  const close = (m: Market, bar: number, price: number, reason: number, ambiguous = false, feeRate = m.fee): number => {
    const pnl = openPnl(m, price) - m.qty * price * feeRate;
    settled += pnl;
    trades.push({
      asset: m.index,
      dir: m.pos === 1 ? 1 : -1,
      entryBar: m.entryBar,
      exitBar: bar,
      entryPrice: m.entryPrice,
      exitPrice: price,
      stop: level(m.entryStop),
      target: level(m.entryTarget),
      reason,
      ambiguous,
      pnl,
      accountBefore: m.accountBefore,
      exposure: Math.min(1, (m.qty * m.entryPrice) / m.accountBefore),
      mae: Math.min(0, m.tradeLow, pnl) / m.accountBefore,
    });
    m.pos = 0;
    positions--;
    return pnl;
  };

  /** What closing `m` at its stop would cost from its latest price, exit fee included. Without a stop: all of it. */
  const lossAtStop = (m: Market): number => {
    const price = hasStop ? m.stop : m.mark * (1 - m.pos);
    return Math.max(0, m.pos * m.qty * (m.mark - price)) + m.qty * price * m.fee;
  };

  /** What a protected account can still lose if nothing else goes wrong. */
  const spare = (account: number, floor: number): number => account - floor - PROTECT_BUFFER * initialCapital;

  /** Pull the stops in so that all of them together stay above the limits of a protected account. */
  const guardStops = (tracker: LimitTracker): void => {
    const held = markets.filter((m) => m.pos !== 0);
    const atRisk = held.reduce((sum, m) => sum + lossAtStop(m), 0);
    const allowed = Math.max(0, spare(accountValue(), Math.max(tracker.dailyFloor, tracker.maxFloor)));
    const factor = atRisk > allowed ? allowed / atRisk : 1;
    for (const m of held) {
      const distance = m.mark - (hasStop ? m.stop : m.mark * (1 - m.pos));
      m.guard = factor < 1 ? m.mark - distance * factor : -m.pos * Infinity;
      if (levels && m.open && factor < 1) levels[m.index].stop[m.bar] = m.guard;
    }
  };

  /** Price of a fill that closes the position during candle `bar`. */
  const exitFill = (m: Market, bar: number, price: number): number => price * (1 - m.pos * fillSlippage(m.settings, m.ind, bar - 1));

  const recordLevels = (m: Market, bar: number): void => {
    if (!levels) return;
    levels[m.index].stop[bar] = level(m.stop) ?? NaN;
    levels[m.index].target[bar] = level(m.target) ?? NaN;
  };

  /** Step 1: whatever closes a position at the open. */
  const exitAtOpen = (m: Market): void => {
    const i = m.bar;
    const p = i - 1; // signal candle
    const { o: O, h: H, l: L } = m.ind.data;
    const o = O[i];
    recordLevels(m, i);
    const long = m.pos === 1;
    const timedOut = maxBars > 0 && i - m.entryBar >= maxBars;
    const reversed = (long ? m.goShort[p] : m.goLong[p]) === 1;
    if (timedOut || reversed || (long ? m.exitLong[p] : m.exitShort[p]) === 1) {
      // A pure time stop does not re-enter the same side at the same open.
      m.blocked = timedOut ? m.pos : 0;
      m.booked = close(m, i, exitFill(m, i, o), reversed ? EXIT_REASON.reversal : timedOut ? EXIT_REASON.time : EXIT_REASON.signal);
    } else if (long ? o <= m.stop : o >= m.stop) {
      // The rest of the candle is only read to flag that it touched the target as well.
      m.blocked = 2;
      m.booked = close(m, i, exitFill(m, i, o), EXIT_REASON.stop, long ? H[i] >= m.target : L[i] <= m.target);
    } else {
      return;
    }
    m.low = m.booked;
  };

  /** Step 2: open a position in direction `dir` at the open, if the account has room for it. */
  const enter = (m: Market, dir: 1 | -1): void => {
    const i = m.bar;
    const p = i - 1;
    // ATR-based levels need a valid ATR on the signal candle.
    if ((m.stopAtr && !(m.stopAtr[p] > 0)) || (m.targetAtr && !(m.targetAtr[p] > 0))) return;
    const account = accountValue();
    if (!(account > 0)) return;
    let room = account;
    for (const other of markets) if (other.pos !== 0) room -= other.qty * other.mark;
    const share = account / slots;
    if (room < share * MIN_ROOM) return;

    const px = m.mark * (1 + dir * fillSlippage(m.settings, m.ind, p));
    const stopDist = m.stopAtr ? stopMult * m.stopAtr[p] : px * stopPct;
    let notional = Math.min(share, room);
    if (sizing.mode === 'risk' && stopDist > 0) {
      const riskCapital = sizing.compounding ? account : initialCapital;
      notional = Math.min(notional, (riskCapital * riskFrac * px) / stopDist);
    }
    if (limits) {
      const left = spare(account, Math.max(limits.dailyFloor, limits.maxFloor)) - markets.reduce((sum, other) => sum + (other.pos !== 0 ? lossAtStop(other) : 0), 0);
      if (left < PROTECT_MIN * initialCapital) {
        if (frozenAt === null && spare(account, limits.maxFloor) < PROTECT_MIN * initialCapital) frozenAt = m.ind.data.t[i];
        return;
      }
      frozenAt = null;
      // Loss per unit of money put in: the way to the stop and both fees.
      const lossShare = (hasStop ? stopDist / px : 1) + 2 * m.fee;
      notional = Math.min(notional, left / lossShare);
    }
    m.pos = dir;
    m.qty = notional / (px * (1 + m.fee));
    m.entryPrice = px;
    m.entryBar = i;
    m.accountBefore = account;
    m.carry = -m.qty * px * m.fee;
    m.stop = hasStop ? px - dir * stopDist : -dir * Infinity;
    m.target = m.targetAtr ? px + dir * targetMult * m.targetAtr[p] : targetPct > 0 ? px * (1 + dir * targetPct) : dir * Infinity;
    m.guard = -dir * Infinity;
    m.entryStop = m.stop;
    m.entryTarget = m.target;
    m.risk = stopDist;
    m.locked = false;
    m.extreme = px;
    m.tradeLow = m.carry;
    // The account stood at its value before the entry at this open.
    m.low = m.booked;
    positions++;
    recordLevels(m, i);
  };

  /** Step 3: stop and target inside the candle; a position that survives gets its next levels and costs. */
  const tradeCandle = (m: Market): void => {
    const i = m.bar;
    const { o: O, h: H, l: L, c: C } = m.ind.data;
    const o = O[i];
    const long = m.pos === 1;
    // The candle's extremes for and against the position.
    const best = long ? H[i] : L[i];
    const adverse = long ? L[i] : H[i];
    const guarded = long ? m.guard > m.stop : m.guard < m.stop;
    const stop = guarded ? m.guard : m.stop;
    const hitStop = long ? adverse <= stop : adverse >= stop;
    const hitTarget = long ? best >= m.target : best <= m.target;
    if (hitStop) {
      const px = long ? Math.min(o, stop) : Math.max(o, stop);
      m.low = Math.min(m.low, m.booked + close(m, i, exitFill(m, i, px), guarded ? EXIT_REASON.protect : EXIT_REASON.stop, hitTarget));
      return;
    }
    // A target may still have been reached after the worst price of the candle.
    const worst = openPnl(m, adverse);
    m.tradeLow = Math.min(m.tradeLow, worst);
    m.low = Math.min(m.low, m.booked + worst);
    if (hitTarget) {
      const px = long ? Math.max(o, m.target) : Math.min(o, m.target);
      m.low = Math.min(m.low, m.booked + close(m, i, exitFill(m, i, px), EXIT_REASON.target));
      return;
    }
    if (prop?.closeDaily && endsDay(m, i)) {
      // A market order at the close: this candle's own ATR is known.
      m.low = Math.min(m.low, m.booked + close(m, i, exitFill(m, i + 1, C[i]), EXIT_REASON.dayEnd));
      return;
    }
    if (breakevenR !== null && !m.locked && m.risk > 0) {
      const trigger = m.entryPrice + m.pos * breakevenR * m.risk;
      if (long ? best >= trigger : best <= trigger) {
        m.locked = true;
        m.stop = long ? Math.max(m.stop, m.entryPrice) : Math.min(m.stop, m.entryPrice);
      }
    }
    if (m.trailAtr && trailing) {
      const atr = m.trailAtr[i];
      if (atr === atr) {
        m.extreme = long ? Math.max(m.extreme, best) : Math.min(m.extreme, best);
        const next = m.extreme - m.pos * trailing.mult * atr;
        m.stop = long ? Math.max(m.stop, next) : Math.min(m.stop, next);
      }
    }
    m.carry -= m.qty * C[i] * (long ? m.funding : m.funding + m.borrow);
  };

  let n = 0;
  for (;;) {
    let now = Infinity;
    for (const m of markets) if (m.bar < m.to && m.ind.data.t[m.bar] < now) now = m.ind.data.t[m.bar];
    if (now === Infinity) break;

    limits?.open(now);
    const settledBefore = settled;
    const closedBefore = trades.length;
    for (const m of markets) {
      m.open = m.bar < m.to && m.ind.data.t[m.bar] === now;
      m.booked = 0;
      m.blocked = 0;
      if (m.open) m.mark = m.ind.data.o[m.bar];
      // A held position only counts at its worst mark of this candle, or at its last close while its market is shut.
      m.low = m.pos === 0 ? 0 : m.open ? Infinity : openPnl(m, m.mark);
    }

    for (const m of markets) if (m.open && m.pos !== 0) exitAtOpen(m);

    for (const m of markets) {
      if (positions >= slots) break;
      if (!m.open || m.pos !== 0 || m.bar === 0 || m.blocked === 2) continue;
      const dir = m.goLong[m.bar - 1] === 1 ? 1 : m.goShort[m.bar - 1] === 1 ? -1 : 0;
      if (dir !== 0 && dir !== m.blocked) enter(m, dir);
    }

    if (limits && positions > 0) guardStops(limits);

    let low = settledBefore;
    for (const m of markets) {
      if (m.open) {
        if (m.pos !== 0) tradeCandle(m);
        m.mark = m.ind.data.c[m.bar];
        m.bar++;
      }
      low += m.low;
    }

    let value = accountValue();
    if (positions > 0 && value <= 0) {
      // Wiped out (only reachable through an extreme gap): everything ends at the latest close.
      for (const m of markets) if (m.pos !== 0) close(m, m.bar - 1, m.mark, EXIT_REASON.wipedOut, false, 0);
      forgive(trades.slice(closedBefore), -value);
      settled = 0;
      value = 0;
    }
    if (payout?.closeTrades && positions > 0 && value - initialCapital >= payout.trigger && markets.every((m) => m.pos === 0 || m.open)) {
      // Market orders at the close: those candles have closed, so their own ATR is known.
      for (const m of markets) if (m.pos !== 0) close(m, m.bar - 1, exitFill(m, m.bar, m.mark), EXIT_REASON.payout);
      value = settled;
    }
    limits?.close(value);
    time[n] = now;
    equity[n] = value;
    equityLow[n] = Math.min(Math.max(0, low), value);
    inMarket[n] = positions > 0 ? 1 : 0;
    if (payout && positions === 0) {
      // Closing trades for a payout costs a little, so then the profit may end just below the trigger.
      const requested = settled - initialCapital >= payout.trigger || (trades.length > closedBefore && trades[trades.length - 1].reason === EXIT_REASON.payout);
      const amount = requested ? payoutFrom(settled - initialCapital, payout) : 0;
      if (amount > 0) {
        settled -= amount;
        limits?.withdraw(amount);
        payouts.push({ index: n, time: now, amount });
      }
    }
    n++;
  }

  if (positions > 0) {
    // Market orders on the final close: those candles have closed, so their own ATR is known.
    const closedBefore = trades.length;
    for (const m of markets) if (m.pos !== 0) close(m, m.bar - 1, exitFill(m, m.bar, m.mark), EXIT_REASON.end);
    if (settled < 0) {
      forgive(trades.slice(closedBefore), -settled);
      settled = 0;
    }
    equity[n - 1] = settled;
    equityLow[n - 1] = Math.min(equityLow[n - 1], settled);
  }

  const exitTime = (trade: AccountTrade): number => assets[trade.asset].ind.data.t[trade.exitBar];
  trades.sort((a, b) => exitTime(a) - exitTime(b) || a.asset - b.asset);
  return {
    time: time.slice(0, n),
    equity: equity.slice(0, n),
    equityLow: equityLow.slice(0, n),
    inMarket: inMarket.slice(0, n),
    trades,
    levels,
    payouts,
    frozenAt,
  };
}
