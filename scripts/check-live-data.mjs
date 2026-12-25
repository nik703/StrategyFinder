/**
 * Check that a deployed site serves real, recent market prices.
 *
 *   node scripts/check-live-data.mjs https://your-site.example
 *
 * Exits 1 when any request fails, returns too few candles or returns stale ones.
 */

const DAY_MS = 86_400_000;
const site = process.argv[2] ?? process.env.SITE_URL;
if (!site) {
  console.error('Usage: node scripts/check-live-data.mjs <site url>');
  process.exit(2);
}

const now = Date.now();
const CHECKS = [
  { name: 'crypto, last year', symbol: 'BTC-USD', query: { interval: '4h', range: '1y' }, source: 'binance', minBars: 2000, maxAgeDays: 2 },
  { name: 'stock, last year', symbol: 'SPY', query: { interval: '1d', range: '1y' }, source: 'yahoo', minBars: 200, maxAgeDays: 7 },
  {
    name: 'stock, exact dates',
    symbol: 'SPY',
    query: { interval: '1d', start: String(Date.UTC(2008, 0, 1)), end: String(Date.UTC(2010, 0, 1)) },
    source: 'yahoo',
    minBars: 480,
    maxAgeDays: null,
  },
];

async function check({ symbol, query, source, minBars, maxAgeDays }) {
  const url = new URL('/api/market-data', site);
  url.search = new URLSearchParams({ symbols: symbol, ...query }).toString();
  const response = await fetch(url, { signal: AbortSignal.timeout(45_000) });
  const text = await response.text();
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`);
  if (!(response.headers.get('content-type') ?? '').includes('application/json')) throw new Error('the answer is not JSON');
  const series = JSON.parse(text).series?.[symbol];
  if (!series) throw new Error('no candles in the answer');
  if (series.source !== source) console.warn(`  note: ${symbol} came from ${series.source}, not ${source}`);
  if (series.t.length < minBars) throw new Error(`only ${series.t.length} candles (expected at least ${minBars})`);
  const last = series.t[series.t.length - 1];
  if (maxAgeDays !== null && now - last > maxAgeDays * DAY_MS) throw new Error(`the last candle is from ${new Date(last).toISOString()}`);
  return `${series.t.length} candles from ${series.source}, last close ${series.c[series.c.length - 1]} (${new Date(last).toISOString().slice(0, 10)})`;
}

let failed = false;
for (const entry of CHECKS) {
  try {
    console.log(`ok    ${entry.name}: ${await check(entry)}`);
  } catch (error) {
    failed = true;
    console.error(`FAIL  ${entry.name}: ${error instanceof Error ? error.message : error}`);
  }
}
process.exit(failed ? 1 : 0);
