/**
 * Building blocks of the Pine Script v5 export (`strategyPine.ts`): number and text formatting, and one
 * Pine expression for every series of the strategy AST, using the matching `ta.*` built-ins.
 */

import type { CmpOp, Interval } from '../types/trading';
import { type SeriesNode } from './strategyAst';

/* -------------------------------------------------------------------------- */
/*  Formatting helpers                                                        */
/* -------------------------------------------------------------------------- */

export const ascii = (text: string): string =>
  text
    .replace(/\s*·\s*/g, ', ')
    .replace(/[–—]/g, '-')
    .replace(/[^\x20-\x7e]/g, '');

/** Float literal that always carries a decimal point (2 -> "2.0"). */
export function float(value: number): string {
  const text = String(Number(value.toFixed(6)));
  return /[.e]/.test(text) ? text : `${text}.0`;
}

/** Number as an identifier fragment (2.5 -> "2_5"). */
const ident = (value: number): string => String(Number(value.toFixed(6))).replace('.', '_').replace('-', 'n');

/* -------------------------------------------------------------------------- */
/*  Indicator declarations                                                    */
/* -------------------------------------------------------------------------- */

/** Ordered, de-duplicated set of indicator declarations. */
export class Declarations {
  private readonly lines = new Map<string, string>();

  add(key: string, line: string): void {
    if (!this.lines.has(key)) this.lines.set(key, line);
  }

  render(): string[] {
    return [...this.lines.values()];
  }
}

function maVar(decl: Declarations, type: 'EMA' | 'SMA', period: number): string {
  const name = `${type.toLowerCase()}_${period}`;
  decl.add(name, `${name} = ta.${type.toLowerCase()}(close, ${period})`);
  return name;
}

function atrVar(decl: Declarations, period: number): string {
  const name = `atr_${period}`;
  decl.add(name, `${name} = ta.atr(${period})`);
  return name;
}

/** Keltner channel EMA(period) ± mult × ATR(period) – written out so it matches StrategyFinder exactly. */
function keltnerVars(decl: Declarations, period: number, mult: number): [upper: string, lower: string] {
  const ema = maVar(decl, 'EMA', period);
  const atr = atrVar(decl, period);
  const id = `${period}_${ident(mult)}`;
  decl.add(`kcUpper_${id}`, `kcUpper_${id} = ${ema} + ${float(mult)} * ${atr}`);
  decl.add(`kcLower_${id}`, `kcLower_${id} = ${ema} - ${float(mult)} * ${atr}`);
  return [`kcUpper_${id}`, `kcLower_${id}`];
}

/** A number as a Pine literal: integers as written, other values with a decimal point. */
const literal = (value: number): string => (Number.isInteger(value) ? String(value) : float(value));

/**
 * The Pine expression of a strategy-AST series node, declaring whatever it needs. This is the only
 * place the exporter maps rules to Pine: every node kind has exactly one Pine form, mirroring the
 * engine's `evaluateSeries`.
 */
export function pineSeries(node: SeriesNode, decl: Declarations): string {
  switch (node.k) {
    case 'price':
      return node.field;
    case 'const':
      return literal(node.value);
    case 'lag':
      return `${pineSeries(node.of, decl)}[${node.bars}]`;
    case 'ma':
      return maVar(decl, node.type, node.period);
    case 'rsi': {
      const name = `rsi_${node.period}`;
      decl.add(name, `${name} = ta.rsi(close, ${node.period})`);
      return name;
    }
    case 'macd': {
      const id = `${node.fast}_${node.slow}_${node.signal}`;
      decl.add(`macd_${id}`, `[macdLine_${id}, macdSignal_${id}, macdHist_${id}] = ta.macd(close, ${node.fast}, ${node.slow}, ${node.signal})`);
      return node.part === 'line' ? `macdLine_${id}` : node.part === 'signal' ? `macdSignal_${id}` : `macdHist_${id}`;
    }
    case 'bb': {
      const id = `${node.period}_${ident(node.mult)}`;
      decl.add(`bb_${id}`, `[bbBasis_${id}, bbUpper_${id}, bbLower_${id}] = ta.bb(close, ${node.period}, ${float(node.mult)})`);
      switch (node.part) {
        case 'pctb':
          decl.add(`bbPctB_${id}`, `bbPctB_${id} = (close - bbLower_${id}) / (bbUpper_${id} - bbLower_${id})`);
          return `bbPctB_${id}`;
        case 'width':
          decl.add(`bbWidth_${id}`, `bbWidth_${id} = (bbUpper_${id} - bbLower_${id}) / bbBasis_${id} * 100`);
          return `bbWidth_${id}`;
        case 'upper':
          return `bbUpper_${id}`;
        case 'lower':
          return `bbLower_${id}`;
        case 'basis':
          return `bbBasis_${id}`;
      }
      break;
    }
    case 'atr':
      return atrVar(decl, node.period);
    case 'atrPct': {
      const atr = atrVar(decl, node.period);
      const name = `atrPct_${node.period}`;
      decl.add(name, `${name} = ${atr} / close * 100`);
      return name;
    }
    case 'stoch': {
      const k = `stochK_${node.kPeriod}_${node.smooth}`;
      decl.add(k, `${k} = ta.sma(ta.stoch(close, high, low, ${node.kPeriod}), ${node.smooth})`);
      if (node.part === 'k') return k;
      const d = `stochD_${node.kPeriod}_${node.smooth}_${node.dPeriod}`;
      decl.add(d, `${d} = ta.sma(${k}, ${node.dPeriod})`);
      return d;
    }
    case 'dmi': {
      const p = node.period;
      decl.add(`dmi_${p}`, `[diPlus_${p}, diMinus_${p}, adx_${p}] = ta.dmi(${p}, ${p})`);
      return node.part === 'adx' ? `adx_${p}` : node.part === 'plus' ? `diPlus_${p}` : `diMinus_${p}`;
    }
    case 'volRatio': {
      const name = `volRatio_${node.period}`;
      decl.add(name, `${name} = volume / ta.sma(volume, ${node.period})`);
      return name;
    }
    case 'supertrend': {
      const id = `${node.period}_${ident(node.mult)}`;
      decl.add(`st_${id}`, `[supertrend_${id}, supertrendDir_${id}] = ta.supertrend(${float(node.mult)}, ${node.period})`);
      return `supertrend_${id}`;
    }
    case 'cci': {
      const name = `cci_${node.period}`;
      decl.add(name, `${name} = ta.cci(hlc3, ${node.period})`);
      return name;
    }
    case 'donchian': {
      // Channel of the PREVIOUS candles: the current candle is excluded, as in StrategyFinder.
      const name = node.part === 'upper' ? `donchianHigh_${node.period}` : `donchianLow_${node.period}`;
      decl.add(name, node.part === 'upper' ? `${name} = ta.highest(high, ${node.period})[1]` : `${name} = ta.lowest(low, ${node.period})[1]`);
      return name;
    }
    case 'keltner': {
      const [upper, lower] = keltnerVars(decl, node.period, node.mult);
      return node.part === 'upper' ? upper : lower;
    }
    case 'squeeze': {
      const id = `${node.period}_${ident(node.mult)}`;
      const bb = `${node.period}_2`;
      decl.add(`bb_${bb}`, `[bbBasis_${bb}, bbUpper_${bb}, bbLower_${bb}] = ta.bb(close, ${node.period}, 2.0)`);
      const [kcUpper, kcLower] = keltnerVars(decl, node.period, node.mult);
      decl.add(`squeezeOn_${id}`, `squeezeOn_${id} = bbUpper_${bb} < ${kcUpper} and bbLower_${bb} > ${kcLower}`);
      decl.add(
        `squeeze_${id}`,
        `squeeze_${id} = squeezeOn_${id}[1] and not squeezeOn_${id} ? (close > bbBasis_${bb} ? 1 : close < bbBasis_${bb} ? -1 : 0) : 0 // +1 release up, -1 release down`,
      );
      return `squeeze_${id}`;
    }
    case 'rangeExp': {
      const atr = atrVar(decl, node.period);
      const name = `rangeExp_${node.period}_${ident(node.mult)}`;
      decl.add(
        name,
        `${name} = ta.tr(true) > ${float(node.mult)} * ${atr}[1] ? (close > close[1] ? 1 : close < close[1] ? -1 : 0) : 0 // wide-range candle: +1 up, -1 down`,
      );
      return name;
    }
    case 'pullback': {
      const ma = maVar(decl, node.type, node.period);
      const name = `pullback_${ma}`;
      decl.add(name, `${name} = low <= ${ma} and close > ${ma} ? 1 : high >= ${ma} and close < ${ma} ? -1 : 0 // +1 support held, -1 resistance held`);
      return name;
    }
  }
  throw new Error(`Unsupported series node: ${JSON.stringify(node)}`);
}

export function compare(op: CmpOp, left: string, right: string): string {
  switch (op) {
    case 'gt':
      return `${left} > ${right}`;
    case 'lt':
      return `${left} < ${right}`;
    case 'cross_above':
      return `ta.crossover(${left}, ${right})`;
    case 'cross_below':
      return `ta.crossunder(${left}, ${right})`;
  }
}

export const TV_INTERVAL: Record<Interval, string> = {
  '15m': '15 minute',
  '30m': '30 minute',
  '1h': '1 hour',
  '4h': '4 hour',
  '1d': '1 day',
};
