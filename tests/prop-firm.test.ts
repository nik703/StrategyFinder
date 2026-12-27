/** Prop firm limits: when an account is breached, and the settings that protect it. */

import { describe, expect, it } from 'vitest';
import { toOhlcv } from '../src/data/candles';
import { generateSyntheticCandles } from '../src/data/synthetic';
import { runAccount, type AccountAsset } from '../src/engine/account';
import { EXIT_REASON } from '../src/engine/backtester';
import { IndicatorCache } from '../src/engine/indicators';
import { compareRisks, firstBreach, survival, type AccountCurve } from '../src/engine/propFirm';
import type { PropRules } from '../src/engine/propLimits';
import { checkStrategy, propFirmStrategy } from '../src/engine/ruleCatalog';
import { strategyToPine } from '../src/engine/strategyPine';
import { defaultSetup, resolveSetup, settingsFor } from '../src/lib/backtestSetup';
import type { Strategy } from '../src/types/strategy';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const RULES: PropRules = { dailyPct: 5, maxPct: 10, maxFrom: 'start', closeDaily: false, protect: false };
/** Six-hour candles from midnight, as [close, low] values of a 100 account. */
const curve = (points: [close: number, low: number][], step = 6 * HOUR): AccountCurve => ({
  time: Float64Array.from(points, (_, i) => i * step),
  equity: Float64Array.from(points, ([close]) => close),
  equityLow: Float64Array.from(points, ([, low]) => low),
});

describe('firstBreach', () => {
  it('counts hitting the daily limit exactly, inside a candle, as a breach', () => {
    expect(firstBreach(curve([[100, 95.01]]), 100, RULES)).toBeNull();
    expect(firstBreach(curve([[100, 95]]), 100, RULES)).toMatchObject({ index: 0, limit: 'daily', value: 95, floor: 95 });
  });

  it('restarts the daily limit at 00:00 UTC from the value at that moment', () => {
    const days: [number, number][] = [[100, 100], [98, 98], [97, 97], [96, 96], [95, 95], [93, 93], [92.2, 92.2]];
    expect(firstBreach(curve(days), 100, RULES)).toBeNull();
    expect(firstBreach(curve(days, 3 * HOUR), 100, RULES)).toMatchObject({ index: 4, limit: 'daily' });
    // Profit made earlier the same day does not raise the daily floor, profit from the day before does.
    expect(firstBreach(curve([[104, 100], [104, 104], [104, 104], [96, 96]]), 100, RULES)).toBeNull();
    expect(firstBreach(curve([[104, 100], [104, 104], [104, 104], [104, 104], [98.5, 98.5]]), 100, RULES)).toMatchObject({ index: 4, limit: 'daily' });
  });

  it('trails the max limit only from values at 00:00 UTC when it is end-of-day trailing', () => {
    // 112 is reached during day one, but the day ends at 106: the floor becomes 96, not 102.
    const points: [number, number][] = [[104, 100], [112, 104], [109, 109], [106, 106], [103, 103], [101.5, 101.5], [101.2, 101.2], [101.1, 101.1], [98, 98], [96.5, 96.5], [96.4, 96]];
    const eod: PropRules = { ...RULES, dailyPct: 50, maxFrom: 'dayEnd' };
    expect(firstBreach(curve(points), 100, eod)).toMatchObject({ index: 10, limit: 'max', floor: 96 });
    expect(firstBreach(curve(points), 100, { ...eod, maxFrom: 'peak' })).toMatchObject({ index: 5, floor: 102 });
    expect(firstBreach(curve(points), 100, { ...eod, maxFrom: 'start' })).toBeNull();
    // A lower day end never moves the floor down again.
    expect(firstBreach(curve([[106, 100], [101, 101], [96, 96]], DAY), 100, eod)).toMatchObject({ index: 2, floor: 96 });
  });
});

describe('a prop firm setup', () => {
  const now = Date.UTC(2026, 0, 15);
  const strategy = propFirmStrategy();
  const setup = { ...defaultSetup(now), interval: '4h' as const, strategy, sizingMode: 'compound' as const, riskPct: 1, prop: RULES };
  const market = (symbol: string, riskPct = 1): AccountAsset => {
    const data = toOhlcv(generateSyntheticCandles(symbol, '4h', '5y', now));
    return { symbol, ind: new IndicatorCache(data), settings: settingsFor({ ...setup, riskPct }, symbol) };
  };
  const btc = market('BTC-USD');
  const options = { start: btc.ind.data.t[400], end: now, maxPositions: 1 };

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

  it('trades as before when neither protection is on', () => {
    expect(runAccount([btc], strategy, { ...options, prop: RULES })).toEqual(runAccount([btc], strategy, options));
  });

  it('holds nothing over 00:00 UTC with the end-of-day close', () => {
    const run = runAccount([btc], strategy, { ...options, prop: { ...RULES, closeDaily: true } });
    const { t, c } = btc.ind.data;
    expect(run.trades.filter((trade) => trade.reason === EXIT_REASON.dayEnd).length).toBeGreaterThan(20);
    for (const trade of run.trades) {
      expect(Math.floor(t[trade.exitBar] / DAY)).toBe(Math.floor(t[trade.entryBar] / DAY));
      if (trade.reason !== EXIT_REASON.dayEnd) continue;
      expect(new Date(t[trade.exitBar]).getUTCHours()).toBe(20);
      expect(Math.abs(trade.exitPrice / c[trade.exitBar] - 1)).toBeLessThan(0.01);
    }
    const total = run.trades.reduce((sum, trade) => sum + trade.pnl, 0);
    expect(total).toBeCloseTo(run.equity[run.equity.length - 1] - setup.capital, 6);
  });

  for (const maxFrom of ['start', 'dayEnd', 'peak'] as const) {
    it(`never breaches a protected account that would have been breached (${maxFrom})`, () => {
      const assets = ['BTC-USD', 'ETH-USD', 'SOL-USD'].map((symbol) => market(symbol, 4));
      const rules: PropRules = { ...RULES, dailyPct: 3, maxPct: 6, maxFrom };
      const several = { ...options, maxPositions: 3 };
      expect(firstBreach(runAccount(assets, strategy, several), setup.capital, rules)).not.toBeNull();
      const run = runAccount(assets, strategy, { ...several, prop: { ...rules, protect: true } });
      expect(firstBreach(run, setup.capital, rules)).toBeNull();
      expect(run.trades.some((trade) => trade.reason === EXIT_REASON.protect)).toBe(true);
    });
  }

  it('also protects a strategy without a stop', () => {
    const open: Strategy = { ...strategy, stop: null };
    const rules: PropRules = { ...RULES, protect: true };
    const run = runAccount([btc], open, { ...options, prop: rules });
    expect(run.trades.length).toBeGreaterThan(0);
    expect(firstBreach(run, setup.capital, rules)).toBeNull();
  });

  it('opens separate accounts to count breaches', () => {
    const window = { ...options, start: now - 100 * DAY };
    const [rate, tooLong] = survival([btc], strategy, window, RULES, [90, 200]);
    expect(tooLong).toMatchObject({ starts: 0, medianReturn: null });
    expect(rate.starts).toBeGreaterThanOrEqual(10);
    const returns: number[] = [];
    let breached = 0;
    for (let k = 0; k < rate.starts; k++) {
      const start = window.start - (window.start % DAY) + k * DAY;
      const run = runAccount([btc], strategy, { ...options, start: Math.max(start, window.start), end: start + 90 * DAY });
      if (firstBreach(run, setup.capital, RULES)) breached++;
      else returns.push((run.equity[run.equity.length - 1] / setup.capital - 1) * 100);
    }
    returns.sort((a, b) => a - b);
    expect(rate.breachedPct).toBeCloseTo((breached / rate.starts) * 100, 9);
    expect(rate.medianReturn).toBeCloseTo(returns[Math.floor(returns.length / 2)], 6);
  });

  it('breaches more often with more risk', () => {
    const [low, , high] = compareRisks([btc], strategy, options, RULES, [0.25, 1, 5], 90);
    expect(high.survival.breachedPct).toBeGreaterThan(low.survival.breachedPct);
  });

  it('exports the end-of-day close to Pine only when it is on', () => {
    const base = { name: 'x', symbol: 'BTC-USD', interval: '4h' as const, settings: btc.settings };
    expect(strategyToPine(strategy, base)).not.toContain('close_all');
    const script = strategyToPine(strategy, { ...base, closeDaily: true });
    expect(script).toContain('strategy.close_all(comment="End of day", immediately=true)');
    expect(script.indexOf('close_all')).toBeGreaterThan(script.lastIndexOf('strategy.exit('));
  });
});
