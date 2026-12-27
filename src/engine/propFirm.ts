/**
 * Prop firm loss limits. An account is breached, and lost, as soon as its value (open trades
 * included, at the worst price inside each candle) reaches
 *   • the daily limit: a share of the account value at the last 00:00 UTC, or
 *   • the max limit: a share of the starting balance, or of the highest value so far.
 * Pure functions over an account curve; the simulation itself does not know about the limits.
 */

import type { Strategy } from '../types/strategy';
import { runAccount, type AccountAsset, type AccountOptions, type AccountRun } from './account';

export interface PropRules {
  /** Largest loss in one UTC day, in percent. */
  dailyPct: number;
  /** Largest loss overall, in percent. */
  maxPct: number;
  /** Measure the max loss from the highest account value so far instead of from the starting balance. */
  trailing: boolean;
}

export interface Breach {
  /** Index into the curve. */
  index: number;
  time: number;
  limit: 'daily' | 'max';
  /** The loss at that moment, in percent of what the limit is measured from. */
  lossPct: number;
}

export type AccountCurve = Pick<AccountRun, 'time' | 'equity' | 'equityLow'>;

const DAY_MS = 86_400_000;
const EPSILON = 1e-9;
const dayOf = (time: number): number => Math.floor(time / DAY_MS);

/**
 * First breach of an account opened just before candle `from`, or null. `before` is the curve's
 * value at that moment. With `compounding` the curve's later moves count in proportion to the
 * account, otherwise in money, relative to `capital`.
 */
export function firstBreach(curve: AccountCurve, capital: number, rules: PropRules, from = 0, to = curve.time.length, compounding = true): Breach | null {
  const { time, equity, equityLow } = curve;
  const before = from > 0 ? equity[from - 1] : capital;
  if (!(before > 0)) return null;
  const value = (x: number): number => (compounding ? (x / before) * capital : capital + x - before);
  let previous = capital;
  let peak = capital;
  let dayStart = capital;
  let day = -1;
  for (let i = from; i < to; i++) {
    if (dayOf(time[i]) !== day) {
      day = dayOf(time[i]);
      dayStart = previous;
    }
    const low = value(equityLow[i]);
    const base = rules.trailing ? peak : capital;
    const daily = (1 - low / dayStart) * 100;
    const total = ((base - low) / base) * 100;
    // On a candle that reaches both, the limit with the higher floor was hit first.
    const dailyFloor = dayStart * (1 - rules.dailyPct / 100);
    const maxFloor = base * (1 - rules.maxPct / 100);
    if (low <= Math.max(dailyFloor, maxFloor) + EPSILON * capital) {
      return dailyFloor > maxFloor ? { index: i, time: time[i], limit: 'daily', lossPct: daily } : { index: i, time: time[i], limit: 'max', lossPct: total };
    }
    previous = value(equity[i]);
    if (previous > peak) peak = previous;
  }
  return null;
}

export interface SurvivalRate {
  /** Length of the test in days, and how many start days had that much future. */
  days: number;
  starts: number;
  /** Shares of those accounts, in percent. */
  breachedPct: number;
  dailyPct: number;
  /** Middle result of the accounts that survived, in percent (null = none did). */
  medianReturn: number | null;
}

/** Open an account on every day of the curve and see how many are breached within `days` days. */
export function survival(curve: AccountCurve, capital: number, rules: PropRules, days: number, compounding = true): SurvivalRate {
  const { time, equity } = curve;
  const n = time.length;
  const returns: number[] = [];
  let starts = 0;
  let breached = 0;
  let daily = 0;
  let end = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0 && dayOf(time[i]) === dayOf(time[i - 1])) continue;
    const until = (dayOf(time[i]) + days) * DAY_MS;
    if (time[n - 1] < until - DAY_MS) break;
    while (end < n && time[end] < until) end++;
    const before = i > 0 ? equity[i - 1] : capital;
    if (!(before > 0)) break;
    starts++;
    const breach = firstBreach(curve, capital, rules, i, end, compounding);
    if (breach) {
      breached++;
      if (breach.limit === 'daily') daily++;
    } else {
      returns.push((compounding ? equity[end - 1] / before - 1 : (equity[end - 1] - before) / capital) * 100);
    }
  }
  returns.sort((a, b) => a - b);
  return {
    days,
    starts,
    breachedPct: starts > 0 ? (breached / starts) * 100 : 0,
    dailyPct: starts > 0 ? (daily / starts) * 100 : 0,
    medianReturn: returns.length > 0 ? returns[Math.floor(returns.length / 2)] : null,
  };
}

export interface RiskLevel {
  riskPct: number;
  /** First breach of an account opened on the first day of the test. */
  breach: Breach | null;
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
    return {
      riskPct,
      breach: firstBreach(run, initialCapital, rules, 0, run.time.length, compounding),
      roi: (run.equity[run.equity.length - 1] / initialCapital - 1) * 100,
      maxDrawdown: drawdown * 100,
      survival: survival(run, initialCapital, rules, days, compounding),
    };
  });
}
