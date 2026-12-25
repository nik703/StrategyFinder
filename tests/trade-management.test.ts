/** Breakeven and trailing stops candle by candle, and the volatility and pullback indicators. */

import { describe, expect, it } from 'vitest';
import { toOhlcv } from '../src/data/candles';
import { generateSyntheticCandles } from '../src/data/synthetic';
import { BacktestWorkspace, evaluateCondition, runStrategy } from '../src/engine/backtester';
import { atr, ema, IndicatorCache, keltner, pullbackTouch, rangeExpansion, squeezeRelease } from '../src/engine/indicators';
import { mirrorCondition } from '../src/engine/ruleCatalog';
import type { Strategy } from '../src/types/strategy';
import type { BacktestSettings, Condition, OHLCV } from '../src/types/trading';

const DAY = 86_400_000;

const SETTINGS: BacktestSettings = {
  initialCapital: 10_000,
  feePct: 0,
  slippagePct: 0,
  sizing: { mode: 'full', riskPct: 2, compounding: true },
  fundingPctPerBar: 0,
};

const synthetic = (symbol: string): OHLCV =>
  toOhlcv(generateSyntheticCandles(symbol, '1d', '5y', Date.UTC(2026, 0, 15)));

/** Candles from explicit [open, high, low, close] rows. */
function candles(rows: [number, number, number, number][]): OHLCV {
  const n = rows.length;
  return {
    t: Float64Array.from({ length: n }, (_, i) => i * DAY),
    o: Float64Array.from(rows.map((r) => r[0])),
    h: Float64Array.from(rows.map((r) => r[1])),
    l: Float64Array.from(rows.map((r) => r[2])),
    c: Float64Array.from(rows.map((r) => r[3])),
    v: new Float64Array(n).fill(1000),
  };
}

/** A flat range at 100, then one breakout candle that closes at 101 (bar 20). */
function breakoutThen(after: [number, number, number, number][]): OHLCV {
  const flat: [number, number, number, number][] = Array.from({ length: 20 }, () => [100, 100.2, 99.8, 100]);
  return candles([...flat, [100, 101.1, 99.9, 101], ...after]);
}

const BREAKOUT: Condition = { ind: 'DONCHIAN', period: 5, variant: 'upper', op: 'cross_above' };

const hand = (exits: Partial<Strategy>): Strategy => ({ long: { entry: [[BREAKOUT]], exit: [] }, short: null, stop: null, target: null, trailing: null, breakevenR: null, timeStop: null, ...exits });

describe('trade management', () => {
  it('moves the stop to the entry price once the trade has been 1R in profit (breakeven lock)', () => {
    // Entry at 101 (open of bar 21); 2% stop = 98.98 (1R = 2.02); bar 21 reaches 103.5 > 101 + 1R.
    const data = breakoutThen([
      [101, 103.5, 100.8, 103],
      [103, 103.1, 100.5, 100.7], // dips to 100.5: below the breakeven stop (101), above the original stop
      [100.7, 100.9, 99.5, 100],
    ]);
    const exit: Partial<Strategy> = { stop: { kind: 'percent', pct: 2 }, target: { kind: 'percent', pct: 10 } };
    const settings = SETTINGS;
    const ind = new IndicatorCache(data);
    const ws = new BacktestWorkspace(data.c.length);

    runStrategy(ind, hand({ ...exit, breakevenR: 1 }), settings, ws);
    expect(ws.tradeCount).toBe(1);
    expect(ws.tradeEntryBar[0]).toBe(21);
    expect(ws.tradeExitBar[0]).toBe(22);
    expect(ws.tradePnl[0]).toBeCloseTo(0, 9); // out at the entry price: neither won nor lost
    // Without the lock the same trade rides out the dip and is still open at the end.
    runStrategy(ind, hand({ ...exit, breakevenR: null }), settings, ws);
    expect(ws.tradeExitBar[0]).toBe(data.c.length - 1);

    // While the trade is open the workspace reports 1R and the lock state.
    runStrategy(ind, hand({ ...exit, breakevenR: 1 }), settings, ws, 22);
    expect(ws.openPosition?.risk).toBeCloseTo(2.02, 9);
    expect(ws.openPosition?.breakevenLocked).toBe(true);
    expect(ws.openPosition?.stop).toBeCloseTo(101, 9);
  });

  it('does not lock below +1R, and never lowers a trailing stop that is already above the entry', () => {
    const data = breakoutThen([
      [101, 102.9, 100.8, 102.5], // +1.9: short of 1R (2.02)
      [102.5, 102.6, 99.5, 99.8], // dips under the entry: no lock, so no exit at 101
      [99.8, 100, 99.4, 99.6],
    ]);
    const settings = SETTINGS;
    const ws = new BacktestWorkspace(data.c.length);
    runStrategy(new IndicatorCache(data), hand({ stop: { kind: 'percent', pct: 2 }, target: { kind: 'percent', pct: 10 }, breakevenR: 1 }), settings, ws, 23);
    expect(ws.openPosition?.breakevenLocked).toBe(false);
    expect(ws.openPosition?.stop).toBeCloseTo(98.98, 9);

    // Trailing + breakeven: the stop only ever ratchets up, and after the lock it is at least the entry.
    const rising = Array.from({ length: 40 }, (_, i): [number, number, number, number] => {
      const c = 101 + i * 1.2;
      return [c - 1, c + 0.6, c - 1.4, c];
    });
    const trend = breakoutThen(rising);
    const trailExit: Partial<Strategy> = { stop: { kind: 'atr', period: 14, mult: 2 }, trailing: { period: 14, mult: 2 }, breakevenR: 1 };
    const ind = new IndicatorCache(trend);
    const a = atr(trend.h, trend.l, trend.c, 14);
    let previous = -Infinity;
    for (let bars = 23; bars <= trend.c.length; bars++) {
      runStrategy(ind, hand(trailExit), settings, ws, bars);
      const open = ws.openPosition;
      expect(open).not.toBeNull();
      if (!open) break;
      expect(open.stop).toBeGreaterThanOrEqual(previous - 1e-9);
      previous = open.stop;
      if (open.breakevenLocked) expect(open.stop).toBeGreaterThanOrEqual(open.entryPrice);
      // The trail is the highest high since entry minus 2 ATR of the last closed candle (or higher).
      let peak = open.entryPrice;
      for (let i = open.entryBar; i < bars; i++) peak = Math.max(peak, trend.h[i]);
      expect(open.stop).toBeGreaterThanOrEqual(peak - 2 * a[bars - 1] - 1e-9);
    }
  });
});

describe('volatility and pullback primitives', () => {
  it('computes the Keltner channel as EMA ± mult × ATR', () => {
    const data = synthetic('SOL-USD');
    const kc = keltner(data.h, data.l, data.c, 20, 1.5);
    const mid = ema(data.c, 20);
    const a = atr(data.h, data.l, data.c, 20);
    for (const i of [30, 400, 1500]) {
      expect(kc.middle[i]).toBeCloseTo(mid[i], 9);
      expect(kc.upper[i] - kc.middle[i]).toBeCloseTo(1.5 * a[i], 9);
      expect(kc.middle[i] - kc.lower[i]).toBeCloseTo(1.5 * a[i], 9);
    }
  });

  it('fires a squeeze release when the Bollinger bands leave a Keltner channel they were inside', () => {
    // 40 candles of a quiet trend (bands inside the channel), then a violent breakout.
    const rows: [number, number, number, number][] = [];
    for (let i = 0; i < 40; i++) {
      const c = 100 + i * 0.05;
      rows.push([c - 0.05, c + 0.6, c - 0.6, c]);
    }
    rows.push([102, 108, 101.9, 107.5]);
    const data = candles(rows);
    const s = squeezeRelease(data.h, data.l, data.c, 20, 1.5);
    const fired = [...s.keys()].filter((i) => s[i] !== 0 && s[i] === s[i]);
    expect(fired).toEqual([40]);
    expect(s[40]).toBe(1); // released upwards, above the basis
    // The rule's condition fires on exactly that candle, and its mirror on none.
    const ind = new IndicatorCache(data);
    const out = new Uint8Array(rows.length);
    evaluateCondition({ ind: 'SQUEEZE', period: 20, mult: 1.5, op: 'gt', level: 0.5 }, ind, out);
    expect([...out.keys()].filter((i) => out[i] === 1)).toEqual([40]);
    evaluateCondition(mirrorCondition({ ind: 'SQUEEZE', period: 20, mult: 1.5, op: 'gt', level: 0.5 }), ind, out);
    expect(out.every((v) => v === 0)).toBe(true);
  });

  it('flags range-expansion candles and pullbacks that hold their average', () => {
    const rows: [number, number, number, number][] = Array.from({ length: 30 }, () => [100, 100.5, 99.5, 100]);
    rows.push([100, 104, 99.8, 103.8]); // true range 4.2 vs ATR ≈ 1: an up expansion
    rows.push([103.8, 104, 99, 99.2]); // true range 5 vs ATR ≈ 1.1: a down expansion
    const data = candles(rows);
    const rx = rangeExpansion(data.h, data.l, data.c, 14, 2);
    expect(rx[30]).toBe(1);
    expect(rx[31]).toBe(-1);
    expect(rx[20]).toBe(0);

    const ma = Float64Array.from({ length: 4 }, () => 100);
    const touch = pullbackTouch(ma, Float64Array.from([101, 101, 100.5, 99.8]), Float64Array.from([99.5, 100.4, 99.9, 99]), Float64Array.from([100.6, 100.9, 99.7, 99.5]));
    // Dipped to the average and closed above it; stayed above it; rallied to it and closed below; below all candle.
    expect([...touch]).toEqual([1, 0, -1, 0]);
  });
});
