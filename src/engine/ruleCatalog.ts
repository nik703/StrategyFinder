/**
 * The catalogue of conditions a strategy can use: names, editable numbers with their ranges, and
 * wording. The rule builder, the optimiser and the validation all read it, so a condition added here
 * appears everywhere.
 */

import type { Rules, SideRules, Strategy } from '../types/strategy';
import type { CmpOp, Condition } from '../types/trading';
import { conditionFormula } from './describe';

export interface NumberField {
  key: string;
  label: string;
  min: number;
  max: number;
  step: number;
}

export interface ChoiceField {
  key: string;
  label: string;
  options: readonly { value: string; label: string }[];
}

export interface RuleKind {
  id: string;
  label: string;
  group: 'Averages' | 'Momentum' | 'Bands and channels' | 'Trend' | 'Volatility and volume';
  /** Allowed comparisons with their wording for this condition. */
  ops: readonly { value: CmpOp; label: string }[];
  fields: readonly NumberField[];
  choices: readonly ChoiceField[];
  /** A sensible starting condition. */
  create: () => Condition;
}

/** Longest indicator length a rule may use. */
export const MAX_PERIOD = 500;

const ABOVE_BELOW: RuleKind['ops'] = [
  { value: 'gt', label: 'is above' },
  { value: 'lt', label: 'is below' },
  { value: 'cross_above', label: 'crosses above' },
  { value: 'cross_below', label: 'crosses below' },
];
const RISING_FALLING: RuleKind['ops'] = [
  { value: 'gt', label: 'is rising' },
  { value: 'lt', label: 'is falling' },
  { value: 'cross_above', label: 'turns up' },
  { value: 'cross_below', label: 'turns down' },
];
/** Events whose direction is stored in `level` (±0.5) as well as in `op`. */
const UP_DOWN: RuleKind['ops'] = [
  { value: 'gt', label: 'upwards' },
  { value: 'lt', label: 'downwards' },
];

const length = (label = 'Length', key = 'period', min = 2, max = MAX_PERIOD): NumberField => ({ key, label, min, max, step: 1 });
const level = (min: number, max: number, step: number, label = 'Level'): NumberField => ({ key: 'level', label, min, max, step });
const width = (label = 'Width', min = 0.5, max = 6): NumberField => ({ key: 'mult', label, min, max, step: 0.1 });
const maType = (key = 'maType', label = 'Type'): ChoiceField => ({
  key,
  label,
  options: [
    { value: 'EMA', label: 'EMA' },
    { value: 'SMA', label: 'SMA' },
  ],
});
const MACD_FIELDS = [length('Fast', 'fast'), length('Slow', 'slow'), length('Signal', 'signal')];
const STOCH_FIELDS = [length('Length', 'kPeriod', 2, 200), length('Smoothing', 'smooth', 1, 20)];

export const RULE_KINDS: readonly RuleKind[] = [
  {
    id: 'MA_CROSS', label: 'Fast average vs slow average', group: 'Averages', ops: ABOVE_BELOW,
    fields: [length('Fast length', 'fastPeriod', 1), length('Slow length', 'slowPeriod')],
    choices: [maType('fastType', 'Fast type'), maType('slowType', 'Slow type')],
    create: () => ({ ind: 'MA_CROSS', fastType: 'EMA', fastPeriod: 20, slowType: 'EMA', slowPeriod: 50, op: 'cross_above' }),
  },
  { id: 'PRICE_MA', label: 'Price vs moving average', group: 'Averages', ops: ABOVE_BELOW, fields: [length()], choices: [maType()], create: () => ({ ind: 'PRICE_MA', maType: 'EMA', period: 200, op: 'gt' }) },
  { id: 'MA_SLOPE', label: 'Moving average direction', group: 'Averages', ops: RISING_FALLING, fields: [length()], choices: [maType()], create: () => ({ ind: 'MA_SLOPE', maType: 'EMA', period: 100, op: 'gt' }) },
  { id: 'PULLBACK', label: 'Bounce off a moving average', group: 'Averages', ops: UP_DOWN, fields: [length()], choices: [maType()], create: () => ({ ind: 'PULLBACK', maType: 'EMA', period: 20, op: 'gt', level: 0.5 }) },

  { id: 'RSI', label: 'RSI vs level', group: 'Momentum', ops: ABOVE_BELOW, fields: [length('Length', 'period', 2, 200), level(1, 99, 1)], choices: [], create: () => ({ ind: 'RSI', period: 14, op: 'lt', level: 30 }) },
  { id: 'STOCH:level', label: 'Stochastic vs level', group: 'Momentum', ops: ABOVE_BELOW, fields: [...STOCH_FIELDS, level(1, 99, 1)], choices: [], create: () => ({ ind: 'STOCH', kPeriod: 14, smooth: 3, dPeriod: 3, variant: 'level', op: 'lt', level: 20 }) },
  { id: 'STOCH:kd', label: 'Stochastic %K vs %D', group: 'Momentum', ops: ABOVE_BELOW, fields: [...STOCH_FIELDS, length('%D length', 'dPeriod', 1, 20)], choices: [], create: () => ({ ind: 'STOCH', kPeriod: 14, smooth: 3, dPeriod: 3, variant: 'kd', op: 'cross_above', level: 0 }) },
  { id: 'CCI', label: 'CCI vs level', group: 'Momentum', ops: ABOVE_BELOW, fields: [length('Length', 'period', 2, 200), level(-400, 400, 5)], choices: [], create: () => ({ ind: 'CCI', period: 20, op: 'cross_above', level: -100 }) },
  { id: 'MACD:signal', label: 'MACD vs signal line', group: 'Momentum', ops: ABOVE_BELOW, fields: MACD_FIELDS, choices: [], create: () => ({ ind: 'MACD', fast: 12, slow: 26, signal: 9, variant: 'signal', op: 'cross_above' }) },
  { id: 'MACD:zero', label: 'MACD vs zero', group: 'Momentum', ops: ABOVE_BELOW, fields: MACD_FIELDS.slice(0, 2), choices: [], create: () => ({ ind: 'MACD', fast: 12, slow: 26, signal: 9, variant: 'zero', op: 'gt' }) },
  { id: 'MACD:hist', label: 'MACD histogram direction', group: 'Momentum', ops: RISING_FALLING, fields: MACD_FIELDS, choices: [], create: () => ({ ind: 'MACD', fast: 12, slow: 26, signal: 9, variant: 'hist', op: 'gt' }) },

  { id: 'BB:upper', label: 'Price vs upper Bollinger band', group: 'Bands and channels', ops: ABOVE_BELOW, fields: [length(), width()], choices: [], create: () => ({ ind: 'BB', period: 20, mult: 2, variant: 'upper', op: 'cross_above', level: 0 }) },
  { id: 'BB:lower', label: 'Price vs lower Bollinger band', group: 'Bands and channels', ops: ABOVE_BELOW, fields: [length(), width()], choices: [], create: () => ({ ind: 'BB', period: 20, mult: 2, variant: 'lower', op: 'cross_below', level: 0 }) },
  { id: 'BB:pctb', label: 'Position inside the Bollinger bands', group: 'Bands and channels', ops: ABOVE_BELOW, fields: [length(), width(), level(-1, 2, 0.05, 'Level (0 = lower, 1 = upper)')], choices: [], create: () => ({ ind: 'BB', period: 20, mult: 2, variant: 'pctb', op: 'lt', level: 0.2 }) },
  { id: 'DONCHIAN:upper', label: 'Price vs highest high', group: 'Bands and channels', ops: ABOVE_BELOW, fields: [length('Candles back')], choices: [], create: () => ({ ind: 'DONCHIAN', period: 20, variant: 'upper', op: 'cross_above' }) },
  { id: 'DONCHIAN:lower', label: 'Price vs lowest low', group: 'Bands and channels', ops: ABOVE_BELOW, fields: [length('Candles back')], choices: [], create: () => ({ ind: 'DONCHIAN', period: 10, variant: 'lower', op: 'cross_below' }) },
  { id: 'KELTNER:upper', label: 'Price vs upper Keltner channel', group: 'Bands and channels', ops: ABOVE_BELOW, fields: [length(), width()], choices: [], create: () => ({ ind: 'KELTNER', period: 20, mult: 2, variant: 'upper', op: 'cross_above' }) },
  { id: 'KELTNER:lower', label: 'Price vs lower Keltner channel', group: 'Bands and channels', ops: ABOVE_BELOW, fields: [length(), width()], choices: [], create: () => ({ ind: 'KELTNER', period: 20, mult: 2, variant: 'lower', op: 'cross_below' }) },

  { id: 'SUPERTREND', label: 'Price vs Supertrend', group: 'Trend', ops: ABOVE_BELOW, fields: [length('ATR length', 'period', 2, 200), width('Multiplier', 0.5, 10)], choices: [], create: () => ({ ind: 'SUPERTREND', period: 10, mult: 3, op: 'cross_above' }) },
  { id: 'ADX:strength', label: 'Trend strength (ADX) vs level', group: 'Trend', ops: ABOVE_BELOW, fields: [length('Length', 'period', 2, 200), level(1, 80, 1)], choices: [], create: () => ({ ind: 'ADX', period: 14, variant: 'strength', op: 'gt', level: 25 }) },
  { id: 'ADX:di', label: 'Buyers (+DI) vs sellers (−DI)', group: 'Trend', ops: ABOVE_BELOW, fields: [length('Length', 'period', 2, 200)], choices: [], create: () => ({ ind: 'ADX', period: 14, variant: 'di', op: 'gt', level: 0 }) },

  { id: 'ATR', label: 'Volatility (ATR % of price) vs level', group: 'Volatility and volume', ops: ABOVE_BELOW, fields: [length('Length', 'period', 2, 200), level(0.05, 50, 0.05, 'Level %')], choices: [], create: () => ({ ind: 'ATR', period: 14, op: 'lt', level: 5 }) },
  { id: 'BB:bandwidth', label: 'Bollinger band width vs level', group: 'Volatility and volume', ops: ABOVE_BELOW, fields: [length(), width(), level(0.1, 200, 0.1, 'Level %')], choices: [], create: () => ({ ind: 'BB', period: 20, mult: 2, variant: 'bandwidth', op: 'lt', level: 10 }) },
  { id: 'VOLUME', label: 'Volume vs its average', group: 'Volatility and volume', ops: ABOVE_BELOW, fields: [length(), level(0.1, 20, 0.1, 'Times the average')], choices: [], create: () => ({ ind: 'VOLUME', period: 20, op: 'gt', level: 1.5 }) },
  { id: 'SQUEEZE', label: 'Volatility squeeze breaks out', group: 'Volatility and volume', ops: UP_DOWN, fields: [length(), width('Channel width', 0.5, 4)], choices: [], create: () => ({ ind: 'SQUEEZE', period: 20, mult: 1.5, op: 'gt', level: 0.5 }) },
  { id: 'RANGE_EXP', label: 'Unusually large candle', group: 'Volatility and volume', ops: UP_DOWN, fields: [length('ATR length', 'period', 2, 200), width('Times ATR', 1, 6)], choices: [], create: () => ({ ind: 'RANGE_EXP', period: 14, mult: 1.5, op: 'gt', level: 0.5 }) },
];

/** The catalogue entry of a condition. */
export function ruleKind(c: Condition): RuleKind {
  const id = 'variant' in c ? `${c.ind}:${c.variant}` : c.ind;
  const kind = RULE_KINDS.find((entry) => entry.id === id);
  if (!kind) throw new Error(`Unknown condition: ${id}`);
  return kind;
}

/** Change a condition's comparison (the up / down events also store their direction in `level`). */
export function withOp(c: Condition, op: CmpOp): Condition {
  const next = { ...c, op };
  if (next.ind === 'SQUEEZE' || next.ind === 'RANGE_EXP' || next.ind === 'PULLBACK') next.level = op === 'gt' ? 0.5 : -0.5;
  return next;
}

export const withField = (c: Condition, key: string, value: number | string): Condition => ({ ...c, [key]: value }) as Condition;
export const fieldValue = (c: Condition, key: string): number => (c as unknown as Record<string, number>)[key];

const FLIP: Record<CmpOp, CmpOp> = { gt: 'lt', lt: 'gt', cross_above: 'cross_below', cross_below: 'cross_above' };

/** The same idea for the opposite direction, e.g. RSI below 30 ↔ RSI above 70. Pure filters stay as they are. */
export function mirrorCondition(c: Condition): Condition {
  if (c.ind === 'ATR' || c.ind === 'VOLUME' || (c.ind === 'ADX' && c.variant === 'strength') || (c.ind === 'BB' && c.variant === 'bandwidth')) return { ...c };
  const next = withOp(c, FLIP[c.op]);
  if (next.ind === 'RSI' || (next.ind === 'STOCH' && next.variant === 'level')) next.level = 100 - next.level;
  else if (next.ind === 'CCI') next.level = next.level === 0 ? 0 : -next.level;
  else if (next.ind === 'BB' && next.variant === 'pctb') next.level = Number((1 - next.level).toFixed(4));
  else if ((next.ind === 'BB' || next.ind === 'DONCHIAN' || next.ind === 'KELTNER') && (next.variant === 'upper' || next.variant === 'lower')) {
    next.variant = next.variant === 'upper' ? 'lower' : 'upper';
  }
  return next;
}

export const mirrorRules = (rules: Rules): Rules => rules.map((block) => block.map(mirrorCondition));
export const mirrorSide = (side: SideRules): SideRules => ({ entry: mirrorRules(side.entry), exit: mirrorRules(side.exit) });

/** e.g. "(RSI(14) < 30 and Close > EMA(200)) or CCI(20) crosses above -100" */
export function rulesFormula(rules: Rules): string {
  const blocks = rules.filter((block) => block.length > 0);
  return blocks
    .map((block) => {
      const text = block.map(conditionFormula).join(' and ');
      return blocks.length > 1 && block.length > 1 ? `(${text})` : text;
    })
    .join(' or ');
}

/* -------------------------------------------------------------------------- */
/*  Adjustable numbers                                                        */
/* -------------------------------------------------------------------------- */

/** One number of a strategy that can be changed: a rule's length or level, or an exit distance. */
export interface StrategyParameter extends NumberField {
  /** Stable path inside the strategy, e.g. "long.entry.0.1.period" or "stop.mult". */
  id: string;
  /** Where it belongs, e.g. "Buy: EMA(20) crosses above EMA(50)". */
  context: string;
  value: number;
}

const ATR_LENGTH: NumberField = { key: 'period', label: 'ATR length', min: 2, max: 100, step: 1 };
export const EXIT_FIELDS = {
  percent: { key: 'pct', label: '%', min: 0.1, max: 100, step: 0.1 },
  atrMult: { key: 'mult', label: '× ATR', min: 0.1, max: 20, step: 0.1 },
  atrPeriod: ATR_LENGTH,
  breakevenR: { key: 'breakevenR', label: 'Profit needed (R)', min: 0.1, max: 10, step: 0.1 },
  timeStop: { key: 'timeStop', label: 'Candles', min: 1, max: 5000, step: 1 },
} as const satisfies Record<string, NumberField>;

/** Every adjustable number of a strategy. */
export function strategyParameters(strategy: Strategy): StrategyParameter[] {
  const out: StrategyParameter[] = [];
  const add = (id: string, context: string, field: NumberField, value: number): void => {
    out.push({ ...field, id, context, value });
  };
  for (const side of ['long', 'short'] as const) {
    for (const part of ['entry', 'exit'] as const) {
      const verb = part === 'entry' ? (side === 'long' ? 'Buy' : 'Short') : side === 'long' ? 'Sell' : 'Cover';
      strategy[side]?.[part].forEach((block, b) =>
        block.forEach((condition, i) => {
          for (const field of ruleKind(condition).fields) add(`${side}.${part}.${b}.${i}.${field.key}`, `${verb}: ${conditionFormula(condition)}`, field, fieldValue(condition, field.key));
        }),
      );
    }
  }
  for (const [name, label] of [['stop', 'Stop'], ['target', 'Target']] as const) {
    const spec = strategy[name];
    if (spec?.kind === 'percent') add(`${name}.pct`, label, EXIT_FIELDS.percent, spec.pct);
    else if (spec) {
      add(`${name}.mult`, label, EXIT_FIELDS.atrMult, spec.mult);
      add(`${name}.period`, label, EXIT_FIELDS.atrPeriod, spec.period);
    }
  }
  if (strategy.trailing) {
    add('trailing.mult', 'Trailing stop', EXIT_FIELDS.atrMult, strategy.trailing.mult);
    add('trailing.period', 'Trailing stop', EXIT_FIELDS.atrPeriod, strategy.trailing.period);
  }
  if (strategy.breakevenR !== null) add('breakevenR', 'Move stop to entry', EXIT_FIELDS.breakevenR, strategy.breakevenR);
  if (strategy.timeStop !== null) add('timeStop', 'Time limit', EXIT_FIELDS.timeStop, strategy.timeStop);
  return out;
}

/** The strategy with one of its `strategyParameters` changed (a copy). */
export function withParameter(strategy: Strategy, id: string, value: number): Strategy {
  const path = id.split('.');
  const set = (node: unknown, depth: number): unknown => {
    if (depth === path.length) return value;
    const key = path[depth];
    if (node === null || typeof node !== 'object' || !(key in node)) throw new Error(`Unknown strategy parameter: ${id}`);
    if (Array.isArray(node)) return node.map((entry, i) => (String(i) === key ? set(entry, depth + 1) : entry));
    return { ...node, [key]: set((node as Record<string, unknown>)[key], depth + 1) };
  };
  return set(strategy, 0) as Strategy;
}

/** Longest indicator length the strategy reads, in candles. */
export function longestLookback(strategy: Strategy): number {
  return strategyParameters(strategy)
    .filter((p) => p.id !== 'timeStop' && /period|fast|slow|signal|smooth/i.test(p.key))
    .reduce((longest, p) => Math.max(longest, p.value), 14);
}

/* -------------------------------------------------------------------------- */
/*  Checks and defaults                                                       */
/* -------------------------------------------------------------------------- */

/** From this many adjustable numbers on, the page warns about fitting the past. */
export const MANY_PARAMETERS = 8;

export interface StrategyIssues {
  /** Reasons the strategy cannot be run. */
  errors: string[];
  /** Things worth knowing; the strategy still runs. */
  warnings: string[];
}

export function checkStrategy(strategy: Strategy): StrategyIssues {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { long, short } = strategy;
  if (!long && !short) errors.push('Turn on buying, shorting or both.');
  const hasConditions = (rules: Rules): boolean => rules.some((block) => block.length > 0);
  if (long && !hasConditions(long.entry)) errors.push('Add at least one condition for buying.');
  if (short && !hasConditions(short.entry)) errors.push('Add at least one condition for shorting.');
  const all = [long, short].flatMap((side) => (side ? [...side.entry, ...side.exit] : [])).flat();
  if (all.some((c) => c.ind === 'MA_CROSS' && c.fastPeriod >= c.slowPeriod)) errors.push('The fast average must be shorter than the slow one.');
  if (all.some((c) => c.ind === 'MACD' && c.fast >= c.slow)) errors.push('The fast MACD length must be shorter than the slow one.');
  const parameters = strategyParameters(strategy);
  const outside = parameters.find((p) => !(p.value >= p.min && p.value <= p.max));
  if (outside) errors.push(`${outside.context}: ${outside.label.toLowerCase()} must be between ${outside.min} and ${outside.max}.`);
  const protectedExit = strategy.stop || strategy.trailing;
  const closes = protectedExit || strategy.target || strategy.timeStop !== null;
  for (const [side, other, name] of [[long, short, 'bought'], [short, long, 'shorted']] as const) {
    if (side && !closes && !hasConditions(side.exit) && !other) warnings.push(`Nothing closes a ${name} position, so it is held until the end.`);
  }
  if (!protectedExit) warnings.push('There is no stop, so one trade can lose a lot. Risk-based position sizes need a stop; without one each trade uses its full share of the account.');
  if (parameters.length >= MANY_PARAMETERS) {
    warnings.push(`This strategy has ${parameters.length} adjustable numbers. The more there are, the easier it is to fit the past by luck.`);
  }
  return { errors, warnings };
}

/** Moving-average crossover with an ATR stop and target: what the app opens with. */
export function defaultStrategy(): Strategy {
  return {
    long: { entry: [[{ ind: 'MA_CROSS', fastType: 'EMA', fastPeriod: 20, slowType: 'EMA', slowPeriod: 50, op: 'cross_above' }]], exit: [] },
    short: null,
    stop: { kind: 'atr', period: 14, mult: 2 },
    target: { kind: 'atr', period: 14, mult: 4 },
    trailing: null,
    breakevenR: null,
    timeStop: null,
  };
}

/** MACD crosses in the direction of a long average, both ways, with a wide stop. */
function macdTrend(averagePeriod: number, timeStop: number | null): Strategy {
  const macd = (op: CmpOp): Condition => ({ ind: 'MACD', fast: 24, slow: 52, signal: 18, variant: 'signal', op });
  const long: SideRules = { entry: [[macd('cross_above'), { ind: 'PRICE_MA', maType: 'SMA', period: averagePeriod, op: 'gt' }]], exit: [[macd('lt')]] };
  return { long, short: mirrorSide(long), stop: { kind: 'atr', period: 14, mult: 4 }, target: null, trailing: null, breakevenR: null, timeStop };
}

/**
 * Starter for prop firm accounts, meant for 4-hour crypto candles and at most 1% risk per trade. Of eight
 * kinds of rules it had the steadiest results over ten coins on prices before 2024; its later profits were small.
 */
export const propFirmStrategy = (): Strategy => macdTrend(300, null);

/**
 * For a 9% target with a fixed 3% max loss, on 4-hour crypto candles at 0.5% risk per trade. Chosen on
 * prices before 2024; it ranked first of ten trading styles on the prices after that.
 */
export const turboStrategy = (): Strategy => macdTrend(200, 40);
