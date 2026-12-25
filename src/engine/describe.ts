/** Conditions in words: compact formulas and plain-English sentences. */

import { SLOPE_LAG } from '../types/trading';
import type { CmpOp, Condition } from '../types/trading';

const fmt = (value: number, decimals: number): string => value.toFixed(decimals);
const mult = (value: number): string => value.toFixed(1);

/* -------------------------------------------------------------------------- */
/*  Compact formulas                                                          */
/* -------------------------------------------------------------------------- */

const OP_SYMBOL: Record<CmpOp, string> = {
  gt: '>',
  lt: '<',
  cross_above: 'crosses above',
  cross_below: 'crosses below',
};

/** Left- and right-hand labels of a condition, e.g. { left: "RSI(14)", right: "34" }. */
export function conditionOperands(c: Condition): { left: string; right: string } {
  switch (c.ind) {
    case 'RSI':
      return { left: `RSI(${c.period})`, right: String(c.level) };
    case 'MACD':
      switch (c.variant) {
        case 'signal':
          return { left: `MACD(${c.fast},${c.slow})`, right: `Signal(${c.signal})` };
        case 'zero':
          return { left: `MACD(${c.fast},${c.slow})`, right: '0' };
        case 'hist':
          return { left: `MACD_Hist(${c.fast},${c.slow},${c.signal})`, right: 'MACD_Hist[1]' };
      }
      break;
    case 'PRICE_MA':
      return { left: 'Close', right: `${c.maType}(${c.period})` };
    case 'MA_CROSS':
      return { left: `${c.fastType}(${c.fastPeriod})`, right: `${c.slowType}(${c.slowPeriod})` };
    case 'BB': {
      const args = `${c.period},${mult(c.mult)}`;
      switch (c.variant) {
        case 'pctb':
          return { left: `BB_%B(${args})`, right: fmt(c.level, 2) };
        case 'bandwidth':
          return { left: `BB_Width(${args})`, right: `${fmt(c.level, 1)}%` };
        case 'upper':
          return { left: 'Close', right: `BB_Upper(${args})` };
        case 'lower':
          return { left: 'Close', right: `BB_Lower(${args})` };
      }
      break;
    }
    case 'ATR':
      return { left: `ATR%(${c.period})`, right: `${fmt(c.level, 2)}%` };
    case 'STOCH':
      return c.variant === 'level'
        ? { left: `Stoch_%K(${c.kPeriod},${c.smooth})`, right: String(c.level) }
        : { left: `Stoch_%K(${c.kPeriod},${c.smooth})`, right: `%D(${c.dPeriod})` };
    case 'ADX':
      return c.variant === 'strength'
        ? { left: `ADX(${c.period})`, right: String(c.level) }
        : { left: `+DI(${c.period})`, right: `-DI(${c.period})` };
    case 'VOLUME':
      return { left: `Volume_Ratio(${c.period})`, right: fmt(c.level, 2) };
    case 'SUPERTREND':
      return { left: 'Close', right: `Supertrend(${c.period},${mult(c.mult)})` };
    case 'CCI':
      return { left: `CCI(${c.period})`, right: String(c.level) };
    case 'DONCHIAN':
      return { left: 'Close', right: c.variant === 'upper' ? `Highest_High(${c.period})[1]` : `Lowest_Low(${c.period})[1]` };
    case 'MA_SLOPE':
      return { left: `${c.maType}(${c.period})`, right: `${c.maType}(${c.period})[${SLOPE_LAG}]` };
    case 'KELTNER':
      return { left: 'Close', right: `KC_${c.variant === 'upper' ? 'Upper' : 'Lower'}(${c.period},${mult(c.mult)})` };
    case 'SQUEEZE':
      return { left: `Squeeze_Release(${c.period},BB 2.0,KC ${fmt(c.mult, 2)})`, right: c.level > 0 ? 'up' : 'down' };
    case 'RANGE_EXP':
      return { left: `TR / ATR(${c.period})[1]`, right: `${mult(c.mult)} ${c.level > 0 ? 'up' : 'down'}` };
    case 'PULLBACK':
      return { left: c.level > 0 ? 'Low <= ' + `${c.maType}(${c.period}) < Close` : `High >= ${c.maType}(${c.period}) > Close`, right: '' };
  }
  return { left: '?', right: '?' };
}

/** e.g. "RSI(14) < 34" */
export function conditionFormula(c: Condition): string {
  const { left, right } = conditionOperands(c);
  // Signed events read as "<event> = up / down"; a pullback is one self-contained formula.
  if (c.ind === 'PULLBACK') return left;
  if (c.ind === 'SQUEEZE') return `${left} = ${right}`;
  if (c.ind === 'RANGE_EXP') return `${left} > ${mult(c.mult)}, close ${c.level > 0 ? 'up' : 'down'}`;
  return `${left} ${OP_SYMBOL[c.op]} ${right}`;
}

/* -------------------------------------------------------------------------- */
/*  Plain-English sentences                                                   */
/* -------------------------------------------------------------------------- */

function relation(op: CmpOp, above: string, below: string, crossUp: string, crossDown: string): string {
  switch (op) {
    case 'gt':
      return above;
    case 'lt':
      return below;
    case 'cross_above':
      return crossUp;
    case 'cross_below':
      return crossDown;
  }
}

const generic = (op: CmpOp): string => relation(op, 'is above', 'is below', 'crosses above', 'crosses below');

/** One plain-English sentence describing when a condition is true. */
export function conditionSentence(c: Condition): string {
  switch (c.ind) {
    case 'RSI': {
      const note =
        c.op === 'lt'
          ? c.level <= 40
            ? ' (oversold / pullback zone)'
            : ''
          : c.op === 'gt'
            ? c.level >= 60
              ? ' (strong upside momentum)'
              : ''
            : '';
      return `${c.period}-period RSI ${generic(c.op)} ${c.level}${note}`;
    }
    case 'MACD':
      switch (c.variant) {
        case 'signal':
          return `MACD line (${c.fast}/${c.slow} EMA) ${generic(c.op)} its ${c.signal}-period signal line${relation(
            c.op,
            ' (histogram positive)',
            ' (histogram negative)',
            ' (bullish crossover)',
            ' (bearish crossover)',
          )}`;
        case 'zero':
          return `MACD line (${c.fast}/${c.slow} EMA) ${generic(c.op)} zero${relation(
            c.op,
            ' (fast EMA above slow EMA)',
            ' (fast EMA below slow EMA)',
            '',
            '',
          )}`;
        case 'hist':
          return `MACD histogram (${c.fast}, ${c.slow}, ${c.signal}) ${relation(
            c.op,
            'is higher than on the previous candle (momentum building)',
            'is lower than on the previous candle (momentum fading)',
            'turns up after falling',
            'turns down after rising',
          )}`;
      }
      break;
    case 'PRICE_MA':
      return `Close ${generic(c.op)} the ${c.period}-period ${c.maType}`;
    case 'MA_CROSS':
      return `${c.fastPeriod}-period ${c.fastType} ${generic(c.op)} the ${c.slowPeriod}-period ${c.slowType}${relation(
        c.op,
        ' (fast average leading)',
        ' (fast average lagging)',
        ' (bullish moving-average crossover)',
        ' (bearish moving-average crossover)',
      )}`;
    case 'BB': {
      const bands = `Bollinger Bands (${c.period}, ${mult(c.mult)}σ)`;
      switch (c.variant) {
        case 'pctb':
          return `%B of the ${bands} ${generic(c.op)} ${fmt(c.level, 2)} (0 = lower band, 1 = upper band)`;
        case 'bandwidth':
          return `Bandwidth of the ${bands} ${generic(c.op)} ${fmt(c.level, 1)}% of the middle band${relation(
            c.op,
            ' (volatility expanding)',
            ' (volatility squeeze)',
            '',
            '',
          )}`;
        case 'upper':
          return `Close ${generic(c.op)} the upper band of the ${bands}`;
        case 'lower':
          return `Close ${generic(c.op)} the lower band of the ${bands}`;
      }
      break;
    }
    case 'ATR':
      return `${c.period}-period ATR ${generic(c.op)} ${fmt(c.level, 2)}% of the close${relation(
        c.op,
        ' (elevated volatility)',
        ' (calm market)',
        '',
        '',
      )}`;
    case 'STOCH':
      return c.variant === 'level'
        ? `Stochastic %K (${c.kPeriod}-period, smoothed ${c.smooth}) ${generic(c.op)} ${c.level}`
        : `Stochastic %K (${c.kPeriod}-period, smoothed ${c.smooth}) ${generic(c.op)} its ${c.dPeriod}-period %D line`;
    case 'ADX':
      return c.variant === 'strength'
        ? `${c.period}-period ADX ${generic(c.op)} ${c.level}${relation(c.op, ' (a trend is in force)', ' (ranging market)', '', '')}`
        : `+DI ${generic(c.op)} −DI on the ${c.period}-period DMI${relation(
            c.op,
            ' (buyers in control)',
            ' (sellers in control)',
            '',
            '',
          )}`;
    case 'VOLUME':
      return `Volume ${generic(c.op)} ${fmt(c.level, 2)}× its ${c.period}-bar average${relation(c.op, c.level >= 1.2 ? ' (volume spike)' : '', ' (quiet tape)', '', '')}`;
    case 'SUPERTREND':
      return `Close ${generic(c.op)} the Supertrend line (ATR ${c.period}, ×${mult(c.mult)})${relation(
        c.op,
        ' (uptrend)',
        ' (downtrend)',
        ' (trend flips up)',
        ' (trend flips down)',
      )}`;
    case 'CCI':
      return `${c.period}-period CCI ${generic(c.op)} ${c.level}`;
    case 'DONCHIAN':
      return c.variant === 'upper'
        ? `Close ${generic(c.op)} the highest high of the previous ${c.period} candles${relation(c.op, '', '', ' (range breakout)', '')}`
        : `Close ${generic(c.op)} the lowest low of the previous ${c.period} candles${relation(c.op, '', '', '', ' (range breakdown)')}`;
    case 'MA_SLOPE':
      return `The ${c.period}-period ${c.maType} ${relation(c.op, 'is rising', 'is falling', 'turns up', 'turns down')} (vs. ${SLOPE_LAG} candles earlier)`;
    case 'KELTNER': {
      const channel = `Keltner channel (${c.period}-period EMA ± ${mult(c.mult)} × ATR)`;
      return c.variant === 'upper'
        ? `Close ${generic(c.op)} the upper ${channel}${relation(c.op, '', '', ' (volatility breakout)', '')}`
        : `Close ${generic(c.op)} the lower ${channel}${relation(c.op, '', '', ' (rejection of the lower channel)', ' (breakdown)')}`;
    }
    case 'SQUEEZE':
      return (
        `A volatility squeeze releases: the Bollinger Bands (${c.period}, 2σ) were inside the Keltner channel ` +
        `(${c.period}, ${fmt(c.mult, 2)} × ATR) on the previous candle and break out of it now, closing ` +
        `${c.level > 0 ? 'above' : 'below'} the ${c.period}-period basis`
      );
    case 'RANGE_EXP':
      return (
        `A range-expansion candle: its true range exceeds ${mult(c.mult)} × the ${c.period}-period ATR of the previous candle ` +
        `and it closes ${c.level > 0 ? 'higher' : 'lower'} than the candle before`
      );
    case 'PULLBACK':
      return c.level > 0
        ? `Price dips to the ${c.period}-period ${c.maType} (low at or below it) and closes back above it (dynamic support holds)`
        : `Price rallies to the ${c.period}-period ${c.maType} (high at or above it) and closes back below it (dynamic resistance holds)`;
  }
  return conditionFormula(c);
}
