/** Prop firm limits: when an account is breached, and what the settings change. */

import { describe, expect, it } from 'vitest';
import { toOhlcv } from '../src/data/candles';
import { generateSyntheticCandles } from '../src/data/synthetic';
import { runAccount } from '../src/engine/account';
import { IndicatorCache } from '../src/engine/indicators';
import { compareRisks, firstBreach, survival, type AccountCurve, type PropRules } from '../src/engine/propFirm';
import { checkStrategy, propFirmStrategy } from '../src/engine/ruleCatalog';
import { defaultSetup, resolveSetup, settingsFor } from '../src/lib/backtestSetup';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const RULES: PropRules = { dailyPct: 5, maxPct: 10, trailing: false };
/** Six-hour candles from midnight, as [close, low] values of a 100 account. */
const curve = (points: [close: number, low: number][], step = 6 * HOUR): AccountCurve => ({
  time: Float64Array.from(points, (_, i) => i * step),
  equity: Float64Array.from(points, ([close]) => close),
  equityLow: Float64Array.from(points, ([, low]) => low),
});

describe('firstBreach', () => {
  it('counts hitting the daily limit exactly, inside a candle, as a breach', () => {
    expect(firstBreach(curve([[100, 95.01]]), 100, RULES)).toBeNull();
    expect(firstBreach(curve([[100, 95]]), 100, RULES)).toMatchObject({ index: 0, limit: 'daily', lossPct: expect.closeTo(5, 9) });
  });

  it('restarts the daily limit at 00:00 UTC from the value at that moment', () => {
    // 4% down on day one and 4% more on day two: no single day loses 5%.
    const days: [number, number][] = [[100, 100], [98, 98], [97, 97], [96, 96], [95, 95], [93, 93], [92.2, 92.2]];
    expect(firstBreach(curve(days), 100, RULES)).toBeNull();
    // The same losses within one day do breach.
    expect(firstBreach(curve(days, 3 * HOUR), 100, RULES)).toMatchObject({ index: 4, limit: 'daily' });
    // Profit made earlier the same day does not raise the daily floor, profit from the day before does.
    expect(firstBreach(curve([[104, 100], [104, 104], [104, 104], [96, 96]]), 100, RULES)).toBeNull();
    expect(firstBreach(curve([[104, 100], [104, 104], [104, 104], [104, 104], [98.5, 98.5]]), 100, RULES)).toMatchObject({ index: 4, limit: 'daily' });
  });

  it('measures the max limit from the starting balance or from the highest value', () => {
    const slow: [number, number][] = [[104, 100], [108, 104], [105, 105], [102, 102], [99, 99], [96.5, 96.5]];
    expect(firstBreach(curve(slow, DAY), 100, RULES)).toBeNull();
    expect(firstBreach(curve(slow, DAY), 100, { ...RULES, trailing: true })).toMatchObject({ index: 5, limit: 'max' });
    const loss: [number, number][] = [[97, 97], [94, 94], [91, 91], [90.5, 90]];
    expect(firstBreach(curve(loss, DAY), 100, RULES)).toMatchObject({ index: 3, limit: 'max', lossPct: expect.closeTo(10, 9) });
  });

  it('opens a new account of the full size at a later start', () => {
    const points: [number, number][] = [[200, 100], [200, 200], [191, 191], [184, 184]];
    expect(firstBreach(curve(points, DAY), 100, RULES, 1)).toBeNull();
    // Without compounding a loss of 9 in money is 9% of a new account of 100.
    expect(firstBreach(curve(points, DAY), 100, RULES, 1, 4, false)).toMatchObject({ index: 2, limit: 'daily' });
  });
});

describe('survival', () => {
  it('counts breached accounts over every start day with enough future', () => {
    const points: [number, number][] = [[100, 100], [100, 100], [94, 94], [94, 94], [95, 94], [96, 95]];
    const rate = survival(curve(points, DAY), 100, RULES, 2);
    // Starts on days 0 to 4; those of days 1 and 2 see the 6% day.
    expect(rate.starts).toBe(5);
    expect(rate.breachedPct).toBeCloseTo(40, 9);
    expect(rate.dailyPct).toBeCloseTo(40, 9);
    expect(rate.medianReturn).toBeCloseTo((95 / 94 - 1) * 100, 9);
  });
});

describe('a prop firm setup', () => {
  const now = Date.UTC(2026, 0, 15);
  const strategy = propFirmStrategy();
  const setup = { ...defaultSetup(now), interval: '4h' as const, strategy, sizingMode: 'compound' as const, riskPct: 1, prop: RULES };

  it('starts from a valid strategy that trades both ways with a stop', () => {
    expect(checkStrategy(strategy).errors).toEqual([]);
    expect(strategy.short?.entry[0]).toMatchObject([{ op: 'cross_below' }, { op: 'lt' }]);
    expect(strategy.stop).not.toBeNull();
  });

  it('charges funding on long-only crypto as well, because the positions are perpetuals', () => {
    const longOnly = { ...setup, strategy: { ...strategy, short: null } };
    expect(settingsFor(longOnly, 'BTC-USD').fundingPctPerBar).toBeGreaterThan(0);
    expect(settingsFor({ ...longOnly, prop: null }, 'BTC-USD').fundingPctPerBar).toBe(0);
    expect(resolveSetup({ ...setup, prop: { ...RULES, dailyPct: 0 } }, now).ok).toBe(false);
  });

  it('breaches more often with more risk, and agrees with a run at that risk', () => {
    const data = toOhlcv(generateSyntheticCandles('BTC-USD', '4h', '5y', now));
    const assets = [{ symbol: 'BTC-USD', ind: new IndicatorCache(data), settings: settingsFor(setup, 'BTC-USD') }];
    const options = { start: data.t[400], end: now, maxPositions: 1 };
    const levels = compareRisks(assets, strategy, options, RULES, [0.25, 1, 5], 90);
    const run = runAccount(assets, strategy, options);
    expect(levels[1].survival).toEqual(survival(run, setup.capital, RULES, 90));
    expect(levels[1].breach).toEqual(firstBreach(run, setup.capital, RULES));
    expect(levels[0].survival.breachedPct).toBeLessThanOrEqual(levels[1].survival.breachedPct);
    expect(levels[2].survival.breachedPct).toBeGreaterThan(levels[0].survival.breachedPct);
  });
});
