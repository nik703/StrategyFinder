import { describe, expect, it } from 'vitest';
import { toOhlcv } from '../src/data/candles';
import { generateSyntheticCandles } from '../src/data/synthetic';
import { BacktestWorkspace, benchmarkEquity, evaluateCondition, evaluateRules, runStrategy, segmentMetrics } from '../src/engine/backtester';
import { atr, bollinger, donchian, ema, IndicatorCache, rsi, sma, stochastic, supertrend } from '../src/engine/indicators';
import { RULE_KINDS, withOp } from '../src/engine/ruleCatalog';
import type { SideRules, Strategy } from '../src/types/strategy';
import { SLOPE_LAG, type BacktestSettings, type CmpOp, type Condition, type OHLCV } from '../src/types/trading';
import { mulberry32 } from './helpers/random';

const NOW = Date.UTC(2026, 0, 15);
/** 100% of equity, compounding – the simplest sizing to reason about in fill tests. */
const SETTINGS: BacktestSettings = {
  initialCapital: 10_000,
  feePct: 0.1,
  slippagePct: 0.05,
  sizing: { mode: 'full', riskPct: 2, compounding: true },
  fundingPctPerBar: 0,
};
const LONG_ONLY: BacktestSettings = { ...SETTINGS };
const FREE: BacktestSettings = { ...LONG_ONLY, feePct: 0, slippagePct: 0 };

function dataset(symbol = 'BTC-USD', interval: '1h' | '4h' | '1d' = '1d', range: '1y' | '2y' | '5y' = '2y'): OHLCV {
  const series = generateSyntheticCandles(symbol, interval, range, NOW);
  return toOhlcv(series);
}

function truncate(data: OHLCV, length: number): OHLCV {
  return {
    t: data.t.slice(0, length),
    o: data.o.slice(0, length),
    h: data.h.slice(0, length),
    l: data.l.slice(0, length),
    c: data.c.slice(0, length),
    v: data.v.slice(0, length),
  };
}

const f64 = (values: number[]): Float64Array => Float64Array.from(values);

/** Hand-built candles on a daily grid. */
function candles(o: number[], h: number[], l: number[], c: number[]): OHLCV {
  const n = c.length;
  return {
    t: Float64Array.from({ length: n }, (_, i) => i * 86_400_000),
    o: f64(o),
    h: f64(h),
    l: f64(l),
    c: f64(c),
    v: new Float64Array(n).fill(1000),
  };
}

/* -------------------------------------------------------------------------- */

describe('indicators', () => {
  it('computes SMA and EMA with a NaN warm-up', () => {
    const src = f64([1, 2, 3, 4, 5, 6]);
    const s = sma(src, 3);
    expect(Number.isNaN(s[1])).toBe(true);
    expect(Array.from(s.slice(2))).toEqual([2, 3, 4, 5]);
    const e = ema(src, 3);
    expect(Number.isNaN(e[1])).toBe(true);
    expect(e[2]).toBeCloseTo(2, 12); // SMA seed
    expect(e[3]).toBeCloseTo(3, 12); // 0.5 * 4 + 0.5 * 2
    expect(e[5]).toBeCloseTo(5, 12);
  });

  it('matches the reference Wilder RSI example', () => {
    // Classic 14-period example from Wilder / StockCharts.
    const closes = [
      44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.0,
      46.03, 46.41, 46.22, 45.64,
    ];
    const out = rsi(f64(closes), 14);
    expect(Number.isNaN(out[13])).toBe(true);
    expect(out[14]).toBeCloseTo(70.46, 1);
    expect(out[15]).toBeCloseTo(66.25, 1);
    expect(out[19]).toBeCloseTo(57.92, 0);
  });

  it('keeps oscillators and bands inside their theoretical bounds', () => {
    const data = dataset();
    const st = stochastic(data.h, data.l, data.c, 14, 3, 3);
    const bb = bollinger(data.c, 20, 2);
    const r = rsi(data.c, 14);
    const a = atr(data.h, data.l, data.c, 14);
    for (let i = 60; i < data.c.length; i++) {
      expect(st.k[i]).toBeGreaterThanOrEqual(0);
      expect(st.k[i]).toBeLessThanOrEqual(100);
      expect(r[i]).toBeGreaterThanOrEqual(0);
      expect(r[i]).toBeLessThanOrEqual(100);
      expect(bb.upper[i]).toBeGreaterThanOrEqual(bb.middle[i]);
      expect(bb.lower[i]).toBeLessThanOrEqual(bb.middle[i]);
      expect(a[i]).toBeGreaterThan(0);
    }
  });

  it('keeps the Supertrend line on the correct side of price', () => {
    const data = dataset();
    const { line, direction } = supertrend(data.h, data.l, data.c, 10, 3);
    let flips = 0;
    for (let i = 20; i < data.c.length; i++) {
      if (direction[i] === 1) expect(data.c[i]).toBeGreaterThan(line[i]);
      else expect(data.c[i]).toBeLessThan(line[i]);
      if (direction[i] !== direction[i - 1]) flips++;
    }
    expect(flips).toBeGreaterThan(2);
  });

  it('is strictly causal: truncating the future never changes past values', () => {
    const full = dataset();
    const cut = 300;
    const a = new IndicatorCache(full);
    const b = new IndicatorCache(truncate(full, cut));
    const pairs: [Float64Array, Float64Array][] = [
      [a.sma(50), b.sma(50)],
      [a.ema(21), b.ema(21)],
      [a.rsi(14), b.rsi(14)],
      [a.macdLine(12, 26), b.macdLine(12, 26)],
      [a.macdSignal(12, 26, 9), b.macdSignal(12, 26, 9)],
      [a.macdHist(12, 26, 9), b.macdHist(12, 26, 9)],
      [a.macdHistPrev(12, 26, 9), b.macdHistPrev(12, 26, 9)],
      [a.bbUpper(20, 2), b.bbUpper(20, 2)],
      [a.bbLower(20, 2), b.bbLower(20, 2)],
      [a.bbPercentB(20, 2), b.bbPercentB(20, 2)],
      [a.bbBandwidth(20, 2), b.bbBandwidth(20, 2)],
      [a.atr(14), b.atr(14)],
      [a.atrPercent(14), b.atrPercent(14)],
      [a.stochK(14, 3), b.stochK(14, 3)],
      [a.stochD(14, 3, 3), b.stochD(14, 3, 3)],
      [a.adx(14), b.adx(14)],
      [a.plusDI(14), b.plusDI(14)],
      [a.minusDI(14), b.minusDI(14)],
      [a.volumeRatio(20), b.volumeRatio(20)],
      [a.supertrend(10, 3), b.supertrend(10, 3)],
      [a.cci(20), b.cci(20)],
    ];
    for (const [fullSeries, cutSeries] of pairs) {
      expect(cutSeries.length).toBe(cut);
      for (let i = 0; i < cut; i++) {
        if (Number.isNaN(cutSeries[i])) expect(Number.isNaN(fullSeries[i])).toBe(true);
        else expect(fullSeries[i]).toBeCloseTo(cutSeries[i], 9);
      }
    }
  });

  it('bounds the memoisation cache', () => {
    const cache = new IndicatorCache(dataset(), 1); // 1 byte budget → minimum capacity
    for (let p = 5; p < 250; p++) cache.ema(p);
    expect(cache.size).toBeLessThanOrEqual(96);
    expect(cache.ema(249)[400]).toBeGreaterThan(0);
  });
});

/* -------------------------------------------------------------------------- */

/** A strategy with only the parts a test cares about. */
const strategy = (parts: Partial<Strategy>): Strategy => ({ long: null, short: null, stop: null, target: null, trailing: null, breakevenR: null, timeStop: null, ...parts });
const enter = (...conditions: Condition[]): SideRules => ({ entry: [conditions], exit: [] });

/** Trend-following: long above the Supertrend, short below it, trailing ATR stop. */
const TREND = strategy({
  long: enter({ ind: 'SUPERTREND', period: 10, mult: 3, op: 'gt' }),
  short: enter({ ind: 'SUPERTREND', period: 10, mult: 3, op: 'lt' }),
  stop: { kind: 'atr', period: 14, mult: 3 },
  trailing: { period: 14, mult: 3 },
});
/** Mean reversion: buy a low RSI inside an uptrend, fixed percentages. */
const DIP = strategy({
  long: enter({ ind: 'RSI', period: 14, op: 'lt', level: 45 }, { ind: 'PRICE_MA', maType: 'EMA', period: 112, op: 'gt' }),
  stop: { kind: 'percent', pct: 4 },
  target: { kind: 'percent', pct: 10 },
});
const bracket = (stop: number, target: number): Pick<Strategy, 'stop' | 'target'> => ({ stop: { kind: 'percent', pct: stop }, target: { kind: 'percent', pct: target } });
/** Volume ratio of flat volume is exactly 1 > 0.5: true on every candle once the 10-bar SMA exists (first signal on bar 9). */
const ALWAYS: Condition = { ind: 'VOLUME', period: 10, op: 'gt', level: 0.5 };
const ALWAYS_LONG = (levels: Pick<Strategy, 'stop' | 'target'>, timeStop: number | null = null): Strategy => strategy({ long: enter(ALWAYS), ...levels, timeStop });

describe('event triggers, reversals and new primitives', () => {
  it('computes the Donchian channel of the PREVIOUS candles and the EMA slope', () => {
    const data = dataset('ETH-USD', '1d', '2y');
    for (const period of [10, 28, 56]) {
      const upper = donchian(data.h, period, true);
      const lower = donchian(data.l, period, false);
      for (let i = 0; i < data.c.length; i++) {
        if (i < period) {
          expect(Number.isNaN(upper[i])).toBe(true);
          continue;
        }
        let hi = -Infinity;
        let lo = Infinity;
        for (let k = i - period; k < i; k++) {
          hi = Math.max(hi, data.h[k]);
          lo = Math.min(lo, data.l[k]);
        }
        expect(upper[i]).toBe(hi);
        expect(lower[i]).toBe(lo);
      }
    }
    const ind = new IndicatorCache(data);
    const out = new Uint8Array(data.c.length);
    evaluateCondition({ ind: 'MA_SLOPE', maType: 'EMA', period: 56, op: 'gt' }, ind, out);
    const e = ind.ema(56);
    for (let i = 10; i < data.c.length; i++) expect(out[i]).toBe(e[i] > e[i - SLOPE_LAG] ? 1 : 0);
  });

  it('reverses on an opposite entry signal, also on the open a time stop fires', () => {
    const data = dataset('BTC-USD', '1d', '5y');
    const ind = new IndicatorCache(data);
    const n = data.c.length;
    const cross = (op: CmpOp): Condition => ({ ind: 'MA_CROSS', fastType: 'EMA', fastPeriod: 10, slowType: 'EMA', slowPeriod: 28, op });
    const tested = strategy({
      long: enter(cross('cross_above')),
      short: enter(cross('cross_below')),
      stop: { kind: 'atr', period: 14, mult: 4 },
      target: { kind: 'atr', period: 14, mult: 8 },
      timeStop: 10,
    });
    const ws = new BacktestWorkspace(n);
    runStrategy(ind, tested, { ...SETTINGS }, ws);
    const goLong = new Uint8Array(n);
    const goShort = new Uint8Array(n);
    evaluateRules(tested.long!.entry, ind, goLong, new Uint8Array(n));
    evaluateRules(tested.short!.entry, ind, goShort, new Uint8Array(n));
    let reversals = 0;
    for (let k = 0; k < ws.tradeCount; k++) {
      const entry = ws.tradeEntryBar[k];
      const exit = ws.tradeExitBar[k];
      const dir = ws.tradeDir[k];
      // While a trade is open, an actionable opposite signal is never ignored: the trade ends on the next open.
      for (let p = entry; p < exit - 1; p++) {
        const opposite = dir === 1 ? goShort[p] === 1 && goLong[p] === 0 : goLong[p] === 1 && goShort[p] === 0;
        expect(opposite).toBe(false);
      }
      if (k + 1 < ws.tradeCount && ws.tradeEntryBar[k + 1] === exit && ws.tradeDir[k + 1] === -dir) reversals++;
    }
    expect(reversals).toBeGreaterThan(5);
  });

  it('does not re-enter the same trend leg after every stop: event triggers churn far less than states', () => {
    const data = dataset('SOL-USD', '1d', '5y');
    const ind = new IndicatorCache(data);
    const n = data.c.length;
    const make = (op: CmpOp): Strategy => strategy({ long: enter({ ind: 'PRICE_MA', maType: 'EMA', period: 56, op }), ...bracket(3, 5) });
    /** Trades that open on the very candle after the previous one closed: re-entries of the same leg. */
    const churn = (tested: Strategy): { trades: number; reentries: number } => {
      const ws = new BacktestWorkspace(n);
      runStrategy(ind, tested, SETTINGS, ws);
      let reentries = 0;
      for (let k = 1; k < ws.tradeCount; k++) if (ws.tradeEntryBar[k] - ws.tradeExitBar[k - 1] <= 1) reentries++;
      return { trades: ws.tradeCount, reentries };
    };
    const state = churn(make('gt'));
    const event = churn(make('cross_above'));
    expect(state.reentries / state.trades).toBeGreaterThan(0.4);
    expect(event.reentries / Math.max(1, event.trades)).toBeLessThan(0.15);
  });
});

describe('backtester', () => {
  it('has no look-ahead bias: future candles cannot change past equity', () => {
    const full = dataset('ETH-USD');
    const cut = 420;
    for (const tested of [TREND, DIP]) {
      const wsFull = new BacktestWorkspace(full.c.length);
      runStrategy(new IndicatorCache(full), tested, SETTINGS, wsFull);
      const part = truncate(full, cut);
      const wsCut = new BacktestWorkspace(cut);
      runStrategy(new IndicatorCache(part), tested, SETTINGS, wsCut);
      // The final candle of the truncated run differs only by the forced liquidation.
      for (let i = 0; i < cut - 1; i++) {
        expect(wsCut.equity[i]).toBeCloseTo(wsFull.equity[i], 6);
        expect(wsCut.equityLow[i]).toBeCloseTo(wsFull.equityLow[i], 6);
      }
      expect(wsFull.tradeCount).toBeGreaterThan(3);
    }
  });

  it('fills a close-of-bar signal at the NEXT bar open, with fee and slippage', () => {
    // Close crosses above SMA(5) on bar 5; the entry must happen at bar 6's open.
    const closes = [100, 100, 100, 100, 100, 110, 111, 112, 113, 114];
    const opens = [100, 100, 100, 100, 100, 100, 120, 111, 112, 113];
    const data = candles(
      opens,
      closes.map((c, i) => Math.max(c, opens[i]) + 1),
      closes.map((c, i) => Math.min(c, opens[i]) - 1),
      closes,
    );
    const n = closes.length;
    const tested = strategy({ long: enter({ ind: 'PRICE_MA', maType: 'SMA', period: 5, op: 'cross_above' }), ...bracket(15, 30) });
    const ws = new BacktestWorkspace(n);
    runStrategy(new IndicatorCache(data), tested, LONG_ONLY, ws);

    for (let i = 0; i <= 5; i++) expect(ws.equity[i]).toBe(10_000); // still flat on the signal candle
    expect(ws.tradeCount).toBe(1);
    expect(ws.tradeEntryBar[0]).toBe(6);

    const entry = 120 * 1.0005;
    const qty = 10_000 / (entry * 1.001);
    const afterFee = 10_000 - qty * entry * 0.001;
    expect(ws.equity[6]).toBeCloseTo(afterFee + qty * (111 - entry), 6);
    // Liquidated on the last close, paying slippage and the exit fee.
    const exitPx = 114 * (1 - 0.0005);
    expect(ws.equity[n - 1]).toBeCloseTo(afterFee + qty * (exitPx - entry) - qty * exitPx * 0.001, 6);
  });

  it('honours stop-loss and take-profit levels intrabar and counts ambiguous candles', () => {
    const n = 12;
    const flat = new Array<number>(n).fill(100);
    const tested = ALWAYS_LONG(bracket(5, 10));

    // Stop: bar 10 trades down to 90 → exit at 95 (−5%).
    const lows = [...flat];
    lows[10] = 90;
    const wsStop = new BacktestWorkspace(n);
    runStrategy(new IndicatorCache(candles(flat, flat, lows, flat)), tested, FREE, wsStop);
    expect(wsStop.tradeEntryBar[0]).toBe(10);
    expect(wsStop.tradePnl[0]).toBeCloseTo(-500, 6);
    expect(wsStop.tradeAmbiguous[0]).toBe(0);

    // Target: bar 10 trades up to 115 → exit at 110 (+10%).
    const highs = [...flat];
    highs[10] = 115;
    const wsTarget = new BacktestWorkspace(n);
    runStrategy(new IndicatorCache(candles(flat, highs, flat, flat)), tested, FREE, wsTarget);
    expect(wsTarget.tradePnl[0]).toBeCloseTo(1000, 6);

    // Both touched in the same candle → the stop is assumed to fill first, and the trade is flagged.
    const wsBoth = new BacktestWorkspace(n);
    runStrategy(new IndicatorCache(candles(flat, highs, lows, flat)), tested, FREE, wsBoth);
    expect(wsBoth.tradePnl[0]).toBeCloseTo(-500, 6);
    expect(wsBoth.tradeAmbiguous[0]).toBe(1);
    const m = segmentMetrics(wsBoth.equity, 0, n, 10_000, 365, wsBoth);
    expect(m.ambiguousTrades).toBe(1);
  });

  it('sizes by risk: 2% of starting capital at the stop, no compounding, never above 1× equity', () => {
    const n = 14;
    const flat = new Array<number>(n).fill(100);
    const lows = [...flat];
    lows[10] = 90; // stop of trade 1
    lows[11] = 90; // stop of trade 2 (re-entered on bar 11's open)
    const data = candles(flat, flat, lows, flat);
    const tested = ALWAYS_LONG(bracket(3, 30));
    const risk: BacktestSettings = { ...FREE, sizing: { mode: 'risk', riskPct: 2, compounding: false } };
    const ws = new BacktestWorkspace(n);
    runStrategy(new IndicatorCache(data), tested, risk, ws);

    // Stopped out twice in a row at a 3% stop while risking 2% → two −$200 trades.
    expect(ws.tradePnl[0]).toBeCloseTo(-200, 6);
    expect(ws.tradePnl[1]).toBeCloseTo(-200, 6); // still $200: risk is based on the starting capital
    const m = segmentMetrics(ws.equity, 0, n, 10_000, 365, ws);
    expect(m.maxDrawdown).toBeGreaterThanOrEqual(3.99);
    expect(m.maxConsecLosses).toBeGreaterThanOrEqual(2);

    // Compounding: the second loss is 2% of the reduced equity.
    runStrategy(new IndicatorCache(data), tested, { ...risk, sizing: { mode: 'risk', riskPct: 2, compounding: true } }, ws);
    expect(ws.tradePnl[1]).toBeCloseTo(-196, 6);

    // A 1% stop with 2% risk would need 2× leverage – exposure is capped at 1× equity instead.
    const tight = ALWAYS_LONG(bracket(1, 30));
    runStrategy(new IndicatorCache(data), tight, risk, ws);
    expect(ws.tradePnl[0]).toBeCloseTo(-100, 6);
  });

  it('measures drawdown from intrabar lows, not only from closes', () => {
    const n = 14;
    const flat = new Array<number>(n).fill(100);
    const lows = [...flat];
    lows[11] = 92; // dips 8% intrabar but closes unchanged and never reaches the 15% stop
    const ws = new BacktestWorkspace(n);
    runStrategy(new IndicatorCache(candles(flat, flat, lows, flat)), ALWAYS_LONG(bracket(15, 30)), FREE, ws);
    const m = segmentMetrics(ws.equity, 0, n, 10_000, 365, ws);
    expect(m.maxDrawdown).toBeCloseTo(8, 6);
    // The close-to-close curve alone would report no drawdown at all.
    expect(segmentMetrics(ws.equity, 0, n, 10_000, 365, ws, null).maxDrawdown).toBe(0);
  });

  it('does not count the profit of an open trade as a drawdown', () => {
    const n = 40;
    const closes = Array.from({ length: n }, (_, i) => (i < 11 ? 100 : 100 + (i - 10) * 5));
    const opens = closes.map((_, i) => (i > 0 ? closes[i - 1] : 100));
    const ws = new BacktestWorkspace(n);
    // Every candle opens at its low and closes at its high, so the account only ever grows.
    runStrategy(new IndicatorCache(candles(opens, closes, opens, closes)), strategy({ long: enter(ALWAYS) }), FREE, ws);
    const m = segmentMetrics(ws.equity, 0, n, 10_000, 365, ws);
    expect(m.roi).toBeGreaterThan(100);
    expect(m.maxDrawdown).toBeCloseTo(0, 9);
  });

  it('applies the time stop and the funding cost', () => {
    const n = 30;
    const flat = new Array<number>(n).fill(100);
    const data = candles(flat, flat, flat, flat);
    const ws = new BacktestWorkspace(n);
    runStrategy(new IndicatorCache(data), ALWAYS_LONG(bracket(15, 30), 5), FREE, ws);
    // Entry on bar 10, closed at the open of bar 15, no re-entry on that bar, next entry on bar 16.
    expect(ws.tradeEntryBar[0]).toBe(10);
    expect(ws.tradeExitBar[0]).toBe(15);
    expect(ws.inMarket[15]).toBe(0);
    expect(ws.tradeEntryBar[1]).toBe(16);

    // Funding: 0.1% of notional per bar held, for the 5 closes the trade is open.
    runStrategy(new IndicatorCache(data), ALWAYS_LONG(bracket(15, 30), 5), { ...FREE, fundingPctPerBar: 0.1 }, ws);
    expect(ws.tradePnl[0]).toBeCloseTo(-50, 6);
  });

  it('charges costs: higher fees can only lower the final equity', () => {
    const data = dataset();
    const ind = new IndicatorCache(data);
    const ws = new BacktestWorkspace(data.c.length);
    runStrategy(ind, TREND, { ...SETTINGS, feePct: 0, slippagePct: 0 }, ws);
    const free = ws.equity[data.c.length - 1];
    runStrategy(ind, TREND, SETTINGS, ws);
    expect(ws.equity[data.c.length - 1]).toBeLessThan(free);
  });

  it('evaluates signals only inside the simulated window and matches a plain "any block of all conditions"', () => {
    const data = dataset('ETH-USD', '1d', '5y');
    const n = data.c.length;
    const ind = new IndicatorCache(data);
    const rng = mulberry32(11);
    const out = new Uint8Array(n);
    const single = new Uint8Array(n);
    const random = (): Condition => {
      const kind = RULE_KINDS[Math.floor(rng() * RULE_KINDS.length)];
      return withOp(kind.create(), kind.ops[Math.floor(rng() * kind.ops.length)].value);
    };
    let fired = 0;
    for (let i = 0; i < 600; i++) {
      const rules = Array.from({ length: Math.floor(rng() * 4) }, () => Array.from({ length: Math.floor(rng() * 4) }, random));
      const limit = 1 + Math.floor(rng() * (n - 1));
      out.fill(7); // sentinel: nothing beyond `limit` may be written
      evaluateRules(rules, ind, out, new Uint8Array(n), limit);
      const expected = new Uint8Array(n);
      for (const block of rules) {
        if (block.length === 0) continue; // an empty block is never true
        const all = new Uint8Array(n).fill(1);
        for (const condition of block) {
          evaluateCondition(condition, ind, single);
          for (let k = 0; k < n; k++) all[k] &= single[k];
        }
        for (let k = 0; k < n; k++) expected[k] |= all[k];
      }
      expected.fill(7, limit);
      expect(Buffer.compare(out, expected), `rules ${i}, limit ${limit}`).toBe(0);
      if (expected.includes(1)) fired++;
    }
    expect(fired).toBeGreaterThan(200);
  });

  it('builds an exact Buy & Hold benchmark', () => {
    const data = dataset('SPY');
    const n = data.c.length;
    const equity = benchmarkEquity(data, SETTINGS);
    const units = 10_000 / (data.o[0] * 1.0005 * 1.001);
    expect(equity[n - 1]).toBeCloseTo(units * data.c[n - 1], 6);
    // A known curve: constant +1% per bar has zero variance → Sharpe 0, no drawdown, positive CAGR.
    const steady = Float64Array.from({ length: 100 }, (_, i) => 100 * 1.01 ** (i + 1));
    const s = segmentMetrics(steady, 0, 100, 100, 252, null, null);
    expect(s.maxDrawdown).toBe(0);
    expect(s.cagr).toBeGreaterThan(0);
    expect(s.roi).toBeCloseTo((1.01 ** 100 - 1) * 100, 6);
  });
});

/* -------------------------------------------------------------------------- */

describe('demo prices', () => {
  it('generates deterministic, self-consistent candles', () => {
    const a = generateSyntheticCandles('BTC-USD', '1d', '5y', NOW);
    const b = generateSyntheticCandles('BTC-USD', '1d', '5y', NOW);
    expect(a).toEqual(b);
    expect(a.t.length).toBeGreaterThan(1800);
    for (let i = 0; i < a.t.length; i++) {
      expect(a.l[i]).toBeGreaterThan(0);
      expect(a.h[i]).toBeGreaterThanOrEqual(Math.max(a.o[i], a.c[i]));
      expect(a.l[i]).toBeLessThanOrEqual(Math.min(a.o[i], a.c[i]));
      expect(a.v[i]).toBeGreaterThan(0);
      if (i > 0) expect(a.t[i]).toBeGreaterThan(a.t[i - 1]);
    }
    expect(a.c[a.c.length - 1]).toBeCloseTo(96_000, -2);
  });

  it('uses a weekday session calendar for stocks and 24/7 for crypto', () => {
    const spy = generateSyntheticCandles('SPY', '1h', '1y', NOW);
    for (const t of spy.t) {
      const d = new Date(t);
      expect([1, 2, 3, 4, 5]).toContain(d.getUTCDay());
      expect(d.getUTCHours()).toBeGreaterThanOrEqual(13);
      expect(d.getUTCHours()).toBeLessThanOrEqual(19);
    }
    const btc = generateSyntheticCandles('BTC-USD', '1h', '1y', NOW);
    expect(btc.t.length).toBeGreaterThan(8700);
    expect(generateSyntheticCandles('SPY', '1d', '1y', NOW).t.length).toBeGreaterThan(250);
  });

  it('generates 15m and 30m candles: 24/7 for crypto, the US session over the 60-day Yahoo window for stocks', () => {
    const btc = generateSyntheticCandles('BTC-USD', '15m', '1y', NOW);
    expect(btc.t.length).toBeGreaterThan(35_000);
    expect(btc.t[1] - btc.t[0]).toBe(15 * 60_000);

    for (const [interval, perDay] of [['15m', 26], ['30m', 13]] as const) {
      const spy = generateSyntheticCandles('SPY', interval, '1y', NOW);
      const days = new Set<number>();
      for (const t of spy.t) {
        const d = new Date(t);
        expect([1, 2, 3, 4, 5]).toContain(d.getUTCDay());
        const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
        expect(minute).toBeGreaterThanOrEqual(13 * 60 + 30);
        expect(minute).toBeLessThan(20 * 60);
        days.add(Math.floor(t / 86_400_000));
      }
      expect(spy.t.length).toBe(days.size * perDay);
      expect(NOW - spy.t[0]).toBeLessThanOrEqual(60 * 86_400_000);
      expect(days.size).toBeGreaterThan(35);
      for (let i = 0; i < spy.t.length; i++) expect(spy.h[i]).toBeGreaterThanOrEqual(Math.max(spy.o[i], spy.c[i]));
    }
  });
});

/* -------------------------------------------------------------------------- */

describe('execution costs', () => {
  /** Shorts every bar, so funding / borrow can be checked on shorts alone. */
  const ALWAYS_SHORT = (timeStop: number): Strategy => strategy({ short: enter(ALWAYS), ...bracket(15, 30), timeStop });

  it('scales slippage with the ATR of the last closed candle, never below the fixed floor', () => {
    // 40 calm candles with a ±2 range, a breakout close on bar 30 and the entry at bar 31's open.
    const n = 40;
    const closes = Array.from({ length: n }, (_, i) => (i < 30 ? 100 : 110 + i - 30));
    const opens = closes.map((_, i) => (i === 31 ? 111 : i > 0 ? closes[i - 1] : 100));
    const data = candles(
      opens,
      closes.map((c, i) => Math.max(c, opens[i]) + 2),
      closes.map((c, i) => Math.min(c, opens[i]) - 2),
      closes,
    );
    const tested = strategy({ long: enter({ ind: 'PRICE_MA', maType: 'SMA', period: 5, op: 'cross_above' }), ...bracket(15, 30) });
    const ind = new IndicatorCache(data);
    const atrPct = ind.atrPercent(14);
    const k = 0.5;
    const ws = new BacktestWorkspace(n);
    runStrategy(ind, tested, { ...FREE, slippagePct: 0.05, slippageAtrMult: k }, ws);
    expect(ws.tradeEntryBar[0]).toBe(31);
    // Full sizing and no fee: equity on the entry bar = capital × close / entry price.
    const entryPx = (10_000 * closes[31]) / ws.equity[31];
    const expectedSlip = Math.max(0.0005, (k * atrPct[30]) / 100);
    expect(expectedSlip).toBeGreaterThan(0.0005); // the volatility term is the binding one here
    expect(entryPx).toBeCloseTo(opens[31] * (1 + expectedSlip), 6);

    // A tiny multiple falls back to the fixed floor; k = 0 is exactly the old fixed-slippage model.
    runStrategy(ind, tested, { ...FREE, slippagePct: 0.05, slippageAtrMult: 1e-6 }, ws);
    expect((10_000 * closes[31]) / ws.equity[31]).toBeCloseTo(opens[31] * 1.0005, 6);
    const real = dataset('ETH-USD');
    const a = new BacktestWorkspace(real.c.length);
    const b = new BacktestWorkspace(real.c.length);
    runStrategy(new IndicatorCache(real), TREND, SETTINGS, a);
    runStrategy(new IndicatorCache(real), TREND, { ...SETTINGS, slippageAtrMult: 0 }, b);
    expect(Array.from(b.equity)).toEqual(Array.from(a.equity));
    // More volatility-scaled slippage can only cost money.
    runStrategy(new IndicatorCache(real), TREND, { ...SETTINGS, slippageAtrMult: 0.05 }, b);
    expect(b.equity[real.c.length - 1]).toBeLessThan(a.equity[real.c.length - 1]);
  });

  it('charges the short borrow fee on shorts only', () => {
    const n = 30;
    const flat = new Array<number>(n).fill(100);
    const data = candles(flat, flat, flat, flat);
    const ws = new BacktestWorkspace(n);
    const shortSettings: BacktestSettings = { ...FREE, borrowPctPerBar: 0.1 };
    runStrategy(new IndicatorCache(data), ALWAYS_SHORT(5), shortSettings, ws);
    expect(ws.tradeDir[0]).toBe(-1);
    // 0.1% of notional for each of the 5 closes the short is open.
    expect(ws.tradePnl[0]).toBeCloseTo(-50, 6);
    runStrategy(new IndicatorCache(data), ALWAYS_LONG(bracket(15, 30), 5), { ...FREE, borrowPctPerBar: 0.1 }, ws);
    expect(ws.tradeDir[0]).toBe(1);
    expect(ws.tradePnl[0]).toBeCloseTo(0, 9);
  });
});


