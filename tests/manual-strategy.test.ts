/**
 * "Test my own strategy": the Strategy Builder's genome helpers and the optimiser worker's manual
 * run, which must score a hand-built strategy exactly like the search scores a found one.
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { buildDataset } from '../src/data/basket';
import { generateSyntheticCandles } from '../src/data/synthetic';
import { createContext, evaluateCandidate } from '../src/engine/evaluation';
import {
  builderFilters,
  builderParameters,
  builderTriggers,
  conformsTo,
  countParameters,
  defaultManualGenome,
  editManualGenome,
  genomeSignature,
  MAX_PARAMETERS,
  type GenomeLimits,
} from '../src/engine/genome';
import { builderLimits, DEFAULT_CONFIG } from '../src/lib/config';
import { manualGenomeFor } from '../src/lib/manualStrategy';
import {
  DEFAULT_SIZING,
  HYPOTHESIS_IDS,
  type BacktestSettings,
  type NamedDataset,
  type StrategyGenome,
  type TrialStats,
  type WorkerRequest,
  type WorkerResponse,
} from '../src/types/trading';

interface FakeScope {
  onmessage: ((event: { data: WorkerRequest }) => void) | null;
  postMessage: (message: WorkerResponse) => void;
}
const scope: FakeScope = { onmessage: null, postMessage: () => undefined };
type Of<T extends WorkerResponse['type']> = Extract<WorkerResponse, { type: T }>;

const LIMITS: GenomeLimits = { maxLookback: 200, hasVolume: true, barMs: 86_400_000, maPeriods: 'grid' };

const settings: BacktestSettings = {
  initialCapital: 10_000,
  feePct: 0.1,
  slippagePct: 0.05,
  tradeMode: 'long-only',
  sizing: DEFAULT_SIZING,
  fundingPctPerBar: 0,
};

function dataset(symbol: string): NamedDataset {
  const series = generateSyntheticCandles(symbol, '1d', '5y', Date.UTC(2026, 0, 15));
  return { symbol, data: buildDataset({ [symbol]: series }, [{ symbol, weight: 1 }]).data };
}

function runManual(datasets: NamedDataset[], genome: StrategyGenome, priorTrials?: TrialStats): Promise<WorkerResponse[]> {
  return new Promise((resolve) => {
    const messages: WorkerResponse[] = [];
    scope.postMessage = (message) => {
      messages.push(message);
      if (message.type === 'done' || message.type === 'error') resolve(messages);
    };
    scope.onmessage?.({
      data: { type: 'start', payload: { datasets, settings, hypothesis: genome.hypothesis ?? 'TREND_FOLLOWING', manualGenome: genome, priorTrials, robustTarget: 1 } },
    });
  });
}

function request(message: WorkerRequest): WorkerResponse {
  let reply: WorkerResponse | null = null;
  scope.postMessage = (response) => {
    reply = response;
  };
  scope.onmessage?.({ data: message });
  if (reply === null) throw new Error('The worker did not answer.');
  return reply;
}

beforeAll(async () => {
  (globalThis as unknown as { self: FakeScope }).self = scope;
  await import('../src/workers/optimizer.worker');
});

describe('Strategy Builder helpers', () => {
  it('offers a valid default strategy, triggers and filters for every market idea', () => {
    for (const h of HYPOTHESIS_IDS) {
      const genome = defaultManualGenome(h, 'long-only', LIMITS);
      expect(genome, h).not.toBeNull();
      expect(conformsTo(genome as StrategyGenome, LIMITS), h).toBe(true);
      expect(countParameters(genome as StrategyGenome, LIMITS)).toBeLessThanOrEqual(MAX_PARAMETERS);
      const triggers = builderTriggers(h, LIMITS);
      expect(triggers.length).toBeGreaterThan(0);
      // Every offered trigger, with every filter offered for it, is a valid strategy of the idea.
      for (const trigger of triggers) {
        for (const filter of builderFilters(h, trigger.condition, 'long-only', LIMITS)) {
          const edit = editManualGenome(genome as StrategyGenome, 'long-only', LIMITS, (draft) => {
            draft.longEntry.conditions = [trigger.condition, filter.condition];
          });
          expect(edit.ok, `${h} ${trigger.id} + ${filter.id}`).toBe(true);
        }
      }
    }
  });

  it('never offers a filter from the trigger’s own indicator family', () => {
    const cross = builderTriggers('TREND_FOLLOWING', LIMITS).find((part) => part.id === 'MA_CROSS');
    expect(cross).toBeDefined();
    const filters = builderFilters('TREND_FOLLOWING', cross!.condition, 'long-only', LIMITS).map((part) => part.id);
    expect(filters).toEqual(['ADX_TRENDING']);
  });

  it('refuses edits past the parameter cap instead of silently dropping parts', () => {
    // MA cross (2) + ADX filter (1) + ATR stop and target (2) = 5: a time stop would make 6.
    const cross = builderTriggers('TREND_FOLLOWING', LIMITS).find((part) => part.id === 'MA_CROSS')!;
    const adx = builderFilters('TREND_FOLLOWING', cross.condition, 'long-only', LIMITS)[0];
    const base = editManualGenome(defaultManualGenome('TREND_FOLLOWING', 'long-only', LIMITS)!, 'long-only', LIMITS, (draft) => {
      draft.longEntry.conditions = [cross.condition, adx.condition];
    });
    expect(base.ok).toBe(true);
    if (!base.ok) return;
    expect(countParameters(base.genome, LIMITS)).toBe(5);
    const more = editManualGenome(base.genome, 'long-only', LIMITS, (draft) => {
      draft.maxBarsInTrade = 20;
    });
    expect(more.ok).toBe(false);
    if (!more.ok) expect(more.reason).toMatch(/limit is 5/);
  });

  it('reports when normalisation had to change an edit', () => {
    const genome = defaultManualGenome('VOL_BREAKOUT', 'long-only', LIMITS)!;
    // A trailing stop needs a target at least 1 ATR beyond a 2 ATR stop; 2.5 is too close.
    const edit = editManualGenome(genome, 'long-only', LIMITS, (draft) => {
      if (draft.exit.mode === 'dynamic') {
        draft.exit.takeProfitAtrMult = 2.5;
        draft.exit.trailing = true;
      }
    });
    expect(edit.ok).toBe(true);
    if (edit.ok) {
      expect(edit.adjusted).toBe(true);
      expect(edit.genome.exit.mode === 'dynamic' && edit.genome.exit.trailing).toBe(false);
    }
    // An edit that fits is taken as-is.
    const fits = editManualGenome(genome, 'long-only', LIMITS, (draft) => {
      if (draft.exit.mode === 'dynamic') draft.exit.stopAtrMult = 3;
    });
    expect(fits.ok && !fits.adjusted).toBe(true);
  });

  it('exposes every tunable value with its grid, grouped by part', () => {
    const genome = defaultManualGenome('DIP_IN_UPTREND', 'long-only', LIMITS)!;
    const parameters = builderParameters(genome, LIMITS);
    expect(parameters.length).toBe(countParameters(genome, LIMITS));
    expect(new Set(parameters.map((p) => p.group))).toEqual(new Set(['trigger', 'filter', 'exit']));
    for (const p of parameters) expect(p.options).toContain(p.value);
  });

  it('resolves the builder strategy from the run configuration', () => {
    const config = { ...DEFAULT_CONFIG, runMode: 'manual' as const, hypothesis: 'TREND_FOLLOWING' as const, manualGenome: null };
    const genome = manualGenomeFor(config)!;
    expect(genome.hypothesis).toBe('TREND_FOLLOWING');
    expect(conformsTo(genome, builderLimits(config))).toBe(true);
    // A saved strategy of another idea is replaced by the new idea's default.
    expect(manualGenomeFor({ ...config, hypothesis: 'RANGE_REVERSION', manualGenome: genome })!.hypothesis).toBe('RANGE_REVERSION');
  });
});

describe('optimizer worker: manual run', () => {
  const data = [dataset('BTC-USD')];
  const genome = defaultManualGenome('TREND_FOLLOWING', 'long-only', LIMITS)!;

  it('backtests exactly the submitted strategy as one trial, scored like the search scores it', async () => {
    const messages = await runManual(data, genome);
    expect(messages.find((m) => m.type === 'error')).toBeUndefined();
    const done = messages.find((m): m is Of<'done'> => m.type === 'done')!;
    expect(done.reason).toBe('manual');
    expect(done.evaluations).toBe(1);
    expect(done.runTrials.count).toBe(1);
    expect(done.strategies).toHaveLength(1);
    const result = done.strategies[0];
    expect(result.id).toBe('Custom-1');
    expect(genomeSignature(result.genome)).toBe(genomeSignature(genome));
    expect(result.holdout).toBeNull();
    expect(result.monteCarlo).not.toBeUndefined();

    // The same figures the search would have recorded for this genome.
    const ctx = createContext(data, settings, 64 * 1024 * 1024);
    const direct = evaluateCandidate(ctx, genome, -Infinity);
    expect(result.search).toEqual(direct.scores[0].metrics.search);
    expect(result.validation).toEqual(direct.scores[0].metrics.validation);
  });

  it('supports the robustness analysis and the one-shot holdout lock afterwards', async () => {
    await runManual(data, genome);
    const analysis = request({ type: 'analyze', strategyId: 'Custom-1', genome }) as Of<'analysis'>;
    expect(analysis.type).toBe('analysis');
    const locked = request({ type: 'lock', strategyId: 'Custom-1', priorReveals: 0, simulated: true }) as Of<'locked'>;
    expect(locked.type).toBe('locked');
    expect(locked.strategy.holdout).not.toBeNull();
    expect(locked.strategy.verdict).not.toBeNull();
  });

  it('counts earlier trials on the window: more prior tries lower the deflated Sharpe', async () => {
    const fresh = (await runManual(data, genome)).find((m): m is Of<'done'> => m.type === 'done')!;
    const tuned = (await runManual(data, genome, { count: 2000, mean: 0.3, m2: 2000 * 0.25 })).find((m): m is Of<'done'> => m.type === 'done')!;
    expect(tuned.strategies[0].dsr).toBeLessThanOrEqual(fresh.strategies[0].dsr);
    expect(tuned.windowTrials).toBe(2001);
  });
});
