# U02 — Predator backend audit

**Repository:** `SolutioneersInfotech/predator`  
**Branch/ref:** `main`  
**Audited commit:** `c499ccb1070022f66f8c02cb88fb065fdc645c32`  
**Scope:** read-only source review. No production account access or trade execution. No application source changed. The observations below describe code at this commit. Severity is assigned for production readiness, not likelihood of exploitation.

## Executive summary

Predator is a single-process Express 5 / TypeScript / Mongoose API. It combines user and exchange credential endpoints, market-analysis endpoints, multiple manual trading paths, bot configuration persistence, a process-local bot manager, and WebSocket notifications. It has useful reusable building blocks—typed candles, technical indicator functions, a multi-timeframe signal scorer, market classification, cache/retry helpers, and an exchange credential model—but no coherent strategy/execution/risk boundary, no backtest engine, and no paper-trading ledger.

**P0 — Critical:** `src/index.ts:28` writes `MASTER_KEY` to application logs. Remove secret logging and rotate the key if logs may have retained it. `src/routes/testdelta.routes.ts:25-27` exposes a test order endpoint without authentication, and `src/index.ts:63` mounts it publicly. Its handler calls the order service (`testdelta.routes.ts:121-133`). This is a verified unauthenticated order-submission path. The exact exchange environment used depends on `delta.js`, but it can invoke an order-placement integration.

**P1 — High:** `src/routes/trade.routes.ts:37` offers an authenticated manual order route, but its price fallback returns zero (`trade.routes.ts:473-491`) and required-field checks permit absent price for market orders; verify what downstream adapter does before calling this safe. `src/routes/platformMetricsRoutes.ts:6` is mounted without auth (`index.ts:57`). Bot state is process-local and loop-based (`Bot/botManager.ts:1808-1863`, `Bot/tradingBot.ts:491-685`), which creates multi-instance, restart, race and durable-position risks. Several route-level identity ownership checks are inconsistent, and the websocket subscription channel has no authentication or authorization (`ws/wsServer.ts:21-50`).

**P2 — Medium:** the backend uses separate exchange integration patterns (CCXT, custom REST/API wrappers and public-data providers), hardcoded crypto candle sources, and mixed symbol conventions. Strategy configuration allows `Custom` but the mapper forces `RSI` (`botMapper.ts:1881-1900`). The SL/TP calculator produces advice only and is disconnected from bot execution (`sltpCalculator.ts:1771-1795`). Trade records conflate orders and fills and store raw provider responses (`TradeLog.ts:112-152`).

**P3 — Low:** extensive commented legacy implementations, noisy debug logging, overlapping/duplicated helper and route concepts, and scripts named smoke tests without a repository test suite. These increase maintenance risk and obscure the active behavior.

## Architecture and responsibilities

- **Process/bootstrap:** `src/index.ts:1-88` loads dotenv, configures Express/CORS/JSON, connects MongoDB, resumes persisted running bots, starts HTTP and attaches WebSocket at `/ws`. All functions run in one Node process. CORS is unrestricted at `index.ts:30-32`. The DB URI falls back to local Mongo at `index.ts:37-40`.
- **HTTP routes:** `src/routes/` holds route declarations and inline handlers. Mounting/base paths are in `src/index.ts:53-66`. Most feature routes use `verifyAuth("Bitbot1")`; some do not.
- **Controllers/services:** controllers compose request access and persistence/provider calls. Services implement market analysis, indicators, order submission, metrics and bot logic. Important modules include `signalEngine.ts`, `strategy.service.ts`, `orderExecutor.ts`, `tradeExecutor.ts`, `cryptoIndicators.ts`, `marketSummaryService.ts`, `keyLevelsService.ts`, `newsService.ts`.
- **Bot runtime:** `Bot/botMapper.ts` maps a Mongoose bot to a narrow engine config. `Bot/botManager.ts` tracks active bot stop callbacks in a `Map`. `Bot/tradingBot.ts` starts a repeated async polling loop.
- **Adapters/data:** `src/exchanges/` includes `binance.ts`, `bybit.ts`, `delta.ts`, `okx.ts`, plus `exchangeFactory.ts` using CCXT. Candle/market data is also fetched from Binance, Yahoo Finance, CryptoCompare and CoinGecko.
- **Persistence:** Mongoose models in `src/models/`. No explicit model refs/relations are present in the inspected schemas. Associations use string IDs.
- **Realtime:** `src/ws/eventBus.ts` and `wsServer.ts` publish trade/runtime events to browser WebSocket clients.

## Active API inventory

All routes below are mounted under `/api` unless otherwise stated. Auth means JWT and fixed `projectId` check through `verifyAuth("Bitbot1")`. There is no OpenAPI spec found in the repository file inventory.

| Method and path | Auth | Behavior / source |
|---|---|---|
| `GET /` | No | Health-like response `{message: Predator API running}`. `src/index.ts:50-51` |
| `GET /api/strategy/candles/:commodity` | Yes | Gets candles for commodity. `src/routes/strategy.routes.ts:10-27` |
| `GET /api/strategy/:commodity/:strategyName` | Yes | Runs named strategy and persists/returns signal result. `strategy.routes.ts:29-…` |
| `GET /api/commodities/...` | Yes | Commodity market/strategy endpoints. `commodityRoutes.ts` (see route declarations in file) |
| `GET /api/analysis/signals/:symbol` | Yes + in-memory rate limit | Multi-timeframe signal response. `analysisRoutes.ts:140-143`, `analysisController.ts` |
| `GET /api/analysis/news/:symbol` | Yes + rate limit | News data/summary. Same route lines |
| `GET /api/analysis/key-levels/:symbol` | Yes + rate limit | Support/resistance levels. Same route lines |
| `GET /api/analysis/summary` | Yes + rate limit | Market summary. Same route lines |
| `GET /api/platform-metrics/` | **No** | Platform metrics. `src/routes/platformMetricsRoutes.ts:6`, mount `src/index.ts:57` |
| `POST /api/exchange/connect` | Yes | Validates credentials with Delta verifier regardless of requested exchange, encrypts and upserts by `authId, exchange`. `exchange.routes.ts:402-439` |
| `GET /api/exchange/list` | Yes | Lists user's connected exchange metadata, excludes encrypted key fields. `exchange.routes.ts:444-455` |
| `POST /api/trade/execute` | Yes | Manual execution using `executeOrderForUser`. `trade.routes.ts:494-…` |
| `GET /api/bots/` | Yes | Lists only current user's bots. `botRoutes.ts:275-290` |
| `POST /api/bots/` | Yes | Creates bot and starts it. `botRoutes.ts:189-222` |
| `POST /api/bots/:id/stop` | Yes + owner check | Stops and persists status. `botRoutes.ts:227-243` |
| `PUT /api/bots/:id/status` | Yes + owner check | Starts/stops based on body status, then writes provided status. No enum validation at route. `botRoutes.ts:248-270` |
| `DELETE /api/bots/:id` | Yes + owner check | Stops and deletes bot. `botRoutes.ts:297-312` |
| `GET /api/bots/:id/trades` | Yes | Delegates to bot history controller. Verify owner filtering in controller. `botRoutes.ts:317-319` |
| `GET /api/bots/:id/pnl` | Yes | Delegates to bot history controller. Verify owner filtering in controller. `botRoutes.ts:324-326` |
| `GET /api/active-trades` | Yes | Fetches active exchange trades/positions. `src/routes/tradeRoutes.ts:257-261` |
| `GET /api/delta/balance` | Yes | Delta balance. `tradeRoutes.ts:263-267` |
| `GET /api/delta/equity_change` | Yes | Delta equity change. `tradeRoutes.ts:269-273` |
| `GET /api/history/orders` | Yes | Delta order history. `tradeRoutes.ts:275` |
| `GET /api/history/fills` | Yes | Delta fills. `tradeRoutes.ts:276` |
| `POST /api/user/sync` | Yes | Upserts user profile by authId. `userSync.route.ts:204-244` |
| `GET /api/test/delta-products` | **No** | Lists products. `testdelta.routes.ts:10-23`, mount `index.ts:63` |
| `POST /api/test/test-delta-order` | **No** | Submits test order through shared execution service. `testdelta.routes.ts:25-140` |
| `GET /api/delta/sync-delta-products` | **No** | Fetches and upserts Delta product symbol mappings. `DeltaProductRoute.ts:95-114`, mount `index.ts:66` |

**Route mapping caveat:** `src/index.ts:61` mounts `tradeRoutes` at `/api`, while its own paths begin `/active-trades`, `/delta/...`, and `/history/...`. The separate `trade.routes.ts` is mounted at `/api/trade`. No `/api/history` mount exists for the commented history router.

## Exchange and asset coverage

- **Exchange adapters present:** Binance, Bybit, Delta, OKX source files exist (`src/exchanges/`). `exchangeFactory.ts:1908-1918` creates CCXT clients for Bybit/Binance/OKX/Delta and silently defaults unknown exchange names to Delta.
- **Order adapter coverage differs by path:** `tradeExecutor.ts:2053-2148` dispatches only Delta, Binance, Bybit. OKX is accepted by the factory and credential model but is not dispatched here. `orderExecutor.ts` is a separate CCXT path, creating an exchange and submitting/polling orders. Do not infer all adapters are production-ready solely from file presence.
- **Delta:** product mapping is persisted by `DeltaProduct` and synchronization route. The test order route hardcodes `symbol: "BTCUSD"` while accepting product ID (`testdelta.routes.ts:121-133`). `orderExecutor.ts` uses Delta testnet URLs (`orderExecutor.ts:1963-1974`) in the inspected current code path.
- **Crypto:** Binance public klines are used in `fetchCandles.ts:2505-2527`; CryptoCompare and CoinGecko provide other crypto series/stats (`cryptoIndicators.ts:2451-2493`).
- **Gold/silver and indices:** market type and strategy code contains commodity/market branches; `strategy.service.ts` maps `XAUUSD` and `XAGUSD` to `XAUUSDT`/`XAGUSDT` before fetching Binance candles (`strategy.service.ts:187-196`). Other non-crypto signals use Yahoo Finance via `signalEngine.ts:83-110,137-145`. This does not establish executable gold/silver/oil/S&P 500/SENSEX trading. There is no normalized instrument/contract metadata layer or broker routing capability verified for these classes. Mapping XAU/XAG to Binance symbols is provider-specific and should be verified against actual instrument availability.
- **Oil, S&P 500, SENSEX:** no confirmed execution adapters or native instrument specs identified. Yahoo data access for signal analysis is not execution support.

## Strategy, indicators, signals

- **Bot strategy:** `Bot/botMapper.ts:1881-1900` unconditionally converts stored config to strategy type `RSI`. `tradingBot.ts:~480-685` runs RSI threshold checks, one position flag, and market orders. `Custom` is admitted in schema but not routed by mapper. The loop’s signal and execution logic is embedded in the bot runner.
- **Moving-average crossover:** `strategy.service.ts:181-…` computes SMA 50/200 golden/death crosses on fetched closes and returns BUY/SELL/HOLD signals. It appends suggested SL/TP using calculator. Confirmed as analysis/backtest-like historical signal generation only, not a portfolio backtest engine.
- **Multi-timeframe signal scorer:** `signalEngine.ts:125-…` gets crypto candles from Binance and other-market candles from Yahoo; uses EMA 20/50, RSI 14, MACD 12/26/9, ATR/ADX 14, key levels and weighted scores. It caches output for 45 seconds (`:48-57,125-175`). This is reusable as a research/signal component, but its output `BUY/SELL/WAIT` and confidence are not a validated execution policy.
- **Indicator series:** `indicatorsSeriesController.ts` and `cryptoIndicators.ts:2214-2308` expose SMA/EMA/Bollinger/RSI/MACD/ADX/ATR series; `indicatorTechnicalCalculation.ts` implements calculation helpers. RSI helpers and other per-indicator services partly overlap.
- **Data caveat:** `getIndicatorSeries` fetches Binance klines regardless of requested market (`cryptoIndicators.ts:2243-2250`). Candle-source choice is inconsistent with the Yahoo branch used by `signalEngine`.

## Bot lifecycle and order execution

- API bot create persists then starts immediately (`botRoutes.ts:196-212`). Manager writes status, maps config, starts runner and stores a stop callback in a local Map (`botManager.ts:1808-1834`). Stop clears callback and writes stopped status (`:1836-1850`). Startup resumes all persisted `running` bots (`:1853-1863`, invoked after DB connect at `index.ts:42-44`).
- `tradingBot.ts` initializes in-memory state from `botDoc.runtime`, persists runtime and emits unrealized PnL (`:480-…`). The main loop fetches candles, checks RSI, sends buy/sell through `placeOrderAndAwaitFill`, writes TradeLog and metrics, sleeps four seconds (`:533-685`). No external durable scheduler/queue or distributed lock is present in inspected architecture.
- Manual order API and bot order API reach distinct execution services. `tradeExecutor` writes a log then dispatches provider-specific helper methods. `orderExecutor` uses CCXT and polls open/closed orders. Different mappings, fill interpretation, credential loading and audit shapes can drift.
- `executeOrderForUser` records `status: SUCCESS` from placement response rather than confirmed final fill (`tradeExecutor.ts:2130-2137`). The TradeLog schema has no `status`/`response` fields (`TradeLog.ts:112-152`), so these updates may be dropped under Mongoose strict schema. Verify exact runtime behavior/version options before treating as confirmed persisted state.
- `orderExecutor` returns the original order on timeout or when not found in open/closed history (`orderExecutor.ts:2025-2044`). Downstream must not interpret this as filled. It polls every two seconds but does not visibly cancel timed-out orders.

## Risk, stop loss and profit booking

- The bot runner uses RSI thresholds, quantity and a cooldown. It stores a single `inPosition` and `entryPrice`, with no persisted stop/target/order reconciliation. Its exit is RSI-triggered (`tradingBot.ts:614-675`).
- `calculateSLTP` suggests entry range +5–7.5%, stops -10/-15%, and target from previous 20-bar high or +20% fallback (`sltpCalculator.ts:2151-2175`). This calculator is not called from live bot order/position management in the inspected runner. Fixed percentages are not contract/volatility-aware and do not express deterministic risk sizing.
- No verified portfolio-level exposure cap, leverage/margin check, max daily loss, max drawdown, kill switch, idempotency key, or cross-bot position aggregation was found in inspected code. Treat as absent pending targeted verification.
- PnL appears derived per sell fill from entry and computed contract size (`tradingBot.ts:637-662`); fees, funding, partial-fill cost basis and reconciliation need verification. Position state reset is only visible on filled sells.

## Persistence model and relationships

- `BotModel` (`src/models/BotModel.ts:3-75`) stores owner `authId`, exchange/symbol/quantity/timeframe, RSI fields, strategy enum, mixed configuration/runtime, status and aggregate win/loss counters. `brokerId` is required. `configuration` and `runtime` are untyped Mixed values. No strategy-version, market type, environment, risk policy, or durable execution cursor.
- `TradeLog` (`src/models/TradeLog.ts:112-152`) stores optional botId string, userId (authId), exchange, symbol, side/type, amount, price, optional orderId/PnL/rawResponse/closedAt. It is a trade-like record rather than separate order/fill/position ledger. Raw provider response can retain sensitive/provider data.
- `ExchangeCredential` (`src/models/ExchangeCredential.ts:…`) stores authId, exchange and encrypted API key/secret/passphrase. Encryption helper is in `src/utils/crypto.ts`; environment key lifecycle/rotation and encryption mode should be checked. No credential provider interface or exchange-level uniqueness was verified.
- `SignalResult` stores commodity, strategyName, interval and signal output (`src/models/SignalResult.ts:…`), supporting stored strategy results, not historical simulation runs.
- `DeltaProduct` maps symbol to provider product ID (`src/models/DeltaProduct.ts:1-…`). `User` stores email/name/authId (`src/models/user.model.ts:…`). `PlatformMetric` stores counters (`src/models/PlatformMetric.ts:…`). Schemas use string identity fields rather than Mongoose refs; no explicit foreign-key relationships verified.

## Security, reliability and performance observations

| Severity | Verified finding | Evidence |
|---|---|---|
| P0 | Master encryption key value is logged during boot. | `src/index.ts:27-29` |
| P0 | Unauthenticated test order endpoint invokes order execution. | `src/index.ts:63`; `src/routes/testdelta.routes.ts:25-27,121-140` |
| P1 | Global permissive CORS and no visible security headers/body limits in bootstrap. | `src/index.ts:30-32` |
| P1 | WebSocket subscribe accepts arbitrary bot IDs, clients are unauthenticated, and broadcast fallback sends to all clients when nobody subscribed. | `src/ws/wsServer.ts:21-50,70-90` |
| P1 | Bot execution is process-local; persisted running status can diverge from runner state across crash/redeploy/multiple replicas. | `src/Bot/botManager.ts:1808-1863`; `src/index.ts:42-44` |
| P1 | Manual order price lookup falls back to `0`; route checks required fields but not all numeric bounds or finite/positive values. | `src/routes/trade.routes.ts:473-491,494-…` |
| P1 | Test product sync and test endpoints lack route auth; sync can trigger external provider requests and DB writes. | `src/index.ts:63,66`; `testdelta.routes.ts`; `DeltaProductRoute.ts:95-114` |
| P2 | Auth project ID `Bitbot1` is repeated/hardcoded, making rebrand/tenant config brittle. | `src/index.ts:54-56`; route constants and `verifyAuth` calls |
| P2 | Rate limiting uses in-memory state keyed on request IP and only analysis routes; unsuitable as a distributed/global API limit. | `src/routes/analysisRoutes.ts:122-138`; `src/utils/rateLimiter.ts` |
| P2 | External API fetches have inconsistent timeout/retry/rate-limit handling. | e.g. `fetchCandles.ts:2510-2517`; compare `utils/retry.ts`, `utils/rateLimiter.ts` |
| P2 | Debug logs include request body in user sync and potentially exchange/order payloads. | `src/routes/userSync.route.ts:204-210`; order and bot logs in execution files. Do not print secret values in audit. |
| P2 | Raw exchange response is persisted in TradeLog. | `src/models/TradeLog.ts:144-147`; `tradeExecutor.ts:2130-2135` writes response field (schema mismatch noted above) |
| P3 | Duplicate/legacy commented route/controller implementations remain alongside active code. | `botRoutes.ts:1-170`, `exchange.routes.ts` earlier commented route block, `authMiddleware.ts:1-88` |
| P3 | `package.json` test script intentionally exits with “no test specified”; smoke scripts are manual and no automated test suite is evident. | `package.json:1944-1949`; `src/scripts/` |
| P3 | `exchangeFactory` silently falls back to Delta for unknown names. | `src/exchanges/exchangeFactory.ts:1908-1918` |

## Incomplete, mocked, broken or unused signals

- **Verified incomplete:** `Custom` bot strategy is allowed by schema but mapper always selects RSI (`BotModel.ts:41`; `botMapper.ts:1881-1900`). `pineScript` is only a configuration field (`botTypes.ts:1924-1935`), with no evidenced compiler/runtime.
- **Verified disconnected:** SL/TP suggestions exist but the live runner’s shown exit logic is RSI threshold, with no stop/target order management (`sltpCalculator.ts:2151-2175`; `tradingBot.ts:614-675`).
- **Verified duplicated execution concepts:** `orderExecutor.ts` (CCXT) and `tradeExecutor.ts` (provider switch) implement separate order submission/logging paths. Adapter support is inconsistent.
- **Verified weak fallback:** market price lookup returns zero if product mapping lacks price (`trade.routes.ts:473-491`). It is not a quote source, despite comments implying fallback allows continuation.
- **Verified test-only exposure:** `/api/test/test-delta-order` exists mounted in production bootstrap and is unauthenticated. It hardcodes BTCUSD and labels its operation test (`testdelta.routes.ts:25-140`). Whether credentials/environment are testnet or production is dependent on credential resolution and exact adapter; do not treat endpoint name as a safety boundary.
- **Potential schema mismatch:** `tradeExecutor.ts` updates `status` and `response`, while active TradeLog schema defines neither. Mongoose strict update behavior can omit them; confirm through focused unit/integration tests before declaring runtime data loss definitive.
- **Potential numeric bug:** `calculateSLTP` rounds all values to two decimals, which is inappropriate for instruments with finer tick sizes; it is advisory code today.
- **Unused/overlapping functionality:** `rsiService.ts`, `yahooIndicators.ts`, `cryptoIndicators.ts`, `signalEngine.ts`, `strategy.service.ts`, and `indicatorTechnicalCalculation.ts` overlap in market data/indicator roles. Static code review does not prove every exported helper is unreachable, so classify as overlap rather than dead code.

## Reuse and extension path for TradeAstra

Avoid a wholesale rewrite. Introduce stable boundaries around the existing components:

1. **Instrument and market data:** retain the Candle shape and indicator calculation functions. Add an `Instrument` registry with asset class, venue, symbol mapping, quote/base currencies, tick/lot size, contract multiplier, trading calendar/session, timezone and data source. Replace provider-specific symbol guesses with explicit market-data adapters. Define a canonical OHLCV and corporate-action/roll-adjustment policy.
2. **Strategy engine:** extract strategy evaluation from `tradingBot.ts` into a pure interface such as `onBar(context) -> Signal/TargetPosition`. Reuse `computeSignal`, RSI and MA crossover functions. Version strategy parameters and ensure live/paper/backtest call the same deterministic code with injected data and clock.
3. **Backtesting:** implement a historical bar iterator and simulated broker that reuses the same strategy and risk interfaces. Model commissions, spread, slippage, funding/financing, futures/CFD contract multipliers, partial fills, exchange sessions, missing bars and look-ahead prevention. Persist run configuration, data/version hashes, events and metrics separately from live `TradeLog`.
4. **Paper/live broker:** wrap current adapters behind one `Broker` interface for market metadata, balance/positions, submit/cancel/query order, and fills. Implement `PaperBroker` with deterministic fills first. Live adapter calls should only be reachable through explicitly selected environment and a centralized order gateway. Normalize order states and make submission idempotent.
5. **Deterministic risk:** create a pure pre-trade risk service that validates max notional, per-trade risk, stop distance, asset-specific tick/lot rounding, leverage/margin, per-instrument and portfolio exposure, daily loss/drawdown, market session and stale data. Require a protective exit plan and expose a kill switch. Record decision inputs and reason codes for replay.
6. **Lifecycle and persistence:** keep BotModel compatibility while adding typed strategy/version/environment/risk fields via migration. Move execution scheduling from in-memory polling to durable jobs/leases or a single-writer worker with heartbeat and reconciliation. Persist orders, fills, positions and bot state independently; startup must reconcile broker state before resuming.
7. **Automated profit booking:** implement as an exit policy over normalized positions/fills, with target/partial-target/trailing-stop rules and idempotent reduce-only orders where supported. Derive realized PnL from fill ledger including fees and financing, not one entry price and a computed multiplier.
8. **API safety:** retire or strongly gate test order route, authenticate/authorize all read/write routes including WebSocket channels and metrics as appropriate, validate request schemas, enforce per-user ownership on history reads, and centralize error responses/rate limits.

## Prioritized implementation backlog

| Priority | Work item | Acceptance intent |
|---|---|---|
| P0 | Remove `MASTER_KEY` logging; inspect retained logs and rotate key as appropriate. | No secret material in logs; encryption remains decryptable under managed key lifecycle. |
| P0 | Remove/disable unauthenticated test order endpoint and gate test product sync. | No public path can reach order placement or mutate exchange-product state. |
| P1 | Add request validation and safe order pricing/quantity checks; eliminate zero-price fallback. | Reject non-finite/non-positive values, unsupported symbols, invalid tick/lot and ambiguous order type. |
| P1 | Centralize execution behind broker/order gateway; resolve CCXT vs custom adapter duplication. | All order paths produce same normalized order/fill state and idempotent audit. |
| P1 | Add order/fill/position persistence and broker reconciliation; make bot lifecycle durable across crashes and replicas. | Restart safely resumes only after external state reconciliation; no duplicate order from retry. |
| P1 | Implement deterministic portfolio and per-trade risk policy with kill switch. | Every proposed order has auditable allow/deny reasons and bounded exposure. |
| P1 | Add authenticated/authorized WebSocket subscriptions and owner-check bot history. | User sees only own bot events and records. |
| P2 | Define instrument registry and market-data adapters for crypto, gold, silver, oil, S&P 500 and SENSEX. | Each instrument maps to verified data/execution venue and explicit contract/session rules. |
| P2 | Extract strategy interface and route both current RSI and MA crossover through it. | Live/paper/backtest use identical deterministic strategy implementation. |
| P2 | Build historical backtest and paper broker with realistic fees/slippage/market-hours. | Reproducible run artifacts and no live adapter invocation in paper/backtest mode. |
| P2 | Add profit-booking exit policies and accurate fill-based PnL. | Partial exits, fees, funding and contract multipliers correctly reflected. |
| P2 | Replace Mixed configuration/runtime with versioned typed schemas and migrations. | Existing documents load compatibly with validated typed configurations. |
| P3 | Establish automated unit/contract/integration tests and OpenAPI route documentation. | `npm test` executes meaningful suites, adapter contracts and safety regressions. |
| P3 | Consolidate duplicate indicator/provider helpers, remove stale commented implementations, reduce debug logs. | One owner per responsibility and production-safe structured logging. |

## Verification notes and assumptions

- **Verified:** source paths and line references refer to checkout at commit `c499ccb1070022f66f8c02cb88fb065fdc645c32`. Endpoint inventory is based on active route declarations and mounts, not commented code.
- **Verified:** no tests were run. The package test script is a deliberate failure placeholder (`package.json:1944-1949`). This audit does not claim runtime behavior beyond static source evidence.
- **Assumption requiring validation:** adapter and provider availability, testnet/live routing, permissions, order semantics, and instrument listing depend on external exchange configuration and accounts. No account was accessed and no order was sent.
- **Assumption requiring validation:** presence of secrets in Git history or deployed logs was not inspected. This report records that code logs the environment variable value, not any actual value.
- **Coverage limitation:** line references for broad controller/service responsibilities point to specific route declarations where possible. The review prioritized trading, security and architecture paths. No production deployment topology, environment values, credential plaintext, or private account data was inspected.
