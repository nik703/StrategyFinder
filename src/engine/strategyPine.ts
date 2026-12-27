/**
 * Pine Script v5 exporter for a strategy built in the rule builder (`types/strategy.ts`).
 *
 * Every condition goes through the strategy AST and `pineSeries`, like the engine's own signals, and
 * the orders follow `runStrategy`: signals on the close, fills at the next open, an entry only when the
 * opposite entry and its own exit rule are silent, a reversal on the opposite entry, stops and targets
 * live from the fill, trailing and breakeven updates after every close. What Pine cannot express is
 * listed in the script's header. The script is plain ASCII.
 */

import type { Rules, SideRules, Strategy } from '../types/strategy';
import type { BacktestSettings, Condition, Interval } from '../types/trading';
import { conditionFormula, conditionSentence } from './describe';
import { ascii, compare, Declarations, float, pineSeries, TV_INTERVAL } from './pine';
import { compileCondition, type StopSpec } from './strategyAst';

export interface StrategyPineOptions {
  name: string;
  symbol: string;
  interval: Interval;
  settings: BacktestSettings;
  /** Close every position before 00:00 UTC. */
  closeDaily?: boolean;
}

const MAX_NAME = 80;

/** One line of plain ASCII: accents dropped, symbols the rule wording uses spelled out. */
const plain = (text: string): string =>
  ascii(
    text
      .normalize('NFKD')
      .replace(/\s+/g, ' ')
      .replace(/−/g, '-')
      .replace(/×/g, 'x')
      .replace(/±/g, '+/-')
      .replace(/σ/g, ' SD'),
  ).trim();

const userText = (text: string, fallback: string): string => plain(text).slice(0, MAX_NAME).trim() || fallback;

/** A Pine string literal. */
const quoted = (text: string): string => `"${text.replace(/[\\"]/g, '\\$&')}"`;

const section = (title: string): string => `// ---- ${title} ${'-'.repeat(Math.max(3, 72 - title.length))}`;

/* -------------------------------------------------------------------------- */
/*  Wording                                                                   */
/* -------------------------------------------------------------------------- */

const conditionText = (c: Condition): string =>
  // The volume sentence has no wording for crossings.
  plain(c.ind === 'VOLUME' && c.op !== 'gt' && c.op !== 'lt' ? conditionFormula(c) : conditionSentence(c));

/** Comment lines "title: all of ... / OR all of ..." for one rule set. */
function rulesText(title: string, rules: Rules): string[] {
  const blocks = rules.filter((block) => block.length > 0);
  if (blocks.length === 0) return [];
  return [
    `//    ${title}:`,
    ...blocks.flatMap((block, b) => block.map((c, i) => `//      ${i > 0 ? 'and ' : b > 0 ? 'OR  ' : '    '}${conditionText(c)}`)),
  ];
}

const distanceText = (spec: StopSpec): string => (spec.kind === 'percent' ? `${spec.pct}%` : `${spec.mult} x ATR(${spec.period})`);

function exitText({ stop, target, trailing, breakevenR, timeStop }: Strategy): string[] {
  return [
    `//    Stop: ${stop ? `${distanceText(stop)} from the fill` : trailing ? 'the trailing stop' : 'none'}`,
    `//    Target: ${target ? `${distanceText(target)} from the fill` : 'none'}`,
    ...(trailing ? [`//    Trailing stop: ${trailing.mult} x ATR(${trailing.period}) behind the best price since entry`] : []),
    ...(breakevenR !== null && (stop || trailing) ? [`//    Stop moves to the entry price after ${breakevenR}R of profit (1R = the first stop distance)`] : []),
    ...(timeStop !== null ? [`//    Time limit: ${timeStop} candles`] : []),
  ];
}

/* -------------------------------------------------------------------------- */
/*  Rules                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * `name = (a and b) or c`, with every condition in a top-level variable of its own: the `ta.*` calls
 * must run on every candle to keep their history right.
 */
function emitRules(name: string, rules: Rules, decl: Declarations): string[] {
  const lines: string[] = [];
  const blocks = rules
    .filter((block) => block.length > 0)
    .map((block, b) =>
      block.map((condition, i) => {
        const variable = `${name}${b + 1}_${i + 1}`;
        const { left, op, right } = compileCondition(condition);
        lines.push(`${variable} = ${compare(op, pineSeries(left, decl), pineSeries(right, decl))}`);
        return variable;
      }),
    );
  const any = blocks.map((names) => (blocks.length > 1 && names.length > 1 ? `(${names.join(' and ')})` : names.join(' and ')));
  return [...lines, `${name} = ${any.join(' or ') || 'false'}`];
}

const hasRules = (rules: Rules | undefined): boolean => rules?.some((block) => block.length > 0) ?? false;

/* -------------------------------------------------------------------------- */
/*  Exit distances                                                            */
/* -------------------------------------------------------------------------- */

interface Distance {
  inputs: string[];
  /** Price distance seen from the signal candle, and from the fill candle (once the fill is known). */
  atSignal: string;
  atFill: string;
  /** Condition the signal candle must meet (a valid ATR), or null. */
  ready: string | null;
}

function distance(id: 'stop' | 'target' | 'trail', label: string, spec: StopSpec): Distance {
  if (spec.kind === 'percent') {
    return {
      inputs: [`${id}Pct = input.float(${float(spec.pct)}, "${label} (%)", minval=0, step=0.1, group="Exits")`],
      atSignal: `close * ${id}Pct / 100`,
      atFill: `strategy.position_avg_price * ${id}Pct / 100`,
      ready: null,
    };
  }
  return {
    inputs: [
      `${id}Mult = input.float(${float(spec.mult)}, "${label} (x ATR)", minval=0, step=0.1, group="Exits")`,
      `${id}AtrLength = input.int(${spec.period}, "${label} ATR length", minval=1, group="Exits")`,
      `${id}Atr = ta.atr(${id}AtrLength)`,
    ],
    atSignal: `${id}Mult * ${id}Atr`,
    atFill: `${id}Mult * ${id}Atr[1]`,
    ready: `${id}Atr > 0`,
  };
}

/* -------------------------------------------------------------------------- */
/*  Script                                                                    */
/* -------------------------------------------------------------------------- */

/** Names and signs that differ between the two directions. */
interface Direction {
  id: 'long' | 'short';
  title: 'Long' | 'Short';
  rules: SideRules;
  /** Comparison of the position size that means "in this direction" / "not in this direction". */
  open: string;
  notOpen: string;
  /** Signs of "towards profit" and "towards loss". */
  gain: '+' | '-';
  loss: '+' | '-';
}

/** A complete Pine Script v5 strategy that trades `strategy` like `runStrategy` does. */
export function strategyToPine(strategy: Strategy, options: StrategyPineOptions): string {
  const { settings, interval } = options;
  const { sizing } = settings;
  const { trailing: trail, timeStop } = strategy;
  const name = userText(options.name, 'My strategy');
  const costPct = Number((settings.feePct + settings.slippagePct).toFixed(6));

  const sides: Direction[] = [];
  if (strategy.long) sides.push({ id: 'long', title: 'Long', rules: strategy.long, open: '> 0', notOpen: '<= 0', gain: '+', loss: '-' });
  if (strategy.short) sides.push({ id: 'short', title: 'Short', rules: strategy.short, open: '< 0', notOpen: '>= 0', gain: '-', loss: '+' });
  const both = sides.length === 2;

  const trailing = trail && distance('trail', 'Trailing stop', { kind: 'atr', ...trail });
  // Without a stop of its own, a trailing stop starts at its own distance.
  const stop = strategy.stop ? distance('stop', 'Stop', strategy.stop) : trailing;
  const target = strategy.target && distance('target', 'Target', strategy.target);
  // 1R is the first stop distance, so without a stop there is nothing to lock.
  const breakevenR = stop ? strategy.breakevenR : null;

  const lines: string[] = [];
  const push = (...text: string[]): void => {
    lines.push(...text);
  };

  /* ---- Header ------------------------------------------------------------ */
  push(
    '//@version=5',
    `// ${'='.repeat(77)}`,
    `//  ${name}`,
    '//  Exported from StrategyFinder',
    '//',
    `//  Symbol     : ${userText(options.symbol, 'not set')}`,
    `//  Timeframe  : ${TV_INTERVAL[interval]} (apply this script to a ${interval} chart)`,
    `//  Costs      : ${settings.feePct}% fee + ${settings.slippagePct}% slippage per side, both charged as commission`,
    '//',
    '//  Rules (checked on the close of a candle, traded at the next open)',
    ...sides.flatMap(({ id, rules }) => [
      ...rulesText(id === 'long' ? 'Buy when' : 'Short when', rules.entry),
      ...rulesText(id === 'long' ? 'Sell when' : 'Cover when', rules.exit),
    ]),
    ...(both ? ['//    An entry signal in the other direction reverses an open position.'] : []),
    ...exitText(strategy),
    '//',
    '//  Differences from the StrategyFinder backtest',
    '//   - TradingView uses its own price feed and trades every candle loaded on the chart, so the period,',
    '//     the candles and the start of long indicators can differ.',
    '//   - Slippage is a fixed commission here and does not move the fill price. StrategyFinder moves the',
    '//     fill, so its stops and targets sit slightly differently.',
    ...((settings.slippageAtrMult ?? 0) > 0 ? ['//   - The larger slippage StrategyFinder charges in volatile markets is not modelled.'] : []),
    `//   - Funding and borrow fees are not modelled${settings.fundingPctPerBar > 0 || (settings.borrowPctPerBar ?? 0) > 0 ? ', but StrategyFinder did charge them' : ''}.`,
    '//   - The position size is worked out from the signal close, not the next open.',
    ...(strategy.stop?.kind === 'percent' || strategy.target?.kind === 'percent'
      ? ['//   - On the entry candle only, percentage distances are also measured from the signal close.']
      : []),
    ...(stop && target ? ['//   - If one candle touches both stop and target, StrategyFinder counts the stop. TradingView guesses the order.'] : []),
    ...(options.closeDaily ? ['//   - After an end-of-day close, a signal in the same direction on that candle is not traded again.'] : []),
    ...(strategy.short && !stop ? ['//   - StrategyFinder ends the test if a loss uses up the whole account. This script keeps the position open.'] : []),
    '//   - TradingView rounds prices and quantities to the symbol\'s steps, and leaves the last trade open.',
    '//  Educational tool, not financial advice. Past performance does not guarantee future results.',
    `// ${'='.repeat(77)}`,
    `strategy(${quoted(name)}, overlay=true, initial_capital=${settings.initialCapital}, pyramiding=0, commission_type=strategy.commission.percent, commission_value=${costPct}, slippage=0, calc_on_every_tick=false, process_orders_on_close=false, use_bar_magnifier=false, margin_long=0, margin_short=0)`,
    '',
  );

  /* ---- Inputs ------------------------------------------------------------ */
  const riskSizing = sizing.mode === 'risk' && stop !== null;
  const inputs = [
    ...(strategy.stop && stop ? stop.inputs : []),
    ...(trailing ? trailing.inputs : []),
    ...(target ? target.inputs : []),
    ...(breakevenR !== null ? [`breakevenR = input.float(${float(breakevenR)}, "Move stop to entry after (R)", minval=0, step=0.1, group="Exits")`] : []),
    ...(timeStop !== null ? [`maxBars = input.int(${timeStop}, "Time limit (candles)", minval=1, group="Exits")`] : []),
    ...(riskSizing
      ? [
          `riskPct = input.float(${float(sizing.riskPct)}, "Risk per trade (%)", minval=0, step=0.05, group="Position size")`,
          `compound = input.bool(${sizing.compounding}, "Risk a share of current equity instead of the starting capital", group="Position size")`,
        ]
      : []),
  ];
  if (inputs.length > 0) push(section('Inputs'), ...inputs, '');

  /* ---- Rules ------------------------------------------------------------- */
  const decl = new Declarations();
  const rules = sides.flatMap(({ id, rules: { entry, exit } }) => [
    ...emitRules(`${id}Entry`, entry, decl),
    ...(hasRules(exit) ? emitRules(`${id}Exit`, exit, decl) : []),
  ]);
  push(section('Indicators'), ...decl.render(), '', section('Rules'), ...rules, '');

  /* ---- Position size ----------------------------------------------------- */
  push(
    section('Position size'),
    '// Never more than the account can buy (no leverage).',
    `maxQty = math.max(strategy.equity, 0) / (close * (1 + ${float(costPct)} / 100))`,
  );
  if (riskSizing) {
    push(
      '// Being stopped out costs riskPct of the capital.',
      'riskCapital = compound ? math.max(strategy.equity, 0) : strategy.initial_capital',
      `riskQty = riskCapital * riskPct / 100 / (${stop.atSignal} * (1 + ${float(settings.feePct)} / 100))`,
      'orderQty = math.min(riskQty, maxQty)',
    );
  } else {
    if (sizing.mode === 'risk') push('// Risk-based sizes need a stop: without one each trade uses the whole account.');
    push('orderQty = maxQty');
  }
  push('');

  /* ---- Orders ------------------------------------------------------------ */
  push(section('Orders'));
  if (timeStop !== null) push('timedOut = strategy.position_size != 0 and bar_index - strategy.opentrades.entry_bar_index(0) >= maxBars - 1');
  if (stop) push(`stopTicks = math.max(1, math.round(${stop.atSignal} / syminfo.mintick))`);
  if (target) push(`targetTicks = math.max(1, math.round(${target.atSignal} / syminfo.mintick))`);
  push('// A signal counts only while the opposite entry and its own exit rule are silent.');
  for (const { id, rules: { exit } } of sides) {
    const other = id === 'long' ? 'short' : 'long';
    push(`${id}Signal = ${id}Entry${both ? ` and not ${other}Entry` : ''}${hasRules(exit) ? ` and not ${id}Exit` : ''}`);
  }
  const ready = [stop?.ready, target?.ready, 'orderQty > 0'].filter((x) => x != null).join(' and ');
  for (const { id, notOpen } of sides) push(`${id}Enter = ${id}Signal and strategy.position_size ${notOpen} and ${ready}`);
  const closers = sides.filter(({ rules: { exit } }) => both || hasRules(exit) || timeStop !== null);
  if (closers.length > 0) push(`// Closed at the next open${both ? ', unless an entry on the other side already reverses the position' : ''}.`);
  for (const { id, open, rules: { exit } } of closers) {
    const other = id === 'long' ? 'short' : 'long';
    const reasons = [...(both ? [`${other}Signal`] : []), ...(hasRules(exit) ? [`${id}Exit`] : []), ...(timeStop !== null ? ['timedOut'] : [])];
    push(`${id}Close = strategy.position_size ${open} and (${reasons.join(' or ')})${both ? ` and not ${other}Enter` : ''}`);
  }
  const bracket = [...(stop ? ['loss=stopTicks'] : []), ...(target ? ['profit=targetTicks'] : [])].join(', ');
  for (const { id, title } of sides) {
    push('', `if ${id}Enter`, `    strategy.entry("${title}", strategy.${id}, qty=orderQty)`);
    if (bracket) push(`    strategy.exit("${title} exit", from_entry="${title}", ${bracket})`);
  }
  for (const { id, title } of closers) push(`if ${id}Close`, `    strategy.close("${title}")`);
  push('');

  /* ---- Exit management --------------------------------------------------- */
  const endOfDay = (): void => {
    if (!options.closeDaily) return;
    push(
      section('End of day'),
      '// Everything is closed on the last price before 00:00 UTC (or at the end of the trading session).',
      'dayEnds = dayofmonth(time_close, "UTC") != dayofmonth(time, "UTC") or session.islastbar',
      'if dayEnds and strategy.position_size != 0',
      '    strategy.close_all(comment="End of day", immediately=true)',
      '',
    );
  };
  if (!stop && !target) {
    endOfDay();
    return `${lines.join('\n').trimEnd()}\n`;
  }
  push(section('Exit management'), '// After every close the exit order is re-sent: measured from the fill, the stop never moves against the trade.');
  for (const { id, title, open, notOpen, gain, loss } of sides) {
    const tighter = id === 'long' ? 'math.max' : 'math.min';
    const best = id === 'long' ? 'high' : 'low';
    const reached = id === 'long' ? '>=' : '<=';
    if (stop) push(`var float ${id}Stop = na`);
    if (target) push(`var float ${id}Target = na`);
    if (breakevenR !== null) push(`var float ${id}Risk = na`);
    if (trailing) push(`var float ${id}Best = na`);
    push(`if strategy.position_size ${open}`, `    if strategy.position_size[1] ${notOpen}`);
    if (stop) push(`        ${id}Stop := strategy.position_avg_price ${loss} ${stop.atFill}`);
    if (target) push(`        ${id}Target := strategy.position_avg_price ${gain} ${target.atFill}`);
    if (stop && breakevenR !== null) push(`        ${id}Risk := ${stop.atFill}`);
    if (trailing) push(`        ${id}Best := strategy.position_avg_price`);
    if (breakevenR !== null) {
      push(
        `    if ${best} ${reached} strategy.position_avg_price ${gain} breakevenR * ${id}Risk`,
        `        ${id}Stop := ${tighter}(${id}Stop, strategy.position_avg_price)`,
      );
    }
    if (trailing) {
      push(
        '    if not na(trailAtr)',
        `        ${id}Best := ${tighter}(${id}Best, ${best})`,
        `        ${id}Stop := ${tighter}(${id}Stop, ${id}Best ${loss} trailMult * trailAtr)`,
      );
    }
    const levels = [...(stop ? [`stop=${id}Stop`] : []), ...(target ? [`limit=${id}Target`] : [])].join(', ');
    push(`    strategy.exit("${title} exit", from_entry="${title}", ${levels})`, '');
  }

  endOfDay();
  push(section('Plots'));
  for (const { id, title, open } of sides) {
    if (stop) push(`plot(strategy.position_size ${open} ? ${id}Stop : na, "${title} stop", color=color.red, style=plot.style_linebr)`);
    if (target) push(`plot(strategy.position_size ${open} ? ${id}Target : na, "${title} target", color=color.green, style=plot.style_linebr)`);
  }
  return `${lines.join('\n')}\n`;
}
