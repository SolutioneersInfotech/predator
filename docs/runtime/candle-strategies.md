# Delta India TESTNET candle strategies

The Strategies page discovers these experimental choices through the existing TESTNET bot board. They require an eligible instrument, an explicitly created and started bot and the usual account, execution, admission and risk checks. The synthetic PAPER catalogue and LIVE restrictions are unchanged.

| Strategy | Closed-candle rule | Failure mode |
| --- | --- | --- |
| Grid Bot | Compare both closes with the same prior 20-close average. Cross down 1% to buy or up 1% to sell. Add one equal unit at the next 2% and 3% crossings only if the close improves on the confirmed average entry. Exit the entire basket at or through the mean. | Trending prices can compound losses. The moving average can drift past the entry. A mean exit can lose money. |
| Donchian Breakout | Take the first close above the previous 20 highs or below the previous 20 lows. Exit on a close through the opposite prior 10-bar boundary. | Sideways markets produce false breakouts. |
| Bollinger Re-entry | Enter after a close outside the 20-close mean ± two population standard deviations returns inside on the same side of the mean. Buy the lower return, sell the upper. Exit at or through the mean. | Strong trends may resume before convergence. |

All three require 22 contiguous, completed, tick-aligned bars. They use the existing journaled market-order path. Grid Bot places no resting limits. Position size is per layer. For example, two contracts per order and a four-contract cap permit two layers. Skipped levels are never backfilled. An incomplete layer blocks additional layers. Exact position and cost-basis reconciliation still applies, including after partial fills. If the exchange rounds a multi-fill average differently, normal strategy dispatch can be blocked pending verification.

Strategy exits are reduce-only for the confirmed position. They share the entry quota, deployment fence, daily-risk checks and durable candle cursor. Mark-based protection retains priority and separate admission. Neither a stop nor a candle signal guarantees immediate fills. If a signal expires after journaling but before any POST, the live execution path records a terminal local non-dispatch receipt and consumes that candle; existing exposure protection remains available. A crash before recording that receipt or any ambiguous POST remains UNKNOWN and fenced.

## Market comparison, 30 December 2026 UTC

No new candidate demonstrated consistent outperformance. The most recent 60 days were a pronounced decline in the reference market (BTC −37.86%, ETH −31.52% before costs). Both daily alternatives gained in that window but trailed the daily Trend Rider proxy. Their six to eight simulated fills are too few for a profitability claim. Four-hour Grid Bot lost on both assets after positive results in the preceding window. The 5/20 crossover is a research comparator only.

These are exploratory simulations using [Binance public spot klines](https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints#klinecandlestick-data) for BTCUSDT and ETHUSDT. Extreme wicks in public Delta TESTNET data made it unsuitable as evidence of investable returns. The comparison uses hypothetical long and short exposures on a spot price proxy. It does not establish Delta futures returns or broker qualification.

A, B and C are consecutive 60-day windows starting 3 July, 1 September and 31 October 2026. The exclusive end is 30 December 00:00 UTC. The initial four-hour comparison ranked additional candidates by average net return across A and B. Bollinger led, followed by Donchian and the crossover. Daily results are an exploratory sensitivity check added after seeing four-hour results. Selection used these results, so further unseen data and independent validation are needed. Cash earns zero in this screen.

Net returns and peak-to-trough drawdowns are percentages. The last three columns cover window C only.

| Frame | Asset | Rule | A | B | C | Max drawdown | Fills | C at double costs |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 4h | BTC | Trend Rider | -8.51 | -14.1 | -4.97 | 11.29 | 238 | -10.18 |
| 4h | BTC | Grid Bot | -1.25 | 8.27 | -5.81 | 9.9 | 51 | -7.05 |
| 4h | BTC | Donchian | -1.23 | -4.88 | -0.96 | 3.8 | 36 | -1.66 |
| 4h | BTC | 5/20 crossover | -2.32 | -2.68 | -2.87 | 3.66 | 32 | -3.52 |
| 4h | BTC | Bollinger | -2.23 | 2.01 | -2.2 | 4.63 | 34 | -2.87 |
| 4h | ETH | Trend Rider | -7.84 | -17.44 | 8.65 | 7.72 | 236 | 3.22 |
| 4h | ETH | Grid Bot | 5.18 | 9.27 | -6.33 | 8.73 | 43 | -7.33 |
| 4h | ETH | Donchian | -0.77 | -5.45 | 3.15 | 2.46 | 30 | 2.55 |
| 4h | ETH | 5/20 crossover | -3.57 | -5.44 | -1.04 | 5.94 | 30 | -1.64 |
| 4h | ETH | Bollinger | -3.87 | 7.17 | -0.3 | 6.02 | 48 | -1.26 |
| 1d | BTC | Trend Rider | -3.22 | -11.89 | 19.68 | 3.25 | 37 | 18.76 |
| 1d | BTC | Grid Bot | -1.21 | 0 | -0.54 | 0.94 | 2 | -0.58 |
| 1d | BTC | Donchian | 0.71 | -3.06 | 5.81 | 0.25 | 6 | 5.68 |
| 1d | BTC | 5/20 crossover | -4.64 | 3.43 | 0.89 | 0.02 | 2 | 0.86 |
| 1d | BTC | Bollinger | 1.17 | -0.96 | 1.74 | 0.85 | 6 | 1.6 |
| 1d | ETH | Trend Rider | -3.58 | -0.62 | 9.31 | 7.21 | 41 | 8.35 |
| 1d | ETH | Grid Bot | -6.26 | 2.54 | -0.75 | 0.75 | 2 | -0.79 |
| 1d | ETH | Donchian | 4.05 | -1.24 | 4.15 | 0.95 | 8 | 3.98 |
| 1d | ETH | 5/20 crossover | -2.14 | -0.62 | -0.84 | 0.84 | 2 | -0.88 |
| 1d | ETH | Bollinger | -0.16 | -0.5 | 1.4 | 2.21 | 8 | 1.22 |

### Method and reproduction

Each window starts flat with 22 pre-window observations. Starting capital equals three asset units at the first open. Orders change exposure by one unit, capped at three absolute units. Trend Rider follows the existing TESTNET five-bar mean and previous-close condition, including adding to positions. Donchian and Bollinger only open from flat, so exposure differs between rules. The 5/20 simple moving average crossover enters on a sign change and exits on loss of trend. All signals are evaluated at close and filled at the next open, with forced liquidation at the final close. A 2% loss or 4% gain on average entry takes priority at the sampled close. Estimated fees and slippage are 8 basis points per side, stressed at 16. Drawdown is measured at closes.

This offline screen uses approximate floating-point performance statistics. It omits intrabar marks, daily account halts, market impact beyond the fixed cost, partial fills, contract multipliers, funding, borrowing, margin, liquidation and taxes. Actual execution uses the server risk controls. No performance estimates are served as trading recommendations.

Run on Node 24 with the repository dependencies. Supply local JSON arrays of chronological, unmodified Binance spot kline rows. Use the public endpoint `https://data-api.binance.vision/api/v3/klines` with each symbol, interval and inclusive start, exclusive cutoff via `endTime=1798588799999`. For 4h, request 1,000 rows starting at 1782720000000 and the remaining 102 starting at 1797120000000. Concatenate in order. For 1d, request 202 starting at 1781136000000. The script checks continuity and OHLC consistency and prints SHA-256 digests.

```sh
node --import tsx scripts/compare-candle-signals.mjs BTC.json ETH.json
node --import tsx scripts/compare-candle-signals.mjs --daily BTC-daily.json ETH-daily.json
```

Normalized input digests for this run follow.

```text
BTC.json fd87cd5f5a9b879c6f10c5e4c55edcebde3c76a3da902745e7f2caa63321d73b
ETH.json 291d0f3200312602e56ed058e0e05f4380532736d09f545a23c51f728a2c8fd7
BTC-daily.json f243d69c89b6806d0531603ed739516bd37d8e95ddfeeec695cc483ca2c07504
ETH-daily.json 73ee18fd18cf962d64267c7512f0baca8dd6e31c9c1c6c92e72a7e76802c8234
```

### Strategy catalogue benchmarks

The TESTNET strategy cards show window C only, 31 October through 29 December 2026 UTC, using daily prices and the 8 bp cost assumption above. This fixed illustration covers all seven versioned catalogue rules, including the four-bar Channel Breaker, Volatility Shield and Range Master. It is a short sample selected after research. Do not use it to rank expected profitability. Returns reflect different exposures, and the model permits hypothetical short positions even on spot price series.

Use the following representative benchmarks. They are a curated selection, with no volume ranking or inferred broker eligibility.

| Reference prices | Symbols |
| --- | --- |
| Crypto spot | BTCUSDT, ETHUSDT |
| Metals and energy perpetuals | XAUUSDT, XAGUSDT, CLUSDT, BZUSDT |
| Equity and ETF perpetuals | NVDAUSDT, TSLAUSDT, SPYUSDT, QQQUSDT |
| Crypto index perpetuals | BTCDOMUSDT, ALLUSDT |
| FX perpetual | USDBRLUSDT |

Perpetual contracts have their own pricing and calendar. The comparison does not simulate cash shares, fund holdings or direct currency trades. Only USD/BRL had enough history among the FX series checked. No bars are filled across missing days.

For each symbol, save the public response as `inputs/<symbol>.json`. Use the spot endpoint above for BTC and ETH and `https://fapi.binance.com/fapi/v1/klines` for perpetuals. Append `?symbol=<symbol>&interval=1d&startTime=1791504000000&endTime=1798588799999&limit=82`. Verify the symbol and source at download time because kline rows omit both. Run from the Predator root with BitbotUI alongside it.

```sh
node --import tsx scripts/compare-candle-signals.mjs --daily --cards inputs > comparison.ts &&
  cmp comparison.ts ../BitbotUI/client/src/session/strategy-backtests.generated.ts
```

The generated file carries a SHA-256 per instrument over the 82 normalized daily rows (22 warm-up and 60 evaluation), serialized in chronological order with `JSON.stringify`. Each row contains `time` in seconds, the original `open`, `high`, `low`, `close` strings and inclusive `end` milliseconds. Compare the digests before updating the static snapshot. Changing the window requires updating the date label and tests together. No broker request or account data is used by the cards.

### Release compatibility

Migration 043 adds the local non-dispatch state and receipt; no new credential, permission, API schema or data request is required. Update all workers before accepting new strategy IDs through the API. The durable release drain denies experimental strategy creation and journal admission until both services pass startup checks. The supported activator refuses previous-release recovery after a newer migration is committed and leaves the services held for exact-schema forward recovery. Older workers interpret unfamiliar IDs as Range Master. Never mix versions or roll back to those workers with these bots running. Use the existing maintenance procedure, stop the new bots, verify positions and outstanding orders independently, and keep them stopped until compatible workers are in place. Stopping does not flatten exposure. Old workers also cannot interpret the new terminal local non-dispatch state; after the first such receipt, roll forward to compatible code rather than running an old worker against the updated journal. Never discard or rewrite post-release financial evidence to enable a rollback. The historical privileged owner-quarantine bootstrap can fail closed if it encounters a newer local-abort receipt; use supported current scoped lifecycle reconciliation and separately review any needed helper upgrade.
