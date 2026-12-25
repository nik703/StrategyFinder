/** Rule catalogue, optimiser, walk-forward test, next signal, saved strategies and the trust summary. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { toOhlcv } from '../src/data/candles';
import { generateSyntheticCandles } from '../src/data/synthetic';
import { accountMetrics, runAccount, type AccountAsset } from '../src/engine/account';
import { evaluateRules } from '../src/engine/backtester';
import { IndicatorCache } from '../src/engine/indicators';
import { nextSignals } from '../src/engine/nextSignal';
import { applyValues, combinations, nearbyResults, pickBest, rangeError, rangeValues, runGrid, TUNE_PARTS, walkForward, type GridCell, type SettingRange } from '../src/engine/optimiser';
import { checkStrategy, defaultStrategy, mirrorCondition, mirrorSide, RULE_KINDS, ruleKind, rulesFormula, strategyParameters, withOp, withParameter } from '../src/engine/ruleCatalog';
import { defaultSetup, settingsFor } from '../src/lib/backtestSetup';
import { sameTest } from '../src/lib/sameTest';
import { isStrategy, loadStrategies, STRATEGIES_KEY, storeStrategies, uniqueName } from '../src/lib/savedStrategies';
import { sampleCheck, sensitivityCheck, unseenCheck, verdict } from '../src/lib/verdict';
import type { SideRules, Strategy } from '../src/types/strategy';
import type { OHLCV } from '../src/types/trading';

const NOW = Date.UTC(2026, 0, 15);
const setup = defaultSetup(NOW);
const base = defaultStrategy();
const candles = (symbol: string): OHLCV => toOhlcv(generateSyntheticCandles(symbol, '1d', '5y', NOW));
const btc = candles('BTC-USD');
const assets: AccountAsset[] = [{ symbol: 'BTC-USD', ind: new IndicatorCache(btc), settings: settingsFor(setup, 'BTC-USD') }];
const period = { start: btc.t[250], end: NOW, maxPositions: 1 };
const FAST: SettingRange = { id: 'long.entry.0.0.fastPeriod', from: 5, to: 25, step: 5 };
const SLOW: SettingRange = { id: 'long.entry.0.0.slowPeriod', from: 20, to: 60, step: 10 };

afterEach(() => vi.unstubAllGlobals());

describe('rule catalogue', () => {
  it('starts every condition inside its own limits, and finds it again', () => {
    for (const kind of RULE_KINDS) {
      const condition = kind.create();
      expect(ruleKind(condition)).toBe(kind);
      expect(kind.ops.some((op) => op.value === condition.op)).toBe(true);
      expect(checkStrategy({ ...base, long: { entry: [[condition]], exit: [] } }).errors, kind.id).toEqual([]);
    }
  });

  it('mirrors every condition back to itself', () => {
    for (const kind of RULE_KINDS) {
      for (const { value } of kind.ops) {
        const condition = withOp(kind.create(), value);
        expect(mirrorCondition(mirrorCondition(condition)), kind.id).toEqual(condition);
      }
    }
  });

  it('writes and / or with brackets only where they are needed', () => {
    const [a, b, c] = [RULE_KINDS[4], RULE_KINDS[1], RULE_KINDS[7]].map((kind) => kind.create());
    expect(rulesFormula([[a, b]])).toBe('RSI(14) < 30 and Close > EMA(200)');
    expect(rulesFormula([[a, b], [c]])).toBe('(RSI(14) < 30 and Close > EMA(200)) or CCI(20) crosses above -100');
  });

  it('changes exactly the one number asked for, without touching the original', () => {
    const both: Strategy = { ...base, short: mirrorSide(base.long as SideRules), trailing: { period: 14, mult: 3 }, breakevenR: 1, timeStop: 20 };
    const parameters = strategyParameters(both);
    expect(parameters.length).toBe(4 + 4 + 2 + 2);
    for (const { id, value, step } of parameters) {
      const changed = strategyParameters(withParameter(both, id, value + step));
      changed.forEach((after, i) => expect(after.value).toBe(parameters[i].id === id ? value + step : parameters[i].value));
    }
    expect(strategyParameters(both)).toEqual(parameters);
    expect(() => withParameter(both, 'short.exit.0.0.period', 5)).toThrow(/Unknown/);
  });

  it('blocks impossible rules and only warns about many numbers or a missing stop', () => {
    expect(checkStrategy(withParameter(base, 'long.entry.0.0.fastPeriod', 80)).errors[0]).toContain('shorter than the slow');
    expect(checkStrategy({ ...base, long: { entry: [], exit: [] } }).errors[0]).toContain('at least one condition');
    const open = checkStrategy({ ...base, stop: null, target: null });
    expect(open.errors).toEqual([]);
    expect(open.warnings.join()).toMatch(/held until the end.*no stop/);
    const many = checkStrategy({ ...base, short: mirrorSide(base.long as SideRules), trailing: { period: 14, mult: 3 } });
    expect(many.errors).toEqual([]);
    expect(many.warnings.join()).toContain('10 adjustable numbers');
  });
});

describe('optimiser', () => {
  it('covers a range without rounding drift and explains ranges it cannot run', () => {
    expect(rangeValues({ id: 'x', from: 0.1, to: 0.7, step: 0.1 })).toEqual([0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]);
    expect(rangeError([FAST, SLOW])).toBeNull();
    expect(rangeError([])).toContain('at least one');
    expect(rangeError([FAST, FAST])).toContain('once');
    expect(rangeError([{ ...FAST, step: 100 }])).toContain('two values');
    expect(rangeError([{ ...FAST, to: 24, step: 1 }, { ...SLOW, step: 2 }, { id: 'stop.mult', from: 1, to: 4, step: 1 }])).toContain('combinations');
  });

  it('gives every combination the result of a plain backtest, and skips the impossible ones', () => {
    const cells = runGrid(assets, base, [FAST, SLOW], period);
    expect(cells.map((cell) => cell.values)).toEqual(combinations([FAST, SLOW]));
    for (const { values, result } of cells) {
      if (values[0] >= values[1]) {
        expect(result).toBeNull();
        continue;
      }
      const run = runAccount(assets, applyValues(base, [FAST, SLOW], values), period);
      expect(result?.roi).toBeCloseTo((run.equity[run.equity.length - 1] / setup.capital - 1) * 100, 9);
    }
  });

  it('prefers a good area to a lone spike, and never picks a combination that hardly traded', () => {
    const cell = (cagr: number, trades = 50): GridCell => ({ values: [0], result: { roi: cagr, cagr, maxDrawdown: 10, sharpe: 1, trades } });
    const range = { id: 'x', from: 1, to: 7, step: 1 };
    expect(pickBest([cell(0), cell(40), cell(0), cell(0), cell(20), cell(22), cell(20)], [range], 'return')).toBe(5);
    expect(pickBest([cell(0), cell(0), cell(0), cell(5), cell(90, 2), cell(5), cell(0)], [range], 'return')).not.toBe(4);
    expect(pickBest(Array.from({ length: 7 }, () => cell(9, 1)), [range], 'return')).toBe(-1);
  });

  it('chooses each walk-forward step from earlier prices only', () => {
    const steps = 4;
    const whole = walkForward(assets, base, [FAST, SLOW], period, 'sharpe', steps);
    expect(whole.steps).toHaveLength(steps);
    const part = (period.end - period.start) / (TUNE_PARTS + steps);
    whole.steps.forEach((step, i) => {
      expect(step.testStart).toBeCloseTo(period.start + (i + TUNE_PARTS) * part, 3);
      expect(step.tuneStart).toBeCloseTo(step.testStart - TUNE_PARTS * part, 3);
    });
    // Ruin every price from the second test period on: nothing chosen or earned before it may change.
    const from = whole.steps[1].testStart;
    const poison = (values: Float64Array): Float64Array => values.map((value, i) => (btc.t[i] >= from ? 1 + (i % 7) : value));
    const poisoned = { ...btc, o: poison(btc.o), h: poison(btc.h), l: poison(btc.l), c: poison(btc.c) };
    const other = walkForward([{ ...assets[0], ind: new IndicatorCache(poisoned) }], base, [FAST, SLOW], period, 'sharpe', steps);
    expect(other.steps[0]).toEqual(whole.steps[0]);
    expect(other.steps[1].values).toEqual(whole.steps[1].values);
    // The joined account is the product of its steps, and every candle appears once.
    expect(whole.metrics.roi).toBeCloseTo((whole.steps.reduce((growth, step) => growth * (1 + step.roi / 100), 1) - 1) * 100, 6);
    for (let i = 1; i < whole.time.length; i++) expect(whole.time[i]).toBeGreaterThan(whole.time[i - 1]);
    expect(whole.metrics.trades).toBe(whole.steps.reduce((sum, step) => sum + step.trades, 0));
  });

  it('nudges every number both ways', () => {
    const nearby = nearbyResults(assets, base, period);
    const labels = new Set(nearby.map((entry) => `${entry.context}|${entry.label}`));
    expect(labels.size).toBe(strategyParameters(base).length);
    const fast = nearby.filter((entry) => entry.label === 'Fast length').map((entry) => entry.value);
    expect(fast).toEqual([16, 18, 22, 24]);
    const expected = accountMetrics(runAccount(assets, withParameter(base, 'long.entry.0.0.fastPeriod', 16), period), setup.capital).roi;
    expect(nearby.find((entry) => entry.label === 'Fast length')?.roi).toBeCloseTo(expected, 9);
  });
});

describe('next signal', () => {
  it('finds the closing price at which the rule really becomes true', () => {
    let checked = 0;
    for (const op of ['cross_above', 'cross_below'] as const) {
      const strategy: Strategy = { ...base, long: { entry: [[{ ind: 'PRICE_MA', maType: 'EMA', period: 20, op }]], exit: [] } };
      for (let end = 400; end < btc.c.length; end += 40) {
        const cut = (values: Float64Array): Float64Array => values.slice(0, end);
        const data: OHLCV = { t: cut(btc.t), o: cut(btc.o), h: cut(btc.h), l: cut(btc.l), c: cut(btc.c), v: cut(btc.v) };
        const [signal] = nextSignals(data, strategy);
        if (signal.triggerPrice === null || signal.now) continue;
        // At the trigger the EMA of the extended series equals the price.
        const ema = new IndicatorCache(data).ema(20)[end - 1];
        expect(signal.triggerPrice / ema).toBeCloseTo(1, 4);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(5);
  });

  it('says when the rule is already true, for each side', () => {
    const strategy: Strategy = { ...base, long: { entry: [[{ ind: 'VOLUME', period: 20, op: 'gt', level: 0.1 }]], exit: [] }, short: { entry: [[{ ind: 'RSI', period: 14, op: 'gt', level: 99 }]], exit: [] } };
    const [long, short] = nextSignals(btc, strategy);
    const ind = new IndicatorCache(btc);
    const out = new Uint8Array(ind.n);
    evaluateRules(strategy.long!.entry, ind, out, new Uint8Array(ind.n));
    expect(long.now).toBe(out[ind.n - 1] === 1);
    expect(short).toMatchObject({ side: 'short', now: false, conditions: [[{ met: false }]] });
  });
});

describe('saved strategies', () => {
  it('survives a round trip, and drops entries it cannot run', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value) } });
    expect(loadStrategies()).toEqual([]);
    const item = { id: 'a', name: 'Cross', strategy: base, updatedAt: 1 };
    const newer = { ...item, id: 'b', updatedAt: 2 };
    expect(storeStrategies([item, newer])).toBe(true);
    expect(loadStrategies()).toEqual([newer, item]);
    const stored = JSON.parse(store.get(STRATEGIES_KEY) as string);
    stored.items[0].strategy.long.entry[0][0].ind = 'NEW_THING';
    stored.items.push(null, { id: 'c' });
    store.set(STRATEGIES_KEY, JSON.stringify(stored));
    expect(loadStrategies()).toEqual([newer]);
    store.set(STRATEGIES_KEY, 'not json');
    expect(loadStrategies()).toEqual([]);
  });

  it('accepts every kind of condition and refuses broken strategies', () => {
    for (const kind of RULE_KINDS) expect(isStrategy(JSON.parse(JSON.stringify({ ...base, long: { entry: [[kind.create()]], exit: [] } })))).toBe(true);
    for (const broken of [null, {}, { ...base, long: { entry: [[]], exit: [] } }, { ...base, stop: 5 }, { ...base, stop: { kind: 'atr' } }, { ...base, long: { entry: [[{ ind: 'RSI', op: 'gt' }]], exit: [] } }]) {
      expect(isStrategy(broken)).toBe(false);
    }
  });

  it('keeps names unique', () => {
    const items = [{ id: 'a', name: 'Dip', strategy: base, updatedAt: 1 }, { id: 'b', name: 'dip 2', strategy: base, updatedAt: 1 }];
    expect(uniqueName('Dip', items)).toBe('Dip 3');
    expect(uniqueName('Dip', items, 'a')).toBe('Dip');
    expect(uniqueName('  ', items)).toBe('My strategy');
  });

  it('recognises the same test with other tuned values', () => {
    const other = { ...setup, strategy: withParameter(base, FAST.id, 15) };
    expect(sameTest(setup, other, [FAST])).toBe(true);
    expect(sameTest(setup, other, [SLOW])).toBe(false);
    expect(sameTest(setup, { ...other, interval: '4h' }, [FAST])).toBe(false);
    expect(sameTest(setup, { ...setup, strategy: { ...base, long: null } }, [FAST])).toBe(false);
  });
});

describe('trust summary', () => {
  const near = (...rois: number[]) => rois.map((roi) => ({ context: 'Stop', label: 'Distance', value: 2, roi }));
  it('is only good when all three checks are', () => {
    expect([10, 50, 200].map((n) => sampleCheck(n).status)).toEqual(['bad', 'mixed', 'good']);
    expect(sensitivityCheck(40, near(30, 35, 38, 41)).status).toBe('good');
    expect(sensitivityCheck(40, near(3, 5, -8, -2)).status).toBe('bad');
    expect(sensitivityCheck(-5, near(30)).status).toBe('bad');
    expect(unseenCheck(null).status).toBe('unknown');
    const good = { ...sampleCheck(200) };
    expect(verdict(good, good, good).status).toBe('good');
    expect(verdict(good, sampleCheck(50), good).status).toBe('mixed');
    expect(verdict(good, unseenCheck(null), sampleCheck(50)).status).toBe('unknown');
    expect(verdict(unseenCheck(null), sampleCheck(1), good).status).toBe('bad');
  });
});
