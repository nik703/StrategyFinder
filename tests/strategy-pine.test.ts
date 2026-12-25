/**
 * The Pine export of user-built strategies. The generated script is run with the subset interpreter
 * in `helpers/pineInterpreter.ts`, on the same candles as `runStrategy`: signals, orders, exit levels
 * and the resulting trades must agree.
 */

import { describe, expect, it } from 'vitest';
import { generateSyntheticCandles } from '../src/data/synthetic';
import { toOhlcv } from '../src/data/candles';
import { BacktestWorkspace, evaluateRules, EXIT_REASON, runStrategy } from '../src/engine/backtester';
import { mulberry32 } from './helpers/random';
import { IndicatorCache } from '../src/engine/indicators';
import { defaultStrategy, mirrorSide, RULE_KINDS, withOp } from '../src/engine/ruleCatalog';
import { strategyToPine, type StrategyPineOptions } from '../src/engine/strategyPine';
import type { SideRules, Strategy } from '../src/types/strategy';
import type { BacktestSettings, Condition, OHLCV } from '../src/types/trading';
import { PineProgram } from './helpers/pineInterpreter';

const data: OHLCV = toOhlcv(generateSyntheticCandles('ETH-USD', '4h', '1y', Date.UTC(2026, 0, 15)));
const n = data.c.length;
const ind = new IndicatorCache(data);

/** Slippage is off: Pine charges it as commission, so it would shift the engine's fills only. */
const settings: BacktestSettings = {
  initialCapital: 10_000,
  feePct: 0.1,
  slippagePct: 0,
  sizing: { mode: 'risk', riskPct: 1, compounding: false },
  fundingPctPerBar: 0,
};
const options: StrategyPineOptions = { name: 'Test', symbol: 'ETH-USD', interval: '4h', settings };

const none = { stop: null, target: null, trailing: null, breakevenR: null, timeStop: null };
const rsi = (op: Condition['op'], level: number, period = 14): Condition => ({ ind: 'RSI', period, op, level });
const cross: Condition = { ind: 'MA_CROSS', fastType: 'EMA', fastPeriod: 8, slowType: 'SMA', slowPeriod: 21, op: 'cross_above' };
const cci: Condition = { ind: 'CCI', period: 20, op: 'cross_above', level: -100 };
const long: SideRules = { entry: [[cross], [cci, rsi('lt', 55)]], exit: [[rsi('cross_above', 70)]] };
const short: SideRules = { entry: [[withOp(cross, 'cross_below')], [withOp(cci, 'cross_below')]], exit: [[rsi('cross_below', 35)]] };

const code = (script: string): string => script.split('\n').filter((l) => !l.startsWith('//')).join('\n');
const CONDITIONS = RULE_KINDS.flatMap((kind) => kind.ops.map(({ value }) => ({ id: `${kind.id} ${value}`, condition: withOp(kind.create(), value) })));

describe('strategyToPine text', () => {
  it('writes and/or rules with one top-level variable per condition', () => {
    const script = strategyToPine({ ...none, long: { entry: [[cross, rsi('lt', 40)], [cci]], exit: [] }, short: null }, options);
    expect(script).toContain('\nlongEntry1_1 = ta.crossover(ema_8, sma_21)\nlongEntry1_2 = rsi_14 < 40\nlongEntry2_1 = ta.crossover(cci_20, -100)\n');
    expect(script).toContain('\nlongEntry = (longEntry1_1 and longEntry1_2) or longEntry2_1\n');
    const ands = strategyToPine({ ...none, long: { entry: [[], [cross, cci]], exit: [[]] }, short: null }, options);
    expect(ands).toContain('\nlongEntry = longEntry1_1 and longEntry1_2\n');
    expect(ands).not.toContain('longExit');
  });

  it('sends only the exits the strategy has', () => {
    const make = (exits: Partial<Strategy>): string => code(strategyToPine({ ...none, long, short: null, ...exits }, options));
    const bare = make({ breakevenR: 1 });
    expect(bare).not.toMatch(/strategy\.exit|breakevenR|na\b/);
    expect(bare).toContain('orderQty = maxQty');
    const stopOnly = make({ stop: { kind: 'percent', pct: 3 } });
    expect(stopOnly).toContain('strategy.exit("Long exit", from_entry="Long", loss=stopTicks)');
    expect(stopOnly).toContain('strategy.exit("Long exit", from_entry="Long", stop=longStop)');
    const targetOnly = make({ target: { kind: 'atr', period: 14, mult: 3 } });
    expect(targetOnly).toContain('strategy.exit("Long exit", from_entry="Long", profit=targetTicks)');
    expect(targetOnly).toContain('strategy.exit("Long exit", from_entry="Long", limit=longTarget)');
  });

  it('exports one-sided strategies without the other side', () => {
    const exits = { ...none, stop: { kind: 'atr', period: 14, mult: 2 }, timeStop: 9 } as const;
    const shortOnly = code(strategyToPine({ ...exits, long: null, short }, options));
    expect(shortOnly).toContain('strategy.entry("Short", strategy.short');
    expect(shortOnly).not.toMatch(/strategy\.long|"Long|\blong(Entry|Exit|Signal|Enter|Close|Stop)/);
    const longOnly = code(strategyToPine({ ...exits, long, short: null }, options));
    expect(longOnly).not.toMatch(/strategy\.short|"Short|\bshort(Entry|Exit|Signal|Enter|Close|Stop)/);
  });

  it('keeps user text on one line and inside its string', () => {
    const script = strategyToPine(defaultStrategy(), { ...options, name: 'Caf\u00e9 "A\\B"\r\nstrategy.close_all()\u2028x', symbol: 'ETH\n//@version=4' });
    const lines = script.split('\n');
    expect(lines.filter((l) => l.startsWith('strategy('))).toHaveLength(1);
    expect(script).toContain('strategy("Cafe \\"A\\\\B\\" strategy.close_all() x", overlay');
    expect(lines.some((l) => l.startsWith('strategy.close_all') || l.startsWith('//@version=4'))).toBe(false);
    expect(script).toMatch(/^[\x20-\x7e\n]*$/);
    expect(strategyToPine(defaultStrategy(), { ...options, name: ' \n ' })).toContain('strategy("My strategy"');
  });

  it('describes the rules and differences, and no optimiser results', () => {
    const script = strategyToPine({ ...none, long, short }, { ...options, settings: { ...settings, slippageAtrMult: 0.03, borrowPctPerBar: 0.01 } });
    for (const text of ['ETH-USD', '4 hour', 'Buy when', 'Sell when', 'Short when', 'Cover when', 'OR  ', 'volatile markets is not modelled', 'did charge them']) expect(script).toContain(text);
    expect(script).not.toMatch(/train|validation|holdout|trials|sharpe/i);
    expect(strategyToPine({ ...none, long, short }, options)).not.toContain('volatile markets');
  });
});

describe('strategyToPine parity with the engine', () => {
  it.each(CONDITIONS)('gives the same signal for $id', ({ condition }) => {
    const strategy: Strategy = { ...none, long: { entry: [[condition]], exit: [] }, short: null };
    const script = strategyToPine(strategy, options);
    expect(script).not.toMatch(/undefined|NaN|Infinity|\[object|\bnull\b/);
    const engine = new Uint8Array(n);
    evaluateRules([[condition]], ind, engine, new Uint8Array(n));
    expect(Array.from(new PineProgram(script, data).series('longEntry'))).toEqual(Array.from(engine));
  });

  /** Trades of the script: its orders on each close, filled on the next candle like the engine's. */
  function compareTrades(strategy: Strategy, sized = settings): { trades: number; reasons: Set<number> } {
    const ws = new BacktestWorkspace(n).recordLevels();
    runStrategy(ind, strategy, sized, ws);
    const levels = ws.levels as NonNullable<typeof ws.levels>;
    const byEntry = new Map(Array.from({ length: ws.tradeCount }, (_, k) => [ws.tradeEntryBar[k], k]));
    const entryBar = new Float64Array(n).fill(NaN);
    for (let k = 0; k < ws.tradeCount; k++) for (let i = ws.tradeEntryBar[k]; i <= ws.tradeExitBar[k]; i++) if (levels.dir[i] !== 0) entryBar[i] = ws.tradeEntryBar[k];
    const mintick = 1e-7;
    const script = strategyToPine(strategy, { ...options, settings: sized })
      .replaceAll('strategy.opentrades.entry_bar_index(0)', 'entry_bar')
      .replaceAll('math.round(', '(');
    const program = new PineProgram(script, data, {
      'strategy.position_size': Float64Array.from(levels.dir),
      'strategy.position_avg_price': levels.entry,
      'strategy.equity': ws.equity,
      'strategy.initial_capital': new Float64Array(n).fill(sized.initialCapital),
      'syminfo.mintick': new Float64Array(n).fill(mintick),
      bar_index: Float64Array.from({ length: n }, (_, i) => i),
      entry_bar: entryBar,
    });
    const has = (name: string): boolean => new RegExp(`^${name} = `, 'm').test(script);
    const flag = (name: string): Float64Array => (has(name) ? program.series(name) : new Float64Array(n));
    const enter = { 1: flag('longEnter'), [-1]: flag('shortEnter') };
    const close = { 1: flag('longClose'), [-1]: flag('shortClose') };
    const stopTicks = has('stopTicks') ? program.series('stopTicks') : null;
    const targetTicks = has('targetTicks') ? program.series('targetTicks') : null;
    const orders = program.runExitManagement();
    const label = JSON.stringify(strategy);
    const reasons = new Set<number>();
    let entries = 0;
    let exits = 0;

    // The position on each close is the engine's; the script's orders must lead to the engine's next one.
    for (let i = 0; i + 1 < n; i++) {
      const held = levels.dir[i] as -1 | 0 | 1;
      const next = i + 1;
      const dir = enter[1][i] ? 1 : enter[-1][i] ? -1 : 0;
      const opened = byEntry.get(next);
      expect(opened === undefined ? 0 : ws.tradeDir[opened], `entry on ${next}: ${label}`).toBe(dir);
      let atStop = NaN;
      let atTarget = NaN;
      let position: number = held;
      let trade = held === 0 ? undefined : byEntry.get(entryBar[i]);
      if (held !== 0) {
        const order = orders[held === 1 ? 'Long exit' : 'Short exit'];
        if (order) [atStop, atTarget] = [order.stop[i], order.limit[i]];
        for (const [pine, engine] of [[atStop, levels.stop[i]], [atTarget, levels.target[i]]]) {
          if (Number.isFinite(engine)) expect(Math.abs(pine / engine - 1), `level on ${i}: ${label}`).toBeLessThan(1e-9);
          else expect(pine).toBeNaN();
        }
        const leave = close[held][i] !== 0 || dir === -held;
        const k = trade as number;
        const reason = ws.tradeExitReason[k];
        const left = ws.tradeExitBar[k] === next && ([EXIT_REASON.signal, EXIT_REASON.reversal, EXIT_REASON.time] as number[]).includes(reason);
        expect(leave, `exit at the open of ${next}: ${label}`).toBe(left);
        if (leave) {
          expect(reason === EXIT_REASON.reversal).toBe(dir === -held || (held === 1 ? flag('shortSignal') : flag('longSignal'))[i] === 1);
          reasons.add(reason);
          exits++;
          position = 0;
        }
      }
      if (dir !== 0) {
        entries++;
        position = dir;
        trade = opened;
        const fill = data.o[next];
        atStop = stopTicks ? fill - dir * stopTicks[i] * mintick : NaN;
        atTarget = targetTicks ? fill + dir * targetTicks[i] * mintick : NaN;
      }
      if (position === 0) continue;
      const k = trade as number;
      const hitStop = position === 1 ? data.l[next] <= atStop : data.h[next] >= atStop;
      const hitTarget = position === 1 ? data.h[next] >= atTarget : data.l[next] <= atTarget;
      const reason = hitStop ? EXIT_REASON.stop : hitTarget ? EXIT_REASON.target : 0;
      const closed = ws.tradeExitBar[k] === next && ws.tradeExitReason[k] !== EXIT_REASON.end ? ws.tradeExitReason[k] : 0;
      // An emptied account ends the engine's run; the script's header says it does not end TradingView's.
      if (closed === EXIT_REASON.wipedOut) return { trades: entries, reasons };
      expect(reason, `intrabar exit on ${next}: ${label}`).toBe(closed);
      if (reason !== 0) {
        reasons.add(reason);
        exits++;
      }
    }
    expect(entries).toBe(ws.tradeCount);
    expect(exits).toBeGreaterThanOrEqual(ws.tradeCount - 1);
    return { trades: entries, reasons };
  }

  const atr = (mult: number, period = 14) => ({ kind: 'atr', period, mult }) as const;
  const percent = (pct: number) => ({ kind: 'percent', pct }) as const;
  const CASES: Record<string, Partial<Strategy>> = {
    'no stop or target': {},
    'stop only': { stop: atr(2) },
    'target only': { target: percent(3) },
    'percent stop and ATR target': { stop: percent(2), target: atr(3, 20) },
    'trailing without a stop, breakeven': { trailing: { period: 10, mult: 2.5 }, breakevenR: 1 },
    'percent stop, slow trailing ATR': { stop: percent(4), trailing: { period: 90, mult: 3 }, breakevenR: 0.5 },
    'breakeven and time stop': { stop: atr(2), target: atr(5), breakevenR: 0.8, timeStop: 7 },
    'one-candle time stop': { timeStop: 1 },
  };
  const DIRECTIONS: Record<string, Pick<Strategy, 'long' | 'short'>> = {
    'long only': { long, short: null },
    'short only': { long: null, short },
    both: { long, short },
    'both without exit rules': { long: { ...long, exit: [] }, short: { ...short, exit: [] } },
  };

  it.each(Object.keys(CASES))('takes the same trades: %s', (name) => {
    for (const sides of Object.values(DIRECTIONS)) expect(compareTrades({ ...none, ...sides, ...CASES[name] }).trades).toBeGreaterThan(10);
  });

  it('exercises every kind of exit, and random rule mixes', () => {
    const seen = new Set<number>();
    for (const exits of Object.values(CASES)) for (const reason of compareTrades({ ...none, long, short, ...exits }).reasons) seen.add(reason);
    expect([...seen].sort()).toEqual([1, 2, 3, 4, 5]);

    const rng = mulberry32(11);
    const block = (): Condition[] => Array.from({ length: 1 + Math.floor(rng() * 2) }, () => CONDITIONS[Math.floor(rng() * CONDITIONS.length)].condition);
    let trades = 0;
    for (let k = 0; k < 25; k++) {
      const side: SideRules = { entry: [block(), block()], exit: rng() < 0.5 ? [block()] : [] };
      const exits = Object.values(CASES)[k % Object.keys(CASES).length];
      trades += compareTrades({ ...none, long: side, short: k % 3 === 0 ? null : mirrorSide(side), ...exits }).trades;
    }
    expect(trades).toBeGreaterThan(500);
  });

  it('sizes positions like the engine', () => {
    for (const sizing of [{ mode: 'risk', riskPct: 0.5, compounding: false }, { mode: 'full', riskPct: 1, compounding: true }] as const) {
      const strategy: Strategy = { ...none, long, short: null, stop: atr(3) };
      const sized = { ...settings, sizing };
      const ws = new BacktestWorkspace(n);
      runStrategy(ind, strategy, sized, ws);
      const program = new PineProgram(strategyToPine(strategy, { ...options, settings: sized }), data, {
        'strategy.equity': ws.equity,
        'strategy.initial_capital': new Float64Array(n).fill(sized.initialCapital),
      });
      const qty = program.series('orderQty');
      for (let k = 0; k < ws.tradeCount; k++) {
        const engine = (ws.tradeEquity[k] * ws.tradeExposure[k]) / ws.tradeEntryPrice[k];
        // `tradeExposure` and Pine's size differ only by the gap between the signal close and the fill.
        expect(Math.abs(qty[ws.tradeEntryBar[k] - 1] / engine - 1)).toBeLessThan(0.01);
      }
    }
  });
});
