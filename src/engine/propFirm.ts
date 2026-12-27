/**
 * Prop firm accounts: when one is breached or passed, and how often. A challenge is one
 * or more accounts in a row, each with a profit target, followed by a funded account without one. An account is lost as soon as its value
 * (open trades included, at the worst price inside each candle) reaches one of its `PropRules` limits.
 */

import type { Strategy } from '../types/strategy';
import { barRange, runAccount, type AccountAsset, type AccountOptions, type AccountRun } from './account';
import { prepareSignals, runPortfolio, type MarketSignals } from './portfolio';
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

export type AccountCurve = Pick<AccountRun, 'time' | 'equity' | 'equityLow'> & Partial<Pick<AccountRun, 'payouts'>>;

const DAY_MS = 86_400_000;

/**
 * How an account that started with `capital` ends, or null when it is still going at the end of the
 * curve. The target counts at the close of a candle, open trades included; a limit reached inside
 * the same candle comes first.
 */
export function accountEnd({ time, equity, equityLow, payouts = [] }: AccountCurve, capital: number, rules: PropRules, targetPct = 0): AccountEnd | null {
  const limits = new LimitTracker(rules, capital);
  const target = targetPct > 0 ? capital * (1 + targetPct / 100) : Infinity;
  const tolerance = 1e-9 * capital;
  let paid = 0;
  for (let i = 0; i < time.length; i++) {
    limits.open(time[i]);
    const { dailyFloor, maxFloor } = limits;
    // On a candle that reaches both, the higher limit was hit first.
    const floor = Math.max(dailyFloor, maxFloor);
    if (equityLow[i] <= floor + tolerance) return { index: i, time: time[i], by: dailyFloor > maxFloor ? 'daily' : 'max', value: equityLow[i], level: floor };
    if (equity[i] >= target - tolerance) return { index: i, time: time[i], by: 'target', value: equity[i], level: target };
    limits.close(equity[i]);
    if (payouts[paid]?.index === i) limits.withdraw(payouts[paid++].amount);
  }
  return null;
}

/** One account: a step of the challenge, or the funded account. */
export interface Stage {
  /** 00:00 UTC of its first day. */
  start: number;
  end: AccountEnd | null;
  /** Not ended, but with too little left above the max limit to trade on since then (only with `protect`). */
  stuckAt: number | null;
  /** Result when it ended, or at the last candle, in percent. */
  returnPct: number;
  /** Money taken out while it lasted, before the split. */
  payouts: { time: number; amount: number; balance: number }[];
}

export interface SurvivalRate {
  days: number;
  /** Accounts opened, each on another day. */
  starts: number;
  /** Shares of those accounts, in percent. The rest was still trading at the end. */
  breachedPct: number;
  dailyPct: number;
  /** Passed every step. */
  passedPct: number;
  /** For each step: the share that passed it of the accounts that began it (null = none began it). */
  stepPct: (number | null)[];
  stuckPct: number;
  /** Middle time to pass every step, in days (null = none passed). */
  passDays: number | null;
  /** Without a target: middle result of the accounts that were not breached, in percent (null = none). */
  medianReturn: number | null;
  /** With a payout rule: share of the accounts that got a payout, and the trader's part per account, breached ones included (null = no rule). */
  payout: { paidPct: number; medianCash: number; averageCash: number } | null;
}

const median = (values: number[]): number | null => (values.length > 0 ? values.sort((a, b) => a - b)[Math.floor(values.length / 2)] : null);

/** Most start days tried; longer tests are sampled evenly. */
export const MAX_STARTS = 250;

/** Longest time a challenge may take before its funded account is left out of the count, in days. */
const MAX_CHALLENGE_DAYS = 365;

/** Opens accounts on chosen days of one test. Days are whole UTC days since 1970. */
class AccountOpener {
  readonly first: number;
  readonly last: number;
  /** The trader's part of payouts, or null when the funded account pays nothing out. */
  readonly sharePct: number | null;
  private readonly signals: MarketSignals[];
  /** Many accounts pass on the same day and go on alike. */
  private readonly known = new Map<string, Stage | null>();

  constructor(
    private readonly assets: readonly AccountAsset[],
    private readonly strategy: Strategy,
    private readonly options: AccountOptions,
    private readonly rules: PropRules,
  ) {
    this.sharePct = rules.maxFrom === 'start' && rules.payout ? rules.payout.sharePct : null;
    this.signals = prepareSignals(assets, strategy, options.end);
    // Real first and last candle of the test.
    const ranges = assets.map(({ ind }) => ({ t: ind.data.t, range: barRange(ind.data.t, options.start, options.end) })).filter(({ range: [from, to] }) => to > from);
    this.first = Math.min(...ranges.map(({ t, range }) => dayOf(t[range[0]])));
    this.last = Math.max(...ranges.map(({ t, range }) => dayOf(t[range[1] - 1])));
  }

  /** Up to `MAX_STARTS` days, spread evenly, that leave room for `days` days. */
  startDays(days: number): number[] {
    const possible = this.last - this.first + 2 - days;
    const count = Math.max(0, Math.min(MAX_STARTS, possible));
    return Array.from({ length: count }, (_, k) => this.first + (count > 1 ? Math.round((k * (possible - 1)) / (count - 1)) : 0));
  }

  /** One account from `day` until before `endDay` (null = no candles there). */
  stage(day: number, endDay: number, targetPct: number): Stage | null {
    const key = `${day}:${endDay}:${targetPct}`;
    const known = this.known.get(key);
    if (known !== undefined) return known;
    const { assets, strategy, options, rules, signals } = this;
    const capital = assets[0].settings.initialCapital;
    // Only a funded account pays out. How payouts move a trailing limit differs per firm, so that is left out.
    const payout = targetPct === 0 && rules.maxFrom === 'start' ? rules.payout : null;
    const run = runPortfolio(assets, strategy, { ...options, payout, start: Math.max(day * DAY_MS, options.start), end: Math.min(endDay * DAY_MS, options.end), levels: false }, signals);
    let stage: Stage | null = null;
    if (run.time.length > 0) {
      const end = accountEnd(run, capital, rules, targetPct);
      const payouts = run.payouts.filter(({ index }) => end === null || index < end.index).map(({ index, time, amount }) => ({ time, amount, balance: run.equity[index] - amount }));
      stage = { start: day * DAY_MS, end, stuckAt: end === null ? run.frozenAt : null, returnPct: ((end?.value ?? run.equity[run.equity.length - 1]) / capital - 1) * 100, payouts };
    }
    this.known.set(key, stage);
    return stage;
  }

  /** The steps of a challenge, one after another. The next account opens at the first 00:00 UTC after a step is passed. */
  challenge(day: number, endDay: number): { steps: Stage[]; passedOn: number | null } {
    const steps: Stage[] = [];
    let next = day;
    for (const target of this.rules.targets) {
      const stage = next < endDay ? this.stage(next, endDay, target) : null;
      if (!stage) return { steps, passedOn: null };
      steps.push(stage);
      if (stage.end?.by !== 'target') return { steps, passedOn: null };
      next = dayOf(stage.end.time) + 1;
    }
    return { steps, passedOn: next };
  }
}

const shareOf = (count: number, total: number): number => (total > 0 ? (count / total) * 100 : 0);

/** The trader's part of the payouts, in dollars. */
export const cashOut = (payouts: Stage['payouts'], sharePct: number): number => payouts.reduce((sum, { amount }) => sum + (amount * sharePct) / 100, 0);

/** Count what happened to accounts. Each entry is the steps one account went through, never empty. */
function countAccounts(days: number, accounts: { steps: Stage[]; passDays: number | null }[], targets: readonly number[], sharePct: number | null): SurvivalRate {
  const lasts = accounts.map(({ steps }) => steps[steps.length - 1]);
  const share = (test: (stage: Stage) => boolean): number => shareOf(lasts.filter(test).length, lasts.length);
  const cash = lasts.map(({ payouts }) => cashOut(payouts, sharePct ?? 0));
  return {
    days,
    starts: accounts.length,
    breachedPct: share(({ end }) => end !== null && end.by !== 'target'),
    dailyPct: share(({ end }) => end?.by === 'daily'),
    passedPct: shareOf(accounts.filter(({ passDays }) => passDays !== null).length, accounts.length),
    stepPct: targets.map((_, i) => {
      const began = accounts.filter(({ steps }) => steps.length > i);
      return began.length > 0 ? shareOf(began.filter(({ steps }) => steps[i].end?.by === 'target').length, began.length) : null;
    }),
    stuckPct: share(({ stuckAt }) => stuckAt !== null),
    passDays: median(accounts.flatMap(({ passDays }) => (passDays === null ? [] : [passDays]))),
    medianReturn: targets.length > 0 ? null : median(lasts.filter(({ end }) => end === null).map(({ returnPct }) => returnPct)),
    payout: sharePct === null || lasts.length === 0 ? null : { paidPct: share(({ payouts }) => payouts.length > 0), medianCash: median(cash) ?? 0, averageCash: cash.reduce((sum, value) => sum + value, 0) / cash.length },
  };
}

/** Accounts from the given days on, without a target. */
const countFunded = (opener: AccountOpener, startDays: number[], days: number): SurvivalRate =>
  countAccounts(
    days,
    startDays.flatMap((day) => {
      const stage = opener.stage(day, day + days, 0);
      return stage ? [{ steps: [stage], passDays: null }] : [];
    }),
    [],
    opener.sharePct,
  );

function countChallenges(opener: AccountOpener, days: number, targets: readonly number[]): SurvivalRate {
  if (targets.length === 0) return countFunded(opener, opener.startDays(days), days);
  const accounts = opener.startDays(days).flatMap((day) => {
    const { steps, passedOn } = opener.challenge(day, day + days);
    return steps.length > 0 ? [{ steps, passDays: passedOn === null ? null : passedOn - day }] : [];
  });
  return countAccounts(days, accounts, targets, null);
}

/** Open new accounts across the test and trade them for each of `horizons` days: the whole challenge, or the funded account if there is none. */
export function survival(assets: readonly AccountAsset[], strategy: Strategy, options: AccountOptions, rules: PropRules, horizons: readonly number[]): SurvivalRate[] {
  const opener = new AccountOpener(assets, strategy, options, rules);
  return horizons.map((days) => countChallenges(opener, days, rules.targets));
}

export interface PropOutlook {
  /** The account opened on the first day of the test: its steps, then the funded account until it ends. */
  steps: Stage[];
  funded: Stage | null;
  /** Challenges within each number of days. Empty when the account is funded from the start. */
  challenge: SurvivalRate[];
  /** Funded accounts over each number of days: opened after passed challenges, or all across the test. */
  fundedRates: SurvivalRate[];
}

export function propOutlook(assets: readonly AccountAsset[], strategy: Strategy, options: AccountOptions, rules: PropRules, horizons: readonly number[], fundedDays: readonly number[]): PropOutlook {
  const opener = new AccountOpener(assets, strategy, options, rules);
  const end = opener.last + 1;
  const { steps, passedOn } = opener.challenge(opener.first, end);
  const isChallenge = rules.targets.length > 0;
  const passedDays = isChallenge ? opener.startDays(1).flatMap((day) => opener.challenge(day, Math.min(day + MAX_CHALLENGE_DAYS, end)).passedOn ?? []) : [];
  return {
    steps,
    funded: passedOn !== null && passedOn < end ? opener.stage(passedOn, end, 0) : null,
    challenge: isChallenge ? horizons.map((days) => countChallenges(opener, days, rules.targets)) : [],
    fundedRates: fundedDays.map((days) => countFunded(opener, isChallenge ? passedDays.filter((day) => day + days <= end) : opener.startDays(days), days)),
  };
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
