import type { CandleSeries, OHLCV } from '../types/trading';

export const TICKER_PATTERN = /^[A-Z0-9][A-Z0-9.\-^=]{0,19}$/;

/** The candles as typed arrays, which is what the engine computes on. */
export function toOhlcv(series: CandleSeries): OHLCV {
  const { t, o, h, l, c, v } = series;
  return { t: Float64Array.from(t), o: Float64Array.from(o), h: Float64Array.from(h), l: Float64Array.from(l), c: Float64Array.from(c), v: Float64Array.from(v) };
}
