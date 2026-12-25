/**
 * The user's strategy: what the rule builder edits, the engine runs, the optimiser tunes, the Pine
 * exporter translates and the browser saves.
 *
 * Rules are "any of these blocks", where a block is true when ALL its conditions are true on the
 * close of the same candle: (A and B) or (C and D). That one shape covers every AND / OR rule.
 */

import type { StopSpec } from '../engine/strategyAst';
import type { Condition } from './trading';

/** Conditions that must all be true together. Never empty inside a saved strategy's rules. */
export type RuleBlock = Condition[];
/** True when any block is true. An empty list is never true. */
export type Rules = RuleBlock[];

/** One direction. `exit` may be empty: then only the stop, target or time limit closes the trade. */
export interface SideRules {
  entry: Rules;
  exit: Rules;
}

export interface Strategy {
  /** At least one side is set. */
  long: SideRules | null;
  short: SideRules | null;
  /** Distance of the stop from the fill (null = no stop). */
  stop: StopSpec | null;
  target: StopSpec | null;
  /** Trailing ATR stop behind the best price since entry. Without a `stop` it also sets the first one. */
  trailing: { period: number; mult: number } | null;
  /** Move the stop to the entry price after this many R of profit (R = the first stop distance). */
  breakevenR: number | null;
  /** Close at the open after this many candles in the trade. */
  timeStop: number | null;
}

/** Version of the saved format; raise it (and migrate) when `Strategy` changes shape. */
export const STRATEGY_VERSION = 1;
