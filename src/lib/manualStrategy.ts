/**
 * The hand-built strategy of "Test my own strategy" mode, resolved for the current setup: the
 * builder's strategy normalised to the direction mode and the estimated data limits, or the market
 * idea's default when there is none yet (or the idea changed). The Strategy Builder renders it and
 * the run backtests exactly this genome.
 */

import { conformsTo, defaultManualGenome, normalizeGenome } from '../engine/genome';
import type { StrategyGenome } from '../types/trading';
import { builderLimits, type RunConfig } from './config';

export function manualGenomeFor(config: RunConfig): StrategyGenome | null {
  const limits = builderLimits(config);
  const saved = config.manualGenome;
  if (saved && saved.hypothesis === config.hypothesis) {
    const genome = normalizeGenome(saved, config.tradeMode, limits);
    if (conformsTo(genome, limits)) return genome;
  }
  return defaultManualGenome(config.hypothesis, config.tradeMode, limits);
}
