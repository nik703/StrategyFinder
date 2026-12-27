/** Prop firm limits: when an account is breached, and the settings that protect it. */

import { describe, expect, it } from 'vitest';
import { toOhlcv } from '../src/data/candles';
import { generateSyntheticCandles } from '../src/data/synthetic';
import { runAccount, type AccountAsset } from '../src/engine/account';
import { EXIT_REASON } from '../src/engine/backtester';
import { IndicatorCache } from '../src/engine/indicators';
import { accountEnd, compareRisks, propOutlook, survival, type AccountCurve } from '../src/engine/propFirm';
import { payoutFrom, type PayoutRule, type PropRules } from '../src/engine/propLimits';
import { checkStrategy, propFirmStrategy } from '../src/engine/ruleCatalog';
import { strategyToPine } from '../src/engine/strategyPine';
import { breakoutTurbo, defaultSetup, resolveSetup, settingsFor } from '../src/lib/backtestSetup';
import type { Strategy } from '../src/types/strategy';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const RULES: PropRules = { dailyPct: 5, maxPct: 10, maxFrom: 'start', targets: [], payout: null, closeDaily: false, protect: false };
/** Six-hour candles from midnight, as [close, low] values of a 100 account. */
const curve = (points: [close: number, low: number][], step = 6 * HOUR): AccountCurve => ({
  time: Float64Array.from(points, (_, i) => i * step),
  equity: Float64Array.from(points, ([close]) => close),
  equityLow: Float64Array.from(points, ([, low]) => low),
});

describe('accountEnd', () => {
  it('counts hitting the daily limit exactly, inside a candle, as a breach', () => {
    expect(accountEnd(curve([[100, 95.01]]), 100, RULES)).toBeNull();
    expect(accountEnd(curve([[100, 95]]), 100, RULES)).toMatchObject({ index: 0, by: 'daily', value: 95, level: 95 });
  });

  it('restarts the daily limit at 00:00 UTC from the value at that moment', () => {
    const days: [number, number][] = [[100, 100], [98, 98], [97, 97], [96, 96], [95, 95], [93, 93], [92.2, 92.2]];
    expect(accountEnd(curve(days), 100, RULES)).toBeNull();
    expect(accountEnd(curve(days, 3 * HOUR), 100, RULES)).toMatchObject({ index: 4, by: 'daily' });
    // Profit made earlier the same day does not raise the daily floor, profit from the day before does.
    expect(accountEnd(curve([[104, 100], [104, 104], [104, 104], [96, 96]]), 100, RULES)).toBeNull();
    expect(accountEnd(curve([[104, 100], [104, 104], [104, 104], [104, 104], [98.5, 98.5]]), 100, RULES)).toMatchObject({ index: 4, by: 'daily' });
  });

  it('trails the max limit only from values at 00:00 UTC when it is end-of-day trailing', () => {
    // 112 is reached during day one, but the day ends at 106: the floor becomes 96, not 102.
    const points: [number, number][] = [[104, 100], [112, 104], [109, 109], [106, 106], [103, 103], [101.5, 101.5], [101.2, 101.2], [101.1, 101.1], [98, 98], [96.5, 96.5], [96.4, 96]];
    const eod: PropRules = { ...RULES, dailyPct: 50, maxFrom: 'dayEnd' };
    expect(accountEnd(curve(points), 100, eod)).toMatchObject({ index: 10, by: 'max', level: 96 });
    expect(accountEnd(curve(points), 100, { ...eod, maxFrom: 'peak' })).toMatchObject({ index: 5, level: 102 });
    expect(accountEnd(curve(points), 100, { ...eod, maxFrom: 'start' })).toBeNull();
    // A lower day end never moves the floor down again.
    expect(accountEnd(curve([[106, 100], [101, 101], [96, 96]], DAY), 100, eod)).toMatchObject({ index: 2, level: 96 });
  });
});

describe('the profit target', () => {

  it('passes when a candle closes exactly on the target, open trades included', () => {
    expect(accountEnd(curve([[104, 100], [107.99, 104]]), 100, RULES, 8)).toBeNull();
    expect(accountEnd(curve([[104, 100], [108, 104], [90, 80]]), 100, RULES, 8)).toMatchObject({ index: 1, by: 'target', value: 108, level: 108 });
    expect(accountEnd(curve([[104, 100], [108, 104]]), 100, RULES)).toBeNull();
  });

  it('counts a limit reached before the target, or inside the same candle, as a breach', () => {
    expect(accountEnd(curve([[96, 94], [109, 96]]), 100, RULES, 8)).toMatchObject({ index: 0, by: 'daily' });
    expect(accountEnd(curve([[109, 95]]), 100, RULES, 8)).toMatchObject({ index: 0, by: 'daily' });
  });
});

describe('payouts', () => {
  const fixed: PropRules = { ...RULES, dailyPct: 3, maxPct: 3 };
  const points: [number, number][] = [[104, 100], [100, 100], [98.2, 98.2]];
  const paid = { ...curve(points), payouts: [{ index: 0, time: 0, amount: 4 }] };

  it('move that day\'s limit down with the balance, and leave the fixed max limit alone', () => {
    // Without a payout 100.88 is the floor on day two; the payout on day one leaves 100 and a floor of 97.
    expect(accountEnd(curve(points, DAY), 100, fixed)).toMatchObject({ index: 1, by: 'daily' });
    expect(accountEnd({ ...curve(points, DAY), payouts: paid.payouts }, 100, fixed)).toBeNull();
    // On the same day: the limit was 97 and moves to 93, so the max limit of 97 comes first.
    expect(accountEnd({ ...curve([[104, 100], [97, 97]]), payouts: paid.payouts }, 100, fixed)).toMatchObject({ index: 1, by: 'max', level: 97 });
    // The next day starts from the balance after the payout.
    const later: [number, number][] = [[110, 100], [106, 106], [103, 102.83], [103, 102.82]];
    expect(accountEnd({ ...curve(later, DAY), payouts: [{ index: 0, time: 0, amount: 4 }] }, 100, { ...fixed, maxPct: 10 })).toBeNull();
    expect(accountEnd({ ...curve([[110, 100], [106, 102.82]], DAY), payouts: [{ index: 0, time: 0, amount: 4 }] }, 100, { ...fixed, maxPct: 10 })).toMatchObject({ by: 'daily', level: 102.82 });
  });

  it('need at least $50 after the split and never take more than the profit', () => {
    const rule: PayoutRule = { trigger: 1, amount: null, sharePct: 80, closeTrades: false };
    expect(payoutFrom(62.49, rule)).toBe(0);
    expect(payoutFrom(62.5, rule)).toBe(62.5);
    expect(payoutFrom(900, { ...rule, amount: 300 })).toBe(300);
    expect(payoutFrom(200, { ...rule, amount: 300 })).toBe(200);
    expect(payoutFrom(-5, rule)).toBe(0);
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

  it('has a preset for the Breakout Turbo account', () => {
    const turbo = { ...defaultSetup(now), ...breakoutTurbo() };
    expect(resolveSetup(turbo, now).ok).toBe(true);
    expect(checkStrategy(turbo.strategy).errors).toEqual([]);
    // $24,250 never moves, also after a profit; the daily limit follows the value at the end of the day before.
    const rules = turbo.prop!;
    const values = (...closes: number[]): AccountCurve => curve(closes.map((close) => [close, close]), DAY);
    expect(accountEnd(values(25_000, 25_600, 25_100, 24_600, 24_251), turbo.capital, rules, 9)).toBeNull();
    expect(accountEnd(values(25_000, 25_600, 25_100, 24_600, 24_250), turbo.capital, rules, 9)).toMatchObject({ index: 4, by: 'max', level: 24_250 });
    expect(accountEnd(values(26_000, 25_220), turbo.capital, rules, 9)).toMatchObject({ index: 1, by: 'daily', level: 25_220 });
    expect(accountEnd(values(26_500, 27_250), turbo.capital, rules, 9)).toMatchObject({ index: 1, by: 'target' });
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
      expect(accountEnd(runAccount(assets, strategy, several), setup.capital, rules)).not.toBeNull();
      const run = runAccount(assets, strategy, { ...several, prop: { ...rules, protect: true } });
      expect(accountEnd(run, setup.capital, rules)).toBeNull();
      expect(run.trades.some((trade) => trade.reason === EXIT_REASON.protect)).toBe(true);
    });
  }

  it('also protects a strategy without a stop', () => {
    const open: Strategy = { ...strategy, stop: null };
    const rules: PropRules = { ...RULES, protect: true };
    const run = runAccount([btc], open, { ...options, prop: rules });
    expect(run.trades.length).toBeGreaterThan(0);
    expect(accountEnd(run, setup.capital, rules)).toBeNull();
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
      if (accountEnd(run, setup.capital, RULES)) breached++;
      else returns.push((run.equity[run.equity.length - 1] / setup.capital - 1) * 100);
    }
    returns.sort((a, b) => a - b);
    expect(rate.breachedPct).toBeCloseTo((breached / rate.starts) * 100, 9);
    expect(rate.medianReturn).toBeCloseTo(returns[Math.floor(returns.length / 2)], 6);
  });

  it('counts passed accounts like separate runs do', () => {
    const rules: PropRules = { ...RULES, targets: [3] };
    const risky = market('BTC-USD', 3);
    const window = { ...options, start: now - 100 * DAY };
    const [rate] = survival([risky], strategy, window, rules, [90]);
    const ends = Array.from({ length: rate.starts }, (_, k) => {
      const start = window.start - (window.start % DAY) + k * DAY;
      return accountEnd(runAccount([risky], strategy, { ...options, start: Math.max(start, window.start), end: start + 90 * DAY }), setup.capital, rules, 3);
    });
    const count = (by: string): number => (ends.filter((end) => end?.by === by).length / rate.starts) * 100;
    expect(rate.passedPct).toBeCloseTo(count('target'), 9);
    expect(rate.breachedPct).toBeCloseTo(count('daily') + count('max'), 9);
    expect(rate.passedPct).toBeGreaterThan(0);
    expect(rate.passDays).toBeGreaterThan(0);
    // Without a target nothing passes.
    expect(survival([risky], strategy, window, RULES, [90])[0]).toMatchObject({ passedPct: 0, passDays: null });
  });

  it('runs the second step and the funded account as new accounts from the next 00:00 UTC', () => {
    const rules: PropRules = { ...RULES, targets: [3, 2] };
    const risky = market('BTC-USD', 3);
    const window = { ...options, start: now - 400 * DAY };
    const { t } = risky.ind.data;
    const firstDay = Math.floor(t.find((time) => time >= window.start)! / DAY);
    const lastDay = Math.floor(t.filter((time) => time < now).at(-1)! / DAY);
    /** The same journey from separate runs. */
    const journey = (day: number, endDay: number): { ends: (ReturnType<typeof accountEnd>)[]; passedOn: number | null } => {
      const ends: (ReturnType<typeof accountEnd>)[] = [];
      let next = day;
      for (const target of rules.targets) {
        if (next >= endDay) return { ends, passedOn: null };
        const end = accountEnd(runAccount([risky], strategy, { ...options, start: Math.max(next * DAY, window.start), end: Math.min(endDay * DAY, now) }), setup.capital, rules, target);
        ends.push(end);
        if (end?.by !== 'target') return { ends, passedOn: null };
        next = Math.floor(end.time / DAY) + 1;
      }
      return { ends, passedOn: next };
    };
    const outlook = propOutlook([risky], strategy, window, rules, [300], [30]);
    const rate = outlook.challenge[0];
    const journeys = Array.from({ length: rate.starts }, (_, k) => journey(firstDay + k, firstDay + k + 300));
    const passedFirst = journeys.filter(({ ends }) => ends[0]?.by === 'target').length;
    const passed = journeys.filter(({ passedOn }) => passedOn !== null).length;
    expect(passedFirst).toBeGreaterThan(passed);
    expect(passed).toBeGreaterThan(0);
    expect(rate.stepPct[0]).toBeCloseTo((passedFirst / rate.starts) * 100, 9);
    expect(rate.stepPct[1]).toBeCloseTo((passed / journeys.filter(({ ends }) => ends.length > 1).length) * 100, 9);
    expect(rate.passedPct).toBeCloseTo((passed / rate.starts) * 100, 9);

    const own = journey(firstDay, lastDay + 1);
    expect(outlook.steps.map(({ end }) => end?.time)).toEqual(own.ends.map((end) => end?.time));
    expect(outlook.funded?.start ?? null).toBe(own.passedOn === null ? null : own.passedOn * DAY);
    // Funded accounts have no target and are only counted when their days fit in the test.
    expect(outlook.fundedRates[0]).toMatchObject({ passedPct: 0, stepPct: [], passDays: null });
    expect(outlook.fundedRates[0].starts).toBeGreaterThan(0);
    // The same steps with one target only: passing both is never more likely.
    expect(survival([risky], strategy, window, { ...rules, targets: [3] }, [300])[0].passedPct).toBeGreaterThanOrEqual(rate.passedPct);
  });

  it('goes straight to the funded account when there is no challenge', () => {
    const outlook = propOutlook([btc], strategy, options, RULES, [90], [90]);
    expect(outlook).toMatchObject({ steps: [], challenge: [] });
    expect(outlook.funded?.start).toBe(Math.floor(options.start / DAY) * DAY);
    expect(outlook.fundedRates).toEqual(survival([btc], strategy, options, RULES, [90]));
  });

  for (const closeTrades of [false, true]) {
    it(`takes payouts from the balance and keeps count of them (${closeTrades ? 'closing trades' : 'waiting until flat'})`, () => {
      const payout: PayoutRule = { trigger: 200, amount: null, sharePct: 80, closeTrades };
      // A made-up market on which this strategy makes a profit.
      const coin = market('LTC-USD');
      const run = runAccount([coin], strategy, { ...options, payout });
      expect(run.payouts.length).toBeGreaterThan(2);
      expect(run.trades.some(({ reason }) => reason === EXIT_REASON.payout)).toBe(closeTrades);
      for (const { index, amount, time } of run.payouts) {
        // All profit: the account is back at its starting size, and no trade is open.
        expect(run.equity[index] - amount).toBeCloseTo(setup.capital, 6);
        expect(run.trades.some((trade) => coin.ind.data.t[trade.entryBar] <= time && coin.ind.data.t[trade.exitBar] > time)).toBe(false);
      }
      const total = run.trades.reduce((sum, trade) => sum + trade.pnl, 0);
      const out = run.payouts.reduce((sum, { amount }) => sum + amount, 0);
      const last = run.payouts.at(-1)!;
      const end = run.equity.at(-1)! - (last.index === run.equity.length - 1 ? last.amount : 0);
      expect(end + out).toBeCloseTo(setup.capital + total, 6);
      const fixed = runAccount([coin], strategy, { ...options, payout: { ...payout, amount: 100 } });
      expect(new Set(fixed.payouts.map(({ amount }) => amount))).toEqual(new Set([100]));
    });
  }

  it('pays out in the funded account only, and only with a fixed max limit', () => {
    const payout: PayoutRule = { trigger: 100, amount: null, sharePct: 80, closeTrades: true };
    const rules: PropRules = { ...RULES, targets: [2], payout };
    const risky = market('BTC-USD', 2);
    const outlook = propOutlook([risky], strategy, options, rules, [90], [90]);
    expect(outlook.challenge).toEqual(propOutlook([risky], strategy, options, { ...rules, payout: null }, [90], [90]).challenge);
    expect(outlook.steps.every(({ payouts }) => payouts.length === 0)).toBe(true);
    const cash = outlook.fundedRates[0].payout!;
    expect(cash.paidPct).toBeGreaterThan(0);
    expect(cash.averageCash).toBeGreaterThan(0);
    expect(propOutlook([risky], strategy, options, { ...rules, maxFrom: 'dayEnd' }, [90], [90]).fundedRates[0].payout).toBeNull();
    const tooSmall = { ...setup, prop: { ...rules, payout: { ...payout, trigger: 62 } } };
    expect(resolveSetup(tooSmall, now).ok).toBe(false);
    expect(resolveSetup({ ...tooSmall, prop: { ...rules, payout: { ...payout, trigger: 62.5 } } }, now).ok).toBe(true);
  });

  it('counts protected accounts that can no longer trade as out of room, not as still trading', () => {
    const rules: PropRules = { ...RULES, dailyPct: 3, maxPct: 4, targets: [20], protect: true };
    const [rate] = survival([market('BTC-USD', 4)], strategy, { ...options, prop: rules }, rules, [365]);
    expect(rate.breachedPct).toBe(0);
    expect(rate.stuckPct).toBeGreaterThan(0);
    expect(rate.stuckPct + rate.passedPct).toBeLessThanOrEqual(100);
    expect(survival([btc], strategy, options, RULES, [90])[0].stuckPct).toBe(0);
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
