/** The Backtest page: exact-date loading, trade records, report numbers and CSV. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildDataset } from '../src/data/basket';
import { loadCandleWindow, loadMarketData } from '../src/data/marketData';
import { generateSyntheticCandles } from '../src/data/synthetic';
import { BacktestWorkspace, runBacktest } from '../src/engine/backtester';
import { defaultManualGenome, editManualGenome } from '../src/engine/genome';
import { IndicatorCache } from '../src/engine/indicators';
import { buildReport, monthlyReturns, tradesToCsv } from '../src/lib/backtestReport';
import { defaultSetup, presetStart, resolveSetup } from '../src/lib/backtestSetup';
import { builderLimits, settingsFrom } from '../src/lib/config';
import { manualGenomeFor } from '../src/lib/manualStrategy';
import type { OHLCV, StrategyGenome } from '../src/types/trading';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 0, 15);
const setup = defaultSetup(NOW);
const settings = settingsFrom(setup.config);
const genome = manualGenomeFor(setup.config) as StrategyGenome;
const candles = (symbol = 'BTC-USD'): OHLCV => {
  const series = generateSyntheticCandles(symbol, '1d', '5y', NOW);
  return buildDataset({ [symbol]: series }, [{ symbol, weight: 1 }]).data;
};
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

afterEach(() => vi.unstubAllGlobals());

describe('market data', () => {
  it('fails instead of making prices up, and says why', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { code: '404', message: 'The page could not be found' } }, 404)));
    await expect(loadMarketData(['BTC-USD'], '1d', '1y')).rejects.toThrow(/BTC-USD: The page could not be found/);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } })));
    await expect(loadCandleWindow('SPY', '1d', 0, DAY)).rejects.toThrow(/Could not load real market prices.*SPY.*not available/);
  });

  it('returns simulated prices only for a demo, without touching the network', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const demo = await loadMarketData(['BTC-USD'], '1d', '1y', { demo: true });
    expect(demo.simulated).toBe(true);
    expect(demo.series['BTC-USD'].source).toBe('synthetic');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('buildReport', () => {
  const data = candles();
  const start = data.t[300];

  for (const mode of ['long-only', 'long-short'] as const) {
    it(`lists trades that add up to the equity curve (${mode})`, () => {
      const config = { ...setup.config, tradeMode: mode, sizingMode: 'fixed' as const };
      const report = buildReport(data, manualGenomeFor(config) as StrategyGenome, settingsFrom(config), start);
      expect(report.trades.length).toBeGreaterThan(5);
      expect(report.trades).toHaveLength(report.metrics.trades);
      const total = report.trades.reduce((sum, trade) => sum + trade.pnl, 0);
      expect(total).toBeCloseTo(report.metrics.netPnl, 6);
      expect(report.trades[report.trades.length - 1].equity).toBeCloseTo(report.equity[report.equity.length - 1], 6);
      for (const trade of report.trades) {
        expect(trade.entryTime).toBeGreaterThanOrEqual(start);
        // Prices, direction and the two fees reproduce the trade's profit (financing makes it lower still).
        const gross = trade.dir * (trade.exitPrice / trade.entryPrice - 1) * 100;
        expect(trade.returnPct).toBeLessThan(gross);
        expect(trade.returnPct).toBeGreaterThan(gross - 0.5 - trade.bars * 0.1);
        expect(trade.dir * (trade.entryPrice - trade.stop)).toBeGreaterThan(0);
        if (trade.reason === 'Target') expect(trade.pnl).toBeGreaterThan(0);
      }
    });
  }

  it('opens nothing in the warm-up and matches the drawdown and benchmark of the metrics', () => {
    const report = buildReport(data, genome, settings, start);
    expect(report.warmupBars).toBe(300);
    expect(report.data.t[0]).toBe(start);
    expect(report.equity).toHaveLength(data.t.length - 300);
    expect(-Math.min(...report.drawdown)).toBeCloseTo(report.metrics.maxDrawdown, 8);
    expect(report.benchmark.roi).toBeCloseTo((report.benchmarkEquity[report.benchmarkEquity.length - 1] / settings.initialCapital - 1) * 100, 8);
    expect(report.overlays.length).toBe(2); // the two averages of the default crossover
    // Warm indicators: the averages already have values on the first tested candle.
    for (const overlay of report.overlays) expect(Number.isFinite(overlay.values[0])).toBe(true);
  });

  it('gives the same result as the plain engine when the test starts on the first candle', () => {
    const report = buildReport(data, genome, settings, data.t[0]);
    const ws = new BacktestWorkspace(data.t.length);
    runBacktest(new IndicatorCache(data), genome, settings, ws);
    expect(report.equity).toEqual(ws.equity);
  });

  it('names stops that moved, and keeps the stop below the price path of a long', () => {
    const limits = builderLimits(setup.config);
    const edit = editManualGenome(defaultManualGenome('TREND_FOLLOWING', 'long-only', limits)!, 'long-only', limits, (draft) => {
      if (draft.exit.mode === 'dynamic') {
        draft.exit.trailing = true;
        draft.exit.takeProfitAtrMult = null;
      }
    });
    if (!edit.ok) throw new Error(edit.reason);
    const report = buildReport(data, edit.genome, settings, start);
    const trailed = report.trades.filter((trade) => trade.reason === 'Trailing stop');
    expect(trailed.length).toBeGreaterThan(0);
    for (const trade of trailed) {
      const stop = report.stops[trade.exitBar];
      expect(stop).toBeGreaterThan(trade.stop);
      expect(report.data.l[trade.exitBar]).toBeLessThanOrEqual(stop);
      expect(trade.exitPrice).toBeLessThanOrEqual(stop);
    }
  });

  it('refuses dates without candles', () => {
    expect(() => buildReport(data, genome, settings, NOW + 10 * DAY)).toThrow(/no candles/);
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
    const report = buildReport(candles(), genome, settings, 0);
    const lines = tradesToCsv(report.trades).trimEnd().split('\r\n');
    expect(lines).toHaveLength(report.trades.length + 1);
    const columns = lines[0].split(',').length;
    for (const line of lines) expect(line.split(',')).toHaveLength(columns);
    expect(lines[1]).toContain(new Date(report.trades[0].entryTime).toISOString());
  });
});

describe('dates', () => {
  it('includes the end day, loads a warm-up and never goes past now', () => {
    const resolved = resolveSetup({ ...setup, from: '2020-01-01', to: '2020-12-31' }, NOW);
    if (!resolved.ok) throw new Error(resolved.error);
    expect(resolved.start).toBe(Date.UTC(2020, 0, 1));
    expect(resolved.end).toBe(Date.UTC(2021, 0, 1));
    expect(resolved.loadFrom).toBe(resolved.start - 250 * DAY);
    const latest = resolveSetup(setup, NOW + 5);
    expect(latest.ok && latest.end).toBe(NOW + 5);
  });

  it('explains dates that cannot be tested', () => {
    const bad = (patch: object, config: object = {}): string => {
      const resolved = resolveSetup({ ...setup, ...patch, config: { ...setup.config, ...config } }, NOW);
      return resolved.ok ? 'ok' : resolved.error;
    };
    expect(bad({ from: '2025-02-01', to: '2025-01-01' })).toContain('before the end date');
    expect(bad({ from: '' })).toContain('start and an end');
    expect(bad({ from: '2018-01-01' }, { interval: '15m' })).toContain('at most about 1.3 years');
    expect(bad({ from: '2020-01-01', to: '2020-02-01' }, { interval: '1h', symbol: 'SPY' })).toContain('last 730 days');
    expect(bad({}, { symbol: 'not a ticker' })).toContain('valid ticker');
  });

  it('offers preset starts that are always accepted', () => {
    for (const symbol of ['BTC-USD', 'SPY']) {
      for (const interval of ['15m', '30m', '1h', '4h', '1d'] as const) {
        for (const years of [1, 5, 10, null]) {
          const next = { ...setup, config: { ...setup.config, symbol, interval } };
          const resolved = resolveSetup({ ...next, from: presetStart(next, years, NOW + 9 * 3_600_000) }, NOW + 9 * 3_600_000);
          expect(resolved.ok, `${symbol} ${interval} ${years}`).toBe(true);
        }
      }
    }
  });
});
