/** Tickers and where their candles come from. */

import type { CandleSeries, DataSource } from '../types/trading';

export const PRESET_TICKERS = ['BTC-USD', 'ETH-USD', 'SOL-USD', 'SPY', 'NVDA', 'AAPL'] as const;

export const isCrypto = (symbol: string): boolean => /-(USD|USDT|USDC)$/.test(symbol.trim().toUpperCase());

const SOURCE_LABEL: Record<DataSource, string> = { binance: 'Binance', yahoo: 'Yahoo Finance', synthetic: 'simulated prices' };

/** "XRPUSDT on Binance" – the instruments the candles really came from. */
export function venueLabel(series: readonly CandleSeries[]): string {
  if (series.some((s) => s.source === 'synthetic')) return 'made-up demo prices';
  return series.map((s) => `${s.venueSymbol ?? s.symbol} on ${SOURCE_LABEL[s.source]}`).join(', ');
}
