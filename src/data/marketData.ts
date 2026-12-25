/**
 * Client-side market data loader. Real candles come from the market-data function
 * (`/api/market-data`); when that fails the caller gets a clear error, never made-up prices.
 */

import type { CandleSeries, Interval, MarketDataResponse } from '../types/trading';

/** Override with VITE_MARKET_DATA_URL to point a build at a function hosted elsewhere. */
const ENDPOINT: string =
  (import.meta.env.VITE_MARKET_DATA_URL as string | undefined) ?? '/api/market-data';

const REQUEST_TIMEOUT_MS = 30_000;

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
