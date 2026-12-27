/** Runs the slow jobs (tuning, walk-forward testing, sensitivity, prop firm risks) away from the page. */

import type { AccountAsset } from '../engine/account';
import { IndicatorCache } from '../engine/indicators';
import { combinations, nearbyResults, runGrid, walkForward, type Goal, type GridCell, type NearbyResult, type SettingRange, type TestPeriod, type WalkForwardResult } from '../engine/optimiser';
import { compareRisks, propOutlook, type PropOutlook, type RiskLevel } from '../engine/propFirm';
import type { PropRules } from '../engine/propLimits';
import type { Strategy } from '../types/strategy';
import type { BacktestSettings, OHLCV } from '../types/trading';

interface JobBase {
  assets: { symbol: string; data: OHLCV; settings: BacktestSettings }[];
  strategy: Strategy;
  period: TestPeriod;
}
export type StrategyJob = JobBase & ({ kind: 'nearby' } | { kind: 'outlook'; rules: PropRules; horizons: number[]; fundedDays: number[] } | { kind: 'risks'; rules: PropRules; risks: number[]; days: number } | { kind: 'optimise'; ranges: SettingRange[]; goal: Goal; steps: number });

export interface OptimiseResult {
  cells: GridCell[];
  walk: WalkForwardResult;
}
export type JobMessage = { type: 'progress'; done: number } | { type: 'done'; result: NearbyResult[] | PropOutlook | RiskLevel[] | OptimiseResult } | { type: 'error'; message: string };

/** Memory the indicators of all markets may use together. */
const MEMORY = 256 * 1024 * 1024;

const send = (message: JobMessage): void => self.postMessage(message);

self.onmessage = ({ data: job }: MessageEvent<StrategyJob>): void => {
  try {
    const assets = job.assets.map(({ symbol, data, settings }): AccountAsset => ({ symbol, settings, ind: new IndicatorCache(data, MEMORY / job.assets.length) }));
    if (job.kind === 'nearby') {
      send({ type: 'done', result: nearbyResults(assets, job.strategy, job.period) });
      return;
    }
    if (job.kind === 'outlook') {
      send({ type: 'done', result: propOutlook(assets, job.strategy, job.period, job.rules, job.horizons, job.fundedDays) });
      return;
    }
    if (job.kind === 'risks') {
      send({ type: 'done', result: compareRisks(assets, job.strategy, job.period, job.rules, job.risks, job.days) });
      return;
    }
    const total = combinations(job.ranges).length * (1 + job.steps);
    let count = 0;
    let reported = 0;
    const onCell = (): void => {
      count++;
      if (performance.now() - reported < 100) return;
      reported = performance.now();
      send({ type: 'progress', done: count / total });
    };
    const cells = runGrid(assets, job.strategy, job.ranges, job.period, onCell);
    send({ type: 'done', result: { cells, walk: walkForward(assets, job.strategy, job.ranges, job.period, job.goal, job.steps, onCell) } });
  } catch (cause) {
    send({ type: 'error', message: cause instanceof Error ? cause.message : 'The calculation failed.' });
  }
};
