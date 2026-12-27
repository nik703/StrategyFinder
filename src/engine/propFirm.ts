/**
 * Prop firm accounts: when one is breached or passed, and how often. An account is lost as soon as its value
 * (open trades included, at the worst price inside each candle) reaches one of its `PropRules` limits.
 */

import type { Strategy } from '../types/strategy';
import { barRange, runAccount, type AccountAsset, type AccountOptions, type AccountRun } from './account';
import { prepareSignals, runPortfolio } from './portfolio';
import { dayOf, LimitTracker, type PropRules } from './propLimits';

/** The moment an account is over: it reached a loss limit (breached) or its profit target (passed). */
export interface AccountEnd {
  /** Index into the curve. */
  index: number;
  time: number;
  by: 'daily' | 'max' | 'target';
  /** Account value at that moment, and the level it reached. */
  value: number;
  level: number;
}

export type AccountCurve = Pick<AccountRun, 'time' | 'equity' | 'equityLow'>;

const DAY_MS = 86_400_000;

/**
 * How an account that started with `capital` ends, or null when it is still going at the end of the
 * curve. The target counts at the close of a candle, open trades included; a limit reached inside
 * the same candle comes first.
 */
export function accountEnd({ time, equity, equityLow }: AccountCurve, capital: number, rules: PropRules): AccountEnd | null {
  const limits = new LimitTracker(rules, capital);
  const target = rules.targetPct > 0 ? capital * (1 + rules.targetPct / 100) : Infinity;
  const tolerance = 1e-9 * capital;
  for (let i = 0; i < time.length; i++) {
    limits.open(time[i]);
    const { dailyFloor, maxFloor } = limits;
    // On a candle that reaches both, the higher limit was hit first.
    const floor = Math.max(dailyFloor, maxFloor);
    if (equityLow[i] <= floor + tolerance) return { index: i, time: time[i], by: dailyFloor > maxFloor ? 'daily' : 'max', value: equityLow[i], level: floor };
    if (equity[i] >= target - tolerance) return { index: i, time: time[i], by: 'target', value: equity[i], level: target };
    limits.close(equity[i]);
  }
  return null;
}

export interface SurvivalRate {
  days: number;
  /** Accounts opened, each on another day. */
  starts: number;
  /** Shares of those accounts, in percent. The rest was still trading at the end. */
  breachedPct: number;
  dailyPct: number;
  passedPct: number;
  /** Not breached, but with too little left above the max limit to trade on (only with `protect`). */
  stuckPct: number;
  /** Middle time the passed accounts took, in days (null = none passed). */
  passDays: number | null;
  /** Middle result of the accounts that were not breached, in percent (null = none). */
  medianReturn: number | null;
}

const median = (values: number[]): number | null => (values.length > 0 ? values.sort((a, b) => a - b)[Math.floor(values.length / 2)] : null);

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
    const passTimes: number[] = [];
    let opened = 0;
    let breached = 0;
    let daily = 0;
    let stuck = 0;
    for (let k = 0; k < starts; k++) {
      const start = (first + (starts > 1 ? Math.round((k * (possible - 1)) / (starts - 1)) : 0)) * DAY_MS;
      const run = runPortfolio(assets, strategy, { ...options, start: Math.max(start, options.start), end: Math.min(start + days * DAY_MS, options.end), levels: false }, signals);
      if (run.time.length === 0) continue;
      opened++;
      const end = accountEnd(run, capital, rules);
      if (end === null || end.by === 'target') returns.push(((end?.value ?? run.equity[run.equity.length - 1]) / capital - 1) * 100);
      else breached++;
      if (end?.by === 'daily') daily++;
      if (end === null && run.frozenAt !== null) stuck++;
      if (end?.by === 'target') passTimes.push((end.time - start) / DAY_MS);
    }
    const share = (count: number): number => (opened > 0 ? (count / opened) * 100 : 0);
    return {
      days,
      starts: opened,
      breachedPct: share(breached),
      dailyPct: share(daily),
      passedPct: share(passTimes.length),
      stuckPct: share(stuck),
      passDays: median(passTimes),
      medianReturn: median(returns),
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
