/**
 * What the strategy says about the next candle: whether an entry is already due at the next open,
 * and otherwise at which closing price the entry rule would become true. The price is found by
 * appending a trial candle and running the real rules on it, so it always agrees with the backtest.
 */

import type { Rules, Strategy } from '../types/strategy';
import type { OHLCV } from '../types/trading';
import { evaluateRules } from './backtester';
import { conditionFormula } from './describe';
import { IndicatorCache } from './indicators';
import { longestLookback } from './ruleCatalog';

export interface SideSignal {
  side: 'long' | 'short';
  /** The entry rule was true on the last closed candle. */
  now: boolean;
  /** Nearest close of the next candle that would make the rule true (null = none within reach). */
  triggerPrice: number | null;
  /** Every condition of the entry rule and whether it is true now, block by block. */
  conditions: { formula: string; met: boolean }[][];
}

/** Trial closes on each side of the last price, and how far they reach in multiples of ATR(14). */
const TRIAL_STEPS = 60;
const REACH_ATR = 6;

function lastTrue(rules: Rules, ind: IndicatorCache): boolean {
  const out = new Uint8Array(ind.n);
  evaluateRules(rules, ind, out, new Uint8Array(ind.n));
  return out[ind.n - 1] === 1;
}

export function nextSignals(data: OHLCV, strategy: Strategy): SideSignal[] {
  // Long enough for every average to settle, short enough to recalculate a hundred times.
  const keep = Math.min(data.c.length, Math.max(600, 10 * longestLookback(strategy)));
  const cut = (values: Float64Array): Float64Array => values.slice(values.length - keep);
  const recent: OHLCV = { t: cut(data.t), o: cut(data.o), h: cut(data.h), l: cut(data.l), c: cut(data.c), v: cut(data.v) };
  const ind = new IndicatorCache(recent);
  const n = recent.c.length;
  const last = recent.c[n - 1];
  const atr = ind.atr(14)[n - 1];
  const reach = Math.min(0.3 * last, REACH_ATR * (atr > 0 ? atr : last * 0.02));
  const volume = recent.v.slice(-20).reduce((sum, v) => sum + v, 0) / Math.min(20, n);

  const extend = (values: Float64Array, value: number): Float64Array => {
    const out = new Float64Array(n + 1);
    out.set(values);
    out[n] = value;
    return out;
  };
  /** The candles with one more that opens at the last close and ends at `price` on average volume. */
  const withClose = (price: number): IndicatorCache =>
    new IndicatorCache({
      t: extend(recent.t, recent.t[n - 1] + (recent.t[n - 1] - recent.t[n - 2])),
      o: extend(recent.o, last),
      h: extend(recent.h, Math.max(last, price)),
      l: extend(recent.l, Math.min(last, price)),
      c: extend(recent.c, price),
      v: extend(recent.v, volume),
    });

  const sides = (['long', 'short'] as const).flatMap((side) => {
    const rules = strategy[side]?.entry;
    return rules ? [{ side, rules, now: lastTrue(rules, ind), triggerPrice: null as number | null }] : [];
  });
  for (let k = 0; k <= TRIAL_STEPS; k++) {
    const open = sides.filter((entry) => !entry.now && entry.triggerPrice === null);
    if (open.length === 0) break;
    for (const direction of k === 0 ? [1] : [1, -1]) {
      const price = last + (direction * k * reach) / TRIAL_STEPS;
      const trial = withClose(price);
      for (const entry of open) if (entry.triggerPrice === null && lastTrue(entry.rules, trial)) entry.triggerPrice = price;
    }
  }
  for (const entry of sides) {
    if (entry.triggerPrice === null || entry.triggerPrice === last) continue;
    // Halve the last step until the price is exact: `inside` triggers, `outside` does not.
    let inside = entry.triggerPrice;
    let outside = inside - (Math.sign(inside - last) * reach) / TRIAL_STEPS;
    for (let i = 0; i < 20; i++) {
      const middle = (inside + outside) / 2;
      if (lastTrue(entry.rules, withClose(middle))) inside = middle;
      else outside = middle;
    }
    entry.triggerPrice = inside;
  }
  return sides.map(({ side, rules, now, triggerPrice }) => ({
    side,
    now,
    triggerPrice,
    conditions: rules.map((block) => block.map((condition) => ({ formula: conditionFormula(condition), met: lastTrue([[condition]], ind) }))),
  }));
}
