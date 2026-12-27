/** Start a job in the strategy worker. */

import type { AccountAsset } from '../engine/account';
import type { Goal, NearbyResult, SettingRange, TestPeriod } from '../engine/optimiser';
import type { PropOutlook, RiskLevel } from '../engine/propFirm';
import type { PropRules } from '../engine/propLimits';
import type { Strategy } from '../types/strategy';
import type { JobMessage, OptimiseResult, StrategyJob } from '../workers/strategy.worker';

export interface RunningJob<T> {
  result: Promise<T>;
  /** Stop at once. `result` then never settles. */
  cancel: () => void;
}

function start<T>(job: StrategyJob, onProgress?: (done: number) => void): RunningJob<T> {
  const worker = new Worker(new URL('../workers/strategy.worker.ts', import.meta.url), { type: 'module' });
  const result = new Promise<T>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<JobMessage>) => {
      if (data.type === 'progress') {
        onProgress?.(data.done);
        return;
      }
      worker.terminate();
      if (data.type === 'done') resolve(data.result as T);
      else reject(new Error(data.message));
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error('The calculation could not be started. Reload the page and try again.'));
    };
  });
  worker.postMessage(job);
  return { result, cancel: () => worker.terminate() };
}

const base = (assets: readonly AccountAsset[], strategy: Strategy, period: TestPeriod) => ({
  assets: assets.map(({ symbol, ind, settings }) => ({ symbol, data: ind.data, settings })),
  strategy,
  period,
});

export const startNearby = (assets: readonly AccountAsset[], strategy: Strategy, period: TestPeriod): RunningJob<NearbyResult[]> =>
  start({ ...base(assets, strategy, period), kind: 'nearby' });

export const startOutlook = (assets: readonly AccountAsset[], strategy: Strategy, period: TestPeriod, options: { rules: PropRules; horizons: number[]; fundedDays: number[] }): RunningJob<PropOutlook> =>
  start({ ...base(assets, strategy, period), ...options, kind: 'outlook' });

export const startRisks = (
  assets: readonly AccountAsset[],
  strategy: Strategy,
  period: TestPeriod,
  options: { rules: PropRules; risks: number[]; days: number },
): RunningJob<RiskLevel[]> => start({ ...base(assets, strategy, period), ...options, kind: 'risks' });

export const startOptimise = (
  assets: readonly AccountAsset[],
  strategy: Strategy,
  period: TestPeriod,
  options: { ranges: SettingRange[]; goal: Goal; steps: number },
  onProgress: (done: number) => void,
): RunningJob<OptimiseResult> => start({ ...base(assets, strategy, period), ...options, kind: 'optimise' }, onProgress);
