/**
 * Client-side market data loader.
 *
 * Loads real candles from the market-data function (`/api/market-data`) and fails with a clear
 * error when it cannot. Simulated candles are an explicit choice (`demo`), never a fallback.
 *
 * Closed candles are cached in IndexedDB per (exchange, symbol, timeframe): a later
 * run downloads only the candles that closed since (see `candleCache.ts`), unless
 * "Force Refresh Data" asks for the whole range again.
 */

import type { CandleSeries, HistoryRange, Interval, MarketDataResponse } from '../types/trading';
import { loadWithCache } from './candleCache';
import { generateSyntheticCandles } from './synthetic';

/** Override with VITE_MARKET_DATA_URL to point a build at a function hosted elsewhere. */
const ENDPOINT: string =
  (import.meta.env.VITE_MARKET_DATA_URL as string | undefined) ?? '/api/market-data';

const REQUEST_TIMEOUT_MS = 30_000;
/** Fewer candles than this is treated as a failed download. */
const MIN_CANDLES = 60;

export interface LoadedMarketData {
  series: Record<string, CandleSeries>;
  /** True when the caller asked for demo data: every candle is made up. */
  simulated: boolean;
  /** Notes passed through from the data provider (e.g. truncated intraday history). */
  notes: string[];
  /** Per symbol: candles served from the IndexedDB cache and candles downloaded by this load. */
  cache: { symbol: string; cachedBars: number; fetchedBars: number; mode: 'delta' | 'full' | 'none' }[];
}

export interface LoadOptions {
  /** Ignore the candle cache and download the whole range ("Force Refresh Data"). */
  forceRefresh?: boolean;
  /** Use the built-in generator's simulated candles instead of real ones. */
  demo?: boolean;
  now?: number;
}

function isCandleSeries(value: unknown): value is CandleSeries {
  if (typeof value !== 'object' || value === null) return false;
  const s = value as Record<string, unknown>;
  const columns = [s.t, s.o, s.h, s.l, s.c, s.v];
  if (!columns.every(Array.isArray)) return false;
  const length = (s.t as unknown[]).length;
  return columns.every((column) => (column as unknown[]).length === length);
}

/** Real prices could not be loaded; the message says for which symbol and why. */
export class MarketDataError extends Error {
  constructor(detail: string) {
    super(`Could not load real market prices, so nothing was run. ${detail}`);
    this.name = 'MarketDataError';
  }
}

/** Readable text of anything thrown or sent as an error (hosts answer with strings or `{ message }` objects). */
function messageOf(error: unknown): string {
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string') return (error as { message: string }).message;
  return 'unknown error';
}

async function requestCandles(symbol: string, query: URLSearchParams): Promise<CandleSeries> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${ENDPOINT}?${query.toString()}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('application/json')) {
      // e.g. the SPA fallback page when no function runtime is available.
      throw new Error(`the market-data function is not available (HTTP ${response.status})`);
    }
    const body = (await response.json()) as Partial<MarketDataResponse> & { error?: unknown };
    const series = body.series?.[symbol];
    if (!response.ok || !isCandleSeries(series)) {
      throw new Error(body.errors?.[symbol] ?? (body.error !== undefined ? messageOf(body.error) : `HTTP ${response.status}`));
    }
    return series;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw new Error('request timed out');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** The range's candles, or with `since` only the ones opening at or after it (possibly none). */
async function fetchSymbol(symbol: string, interval: Interval, range: HistoryRange, since: number | null): Promise<CandleSeries> {
  const query = new URLSearchParams({ symbols: symbol, interval, range });
  if (since !== null) query.set('since', String(since));
  const series = await requestCandles(symbol, query);
  if (since === null && series.t.length < MIN_CANDLES) throw new Error(`only ${series.t.length} candles returned`);
  return series;
}

/**
 * Load candles for every symbol. One request per symbol keeps each response
 * small and lets the downloads run in parallel.
 *
 * Throws when any symbol has no real candles: a failed download is never papered over with
 * made-up prices. Simulated candles are only ever returned when `demo` asks for them.
 */
export async function loadMarketData(
  symbols: readonly string[],
  interval: Interval,
  range: HistoryRange,
  options: LoadOptions = {},
): Promise<LoadedMarketData> {
  const unique = [...new Set(symbols)];
  if (options.demo) {
    const now = options.now ?? Date.now();
    const demo: Record<string, CandleSeries> = {};
    for (const symbol of unique) demo[symbol] = generateSyntheticCandles(symbol, interval, range, now);
    return { series: demo, simulated: true, notes: [], cache: [] };
  }
  const settled = await Promise.allSettled(
    unique.map(async (symbol) => {
      const outcome = await loadWithCache(symbol, interval, range, fetchSymbol, { force: options.forceRefresh, now: options.now });
      if (outcome.series.t.length < MIN_CANDLES) throw new Error(`only ${outcome.series.t.length} candles available`);
      return outcome;
    }),
  );

  const series: Record<string, CandleSeries> = {};
  const cache: LoadedMarketData['cache'] = [];
  const failures: string[] = [];
  const notes: string[] = [];
  settled.forEach((outcome, index) => {
    const symbol = unique[index];
    if (outcome.status === 'fulfilled') {
      const { series: loaded, cachedBars, fetchedBars, mode } = outcome.value;
      series[symbol] = loaded;
      cache.push({ symbol, cachedBars, fetchedBars, mode });
      if (loaded.note) notes.push(`${symbol}: ${loaded.note}`);
    } else {
      failures.push(`${symbol}: ${messageOf(outcome.reason)}`);
    }
  });
  if (failures.length > 0) throw new MarketDataError(failures.join(' · '));
  return { series, simulated: false, notes, cache };
}

/**
 * Real candles of one symbol opening in `[start, end)`, for the Backtest page. Straight from the
 * market-data function: exact dates bypass the IndexedDB cache, which only knows "the last N years".
 */
export async function loadCandleWindow(symbol: string, interval: Interval, start: number, end: number): Promise<CandleSeries> {
  try {
    return await requestCandles(symbol, new URLSearchParams({ symbols: symbol, interval, start: String(start), end: String(end) }));
  } catch (error) {
    throw new MarketDataError(`${symbol}: ${messageOf(error)}`);
  }
}
