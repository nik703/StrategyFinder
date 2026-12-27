/** Load the candles of a setup and backtest it. */

import { toOhlcv } from '../data/candles';
import { loadCandleWindow } from '../data/marketData';
import { generateSyntheticCandles } from '../data/synthetic';
import type { AccountAsset } from '../engine/account';
import { IndicatorCache } from '../engine/indicators';
import { MAX_RANGE, type CandleSeries, type Interval, type OHLCV } from '../types/trading';
import { buildReport, type BacktestReport } from './backtestReport';
import { barsToMs, resolveSetup, settingsFor, toDay, warmupBars, type BacktestSetup, type TestWindow } from './backtestSetup';
import { isCrypto, venueLabel } from './markets';

const DAY_MS = 86_400_000;
/** Loading the same candles again within this time reuses them, so rule changes re-test instantly. */
const REUSE_MS = 10 * 60_000;
/** Most candle series kept in memory. */
const MAX_KEPT = 20;

/** A finished backtest: what it was, the prepared data to run variations on, and its report. */
export interface CompletedRun {
  setup: BacktestSetup;
  window: TestWindow;
  assets: AccountAsset[];
  maxPositions: number;
  report: BacktestReport;
  /** "BTCUSDT on Binance". */
  source: string;
  /** What to know about the loaded candles, in plain sentences. */
  notes: string[];
}

interface Loaded {
  at: number;
  series: CandleSeries;
  data: OHLCV;
  /** Shared by later runs on the same candles, so their indicators are computed once. */
  ind: IndicatorCache;
}
const kept = new Map<string, Loaded>();

/** Real candles, or demo candles when asked for (the generator always ends now). */
async function fetchCandles(symbol: string, interval: Interval, start: number, end: number, demo: boolean): Promise<CandleSeries> {
  if (!demo) return loadCandleWindow(symbol, interval, start, end);
  const all = generateSyntheticCandles(symbol, interval, MAX_RANGE[interval]);
  const keep = (_: number, i: number): boolean => all.t[i] >= start && all.t[i] < end;
  return { ...all, t: all.t.filter(keep), o: all.o.filter(keep), h: all.h.filter(keep), l: all.l.filter(keep), c: all.c.filter(keep), v: all.v.filter(keep) };
}

/** Candles of one market opening in `[start, end)` with their indicator cache, kept for ten minutes. */
export async function loadMarket(symbol: string, interval: Interval, start: number, end: number, demo: boolean): Promise<Loaded> {
  // `end` is "now" for a test up to today: to the day is precise enough to recognise the same request.
  const key = [symbol, interval, start, toDay(end), demo].join('|');
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < REUSE_MS) return hit;
  const series = await fetchCandles(symbol, interval, start, end, demo);
  if (series.t.length === 0) throw new Error(`There are no candles for ${symbol} in these dates.`);
  const data = toOhlcv(series);
  const loaded = { at: Date.now(), series, data, ind: new IndicatorCache(data) };
  kept.delete(key);
  kept.set(key, loaded);
  for (const old of kept.keys()) {
    if (kept.size <= MAX_KEPT) break;
    kept.delete(old);
  }
  return loaded;
}

/** Run a setup. Throws an error with a message for the user when it cannot. */
export async function runSetup(setup: BacktestSetup): Promise<CompletedRun> {
  const resolved = resolveSetup(setup);
  if (!resolved.ok) throw new Error(resolved.error);
  const { symbols, start, end } = resolved;
  const warmup = warmupBars(setup.strategy);
  const loaded = await Promise.all(symbols.map((symbol) => loadMarket(symbol, setup.interval, start - barsToMs(warmup, symbol, setup.interval), end, setup.demoData)));
  const assets = loaded.map(({ ind }, i): AccountAsset => ({ symbol: symbols[i], ind, settings: settingsFor(setup, symbols[i]) }));
  const maxPositions = symbols.length === 1 ? 1 : Math.max(1, Math.min(setup.maxPositions, symbols.length));
  const window = { start, end };
  const report = buildReport(assets, setup.strategy, { ...window, maxPositions, prop: setup.prop });

  const notes = new Set<string>();
  loaded.forEach(({ series }, i) => {
    if (series.note) notes.add(series.note);
    const view = report.assets[i];
    if (view.data.t[0] - start > 7 * DAY_MS) notes.add(`${symbols[i]} prices start on ${toDay(view.data.t[0])}: there is nothing earlier.`);
    else if (view.warmupBars < warmup * 0.8) notes.add(`Only ${view.warmupBars} earlier candles of ${symbols[i]} were available, so slow indicators need some time before their first signal.`);
  });
  if (!setup.demoData && setup.interval === '1d' && symbols.some((symbol) => !isCrypto(symbol))) notes.add('Daily stock prices are adjusted for splits and dividends.');
  return { setup, window, assets, maxPositions, report, source: venueLabel(loaded.map((entry) => entry.series)), notes: [...notes] };
}
