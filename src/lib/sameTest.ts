import { applyValues, type SettingRange } from '../engine/optimiser';
import type { BacktestSetup } from './backtestSetup';

/** Whether two setups test the same thing apart from the values of the tuned settings. */
export function sameTest(a: BacktestSetup, b: BacktestSetup, ranges: readonly SettingRange[]): boolean {
  try {
    const plain = (setup: BacktestSetup): string => JSON.stringify({ ...setup, strategy: applyValues(setup.strategy, ranges, ranges.map(() => 0)) });
    return plain(a) === plain(b);
  } catch {
    // A tuned setting no longer exists in one of them.
    return false;
  }
}
