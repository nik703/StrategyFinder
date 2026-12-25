/** Several markets on one shared account, checked against the single-market engine and by hand. */

import { describe, expect, it } from 'vitest';
import type { AccountAsset, AccountOptions, AccountRun } from '../src/engine/account';
import { barRange, runAccount } from '../src/engine/account';
import { BacktestWorkspace, EXIT_REASON, runStrategy } from '../src/engine/backtester';
import { IndicatorCache } from '../src/engine/indicators';
import { runPortfolio } from '../src/engine/portfolio';
import type { Strategy } from '../src/types/strategy';
import type { BacktestSettings, Condition, OHLCV, SizingSetting } from '../src/types/trading';

const DAY = 86_400_000;
const START = Date.UTC(2024, 0, 1); // a Monday
const CAPITAL = 10_000;

const FULL: SizingSetting = { mode: 'full', riskPct: 2, compounding: true };
const COMPOUND: SizingSetting = { mode: 'risk', riskPct: 2, compounding: true };
const FIXED: SizingSetting = { mode: 'risk', riskPct: 2, compounding: false };

const settings = (over: Partial<BacktestSettings> = {}): BacktestSettings => ({
  initialCapital: CAPITAL,
  feePct: 0.1,
  slippagePct: 0.05,
  slippageAtrMult: 0.05,
  sizing: FULL,
  fundingPctPerBar: 0.01,
  borrowPctPerBar: 0.02,
  ...over,
});
const FREE = settings({ feePct: 0, slippagePct: 0, slippageAtrMult: 0, fundingPctPerBar: 0, borrowPctPerBar: 0 });

function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** A seeded random walk with gaps between candles; `trades(day)` false = the market is shut. */
function walk(seed: number, bars: number, { from = START, step = DAY, trades = (_t: number): boolean => true } = {}): OHLCV {
  const next = random(seed);
  const rows: number[][] = [];
  let price = 100;
  for (let t = from; rows.length < bars; t += step) {
    if (!trades(t)) continue;
    const o = price * (1 + (next() - 0.5) * (next() < 0.1 ? 0.12 : 0.01));
    const c = o * (1 + (next() - 0.497) * 0.05);
    rows.push([t, o, Math.max(o, c) * (1 + next() * 0.015), Math.min(o, c) * (1 - next() * 0.015), c, 1000]);
    price = c;
  }
  const col = (k: number): Float64Array => Float64Array.from(rows, (row) => row[k]);
  return { t: col(0), o: col(1), h: col(2), l: col(3), c: col(4), v: col(5) };
}

/** Hand-written candles `[open, high, low, close]`. */
function candles(rows: [number, number, number, number][], times = rows.map((_, i) => START + i * DAY)): OHLCV {
  const col = (k: number): Float64Array => Float64Array.from(rows, (row) => row[k]);
  return { t: Float64Array.from(times), o: col(0), h: col(1), l: col(2), c: col(3), v: new Float64Array(rows.length).fill(1) };
}

const asset = (data: OHLCV, s: BacktestSettings = FREE, symbol = 'X'): AccountAsset => ({ symbol, ind: new IndicatorCache(data), settings: s });
const options = (maxPositions: number, over: Partial<AccountOptions> = {}): AccountOptions => ({ start: 0, end: Infinity, maxPositions, ...over });

const priceMa = (op: 'gt' | 'lt' | 'cross_above' | 'cross_below', period: number): Condition => ({ ind: 'PRICE_MA', maType: 'SMA', period, op });
const base: Strategy = {
  long: { entry: [[priceMa('cross_above', 10)]], exit: [[priceMa('cross_below', 10)]] },
  short: null,
  stop: { kind: 'percent', pct: 4 },
  target: { kind: 'percent', pct: 8 },
  trailing: null,
  breakevenR: null,
  timeStop: null,
};
const short = { entry: [[priceMa('cross_below', 10)]], exit: [[priceMa('gt', 20)]] };

const STRATEGIES: Record<string, Strategy> = {
  'long only': base,
  'short only': { ...base, long: null, short },
  'long and short, always reversing': { ...base, long: { entry: [[priceMa('gt', 10)]], exit: [] }, short: { entry: [[priceMa('lt', 10)]], exit: [] } },
  'conflicting signals': { ...base, long: { entry: [[priceMa('gt', 10)]], exit: [[priceMa('lt', 5)]] }, short: { entry: [[priceMa('lt', 20)]], exit: [[priceMa('gt', 5)]] } },
  'ATR stop and target': { ...base, stop: { kind: 'atr', period: 14, mult: 1 }, target: { kind: 'atr', period: 10, mult: 1.5 } },
  trailing: { ...base, short, trailing: { period: 14, mult: 2 }, target: null },
  'trailing without a stop': { ...base, short, stop: null, target: null, trailing: { period: 14, mult: 1.5 } },
  breakeven: { ...base, short, breakevenR: 0.5, target: { kind: 'percent', pct: 15 } },
  'no stop': { ...base, short, stop: null },
  'time stop': { ...base, long: { entry: [[priceMa('gt', 10)]], exit: [] }, short: { entry: [[priceMa('cross_below', 5)]], exit: [] }, stop: null, target: null, timeStop: 4 },
};

const close = (actual: number, expected: number): void => {
  if (Math.abs(actual - expected) > 1e-9 * Math.max(1, Math.abs(expected))) expect(actual).toBe(expected);
};

/** The invariants of every run whose positions are all closed at the end. */
function check(run: AccountRun, assets: AccountAsset[], maxPositions: number): void {
  const pnl = run.trades.reduce((sum, trade) => sum + trade.pnl, 0);
  expect(CAPITAL + pnl).toBeCloseTo(run.equity[run.equity.length - 1], 6);
  const at = (a: number, bar: number): number => assets[a].ind.data.t[bar];
  let last = 0;
  for (const trade of run.trades) {
    const exit = at(trade.asset, trade.exitBar);
    expect(exit).toBeGreaterThanOrEqual(last);
    last = exit;
    // Positions held overnight together with this one, at its entry.
    const entry = at(trade.asset, trade.entryBar);
    const held = run.trades.filter((other) => other !== trade && at(other.asset, other.entryBar) < entry && at(other.asset, other.exitBar) > entry);
    expect(held.length + 1).toBeLessThanOrEqual(maxPositions);
    expect(trade.exposure).toBeLessThanOrEqual(1 / maxPositions + 1e-12);
  }
  for (let i = 0; i < run.time.length; i++) {
    if (i > 0) expect(run.time[i]).toBeGreaterThan(run.time[i - 1]);
    expect(run.equityLow[i]).toBeLessThanOrEqual(run.equity[i]);
  }
}

describe('one market gives the results of the single-market engine', () => {
  const reasons = new Set<number>();

  function compare(data: OHLCV, strategy: Strategy, s: BacktestSettings, range: Partial<AccountOptions> = {}): void {
    const opts = options(1, { levels: true, ...range });
    const only = asset(data, s);
    const run = runPortfolio([only], strategy, opts);
    const [from, to] = barRange(data.t, opts.start, opts.end);
    const ws = new BacktestWorkspace(to);
    runStrategy(only.ind, strategy, s, ws, to, from);
    const single = runAccount([only], strategy, opts);

    expect(run.trades.length).toBe(ws.tradeCount);
    run.trades.forEach((trade, k) => {
      const want = single.trades[k];
      reasons.add(trade.reason);
      for (const key of ['asset', 'dir', 'entryBar', 'exitBar', 'reason', 'ambiguous'] as const) expect(trade[key]).toBe(want[key]);
      for (const key of ['entryPrice', 'exitPrice', 'pnl', 'accountBefore', 'exposure', 'mae'] as const) close(trade[key], want[key]);
      for (const key of ['stop', 'target'] as const) {
        expect(trade[key] === null).toBe(want[key] === null);
        close(trade[key] ?? 0, want[key] ?? 0);
      }
    });
    expect(run.time).toEqual(single.time);
    expect(run.inMarket).toEqual(single.inMarket);
    for (let i = 0; i < run.time.length; i++) {
      close(run.equity[i], single.equity[i]);
      // `simulate` also counts the value from before the entry on every later candle of a trade, which
      // puts the low of a winning trade too low. That is the one difference allowed here.
      const low = single.equityLow[i];
      if (Math.abs(run.equityLow[i] - low) > 1e-6) {
        const held = single.trades.find((trade) => trade.entryBar < from + i && trade.exitBar >= from + i);
        expect(low).toBeLessThan(run.equityLow[i]);
        expect(low).toBeCloseTo(held?.accountBefore ?? NaN, 6);
      }
    }
    for (const key of ['stop', 'target'] as const) {
      const got = run.levels?.[0][key] ?? new Float64Array();
      const want = single.levels?.[0][key] ?? new Float64Array();
      expect(got.length).toBe(want.length);
      for (let i = 0; i < want.length; i++) {
        expect(Number.isNaN(got[i])).toBe(Number.isNaN(want[i]));
        if (!Number.isNaN(want[i])) close(got[i], want[i]);
      }
    }
  }

  for (const [name, strategy] of Object.entries(STRATEGIES)) {
    it(name, () => {
      for (const sizing of [FULL, COMPOUND, FIXED]) {
        for (const seed of [1, 2, 3]) {
          const data = walk(seed, 600);
          compare(data, strategy, settings({ sizing }));
          compare(data, strategy, settings({ sizing, slippageAtrMult: 0 }), { start: data.t[137], end: data.t[411] });
        }
      }
    });
  }

  it('covers every ordinary exit', () => {
    const { stop, target, signal, reversal, time, end } = EXIT_REASON;
    for (const reason of [stop, target, signal, reversal, time, end]) expect(reasons).toContain(reason);
  });

  it('a wiped-out account stops trading', () => {
    const rows = Array.from({ length: 40 }, (_, i): [number, number, number, number] => {
      const p = i < 12 ? 100 : i < 20 ? 90 : i % 2 ? 300 : 280;
      return [p, p + 1, p - 1, p];
    });
    const strategy: Strategy = { ...base, long: null, short: { entry: [[priceMa('lt', 5)]], exit: [] }, stop: null, target: null };
    compare(candles(rows), strategy, settings());
    expect(reasons).toContain(EXIT_REASON.wipedOut);
  });
});

/** The close crosses above its 2-candle average: any rise after a flat or falling candle. */
const up: Condition = { ind: 'PRICE_MA', maType: 'SMA', period: 2, op: 'cross_above' };
/** Flat at 100 except where `at` says otherwise; a close of 101 signals an entry for the next open. */
const flat = (length: number, at: Record<number, [number, number, number, number]>): OHLCV =>
  candles(Array.from({ length }, (_, i) => at[i] ?? [100, 100, 100, 100]));
const SIGNAL: [number, number, number, number] = [100, 101, 100, 101];
const simple: Strategy = { long: { entry: [[up]], exit: [] }, short: null, stop: { kind: 'percent', pct: 10 }, target: { kind: 'percent', pct: 20 }, trailing: null, breakevenR: null, timeStop: null };

describe('sharing one account', () => {
  it('keeps the invariants for many markets, strategies and sizings', () => {
    for (const strategy of Object.values(STRATEGIES)) {
      for (const sizing of [FULL, COMPOUND, FIXED]) {
        const assets = [1, 2, 3, 4, 5].map((seed) => asset(walk(seed, 250), settings({ sizing })));
        for (const slots of [1, 2, 5]) {
          const run = runPortfolio(assets, strategy, options(slots));
          expect(run.trades.length).toBeGreaterThan(5);
          check(run, assets, slots);
        }
      }
    }
  });

  it('fills free slots in the order of the asset list and splits the account over the slots', () => {
    const data = flat(8, { 3: SIGNAL });
    const run = runPortfolio([asset(data), asset(data), asset(data)], simple, options(2));
    expect(run.trades.map((trade) => trade.asset)).toEqual([0, 1]);
    for (const trade of run.trades) {
      expect(trade.entryBar).toBe(4);
      expect(trade.exposure).toBeCloseTo(0.5, 12);
    }
  });

  it('does not reuse a slot or cash freed inside the same candle, but does after a gap at the open', () => {
    const second = asset(flat(9, { 5: SIGNAL }));
    // The first market is stopped on candle 6, where the second one wants to enter.
    const intrabar = runPortfolio([asset(flat(9, { 2: SIGNAL, 6: [100, 100, 85, 100] })), second], simple, options(1));
    expect(intrabar.trades.map((trade) => [trade.asset, trade.exitBar])).toEqual([[0, 6]]);
    const gap = runPortfolio([asset(flat(9, { 2: SIGNAL, 6: [85, 100, 85, 100] })), second], simple, options(1));
    expect(gap.trades.map((trade) => [trade.asset, trade.entryBar, trade.exitBar])).toEqual([[0, 3, 6], [1, 6, 8]]);
    expect(gap.trades[1].accountBefore).toBeCloseTo(8_500, 6);
    // A gap through the target is only settled after the entries.
    const target = runPortfolio([asset(flat(9, { 2: SIGNAL, 6: [125, 126, 100, 100] })), second], simple, options(1));
    expect(target.trades.map((trade) => [trade.asset, trade.exitPrice])).toEqual([[0, 125]]);
  });

  it('sizes an entry without looking at the rest of its candle', () => {
    const second = asset(flat(9, { 5: SIGNAL }));
    const entry = (candle: [number, number, number, number]): number =>
      runPortfolio([asset(flat(9, { 2: SIGNAL, 6: candle })), second], simple, options(2)).trades.find((trade) => trade.asset === 1)?.accountBefore ?? NaN;
    expect(entry([104, 104, 85, 90])).toBeCloseTo(CAPITAL + 200, 6); // half the account, marked at the open
    expect(entry([104, 140, 104, 130])).toBeCloseTo(CAPITAL + 200, 6);
  });

  it('a loss in one market makes the next trade in another smaller', () => {
    const second = asset(flat(12, { 7: SIGNAL }), { ...FREE, sizing: COMPOUND });
    const run = (first: OHLCV, sizing: SizingSetting): number => {
      const { trades } = runPortfolio([asset(first, { ...FREE, sizing }), second], simple, options(2));
      const trade = trades.find((t) => t.asset === 1);
      return trade ? trade.accountBefore * trade.exposure : NaN;
    };
    const losing = flat(12, { 2: SIGNAL, 5: [100, 100, 85, 100] });
    // 2% of the account at a 10% stop = 20% of it, below the 50% share; the first trade lost 2% of 10,000.
    expect(run(flat(12, {}), COMPOUND)).toBeCloseTo(2_000, 6);
    expect(run(losing, COMPOUND)).toBeCloseTo(9_800 * 0.2, 6);
    expect(run(losing, FIXED)).toBeCloseTo(2_000, 6);
    expect(run(losing, FULL)).toBeCloseTo(9_500 / 2, 6);
  });

  it('caps total exposure at the account value', () => {
    // The first position has grown to more than half of the account when the second one opens.
    const first = asset(flat(9, { 2: SIGNAL, 5: [118, 118, 118, 118], 6: [118, 118, 118, 118], 7: [118, 118, 118, 118], 8: [118, 118, 118, 118] }));
    const run = runPortfolio([first, asset(flat(9, { 5: SIGNAL }))], simple, options(2));
    const trade = run.trades.find((t) => t.asset === 1);
    expect(trade?.accountBefore).toBeCloseTo(10_900, 6);
    expect((trade?.accountBefore ?? 0) * (trade?.exposure ?? 0)).toBeCloseTo(5_000, 6);
  });

  it('adds up the worst marks of all positions', () => {
    const data = flat(8, { 3: SIGNAL, 5: [100, 104, 95, 103] });
    const run = runPortfolio([asset(data), asset(data)], simple, options(2));
    expect(run.equityLow[5]).toBeCloseTo(9_500, 6);
    expect(run.equity[5]).toBeCloseTo(10_300, 6);
    expect(run.trades[0].mae).toBeCloseTo(-0.025, 12);
  });

  it('ends at zero when the account is wiped out with several positions open', () => {
    const strategy: Strategy = { ...simple, long: null, short: simple.long, stop: null, target: null };
    const jump: [number, number, number, number] = [350, 350, 350, 350];
    const assets = [asset(flat(12, { 2: SIGNAL, 6: jump, 7: jump }), settings()), asset(flat(12, { 2: SIGNAL, 6: [90, 90, 90, 90], 9: SIGNAL }), settings())];
    const run = runPortfolio(assets, strategy, options(2));
    expect(run.trades.map((trade) => trade.reason)).toEqual([EXIT_REASON.wipedOut, EXIT_REASON.wipedOut]);
    expect(Array.from(run.equity.slice(6))).toEqual([0, 0, 0, 0, 0, 0]);
    check(run, assets, 2);
  });
});

describe('different calendars', () => {
  const weekday = (t: number): boolean => ![0, 6].includes(new Date(t).getUTCDay());

  it('walks the union of the timestamps and fills at the next open of the same market', () => {
    const assets = [asset(walk(7, 200, { trades: weekday }), settings()), asset(walk(8, 260, { from: START + 30 * DAY }), settings())];
    const run = runPortfolio(assets, STRATEGIES['long and short, always reversing'], options(2));
    const union = [...new Set(assets.flatMap(({ ind }) => Array.from(ind.data.t)))].sort((a, b) => a - b);
    expect(Array.from(run.time)).toEqual(union);
    expect(new Set(run.trades.map((trade) => trade.asset)).size).toBe(2);
    check(run, assets, 2);
  });

  it('marks a closed market at its last close and enters after the weekend', () => {
    const stockTimes = [0, 1, 2, 3, 4, 7, 8, 9].map((d) => START + d * DAY);
    const row = (p: number): [number, number, number, number] => [p, p, p, p];
    // Signal on Friday's close: filled at Monday's open.
    const stock = asset(candles([row(100), row(100), row(100), row(100), SIGNAL, row(100), row(106), row(107)], stockTimes));
    const crypto = asset(flat(10, {}));
    const run = runPortfolio([stock, crypto], simple, options(2));
    expect(run.time.length).toBe(10);
    expect(run.trades.map((trade) => [trade.entryBar, trade.exitBar])).toEqual([[5, 7]]);
    expect(Array.from(run.inMarket)).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 1, 1]);

    // Bought on Thursday, held over the weekend at Friday's close.
    const held = asset(candles([row(100), row(100), SIGNAL, row(100), row(106), row(110), row(110), row(110)], stockTimes));
    const over = runPortfolio([held, crypto], simple, options(2));
    for (const day of [4, 5, 6]) {
      expect(over.equity[day]).toBeCloseTo(CAPITAL + 300, 6);
      expect(over.inMarket[day]).toBe(1);
    }
    expect(over.equityLow[6]).toBeCloseTo(CAPITAL + 300, 6);
    expect(over.equity[7]).toBeCloseTo(CAPITAL + 500, 6);
  });

  it('only trades inside the period and never reads past its end', () => {
    const cut = 200;
    const whole = [11, 12, 13].map((seed) => walk(seed, 300));
    const end = whole[0].t[cut];
    const start = whole[0].t[50];
    const changed = whole.map((data) => ({ ...data, o: data.o.slice(), h: data.h.slice(), l: data.l.slice(), c: data.c.slice() }));
    for (const data of changed) for (const series of [data.o, data.h, data.l, data.c]) series.fill(1, cut);
    const run = (set: OHLCV[]): AccountRun => runPortfolio(set.map((data) => asset(data, settings())), STRATEGIES.trailing, options(2, { start, end }));
    const result = run(whole);
    expect(result).toEqual(run(changed));
    expect(result.time.length).toBe(150);
    expect(Math.min(...result.trades.map((trade) => trade.entryBar))).toBeGreaterThanOrEqual(50);
    expect(result.levels).toBeNull();
  });
});

it('trades 10 markets of 45,000 candles quickly', () => {
  const assets = Array.from({ length: 10 }, (_, k) => asset(walk(k + 20, 45_000, { step: 3_600_000 }), settings({ sizing: COMPOUND })));
  const opts = options(5);
  runPortfolio(assets, STRATEGIES.trailing, opts); // fills the indicator caches
  const started = performance.now();
  const run = runPortfolio(assets, STRATEGIES.trailing, opts);
  const elapsed = performance.now() - started;
  expect(run.time.length).toBe(45_000);
  expect(elapsed).toBeLessThan(2_000); // about 0.1 s on a developer machine
});
