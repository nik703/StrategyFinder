/** The Backtest page: exact-date loading, trade records, report numbers and CSV. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { toOhlcv } from '../src/data/candles';
import { loadCandleWindow } from '../src/data/marketData';
import { generateSyntheticCandles } from '../src/data/synthetic';
import type { AccountAsset } from '../src/engine/account';
import { BacktestWorkspace, runStrategy } from '../src/engine/backtester';
import { IndicatorCache } from '../src/engine/indicators';
import { mirrorSide } from '../src/engine/ruleCatalog';
import { buildReport, monthlyReturns, tradesToCsv } from '../src/lib/backtestReport';
import { defaultSetup, presetStart, resolveSetup, settingsFor, type BacktestSetup } from '../src/lib/backtestSetup';
import type { SideRules, Strategy } from '../src/types/strategy';
import type { OHLCV } from '../src/types/trading';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 0, 15);
const setup = defaultSetup(NOW);
const { strategy } = setup;
const BOTH: Strategy = { ...strategy, short: mirrorSide(strategy.long as SideRules) };
const candles = (symbol = 'BTC-USD'): OHLCV => {
  const series = generateSyntheticCandles(symbol, '1d', '5y', NOW);
  return toOhlcv(series);
};
const asset = (data: OHLCV, symbol = 'BTC-USD', patch: Partial<BacktestSetup> = {}): AccountAsset => ({ symbol, ind: new IndicatorCache(data), settings: settingsFor({ ...setup, ...patch }, symbol) });
const makeReport = (data: OHLCV, start: number, tested: Strategy = strategy, patch: Partial<BacktestSetup> = {}) =>
  buildReport([asset(data, 'BTC-USD', { ...patch, strategy: tested })], tested, { start, end: NOW + 1000 * DAY, maxPositions: 1 });
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('market data', () => {
  it('fails instead of making prices up, and says why', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { code: '404', message: 'The page could not be found' } }, 404)));
    await expect(loadCandleWindow('BTC-USD', '1d', 0, DAY)).rejects.toThrow(/BTC-USD: The page could not be found/);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } })));
    await expect(loadCandleWindow('SPY', '1d', 0, DAY)).rejects.toThrow(/Could not load real market prices.*SPY.*not available/);
  });
});

describe('buildReport', () => {
  const data = candles();
  const start = data.t[300];

  for (const [mode, tested] of [['long only', strategy], ['long and short', BOTH]] as const) {
    it(`lists trades that add up to the equity curve (${mode})`, () => {
      const result = makeReport(data, start, tested, { sizingMode: 'fixed' });
      expect(result.trades.length).toBeGreaterThan(5);
      expect(result.trades).toHaveLength(result.metrics.trades);
      const total = result.trades.reduce((sum, trade) => sum + trade.pnl, 0);
      expect(total).toBeCloseTo(result.metrics.netPnl, 6);
      expect(result.trades[result.trades.length - 1].equity).toBeCloseTo(result.equity[result.equity.length - 1], 6);
      for (const trade of result.trades) {
        expect(trade.entryTime).toBeGreaterThanOrEqual(start);
        // Prices, direction and the two fees reproduce the trade's profit (financing makes it lower still).
        const gross = trade.dir * (trade.exitPrice / trade.entryPrice - 1) * 100;
        expect(trade.returnPct).toBeLessThan(gross);
        expect(trade.returnPct).toBeGreaterThan(gross - 0.5 - trade.bars * 0.1);
        expect(trade.dir * (trade.entryPrice - (trade.stop as number))).toBeGreaterThan(0);
        if (trade.reason === 'Target') expect(trade.pnl).toBeGreaterThan(0);
      }
    });
  }

  it('opens nothing in the warm-up and matches the drawdown and benchmark of the metrics', () => {
    const result = makeReport(data, start);
    expect(result.assets[0].warmupBars).toBe(300);
    expect(result.assets[0].data.t[0]).toBe(start);
    expect(result.equity).toHaveLength(data.t.length - 300);
    expect(-Math.min(...result.drawdown)).toBeCloseTo(result.metrics.maxDrawdown, 8);
    expect(result.benchmark.roi).toBeCloseTo((result.benchmarkEquity[result.benchmarkEquity.length - 1] / setup.capital - 1) * 100, 8);
    expect(result.assets[0].overlays.length).toBe(2); // the two averages of the default crossover
    // Warm indicators: the averages already have values on the first tested candle.
    for (const overlay of result.assets[0].overlays) expect(Number.isFinite(overlay.values[0])).toBe(true);
  });

  it('gives the same result as the plain engine when the test starts on the first candle', () => {
    const result = makeReport(data, data.t[0]);
    const ws = new BacktestWorkspace(data.t.length);
    runStrategy(new IndicatorCache(data), strategy, settingsFor(setup, 'BTC-USD'), ws);
    expect(result.equity).toEqual(ws.equity);
  });

  it('names stops that moved, and keeps the stop below the price path of a long', () => {
    const result = makeReport(data, start, { ...strategy, target: null, trailing: { period: 14, mult: 3 } });
    const trailed = result.trades.filter((trade) => trade.reason === 'Trailing stop');
    expect(trailed.length).toBeGreaterThan(0);
    for (const trade of trailed) {
      const stop = result.assets[0].stops[trade.exitBar];
      expect(stop).toBeGreaterThan(trade.stop as number);
      expect(result.assets[0].data.l[trade.exitBar]).toBeLessThanOrEqual(stop);
      expect(trade.exitPrice).toBeLessThanOrEqual(stop);
    }
  });

  it('reports several markets as one account', () => {
    const symbols = ['BTC-USD', 'ETH-USD', 'SPY'];
    const assets = symbols.map((symbol) => asset(candles(symbol), symbol, { strategy: BOTH, symbols }));
    const result = buildReport(assets, BOTH, { start, end: NOW, maxPositions: 2 });
    expect(new Set(result.trades.map((trade) => trade.symbol))).toEqual(new Set(symbols));
    const total = result.trades.reduce((sum, trade) => sum + trade.pnl, 0);
    expect(result.equity[result.equity.length - 1]).toBeCloseTo(setup.capital + total, 6);
    expect(result.benchmarkEquity).toHaveLength(result.time.length);
    // Buy & Hold in equal parts: the average of the three on their own.
    const alone = assets.map((one) => buildReport([one], BOTH, { start, end: NOW, maxPositions: 1 }).benchmark.roi);
    expect(result.benchmark.roi).toBeCloseTo((alone[0] + alone[1] + alone[2]) / 3, 6);
    for (const trade of result.trades) expect(result.assets[trade.asset].data.t[trade.entryBar]).toBe(trade.entryTime);
  });

  it('refuses dates without candles', () => {
    expect(() => makeReport(data, NOW + 10 * DAY)).toThrow(/no candles/);
  });
});

describe('monthlyReturns', () => {
  it('splits by calendar month and compounds to the year', () => {
    const t = [Date.UTC(2024, 10, 29), Date.UTC(2024, 10, 30), Date.UTC(2024, 11, 31), Date.UTC(2025, 0, 1), Date.UTC(2025, 1, 1)];
    const rows = monthlyReturns(t, [100, 110, 121, 60.5, 121], 100);
    expect(rows.map((row) => row.year)).toEqual([2024, 2025]);
    expect(rows[0].months[10]).toBeCloseTo(10);
    expect(rows[0].months[11]).toBeCloseTo(10);
    expect(rows[0].months[9]).toBeNull();
    expect(rows[0].total).toBeCloseTo(21);
    expect(rows[1].months[0]).toBeCloseTo(-50);
    expect(rows[1].months[1]).toBeCloseTo(100);
    expect(rows[1].total).toBeCloseTo(0);
  });
});

describe('tradesToCsv', () => {
  it('writes one complete row per trade', () => {
    const result = makeReport(candles(), 0);
    const lines = tradesToCsv(result.trades).trimEnd().split('\r\n');
    expect(lines).toHaveLength(result.trades.length + 1);
    const columns = lines[0].split(',').length;
    for (const line of lines) expect(line.split(',')).toHaveLength(columns);
    expect(lines[1]).toContain(new Date(result.trades[0].entryTime).toISOString());
  });
});

describe('dates', () => {
  it('includes the end day and never goes past now', () => {
    const resolved = resolveSetup({ ...setup, from: '2020-01-01', to: '2020-12-31' }, NOW);
    if (!resolved.ok) throw new Error(resolved.error);
    expect(resolved.start).toBe(Date.UTC(2020, 0, 1));
    expect(resolved.end).toBe(Date.UTC(2021, 0, 1));
    const latest = resolveSetup(setup, NOW + 5);
    expect(latest.ok && latest.end).toBe(NOW + 5);
  });

  it('explains dates that cannot be tested', () => {
    const bad = (patch: Partial<BacktestSetup>): string => {
      const resolved = resolveSetup({ ...setup, ...patch }, NOW);
      return resolved.ok ? 'ok' : resolved.error;
    };
    expect(bad({ from: '2025-02-01', to: '2025-01-01' })).toContain('before the end date');
    expect(bad({ from: '' })).toContain('start and an end');
    expect(bad({ from: '2018-01-01', interval: '15m' })).toContain('at most about 1.3 years');
    expect(bad({ from: '2020-01-01', to: '2020-02-01', interval: '1h', symbols: ['BTC-USD', 'SPY'] })).toContain('last 730 days');
    expect(bad({ symbols: ['not a ticker'] })).toContain('valid ticker');
    expect(bad({ symbols: [''] })).toContain('Enter a ticker');
    expect(bad({ strategy: { ...strategy, long: null } })).toContain('Turn on');
  });

  it('offers preset starts that are always accepted', () => {
    for (const symbol of ['BTC-USD', 'SPY']) {
      for (const interval of ['15m', '30m', '1h', '4h', '1d'] as const) {
        for (const years of [1, 5, 10, null]) {
          const next = { ...setup, symbols: [symbol], interval };
          const resolved = resolveSetup({ ...next, from: presetStart(next, years, NOW + 9 * 3_600_000) }, NOW + 9 * 3_600_000);
          expect(resolved.ok, `${symbol} ${interval} ${years}`).toBe(true);
        }
      }
    }
  });
});
