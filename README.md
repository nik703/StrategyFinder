# StrategyFinder

Backtest your own trading strategies for stocks and cryptocurrencies in your browser, on real past prices.
Runs on Vercel (or Netlify) without API keys: one small serverless function fetches the prices, everything
else is calculated in the browser.

- **Backtest**: pick one ticker, or several that share one account, choose the dates and build your rules.
  You get the return next to Buy & Hold, a chart with every trade, the account curve, monthly returns, the
  trade list (with a CSV download), the next signal and a Pine Script for TradingView.
- **Optimise**: choose one to three numbers of your strategy and a range for each. The app shows every
  combination in a heatmap, then tunes on one period and trades the next one, again and again, so you see
  results on prices the tuning never saw.
- **My strategies**: save, rename, duplicate, delete and compare strategies. They are stored in this
  browser only.

Every result comes with one plain summary of three checks: enough trades, sensitivity to small changes of
the settings, and performance on prices it was not tuned on.

## Quick start

Requires Node 22.13 or newer (`.nvmrc` pins 22).

```bash
npm install && npm run dev
```

Open <http://localhost:5173>. A small dev middleware serves the same market-data function as the deployed site.

Other commands:

| Command | What it does |
| --- | --- |
| `node scripts/check-live-data.mjs <site url>` | Check that a deployed site serves real, recent prices. |
| `npm test` | Unit tests: indicators, backtester, shared account, optimiser, rules, reports, Pine export and the data function. |
| `npm run build` | Type-check, then build to `dist/`. |
| `npm run preview` | Serve the production build locally. |

**Real prices or an error.** If prices cannot be loaded, the run stops and says why. The app never replaces
them with made-up ones. To try it without real data, switch on *Demo data*; those results are labelled.

## Deploy

**Vercel.** Import the repository; the Vite preset is detected and `api/market-data.ts` becomes the function.
Pushes to the production branch go live, and other branches get a preview deployment.

`.github/workflows/live-data.yml` runs `scripts/check-live-data.mjs` against the live site after each
production deploy and once a day, and fails when the site has no real prices. Set the repository variable
`SITE_URL` if the address changes. GitHub only runs it once it is on the default branch.

**Netlify.**

1. Push this repository to GitHub.
2. In Netlify choose **Add new site → Import an existing project → GitHub** and pick the repository.
3. Accept the detected settings. They come from `netlify.toml`:
   - Build command: `npm run build`
   - Publish directory: `dist`
   - Functions directory: `netlify/functions`
4. Click **Deploy**. Every push to the production branch redeploys; pull requests get deploy previews.

No environment variables or API keys are required. Optional: set `VITE_MARKET_DATA_URL` to point a build at a
function hosted elsewhere.

CLI alternative: `npx netlify login`, `npx netlify init`, then `npx netlify deploy --build --prod`.

## How it works

### Market data function

`GET /api/market-data?symbols=BTC-USD,NVDA&interval=1d&range=2y`

| Parameter | Values |
| --- | --- |
| `symbols` | Comma-separated tickers, up to 10. `BASE-USD` pairs go to Binance, falling back to Yahoo. Everything else goes to Yahoo. |
| `interval` | `15m`, `30m`, `1h`, `4h`, `1d` |
| `range` | `1y`, `2y`, `5y`, ending now |
| `start`, `end` | Exact dates in ms instead of `range`, at most 50,000 candles |

The response is columnar JSON with CORS headers: `{ interval, range, generatedAt, series: { SYMBOL: { symbol,
source, venueSymbol, t, o, h, l, c, v } }, errors }`. `t` is the bar open time in UTC milliseconds, normalised so venues
line up: daily bars sit at 00:00 UTC of the exchange-local date, hourly bars at the top of the hour, and 4h
bars in UTC-aligned buckets. `15m` loads at most `1y` and `30m` at most `2y` (about 35,000 crypto
candles; longer requests get a 400). Yahoo serves 15m / 30m history for the last 60 days only and hourly
history for about 730 days, so stock requests longer than that are shortened (the response carries a
`note`). Crypto pairs come from Binance and get the full range. Daily Yahoo candles are
**dividend-adjusted** (every price of a candle is scaled by `adjclose / close`), so a long position earns the
dividends Buy & Hold earns and ex-dividend gaps are not mistaken for price moves.

### Rules

An entry or exit rule is "any of these blocks", and a block is "all of these conditions": `(A and B) or C`.
Buying and shorting have their own entry and exit rules. Every trade can also have a stop, a target, a
trailing stop, a move of the stop to the entry price and a time limit; all of them are optional. The
conditions are listed in `src/engine/ruleCatalog.ts`, which the rule builder, the optimiser and the checks
all read. Many adjustable numbers give a warning, not an error.

### Backtester

- Signals are read on the close of a candle and filled at the next open. Up to three times the longest
  indicator length (at least 250 candles) is loaded before the start date to warm the indicators up.
- Every fill pays the fee (default 0.1%) and slippage: the larger of a fixed minimum (default 0.05%) and a
  multiple of ATR(14) (default 0.03 ×, never below 0.02 ×).
- Strategies that also short pay financing: funding on crypto positions (default 0.01% per 8 hours), a
  borrow fee on short stocks (default 2% a year).
- Positions use as much of the account as fits, or risk a fixed percentage at the stop. There is no leverage.
- Stops and targets are checked inside each candle. A gap through a level fills at the open. If one candle
  touches both, the stop is assumed to come first.
- An opposite entry signal closes a position and opens the other side.
- Max drawdown uses the worst price inside each candle, not only closes.

### Several tickers, one account

All tickers trade from the same money, so a loss in one leaves less for the next. *Most positions at once*
limits how many are open together, and each gets at most that fraction of the account. When more signals
come than there are free places, the tickers listed first win. Markets with different opening hours are
walked in time order; a closed market keeps its last price. Buy & Hold splits the capital equally.

### Optimiser and walk-forward test

- At most three settings, 25 values each and 1,000 combinations.
- The picked combination is the one with the best average over itself and its direct neighbours, so a good
  area beats a single lucky cell. Combinations with fewer than 5 trades are never picked.
- For the walk-forward test the dates are cut into equal parts. The app tunes on three, trades the next one
  with those settings, moves on by one part and repeats. The test parts are joined into one account.

## Read this before trusting a result

- **Trying many ideas finds lucky ones.** The checks cover one strategy at a time. They cannot know how many
  others you tried on the same dates before.
- **A good walk-forward result is not a promise.** It covers one past. Paper trade before using real money.
- **Tickers that exist today are the survivors.** Testing well-known coins and stocks flatters every
  buy-side strategy.
- **Crypto is tested on the USDT pair** (`BTC-USD` uses `BTCUSDT` on Binance).
- **The Pine Script gives similar numbers, not identical ones.** TradingView uses its own prices and
  estimates some costs differently; the differences are listed at the top of each script. The tests run the
  script with a small interpreter against the engine, not on TradingView itself. A script trades the one
  ticker on your chart, not a shared account.

`docs/AUDIT.md` is the audit of the earlier automatic strategy finder, which this version replaced.

## Project layout

```
server/marketData.ts              Market-data function (Binance + Yahoo Finance)
api/, netlify/functions/          Its Vercel and Netlify entry points
scripts/check-live-data.mjs       Checks that a deployed site serves real prices
src/types/strategy.ts             What a strategy is
src/types/trading.ts              Conditions, settings, metrics and candles
src/engine/ruleCatalog.ts         Every condition, its numbers and limits; checks on a strategy
src/engine/indicators.ts          Indicators and their cache
src/engine/backtester.ts          Signals, one-market simulation, metrics, Buy & Hold
src/engine/portfolio.ts           Several markets on one account
src/engine/account.ts             The entry point for both: runAccount
src/engine/optimiser.ts           Grid, walk-forward test, sensitivity to small changes
src/engine/nextSignal.ts          What the strategy says about the next candle
src/engine/strategyAst.ts         The one compiled form of a condition
src/engine/strategyPine.ts, pine.ts  Pine Script export
src/workers/strategy.worker.ts    Runs the optimiser and the checks off the page
src/lib/                          Setup, loading and running, report, summary, saved strategies
src/App.tsx                       Header and the three pages (BacktestPage, OptimisePage, StrategiesPage)
src/components/                   Page parts; ui/ holds the generated shadcn/ui primitives
tests/                            Vitest suites
```

TypeScript is pinned to 5.9 because Netlify CLI's dev server loads the project's `typescript` package and
does not yet support TypeScript 7.
