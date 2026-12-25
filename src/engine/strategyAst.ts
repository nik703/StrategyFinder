/**
 * What a rule MEANS, in one place. A condition is compiled into `left <op> right`, where both sides
 * are series: a price field, an indicator, a constant, or a series shifted back some candles. The
 * backtester evaluates that tree (`evaluateSeries`), the price chart draws from it and the Pine
 * exporter translates it (`pineSeries`), so they cannot disagree about a rule. Tests interpret the
 * exported Pine and compare it with the engine candle by candle (`tests/strategy-pine.test.ts`).
 */

import { SLOPE_LAG, type CmpOp, type Condition, type MaType } from '../types/trading';

/* -------------------------------------------------------------------------- */
/*  Nodes                                                                     */
/* -------------------------------------------------------------------------- */

export type SeriesNode =
  | { k: 'price'; field: 'close' | 'high' | 'low' | 'open' | 'volume' }
  | { k: 'const'; value: number }
  /** A series `bars` candles back (Pine: `x[bars]`). */
  | { k: 'lag'; of: SeriesNode; bars: number }
  | { k: 'ma'; type: MaType; period: number }
  | { k: 'rsi'; period: number }
  | { k: 'macd'; part: 'line' | 'signal' | 'hist'; fast: number; slow: number; signal: number }
  | { k: 'bb'; part: 'upper' | 'lower' | 'basis' | 'pctb' | 'width'; period: number; mult: number }
  | { k: 'atr'; period: number }
  /** ATR as a % of the close. */
  | { k: 'atrPct'; period: number }
  | { k: 'stoch'; part: 'k' | 'd'; kPeriod: number; smooth: number; dPeriod: number }
  | { k: 'dmi'; part: 'adx' | 'plus' | 'minus'; period: number }
  /** Volume / SMA(volume, period). */
  | { k: 'volRatio'; period: number }
  | { k: 'supertrend'; period: number; mult: number }
  | { k: 'cci'; period: number }
  /** Highest high / lowest low of the PREVIOUS `period` candles (the current candle excluded). */
  | { k: 'donchian'; part: 'upper' | 'lower'; period: number }
  /** EMA(period) ± mult × ATR(period). */
  | { k: 'keltner'; part: 'upper' | 'lower'; period: number; mult: number }
  /** Bollinger(period, 2) leaving the Keltner(period, mult) channel: +1 release up, −1 down, else 0. */
  | { k: 'squeeze'; period: number; mult: number }
  /** True range above mult × the previous ATR(period): +1 on an up candle, −1 on a down candle, else 0. */
  | { k: 'rangeExp'; period: number; mult: number }
  /** Touch-and-hold of a moving average: +1 support held, −1 resistance held, else 0. */
  | { k: 'pullback'; type: MaType; period: number };

export interface ConditionNode {
  left: SeriesNode;
  op: CmpOp;
  right: SeriesNode;
}

/** How far the protective stop sits from the fill: a fixed % of the fill, or a multiple of the signal candle's ATR. */
export type StopSpec = { kind: 'percent'; pct: number } | { kind: 'atr'; period: number; mult: number };

export interface ExitSpec {
  stop: StopSpec;
  /** Fixed target (same kinds as the stop), or null for none. */
  target: StopSpec | null;
  /** Trailing ATR stop behind the best price since entry, updated after every close (null = off). */
  trailing: { period: number; mult: number } | null;
  /** Move the stop to the entry once the trade has been this many R in profit (null = off). */
  breakevenR: number | null;
  /** Close at the open after this many candles in the trade (null = off). */
  timeStop: number | null;
}

/* -------------------------------------------------------------------------- */
/*  Compilation                                                               */
/* -------------------------------------------------------------------------- */

const close: SeriesNode = { k: 'price', field: 'close' };
const constant = (value: number): SeriesNode => ({ k: 'const', value });

/** The canonical `left <op> right` form of one condition. */
export function compileCondition(c: Condition): ConditionNode {
  const node = (left: SeriesNode, right: SeriesNode): ConditionNode => ({ left, op: c.op, right });
  switch (c.ind) {
    case 'RSI':
      return node({ k: 'rsi', period: c.period }, constant(c.level));
    case 'MACD': {
      const macd = (part: 'line' | 'signal' | 'hist'): SeriesNode => ({ k: 'macd', part, fast: c.fast, slow: c.slow, signal: c.signal });
      if (c.variant === 'signal') return node(macd('line'), macd('signal'));
      if (c.variant === 'zero') return node(macd('line'), constant(0));
      return node(macd('hist'), { k: 'lag', of: macd('hist'), bars: 1 });
    }
    case 'PRICE_MA':
      return node(close, { k: 'ma', type: c.maType, period: c.period });
    case 'MA_CROSS':
      return node({ k: 'ma', type: c.fastType, period: c.fastPeriod }, { k: 'ma', type: c.slowType, period: c.slowPeriod });
    case 'BB': {
      const bb = (part: 'upper' | 'lower' | 'basis' | 'pctb' | 'width'): SeriesNode => ({ k: 'bb', part, period: c.period, mult: c.mult });
      if (c.variant === 'pctb') return node(bb('pctb'), constant(c.level));
      if (c.variant === 'bandwidth') return node(bb('width'), constant(c.level));
      return node(close, bb(c.variant));
    }
    case 'ATR':
      return node({ k: 'atrPct', period: c.period }, constant(c.level));
    case 'STOCH': {
      const stoch = (part: 'k' | 'd'): SeriesNode => ({ k: 'stoch', part, kPeriod: c.kPeriod, smooth: c.smooth, dPeriod: c.dPeriod });
      return c.variant === 'level' ? node(stoch('k'), constant(c.level)) : node(stoch('k'), stoch('d'));
    }
    case 'ADX':
      return c.variant === 'strength'
        ? node({ k: 'dmi', part: 'adx', period: c.period }, constant(c.level))
        : node({ k: 'dmi', part: 'plus', period: c.period }, { k: 'dmi', part: 'minus', period: c.period });
    case 'VOLUME':
      return node({ k: 'volRatio', period: c.period }, constant(c.level));
    case 'SUPERTREND':
      return node(close, { k: 'supertrend', period: c.period, mult: c.mult });
    case 'CCI':
      return node({ k: 'cci', period: c.period }, constant(c.level));
    case 'DONCHIAN':
      return node(close, { k: 'donchian', part: c.variant, period: c.period });
    case 'MA_SLOPE': {
      const ma: SeriesNode = { k: 'ma', type: c.maType, period: c.period };
      return node(ma, { k: 'lag', of: ma, bars: SLOPE_LAG });
    }
    case 'KELTNER':
      return node(close, { k: 'keltner', part: c.variant, period: c.period, mult: c.mult });
    case 'SQUEEZE':
      return node({ k: 'squeeze', period: c.period, mult: c.mult }, constant(c.level));
    case 'RANGE_EXP':
      return node({ k: 'rangeExp', period: c.period, mult: c.mult }, constant(c.level));
    case 'PULLBACK':
      return node({ k: 'pullback', type: c.maType, period: c.period }, constant(c.level));
  }
}

/** Canonical text key of a series node (stable, used for memoisation and declaration names). */
export function seriesKey(node: SeriesNode): string {
  switch (node.k) {
    case 'price':
      return node.field;
    case 'const':
      return `c${node.value}`;
    case 'lag':
      return `${seriesKey(node.of)}[${node.bars}]`;
    default: {
      const { k, ...rest } = node as { k: string } & Record<string, unknown>;
      return `${k}(${Object.keys(rest)
        .sort()
        .map((key) => `${key}=${String(rest[key])}`)
        .join(',')})`;
    }
  }
}
