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
  /** Close every position at the last price before 00:00 UTC. */
  closeDaily: boolean;
  /** Keep the stops of all open positions together above the limits, and size new ones to fit. */
  protect: boolean;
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

  /** Account value the daily limit is measured from today. */
  get dayStart(): number {
    return this.dailyFloor / (1 - this.rules.dailyPct / 100);
  }

  private raise(): void {
    if (this.value <= this.best) return;
    this.best = this.value;
    this.maxFloor = this.best - this.allowance;
  }
}
