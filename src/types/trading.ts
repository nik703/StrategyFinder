/**
 * Shared type contracts for StrategyFinder.
 *
 * These types are imported by the React UI, the optimisation Web Worker, the
 * pure TypeScript backtesting engine and (type-only) by the market-data function,
 * so the wire formats on both sides of every boundary stay in sync.
 */

/* -------------------------------------------------------------------------- */
/*  Market data                                                               */
/* -------------------------------------------------------------------------- */

export type Interval = '15m' | '30m' | '1h' | '4h' | '1d';
export type HistoryRange = '1y' | '2y' | '5y';
export type DataSource = 'binance' | 'yahoo' | 'synthetic';

export const INTERVALS: readonly Interval[] = ['15m', '30m', '1h', '4h', '1d'];

export const INTERVAL_MS: Record<Interval, number> = {
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};

export const RANGE_DAYS: Record<HistoryRange, number> = {
  '1y': 365,
  '2y': 730,
  '5y': 1826,
};

/**
 * Longest history each timeframe may load. Short timeframes are capped at roughly
 * 35,000 crypto candles: beyond that the download outgrows a serverless response
 * and every backtest gets proportionally slower.
 */
export const MAX_RANGE: Record<Interval, HistoryRange> = {
  '15m': '1y',
  '30m': '2y',
  '1h': '5y',
  '4h': '5y',
  '1d': '5y',
};

/** True when `range` is allowed for `interval`. */
export function rangeAllowed(interval: Interval, range: HistoryRange): boolean {
  return RANGE_DAYS[range] <= RANGE_DAYS[MAX_RANGE[interval]];
}

/**
 * How far back Yahoo Finance serves each timeframe (stocks, ETFs and the crypto fallback).
 * Sub-hour data only covers the last 60 days; hourly data about two years.
 */
export const YAHOO_MAX_DAYS: Record<Interval, number> = {
  '15m': 59,
  '30m': 59,
  '1h': 729,
  '4h': 729,
  '1d': 100_000,
};

/**
 * Columnar OHLCV candles for one symbol. Columnar JSON is ~35% smaller than an
 * array of candle objects and maps 1:1 onto the typed arrays used by the engine.
 * `t` is the bar OPEN time in milliseconds since the Unix epoch (UTC).
 */
export interface CandleSeries {
  symbol: string;
  source: DataSource;
  t: number[];
  o: number[];
  h: number[];
  l: number[];
  c: number[];
  v: number[];
  /** Optional human-readable note, e.g. when the upstream API truncated the range. */
  note?: string;
  /** Instrument actually quoted by the venue, e.g. "XRPUSDT" when XRP-USD is routed to Binance. */
  venueSymbol?: string;
}

/** JSON body returned by `/api/market-data`. */
export interface MarketDataResponse {
  interval: Interval;
  range: HistoryRange;
  generatedAt: number;
  series: Record<string, CandleSeries>;
  errors: Record<string, string>;
}

/** Typed-array OHLCV used inside the engine and transferred to the worker. */
export interface OHLCV {
  t: Float64Array;
  o: Float64Array;
  h: Float64Array;
  l: Float64Array;
  c: Float64Array;
  v: Float64Array;
}
/* -------------------------------------------------------------------------- */
/*  Conditions                                                                */
/* -------------------------------------------------------------------------- */

/** Comparison operator applied as `left <op> right` on closed candles. */
export type CmpOp = 'gt' | 'lt' | 'cross_above' | 'cross_below';
export type MaType = 'EMA' | 'SMA';

/**
 * A single indicator condition. Every variant resolves to `left <op> right`
 * where `right` is either another series or a constant level.
 */
export type Condition =
  /** RSI(period) <op> level */
  | { ind: 'RSI'; period: number; op: CmpOp; level: number }
  /**
   * signal: MACD line <op> signal line
   * zero:   MACD line <op> 0
   * hist:   histogram <op> previous-bar histogram (momentum rising / falling)
   */
  | { ind: 'MACD'; fast: number; slow: number; signal: number; variant: 'signal' | 'zero' | 'hist'; op: CmpOp }
  /** Close <op> MA(period) */
  | { ind: 'PRICE_MA'; maType: MaType; period: number; op: CmpOp }
  /** fastMA <op> slowMA */
  | { ind: 'MA_CROSS'; fastType: MaType; fastPeriod: number; slowType: MaType; slowPeriod: number; op: CmpOp }
  /**
   * pctb:      %B <op> level
   * bandwidth: Bandwidth% <op> level
   * upper:     Close <op> upper band
   * lower:     Close <op> lower band
   */
  | { ind: 'BB'; period: number; mult: number; variant: 'pctb' | 'bandwidth' | 'upper' | 'lower'; op: CmpOp; level: number }
  /** ATR(period) as a % of Close <op> level (volatility filter) */
  | { ind: 'ATR'; period: number; op: CmpOp; level: number }
  /**
   * level: %K <op> level
   * kd:    %K <op> %D
   */
  | { ind: 'STOCH'; kPeriod: number; smooth: number; dPeriod: number; variant: 'level' | 'kd'; op: CmpOp; level: number }
  /**
   * strength: ADX <op> level (trend-strength filter)
   * di:       +DI <op> -DI
   */
  | { ind: 'ADX'; period: number; variant: 'strength' | 'di'; op: CmpOp; level: number }
  /** Volume / SMA(Volume, period) <op> level */
  | { ind: 'VOLUME'; period: number; op: CmpOp; level: number }
  /** Close <op> Supertrend(period, mult) */
  | { ind: 'SUPERTREND'; period: number; mult: number; op: CmpOp }
  /** CCI(period) <op> level */
  | { ind: 'CCI'; period: number; op: CmpOp; level: number }
  /**
   * upper: Close <op> highest high of the previous `period` candles (a range breakout)
   * lower: Close <op> lowest low of the previous `period` candles
   */
  | { ind: 'DONCHIAN'; period: number; variant: 'upper' | 'lower'; op: CmpOp }
  /** MA(period) <op> the same MA `SLOPE_LAG` candles earlier – the sign of the trend's slope */
  | { ind: 'MA_SLOPE'; maType: MaType; period: number; op: CmpOp }
  /**
   * Keltner channel EMA(period) ± mult × ATR(period).
   * upper: Close <op> upper channel (a volatility breakout)
   * lower: Close <op> lower channel (a pullback / rejection at the lower channel)
   */
  | { ind: 'KELTNER'; period: number; mult: number; variant: 'upper' | 'lower'; op: CmpOp }
  /**
   * Volatility-squeeze release: Bollinger(period, 2σ) was inside Keltner(period, mult × ATR) on the
   * previous candle and is not on this one. The series is +1 when the release closes above the
   * Bollinger basis, −1 when it closes below, 0 otherwise; `level` is +0.5 (long) or −0.5 (short).
   */
  | { ind: 'SQUEEZE'; period: number; mult: number; op: CmpOp; level: number }
  /**
   * ATR range expansion: this candle's true range exceeds `mult` × ATR(period) of the previous
   * candle. +1 when it closed up, −1 when it closed down, 0 otherwise; `level` is ±0.5.
   */
  | { ind: 'RANGE_EXP'; period: number; mult: number; op: CmpOp; level: number }
  /**
   * Pullback to dynamic support: the candle touched MA(period) and closed back on the trend side –
   * +1 when Low ≤ MA < Close (support held), −1 when High ≥ MA > Close (resistance held), else 0;
   * `level` is ±0.5.
   */
  | { ind: 'PULLBACK'; maType: MaType; period: number; op: CmpOp; level: number };

/** Candles over which an MA_SLOPE condition measures the slope. */
export const SLOPE_LAG = 10;

/* -------------------------------------------------------------------------- */
/*  Backtest configuration and results                                        */
/* -------------------------------------------------------------------------- */

/**
 * Position sizing.
 *   risk: being stopped out costs `riskPct` % of capital. Without compounding the risk is
 *         based on the starting capital; with compounding on current equity.
 *   full: every trade deploys 100% of current equity.
 * Exposure never exceeds 1× equity.
 */
export interface SizingSetting {
  mode: 'risk' | 'full';
  riskPct: number;
  compounding: boolean;
}

/**
 * Lowest costs a backtest may assume; no setting can switch them off (see `settingsFor`).
 *
 *   MIN_SLIPPAGE_ATR_MULT  every fill slips at least this multiple of ATR(14) as a % of price;
 *   MIN_FUNDING_PCT_8H     crypto strategies that also short pay at least this funding (% per 8 h);
 *   MIN_BORROW_PCT_YEAR    short stock positions pay at least this borrow fee (% a year).
 */
export const MIN_SLIPPAGE_ATR_MULT = 0.02;
export const MIN_FUNDING_PCT_8H = 0.005;
export const MIN_BORROW_PCT_YEAR = 0.5;

export interface BacktestSettings {
  initialCapital: number;
  /** Trading fee charged on every fill, in percent (0.1 = 0.1% per side). */
  feePct: number;
  /** Adverse slippage applied to every fill, in percent (0.05 = 0.05%). */
  slippagePct: number;
  sizing: SizingSetting;
  /** Perpetual-funding cost charged on the notional of every open position per bar, in percent (0 = off). */
  fundingPctPerBar: number;
  /**
   * Volatility-scaled slippage. Every fill slips by the larger of `slippagePct` and this multiple of
   * ATR(14) as a percentage of price, read on the last CLOSED candle so it is known before the fill.
   * Absent or 0 = fixed slippage only.
   */
  slippageAtrMult?: number;
  /** Borrow / financing cost charged on the notional of SHORT positions only, in percent per bar. Absent = 0. */
  borrowPctPerBar?: number;
}

export interface PerformanceMetrics {
  /** Net profit in account currency after fees and slippage. */
  netPnl: number;
  /** Return on starting equity for the segment, in percent. */
  roi: number;
  /** Compound annual growth rate, in percent. */
  cagr: number;
  /** Largest peak-to-trough equity decline using intrabar worst-case marks, in percent. */
  maxDrawdown: number;
  /** Annualised Sharpe ratio of per-bar returns (risk-free rate = 0). */
  sharpe: number;
  /** Annualised Sortino ratio of per-bar returns. */
  sortino: number;
  /** Winning trades / total trades, in percent. */
  winRate: number;
  /** Gross profit / gross loss (Infinity when there are no losing trades). */
  profitFactor: number;
  /** Number of round-trip trades opened inside the segment. */
  trades: number;
  /** Share of bars spent in the market, in percent. */
  exposure: number;
  /** Number of bars in the segment. */
  bars: number;
  /** Per-bar (not annualised) Sharpe ratio – the input to the annualised one. */
  sharpeRaw: number;
  /** Skewness of per-bar returns. */
  skew: number;
  /** Kurtosis of per-bar returns (3 = normal). */
  kurtosis: number;
  /** Longest run of consecutive losing trades. */
  maxConsecLosses: number;
  /** Average winning trade / average losing trade (Infinity without losers). */
  payoffRatio: number;
  /** Win rate needed to break even at this payoff ratio, in percent. */
  breakevenWinRate: number;
  /** Skewness of per-trade PnL. */
  tradeSkew: number;
  /** Trades closed on a candle that touched both the stop and the target. */
  ambiguousTrades: number;
}
