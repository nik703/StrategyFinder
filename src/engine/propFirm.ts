/**
 * Prop firm accounts: when one is breached, and how often. An account is lost as soon as its value
 * (open trades included, at the worst price inside each candle) reaches one of its `PropRules` limits.
 */

import type { Strategy } from '../types/strategy';
import { barRange, runAccount, type AccountAsset, type AccountOptions, type AccountRun } from './account';
import { prepareSignals, runPortfolio } from './portfolio';
import { dayOf, LimitTracker, type PropRules } from './propLimits';

export interface Breach {
  /** Index into the curve. */
  index: number;
  time: number;
  limit: 'daily' | 'max';
  /** Account value at that moment, and the limit it reached. */
  value: number;
  floor: number;
}

export type AccountCurve = Pick<AccountRun, 'time' | 'equity' | 'equityLow'>;

const DAY_MS = 86_400_000;

/** First breach of an account that started with `capital`, or null. */
export function firstBreach({ time, equity, equityLow }: AccountCurve, capital: number, rules: PropRules): Breach | null {
  const limits = new LimitTracker(rules, capital);
  for (let i = 0; i < time.length; i++) {
    limits.open(time[i]);
    const { dailyFloor, maxFloor } = limits;
    // On a candle that reaches both, the higher limit was hit first.
    const floor = Math.max(dailyFloor, maxFloor);
    if (equityLow[i] <= floor + 1e-9 * capital) return { index: i, time: time[i], limit: dailyFloor > maxFloor ? 'daily' : 'max', value: equityLow[i], floor };
    limits.close(equity[i]);
  }
  return null;
}

export interface SurvivalRate {
  days: number;
  /** Accounts opened, each on another day. */
  starts: number;
  /** Shares of those accounts, in percent. */
  breachedPct: number;
  dailyPct: number;
  /** Middle result of the accounts that survived, in percent (null = none did). */
  medianReturn: number | null;
}

/** Most start days tried; longer tests are sampled evenly. */
export const MAX_STARTS = 250;

/** Open a new account on up to `MAX_STARTS` days of the test and trade it for `horizons` days (ascending). */
export function survival(assets: readonly AccountAsset[], strategy: Strategy, options: AccountOptions, rules: PropRules, horizons: readonly number[]): SurvivalRate[] {
  const capital = assets[0].settings.initialCapital;
  const signals = prepareSignals(assets, strategy, options.end);
  // Real first and last candle of the test, as whole days.
  const ranges = assets.map(({ ind }) => ({ t: ind.data.t, range: barRange(ind.data.t, options.start, options.end) })).filter(({ range: [from, to] }) => to > from);
  const first = Math.min(...ranges.map(({ t, range }) => dayOf(t[range[0]])));
  const last = Math.max(...ranges.map(({ t, range }) => dayOf(t[range[1] - 1])));
  return horizons.map((days) => {
    const possible = last - first + 2 - days;
    const starts = Math.max(0, Math.min(MAX_STARTS, possible));
    const returns: number[] = [];
    let opened = 0;
    let breached = 0;
    let daily = 0;
    for (let k = 0; k < starts; k++) {
      const start = (first + (starts > 1 ? Math.round((k * (possible - 1)) / (starts - 1)) : 0)) * DAY_MS;
      const run = runPortfolio(assets, strategy, { ...options, start: Math.max(start, options.start), end: Math.min(start + days * DAY_MS, options.end), levels: false }, signals);
      if (run.time.length === 0) continue;
      opened++;
      const breach = firstBreach(run, capital, rules);
      if (!breach) returns.push((run.equity[run.equity.length - 1] / capital - 1) * 100);
      else {
        breached++;
        if (breach.limit === 'daily') daily++;
      }
    }
    returns.sort((a, b) => a - b);
    return {
      days,
      starts: opened,
      breachedPct: opened > 0 ? (breached / opened) * 100 : 0,
      dailyPct: opened > 0 ? (daily / opened) * 100 : 0,
      medianReturn: returns.length > 0 ? returns[Math.floor(returns.length / 2)] : null,
    };
  });
}

export interface RiskLevel {
  riskPct: number;
  roi: number;
  maxDrawdown: number;
  survival: SurvivalRate;
}

/** The same strategy with other risks per trade. Only meaningful for a strategy with a stop. */
export function compareRisks(assets: readonly AccountAsset[], strategy: Strategy, options: AccountOptions, rules: PropRules, risks: readonly number[], days: number): RiskLevel[] {
  const { initialCapital, sizing } = assets[0].settings;
  const compounding = sizing.mode === 'full' || sizing.compounding;
  return risks.map((riskPct) => {
    const sized = assets.map((asset) => ({ ...asset, settings: { ...asset.settings, sizing: { mode: 'risk' as const, riskPct, compounding } } }));
    const run = runAccount(sized, strategy, options);
    let peak = initialCapital;
    let drawdown = 0;
    run.equity.forEach((value, i) => {
      drawdown = Math.max(drawdown, 1 - run.equityLow[i] / peak);
      peak = Math.max(peak, value);
    });
    return { riskPct, roi: (run.equity[run.equity.length - 1] / initialCapital - 1) * 100, maxDrawdown: drawdown * 100, survival: survival(sized, strategy, options, rules, [days])[0] };
  });
}
