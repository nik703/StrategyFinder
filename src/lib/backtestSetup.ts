/** Everything a backtest needs from the user: markets, dates, money, costs and the strategy. */

import { TICKER_PATTERN } from '../data/candles';
import { checkStrategy, defaultStrategy, longestLookback, turboStrategy } from '../engine/ruleCatalog';
import { MIN_PAYOUT, type PropRules } from '../engine/propLimits';
import type { Strategy } from '../types/strategy';
import {
  INTERVAL_MS,
  MIN_BORROW_PCT_YEAR,
  MIN_FUNDING_PCT_8H,
  MIN_SLIPPAGE_ATR_MULT,
  YAHOO_MAX_DAYS,
  type BacktestSettings,
  type Interval,
} from '../types/trading';
import { isCrypto } from './markets';

const DAY_MS = 86_400_000;
const YEAR_MS = 365.25 * DAY_MS;

/** Most candles per market one backtest may cover (the data function serves a little more, for the warm-up). */
export const MAX_BACKTEST_BARS = 45_000;
export const MAX_SYMBOLS = 10;
/** First day Binance has candles for; Yahoo's daily history goes back much further for older stocks. */
const FIRST_CRYPTO_DAY = Date.UTC(2017, 7, 17);
const FIRST_STOCK_DAY = Date.UTC(1990, 0, 1);

/**
 * Breakout 1-Step Turbo, $25,000: 9% target, 3% daily loss from the value at the end of the day before, and
 * a max loss fixed at 3% below the start. Payouts leave $500 or more of the profit in the account, because
 * the fixed limit does not move down with them. With the strategy and markets that were tested for it.
 */
export const breakoutTurbo = (): Partial<BacktestSetup> => ({
  prop: { dailyPct: 3, maxPct: 3, maxFrom: 'start', targets: [9], payout: { trigger: 1_000, amount: 500, sharePct: 80, closeTrades: false }, closeDaily: false, protect: false },
  capital: 25_000,
  symbols: ['BTC-USD', 'SOL-USD', 'HYPE32196-USD', 'ZEC-USD'],
  maxPositions: 4,
  interval: '4h',
  sizingMode: 'compound',
  riskPct: 0.5,
  strategy: turboStrategy(),
});

/** Common limits of a perpetuals prop firm account; every firm sets its own. */
export const DEFAULT_PROP: PropRules = { dailyPct: 5, maxPct: 10, maxFrom: 'start', targets: [10], payout: null, closeDaily: false, protect: false };

/** full: the whole share of a position · compound: risk % of the account · fixed: risk % of the starting capital. */
export type SizingMode = 'full' | 'compound' | 'fixed';

export interface BacktestSetup {
  /** One ticker, or several traded from one shared account. */
  symbols: string[];
  interval: Interval;
  /** First and last day tested, as YYYY-MM-DD (UTC). */
  from: string;
  to: string;
  capital: number;
  sizingMode: SizingMode;
  /** Share of the account lost when a trade is stopped out, in percent. */
  riskPct: number;
  /** Most positions open at once (only matters with several tickers). */
  maxPositions: number;
  feePct: number;
  slippagePct: number;
  /** Each fill slips at least this multiple of ATR(14). */
  slippageAtrMult: number;
  /** Charged on perpetuals: crypto positions of strategies that also short, and all of them under prop firm rules. */
  fundingPct8h: number;
  /** Charged on short stock positions. */
  borrowPctYear: number;
  /** Loss limits of a prop firm account (null = an ordinary account). `capital` is its size. */
  prop: PropRules | null;
  /** Use made-up prices instead of real ones. */
  demoData: boolean;
  strategy: Strategy;
}

export const toDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export const parseDay = (day: string): number => (/^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : NaN);

/** Earliest day worth asking for on these markets and this timeframe: the first one any of them can have. */
function earliestDay(symbols: readonly string[], interval: Interval, to: number, now: number): number {
  const first = symbols.map((symbol) => (isCrypto(symbol) ? FIRST_CRYPTO_DAY : interval === '1d' ? FIRST_STOCK_DAY : now - YAHOO_MAX_DAYS[interval] * DAY_MS));
  return Math.max(Math.min(...first, now), to - MAX_BACKTEST_BARS * INTERVAL_MS[interval]);
}

/** Start day for "the last N years" (null = as far back as possible) ending at `to`, clamped to what exists. */
export function presetStart(setup: Pick<BacktestSetup, 'symbols' | 'interval' | 'to'>, years: number | null, now: number): string {
  const to = parseDay(setup.to);
  const earliest = earliestDay(setup.symbols, setup.interval, to, now);
  // Rounded up to a whole day so the result never lies before `earliest`.
  return toDay(Math.ceil(Math.max(earliest, years === null ? -Infinity : to - years * YEAR_MS) / DAY_MS) * DAY_MS);
}

export function defaultSetup(now: number = Date.now()): BacktestSetup {
  const market = { symbols: ['BTC-USD'], interval: '1d' as Interval, to: toDay(now) };
  return {
    ...market,
    from: presetStart(market, 5, now),
    capital: 10_000,
    sizingMode: 'full',
    riskPct: 1,
    maxPositions: 3,
    // 0.1% matches crypto taker fees and is conservative for commission-free stock brokers.
    feePct: 0.1,
    slippagePct: 0.05,
    slippageAtrMult: 0.03,
    fundingPct8h: 0.01,
    borrowPctYear: 2,
    prop: null,
    demoData: false,
    strategy: defaultStrategy(),
  };
}

/** Engine settings for one market of the setup. Realistic minimum costs cannot be switched off. */
export function settingsFor(setup: BacktestSetup, symbol: string): BacktestSettings {
  const barMs = INTERVAL_MS[setup.interval];
  const shorts = setup.strategy.short !== null;
  const perpetual = (shorts || setup.prop !== null) && isCrypto(symbol);
  return {
    initialCapital: setup.capital,
    feePct: setup.feePct,
    slippagePct: setup.slippagePct,
    slippageAtrMult: Math.max(MIN_SLIPPAGE_ATR_MULT, setup.slippageAtrMult),
    sizing: { mode: setup.sizingMode === 'full' ? 'full' : 'risk', riskPct: setup.riskPct, compounding: setup.sizingMode !== 'fixed' },
    // Quoted per 8 hours and per year; the engine charges both per candle.
    fundingPctPerBar: perpetual ? Math.max(MIN_FUNDING_PCT_8H, setup.fundingPct8h) * (barMs / (8 * 3_600_000)) : 0,
    borrowPctPerBar: shorts && !perpetual ? Math.max(MIN_BORROW_PCT_YEAR, setup.borrowPctYear) * (barMs / YEAR_MS) : 0,
  };
}

/** Candles to load before the start so the strategy's indicators are ready on day one. */
export const warmupBars = (strategy: Strategy): number => Math.max(250, 3 * longestLookback(strategy));

/** Time that surely holds `bars` candles: stocks trade about 5 days a week and, intraday, 6.5 hours a day. */
export function barsToMs(bars: number, symbol: string, interval: Interval): number {
  const calendar = isCrypto(symbol) ? 1 : interval === '1d' ? 1.5 : 6;
  return bars * calendar * INTERVAL_MS[interval];
}

export interface TestWindow {
  start: number;
  /** Exclusive. */
  end: number;
}

export type ResolvedSetup = ({ ok: true; symbols: string[] } & TestWindow) | { ok: false; error: string };

/** The markets and dates to test, or what is wrong with the setup. */
export function resolveSetup(setup: BacktestSetup, now: number = Date.now()): ResolvedSetup {
  const fail = (error: string): ResolvedSetup => ({ ok: false, error });
  const { interval, prop } = setup;
  if (prop && ![prop.dailyPct, prop.maxPct].every((pct) => pct > 0 && pct < 100)) return fail('The drawdown limits must be between 0 and 100%.');
  if (prop && !prop.targets.every((target) => target > 0 && target <= 1000)) return fail('The profit target must be above 0 and at most 1000%.');
  if (prop?.payout) {
    const { trigger, amount, sharePct } = prop.payout;
    if (!(sharePct > 0 && sharePct <= 100)) return fail('Your share of a payout must be above 0 and at most 100%.');
    if (!((Math.min(trigger, amount ?? trigger) * sharePct) / 100 >= MIN_PAYOUT)) return fail(`A payout must leave you at least $${MIN_PAYOUT}: take out $${Math.ceil((MIN_PAYOUT / sharePct) * 100)} or more.`);
  }
  const symbols = [...new Set(setup.symbols.map((symbol) => symbol.trim().toUpperCase()).filter(Boolean))];
  if (symbols.length === 0) return fail('Enter a ticker, for example BTC-USD or NVDA.');
  const invalid = symbols.find((symbol) => !TICKER_PATTERN.test(symbol));
  if (invalid) return fail(`"${invalid}" is not a valid ticker. Use for example BTC-USD or NVDA.`);
  if (symbols.length > MAX_SYMBOLS) return fail(`Test at most ${MAX_SYMBOLS} tickers together.`);
  const start = parseDay(setup.from);
  const lastDay = parseDay(setup.to);
  if (!Number.isFinite(start) || !Number.isFinite(lastDay)) return fail('Enter a start and an end date.');
  // The end day itself is included.
  const end = Math.min(now, lastDay + DAY_MS);
  if (start >= end) return fail('The start date must be before the end date and not in the future.');
  const step = INTERVAL_MS[interval];
  if ((end - start) / step > MAX_BACKTEST_BARS + DAY_MS / step) {
    return fail(`A ${interval} backtest can cover at most about ${((MAX_BACKTEST_BARS * step) / YEAR_MS).toFixed(1)} years. Shorten the dates or pick slower candles.`);
  }
  const stock = symbols.find((symbol) => !isCrypto(symbol));
  if (stock && interval !== '1d' && end <= now - YAHOO_MAX_DAYS[interval] * DAY_MS) {
    return fail(`Yahoo Finance only has ${interval} candles of ${stock} for the last ${YAHOO_MAX_DAYS[interval] + 1} days. Pick later dates or daily candles.`);
  }
  const [error] = checkStrategy(setup.strategy).errors;
  return error ? fail(error) : { ok: true, symbols, start, end };
}
