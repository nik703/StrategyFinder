/** The user's named strategies, kept in this browser's localStorage. */

import { checkStrategy, ruleKind } from '../engine/ruleCatalog';
import { STRATEGY_VERSION, type Rules, type SideRules, type Strategy } from '../types/strategy';

export interface SavedStrategy {
  id: string;
  name: string;
  strategy: Strategy;
  updatedAt: number;
}

export const STRATEGIES_KEY = 'strategyfinder.strategies.v1';
export const MAX_NAME = 60;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whether a stored value is a strategy this version of the app can run. */
export function isStrategy(value: unknown): value is Strategy {
  if (!isObject(value)) return false;
  const rules = (entry: unknown): entry is Rules => Array.isArray(entry) && entry.every((block) => Array.isArray(block) && block.every(isObject));
  const side = (entry: unknown): entry is SideRules | null => entry === null || (isObject(entry) && rules(entry.entry) && rules(entry.exit));
  const distance = (entry: unknown): boolean => entry === null || (isObject(entry) && (entry.kind === 'percent' || entry.kind === 'atr'));
  const number = (entry: unknown): boolean => entry === null || typeof entry === 'number';
  if (!side(value.long) || !side(value.short) || !distance(value.stop) || !distance(value.target) || !number(value.breakevenR) || !number(value.timeStop)) return false;
  if (value.trailing !== null && !isObject(value.trailing)) return false;
  try {
    const strategy = value as unknown as Strategy;
    // `ruleKind` throws on conditions this version does not know, `checkStrategy` finds numbers out of range.
    for (const entry of [strategy.long, strategy.short]) {
      if (entry && [...entry.entry, ...entry.exit].flat().some((c) => !ruleKind(c).ops.some((op) => op.value === c.op))) return false;
    }
    return checkStrategy(strategy).errors.length === 0;
  } catch {
    return false;
  }
}

/** Stored strategies, newest first. Entries that cannot be read are left out. */
export function loadStrategies(): SavedStrategy[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(STRATEGIES_KEY) ?? 'null');
    if (!isObject(stored) || stored.version !== STRATEGY_VERSION || !Array.isArray(stored.items)) return [];
    return stored.items
      .filter((item): item is SavedStrategy => isObject(item) && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.updatedAt === 'number' && isStrategy(item.strategy))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

/** Store the list. False when the browser refuses (private mode, full storage): it then lasts for the visit only. */
export function storeStrategies(items: readonly SavedStrategy[]): boolean {
  try {
    window.localStorage.setItem(STRATEGIES_KEY, JSON.stringify({ version: STRATEGY_VERSION, items }));
    return true;
  } catch {
    return false;
  }
}

/** `name`, or "name 2", "name 3" … when another strategy already uses it. */
export function uniqueName(name: string, items: readonly SavedStrategy[], ownId?: string): string {
  const base = name.trim().slice(0, MAX_NAME) || 'My strategy';
  const taken = new Set(items.filter((item) => item.id !== ownId).map((item) => item.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`;
}
