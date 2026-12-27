/**
 * The loss limits of a prop firm account, and where they stand at any moment. The account simulation
 * (to protect the account) and the breach check (to judge it) both use this, so they cannot disagree.
 */

export interface PropRules {
  /** Largest loss in one UTC day, in percent of the account value at 00:00 UTC. */
  dailyPct: number;
  /** Largest loss overall, in percent of the account size. */
  maxPct: number;
  /**
   * What the max loss is measured from: the account size, the highest value at any 00:00 UTC
   * ("end-of-day trailing"), or the highest value at the close of any candle.
   */
  maxFrom: 'start' | 'dayEnd' | 'peak';
  /**
   * Profit that passes each step of the challenge, in percent of the account size. Every step and the
   * funded account after them are new accounts with the same limits. Empty = funded from the start.
   */
  targets: number[];
  /** When the funded account pays out (null = never). Only followed with `maxFrom: 'start'`. */
  payout: PayoutRule | null;
  /** Close every position at the last price before 00:00 UTC. */
  closeDaily: boolean;
  /** Keep the stops of all open positions together above the limits, and size new ones to fit. */
  protect: boolean;
}

/** Smallest payout, in dollars after the split. */
export const MIN_PAYOUT = 50;

/**
 * A payout is requested at the close of a candle. It leaves the account at once, needs every trade to be
 * closed, and never takes more than the profit above the account size.
 */
export interface PayoutRule {
  /** Request as soon as the profit reaches this many dollars. */
  trigger: number;
  /** Dollars to take from the account (null = the whole profit). */
  amount: number | null;
  /** The trader's part of it, in percent. */
  sharePct: number;
  /** Close open trades to request it. Otherwise the request waits until no trade is open. */
  closeTrades: boolean;
}

/** Dollars that `profit` lets the rule take from the account now (0 = too little for a payout). */
export function payoutFrom(profit: number, { amount, sharePct }: PayoutRule): number {
  const gross = Math.min(profit, amount ?? Infinity);
  return gross > 0 && (gross * sharePct) / 100 >= MIN_PAYOUT ? gross : 0;
}

const DAY_MS = 86_400_000;
export const dayOf = (time: number): number => Math.floor(time / DAY_MS);

/** Follows an account candle by candle: `open(time)`, read the floors, then `close(value)`. */
export class LimitTracker {
  /** Values at which the account is breached. */
  dailyFloor: number;
  maxFloor: number;
  private day = NaN;
  private value: number;
  private best: number;
  private readonly allowance: number;

  constructor(
    private readonly rules: PropRules,
    capital: number,
  ) {
    this.value = capital;
    this.best = capital;
    this.allowance = (capital * rules.maxPct) / 100;
    this.maxFloor = capital - this.allowance;
    this.dailyFloor = capital * (1 - rules.dailyPct / 100);
  }

  /** A candle opens. On a new UTC day the daily limit restarts and an end-of-day trailing limit moves up. */
  open(time: number): void {
    const day = dayOf(time);
    if (day === this.day) return;
    this.day = day;
    this.dailyFloor = this.value * (1 - this.rules.dailyPct / 100);
    if (this.rules.maxFrom === 'dayEnd') this.raise();
  }

  /** The candle closes with this account value. */
  close(value: number): void {
    this.value = value;
    if (this.rules.maxFrom === 'peak') this.raise();
  }

  /** A payout leaves the account: today's limit moves down with it, a fixed max limit stays. */
  withdraw(amount: number): void {
    this.value -= amount;
    this.dailyFloor -= amount;
  }

  private raise(): void {
    if (this.value <= this.best) return;
    this.best = this.value;
    this.maxFloor = this.best - this.allowance;
  }
}
