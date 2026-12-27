# StrategyFinder

Backtest your own trading strategies for stocks and cryptocurrencies in your browser, on real past prices.
One small serverless function fetches the prices; everything else is calculated in the browser. No account or
API key is needed.

Live site: <https://strategy-finder-wheat.vercel.app>

- **Backtest**: pick one ticker, or several that share one account, choose the dates and build your rules.
  You get the return next to Buy & Hold, a chart with every trade, the account curve, monthly returns, the
  trade list (with a CSV download), the next signal and a Pine Script for TradingView.
- **Prop firm account** (a switch on the Backtest page): choose direct, 1-step or 2-step and enter the account size, the daily and max drawdown
  limits and the profit target to see how often an account would have passed or been breached, and how that depends on the risk per trade.
- **Optimise**: choose one to three numbers of your strategy and a range for each. The app shows every
  combination in a heatmap, then tunes on one period and trades the next one, again and again, so you see
  results on prices the tuning never saw.
- **My strategies**: save, rename, duplicate and delete strategies, and compare up to four side by side.
  They are stored in your browser only, so each device has its own list.

Every result comes with one plain summary of three checks: enough trades, sensitivity to small changes of
the settings, and performance on prices it was not tuned on.

## Quick start

Requires Node 22.13 or newer.

```bash
npm install && npm run dev
```

Open <http://localhost:5173>. The dev server also serves the market-data function, so you get real prices.

| Command | What it does |
| --- | --- |
| `npm test` | Run the tests. |
| `npm run typecheck` | Type-check the app and the tests. |
| `npm run build` | Type-check, then build to `dist/`. |
| `npm run preview` | Serve the build locally, without the market-data function (use *Demo data*). |
| `node scripts/check-live-data.mjs <site url>` | Check that a deployed site serves real, recent prices. |

## Deploy

**Vercel** (what the live site uses): import the repository and accept the detected settings. Pushes to the
production branch go live; other branches get a preview.

**Netlify** also works: import the repository, and `netlify.toml` holds the settings.

No environment variables are required. Set `VITE_MARKET_DATA_URL` to use a market-data function hosted elsewhere.

`.github/workflows/live-data.yml` checks once a day, and after every production deploy, that the live site
serves real prices. Set the repository variable `SITE_URL` if the address changes.

## How it works

### Prices

| | Crypto (`BTC-USD`) | Stocks, ETFs, currencies |
| --- | --- | --- |
| Source | Binance, or Yahoo Finance when Binance does not have the pair | Yahoo Finance |
| Daily candles | From August 2017, or the coin's listing | From 1990 at the earliest |
| 1h and 4h | Same as daily | About the last two years |
| 15m and 30m | Same as daily | The last 60 days |

- One backtest covers at most 45,000 candles per ticker: about 1.3 years of 15-minute candles or 5 years of
  hourly ones.
- `BTC-USD` is tested on Binance's `BTCUSDT`.
- Daily stock prices are adjusted for splits and dividends.
- If prices cannot be loaded, the run stops and says why. Made-up prices are only used when you switch on
  *Demo data*, and those results are labelled.

The function is `GET /api/market-data?symbols=BTC-USD,NVDA&interval=1d&start=<ms>&end=<ms>`, for up to 10
tickers and 50,000 candles each. Its other options are described at the top of `server/marketData.ts`.

### Rules

An entry or exit rule is "any of these blocks", and a block is "all of these conditions": `(A and B) or C`.
Buying and shorting have their own entry and exit rules. Every trade can also have a stop, a target, a
trailing stop, a move of the stop to the entry price and a time limit; all of them are optional. The 26
conditions are listed in `src/engine/ruleCatalog.ts`, which the rule builder, the optimiser and the checks
all read. Many adjustable numbers give a warning, not an error.

### Backtester

- Signals are read on the close of a candle and filled at the next open. Three times the longest
  indicator length (at least 250 candles) is loaded, where it exists, before the start date to warm the indicators up.
- Every fill pays the fee (default 0.1%) and slippage: the larger of a fixed minimum (default 0.05%) and a
  multiple of ATR(14) (default 0.03 ×, never below 0.02 ×).
- Strategies that also short, and prop firm accounts, pay financing: funding on crypto positions (default 0.01% per 8 hours), a
  borrow fee on short stocks (default 2% a year).
- Positions use as much of the account as fits, or risk a fixed percentage at the stop
  (which needs a stop). There is no leverage.
- Stops and targets are checked inside each candle. A gap through a level fills at the open. If one candle
  touches both, the stop is assumed to come first.
- An opposite entry signal closes a position and opens the other side.
- Max drawdown uses the worst price inside each candle, not only closes.

### Several tickers, one account

All tickers trade from the same money, so a loss in one leaves less for the next. *Most positions at once*
limits how many are open together, and each gets at most that fraction of the account. When more signals
come than there are free places, the tickers listed first win. Markets with different opening hours are
walked in time order; a closed market keeps its last price. Buy & Hold splits the capital equally.

### Prop firm accounts

- An account is breached when its value reaches a limit, open trades included, at the worst price inside a candle.
- The daily limit is a share of the account value at the last 00:00 UTC. The max limit is a fixed
  amount (a share of the account size) below the account size, below the highest value at any 00:00 UTC (end-of-day
  trailing), or below the highest value so far (live trailing). Firms differ: some stop trailing at the starting
  balance, or measure from the balance without open trades. That is not modelled.
- **Close all trades before 00:00 UTC** exits at the close of the last candle of each UTC day. The Pine export does too.
- **Tighten stops to stay above the limits** pulls the stops in at every candle, and sizes new trades, so that all
  positions together end 0.5% of the account size above the nearest limit. Only a price gap or large slippage can go
  past that. An account with too little room left stops trading. The Pine export does not do this.
- Breach rates come from up to 250 separate accounts, opened on days spread evenly over the test.
- Account types: direct (funded from the first day), 1-step and 2-step. Each step, and the funded account after
  them, is a new account from the next 00:00 UTC with a full balance and the same limits.
- An account passes when a candle closes with the profit target reached, open trades included, before any limit was
  hit. Costs of closing those trades are not taken off. A protected account with too little room left to trade is
  counted separately as out of room.
- Every crypto position pays funding, as on a perpetual. Leverage, minimum trading days, withdrawals, the
  firm's share and limits that differ between steps are not modelled.
- The other results show the strategy as if it had kept trading after a breach.
- The starter strategy (4-hour MACD with a 300-candle average, both ways) was chosen from 804 combinations on ten
  coins before 2024. At 1% risk it rarely broke fixed 5% / 10% limits, but its later profits were small. It holds trades
  for days: closing them daily turned its profit into a loss.

- **Payouts** (only with a fixed max drawdown): the funded account requests one once its profit reaches your amount, and takes
  out all of it or a fixed sum. The money leaves the balance, that day's limit moves down by the same amount, and the max limit
  stays. A payout needs every trade closed and at least $50 after the split. The results show what was cashed out.
- **Breakout Turbo 25K** fills in that account (9% target, 3% daily, max loss fixed at $24,250), BTC, SOL, HYPE and ZEC,
  and a 4-hour MACD strategy at 0.5% risk. Ten trading styles were tuned on prices before 2024 and compared on 2024-2026:
  it passed most often, 59% within a year, but only 31% for accounts started in 2024. With a trailing max loss it fails.

### Optimiser and walk-forward test

- At most three settings, 25 values each and 1,000 combinations.
- The picked combination is the one with the best average over itself and its direct neighbours, so a good
  area beats a single lucky cell. Combinations with fewer than 5 trades are never picked.
- For the walk-forward test the dates are cut into equal parts. The app tunes on three, trades the next one
  with those settings, moves on by one part and repeats. The test parts are joined into one account.

## Read this before trusting a result

- **Trying many ideas finds lucky ones.** The checks look at one strategy at a time and do not know how many
  others you tried on the same dates.
- **A good walk-forward result is not a promise.** It covers one past. Paper trade before using real money.
- **Tickers that exist today are the survivors.** Testing well-known coins and stocks flatters every
  buy-side strategy.
- **The Pine Script gives similar numbers, not identical ones.** The differences are listed at the top of each
  script. The tests compare it with the engine through a small interpreter, not on TradingView itself. A
  script trades the one ticker on your chart, not a shared account.

### Known limitations

- Yahoo's candle of the current day or hour counts as closed while it is still forming, so the last candle and
  *Next signal* can still change.
- The check on unseen prices shows Buy & Hold but does not rate against it: "good" can mean less than holding.
- The summary does not estimate how likely a result is by luck.
- The optimiser loads earlier candles for the current settings, not for the longest length it tries. Lengths
  far above the current one can start late and give different numbers on the Backtest page.
- Index tickers that start with `^`, such as `^GSPC`, are not accepted. Use an ETF such as `SPY`.
- There are no limit or stop entry orders, no scaling in or out, no leverage and no rules across timeframes.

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
src/engine/propLimits.ts          Prop firm rules and where the loss limits stand
src/engine/propFirm.ts            Prop firm breaches, survival and risk per trade
src/engine/nextSignal.ts          What the strategy says about the next candle
src/engine/strategyAst.ts         The one compiled form of a condition
src/engine/strategyPine.ts, pine.ts  Pine Script export
src/workers/strategy.worker.ts    Runs the optimiser and the checks off the page
src/data/                         Price loader and demo prices
src/lib/                          Setup, loading and running, report, summary, saved strategies
src/App.tsx                       Header and the three pages (BacktestPage, OptimisePage, StrategiesPage)
src/components/                   Page parts; ui/ holds the generated shadcn/ui primitives
tests/                            Vitest suites
```

TypeScript is pinned to 5.9 because Netlify CLI's dev server loads the project's `typescript` package and
does not yet support TypeScript 7.
