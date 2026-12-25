/**
 * The Backtest page's setup: a `RunConfig` for the market, costs and strategy (so the Strategy
 * Builder and the engine settings are shared with the finder) plus exact dates.
 */

import { TICKER_PATTERN } from '../data/basket';
import { INTERVAL_MS, MIN_SLIPPAGE_ATR_MULT, YAHOO_MAX_DAYS, type CandleSeries, type Interval } from '../types/trading';
import { DEFAULT_CONFIG, isCrypto, type RunConfig } from './config';

const DAY_MS = 86_400_000;

/** Most candles one backtest may cover (the data function serves a little more, for the warm-up). */
export const MAX_BACKTEST_BARS = 45_000;
/** Candles loaded before the start date so slow indicators are ready on day one. */
const WARMUP_BARS = 250;
/** First day Binance has candles for; Yahoo's daily history goes back much further for older stocks. */
const FIRST_CRYPTO_DAY = Date.UTC(2017, 7, 17);
const FIRST_STOCK_DAY = Date.UTC(1990, 0, 1);

export interface BacktestSetup {
  config: RunConfig;
  /** First and last day tested, as YYYY-MM-DD (UTC). */
  from: string;
  to: string;
}

export const toDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const parseDay = (day: string): number => (/^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN);

/** Earliest day worth asking for on this market and timeframe. */
export function earliestDay(symbol: string, interval: Interval, to: number, now: number): number {
  const crypto = isCrypto(symbol);
  const first = crypto ? FIRST_CRYPTO_DAY : interval === '1d' ? FIRST_STOCK_DAY : now - YAHOO_MAX_DAYS[interval] * DAY_MS;
  return Math.max(first, to - MAX_BACKTEST_BARS * INTERVAL_MS[interval]);
}

/** Start day for "the last N years" (null = as far back as possible) ending at `to`, clamped to what exists. */
export function presetStart(setup: BacktestSetup, years: number | null, now: number): string {
  const to = parseDay(setup.to);
  const earliest = earliestDay(setup.config.symbol, setup.config.interval, to, now);
  // Rounded up to a whole day so the result never lies before `earliest`.
  return toDay(Math.ceil(Math.max(earliest, years === null ? -Infinity : to - years * 365.25 * DAY_MS) / DAY_MS) * DAY_MS);
}

export function defaultSetup(now: number = Date.now()): BacktestSetup {
  const setup: BacktestSetup = {
    config: {
      ...DEFAULT_CONFIG,
      assetMode: 'single',
      symbol: 'BTC-USD',
      interval: '1d',
      // Only tells the Strategy Builder how long its lookbacks may be; the dates are set below.
      range: '5y',
      tradeMode: 'long-only',
      hypothesis: 'TREND_FOLLOWING',
      sizingMode: 'full',
      runMode: 'manual',
    },
    from: '',
    to: toDay(now),
  };
  return { ...setup, from: presetStart(setup, 5, now) };
}

export type ResolvedSetup =
  | { ok: true; symbol: string; interval: Interval; start: number; end: number; loadFrom: number }
  | { ok: false; error: string };

/** The dates and symbol to load, or what is wrong with them. */
export function resolveSetup(setup: BacktestSetup, now: number = Date.now()): ResolvedSetup {
  const { interval } = setup.config;
  const symbol = setup.config.symbol.trim().toUpperCase();
  if (!TICKER_PATTERN.test(symbol)) return { ok: false, error: 'Enter a valid ticker, for example BTC-USD or NVDA.' };
  const start = parseDay(setup.from);
  const lastDay = parseDay(setup.to);
  if (!Number.isFinite(start) || !Number.isFinite(lastDay)) return { ok: false, error: 'Enter a start and an end date.' };
  // The end day itself is included.
  const end = Math.min(now, lastDay + DAY_MS);
  if (start >= end) return { ok: false, error: 'The start date must be before the end date and not in the future.' };
  const step = INTERVAL_MS[interval];
  if ((end - start) / step > MAX_BACKTEST_BARS + DAY_MS / step) {
    const years = (MAX_BACKTEST_BARS * step) / (365.25 * DAY_MS);
    return { ok: false, error: `A ${interval} backtest can cover at most about ${years.toFixed(1)} years. Shorten the dates or pick a slower timeframe.` };
  }
  const crypto = isCrypto(symbol);
  if (!crypto && interval !== '1d' && end <= now - YAHOO_MAX_DAYS[interval] * DAY_MS) {
    return { ok: false, error: `Yahoo Finance only has ${interval} stock candles for the last ${YAHOO_MAX_DAYS[interval] + 1} days. Pick later dates or daily candles.` };
  }
  // Stocks trade about 5 days a week and, intraday, 6.5 hours a day, so the same number of candles spans more time.
  const calendar = crypto ? 1 : interval === '1d' ? 1.5 : 6;
  return { ok: true, symbol, interval, start, end, loadFrom: start - WARMUP_BARS * calendar * step };
}

/** What the user should know about the candles that were loaded, in plain sentences. */
export function dataNotes(series: CandleSeries, resolved: Extract<ResolvedSetup, { ok: true }>, warmupBars: number): string[] {
  const notes: string[] = [];
  if (series.note) notes.push(series.note);
  const first = series.t[0];
  if (first - resolved.start > 7 * DAY_MS) notes.push(`Prices start on ${toDay(first)}: there is nothing earlier for ${series.symbol}.`);
  else if (warmupBars < 200) notes.push(`Only ${warmupBars} earlier candles were available, so slow indicators need some time before their first signal.`);
  return notes;
}

/** Lowest volatility slippage the engine accepts (see `enforceRealism`). */
export const MIN_VOL_SLIPPAGE = MIN_SLIPPAGE_ATR_MULT;
