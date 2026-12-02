# U04 — Cross-repository integration audit

Frontend BitbotUI `04d08dba1c54c1d504f350f6247a55dedf2ffb9f`. Backend Predator `c499ccb1070022f66f8c02cb88fb065fdc645c32`. Static source review using U02/U03 context. No builds/tests, production access, credentials or trade execution.

## Executive summary

The bot CRUD and research-analysis paths have partial contract alignment. Broker and portfolio workflows contain hardcoded origins and calls not implemented by Predator. Bot creation stores user-selected strategy settings but backend maps all bots to RSI. The execution lifecycle has a process-local loop and position flag, two different order execution implementations, and no verified fill-ledger reconciliation, risk policy, paper broker or backtest engine.

**P0 verified:** unauthenticated order endpoint mounted in production app at `predator/src/index.ts:63`, handler `predator/src/routes/testdelta.routes.ts:25-27,121-140`. **P1 verified:** master key logged at `predator/src/index.ts:27-29`; browser stores JWT in localStorage and logs auth response (`BitbotUI/client/src/hooks/use-auth.tsx:96-108`); websocket has origin/auth mismatch; missing portfolio, close-trade and disconnect endpoints. **P2 verified:** Custom/PineScript strategy UI not executed, sample chart data, no multi-asset contract, backtesting, paper mode, deterministic risk, or automated profit booking in these repos. P3 includes duplicated legacy code and absent contract tests.

## Active API contract matrix

| Frontend call/evidence | Backend route/handler | Contract/result |
|---|---|---|
| `POST /bots`, `BitbotUI/client/src/components/trading/CreateBotModal.tsx:113-145`, adapter `sources/bots-source.ts:217-229` | `POST /api/bots/`, `predator/src/routes/botRoutes.ts:189-222`, JWT + project | Name, strategy_type, timeframe, configuration, brokerId, symbol, exchange fields align. Backend also reads `configuration.quantity`, `oversold`, `overbought`. Custom sends only `{pineScript}`. Handler starts bot before responding `{message,bot}`. |
| `GET /bots`, `bots-source.ts:198-212` | `botRoutes.ts:275-292`, JWT | Array response and auth align, backend scopes authId. Runtime status uses process-local active IDs. |
| `PUT /bots/:id/status`, `bots-source.ts:166-177` | `botRoutes.ts:248-270` | UI type is running/stopped; backend schema permits running/stopped/paused (`predator/src/models/BotModel.ts:57-61`). Route does not validate status and assigns arbitrary body value after conditionals. |
| `DELETE /bots/:id`, `bots-source.ts:183-193` | `botRoutes.ts:297-312` | Method/path and auth align. |
| `GET /bots/:id/trades`, `/pnl`, `bots-source.ts:198-225` | `botRoutes.ts:317-326`, delegated to botHistoryController | Adapter assumes `{trades}` and numeric PnL. Verify controller's response shape and owner scope. Route-level auth alone does not prove object ownership. |
| `GET /active-trades`, `BitbotUI/client/src/sources/trades-source.ts:38-55` | `predator/src/routes/tradeRoutes.ts:256-261` | Method/path/auth align. UI filters `status` active/closed (`portfolio-page.tsx:18-24`), exact provider response enum is not confirmed. |
| `/delta/balance`, `/delta/equity_change`, `portfolio-source.ts:95-154` | `tradeRoutes.ts:263-273` | Auth/path align. UI interprets balance as `result[]`; portfolio page separately assumes `result[0].balance` (`portfolio-page.tsx:26-31`). |
| `/history/orders`, `/history/fills`, `components/trading/tradehistory.tsx:40-58` | `tradeRoutes.ts:275-276` | Routes exist, client hardcodes localhost for orders and production host for fills. |
| `POST /trade/execute`, `components/trading/sidebar.tsx:64-83` | `predator/src/routes/trade.routes.ts:494-…` | Auth route exists. Client adds exchange=delta, type=LIMIT/MARKET. Backend handler expects exchange/symbol/side/quantity; downstream manual executor writes TradeLog and dispatches exchange adapter (`predator/src/services/tradeExecutor.ts:8-19,32-92`). Validate exact product_id and optional price contract before relying on this form. |
| `/exchange/list`, `/exchange/connect`, `BrokerAccount.tsx:362-399`, `CreateBotModal.tsx:73-95` | `predator/src/routes/exchange.routes.ts:402-455` | Routes exist, client hardcodes localhost. Connect body uses exchange/apiKey/apiSecret/passphrase. Backend verifies credentials with Delta verifier regardless of exchange label. |
| `DELETE /exchange/disconnect/:id`, `BrokerAccount.tsx:404-415` | No matching Predator handler | Missing endpoint. |
| `GET /portfolio`, `portfolio-page.tsx:13-16`; dashboard query `dashboard.tsx:79-…` | No matching route among Predator mounts `src/index.ts:53-66` | Missing unless external proxy/service exists. Page defaults missing totals to zero (`portfolio-page.tsx:28-31`), masking failure. |
| `POST /trades/:id/close`, `active-trades.tsx:219-244` | No matching Predator handler | Missing endpoint. |
| `/expert-picks`, `expert-picks-page.tsx:14-…` | No matching Predator handler | External service/proxy is possible but unverified. |
| `/commodities`, `sidebar.tsx:45-61` | Commodity router mounted at `/api/commodities`, auth `predator/src/index.ts:55` | Likely route coverage; verify exact response schema in `commodityRoutes.ts`. Client hardcodes production origin. |
| Analysis/indicator calls from `useMarketSummary.ts`, `useKeyLevels.ts`, `useIndicatorSeries.ts` | Analysis and commodity routes in U02 | Corresponding routes exist, bearer auth expected. Market data sources differ by asset class and indicators may use Binance source even for non-crypto. |
| WebSocket, `BitbotUI/client/src/hooks/useBotWs.ts:15-48` | Server path `/ws`, `predator/src/ws/wsServer.ts:21-24` | Client defaults to current frontend origin and root path; it must target API origin plus `/ws`. No auth sent. Client sends subscribe/unsubscribe JSON (`useBotWs.ts:50-66`); server accepts arbitrary bot IDs (`wsServer.ts:28-40`) and may broadcast to all clients if nobody subscribed (`wsServer.ts:70-90`). |

## Lifecycle trace

1. **Create:** UI gathers fields and hardcodes exchange to Delta (`CreateBotModal.tsx:113-145`), then POSTs with bearer token (`bots-source.ts:217-229`). Backend copies fields and starts immediately (`botRoutes.ts:196-216`). No validate/draft/arm phase.
2. **Map/evaluate:** BotManager maps and starts runner (`predator/src/Bot/botManager.ts:1811-1834`). Mapper forces RSI and maps legacy threshold fields (`predator/src/Bot/botMapper.ts:1881-1900`). `Custom`/PineScript is stored but not executed. Runner loops candle/RSI checks, uses cooldown and submits market buys/sells (`predator/src/Bot/tradingBot.ts:533-685`).
3. **Execute:** Bot orders call `placeOrderAndAwaitFill` in tradingBot. Manual UI calls `/api/trade/execute`; `tradeExecutor.ts:8-19,32-92` loads/decrypts credentials, logs request then branches Delta/Binance/Bybit. U02 identifies a separate CCXT `orderExecutor` path. Two execution implementations can produce divergent order/fill semantics. TradeLog schema has no `status` or `response`, despite executor updates (`TradeLog.ts:112-152`; `tradeExecutor.ts:85-99`).
4. **Position:** bot state is `inPosition` and `entryPrice`, persisted as mixed runtime, manager registry is a process-local Map (`botManager.ts:1808-1863`; `tradingBot.ts:480-510`). Sell fill computes simple PnL, resets state and persists (`tradingBot.ts:637-675`). No verified partial-fill ledger, position reconciliation, distributed lease, or protective order state.
5. **Exit/profit/risk:** live loop exits via RSI sell threshold, not the separate SL/TP calculator. U02 confirms `calculateSLTP` is advisory and not integrated. No verified loss limit, drawdown cap, portfolio exposure, kill switch, fee/funding-aware position accounting or automated partial profit booking.

## Auth, errors and status

- Frontend ProtectedRoute is navigation UX; server JWT and ownership checks remain authoritative. Login token in localStorage and full auth response log at `BitbotUI/client/src/hooks/use-auth.tsx:96-108` is verified. API calls have inconsistent tokens/hosts/error handling.
- Bot creation, status and list backend handlers use JWT and authId filters. Bot history routes delegate to controller (`predator/src/routes/botRoutes.ts:317-326`); history ownership is not established by route alone.
- Status mismatch: frontend union `running|stopped|error` at `BitbotUI/client/src/sources/bots-source.ts:174-184`; backend enum `running|stopped|paused` at `predator/src/models/BotModel.ts:57-61`. Route status input is not explicitly validated (`botRoutes.ts:248-270`).
- Client uses generic errors and some empty/zero defaults. WebSocket close explicitly says no autoreconnect (`useBotWs.ts:37-43`).
- Platform metrics is unauthenticated on both sides (`usePlatformMetrics.ts:12`; Predator `index.ts:57`).

## Multi-asset, backtesting and paper-trading gaps

UI exchange/symbol arrays are duplicated (`CreateBotModal.tsx`, `New-Trade .tsx:34-46`). Backend lacks a canonical instrument catalog with asset class, canonical/venue symbols, tick/lot precision, multiplier, sessions, timezone, currency and data/trading capability. Analysis data retrieval for Yahoo/Binance is not executable instrument support. Bot model represents one symbol, exchange, quantity and mixed config, not a portfolio strategy. No historical replay/backtest run model, deterministic simulator, paper broker/account ledger, slippage/fees/funding model or mode isolation was found. Reuse candle/indicator functions and current RSI/MA algorithms behind a pure strategy interface. Add normalized instrument/data/broker contracts, deterministic risk service and shared strategy runtime for live, paper and backtest.

## Previous audit verification

| Finding | Verified source evidence |
|---|---|
| Public test-order path | `predator/src/index.ts:63`; `src/routes/testdelta.routes.ts:25-27,121-140` |
| Master key printed at startup | `predator/src/index.ts:27-29` |
| Hardcoded frontend origins | `BitbotUI/client/src/config.ts:52-72`; `BrokerAccount.tsx:362-415`; `CreateBotModal.tsx:73-95`; `sidebar.tsx:76-83`; `tradehistory.tsx:40-58` |
| Missing portfolio/close/disconnect | `portfolio-page.tsx:13-16`; `active-trades.tsx:219-244`; `BrokerAccount.tsx:404-415`; compare Predator mounts `src/index.ts:53-66` |
| WebSocket path/origin/auth mismatch | `BitbotUI/client/src/hooks/useBotWs.ts:15-48,50-66`; Predator `src/ws/wsServer.ts:21-40` |
| Custom strategy ignored | `CreateBotModal.tsx:97-145`; Predator `src/Bot/botMapper.ts:1881-1900` |
| Mock chart | `BitbotUI/client/src/components/trading/chart.tsx:224-236` |
| Bot status enum mismatch | `BitbotUI/client/src/sources/bots-source.ts:174-184`; Predator `src/models/BotModel.ts:57-61` |

## Prioritized integration backlog

| Priority | Work | Outcome |
|---|---|---|
| P0 | Gate/remove test-order endpoint and stop logging master key. | No unauthenticated order path or secret logging. |
| P1 | Centralize API/WS client config; require API origin + `/ws`, authorize subscriptions. | Correct environment, user-scoped realtime. |
| P1 | Agree/implement portfolio, close-trade, disconnect and expert-picks contracts; remove zero fallbacks. | Visible workflows have verified server contracts and explicit failures. |
| P1 | Validate create/status schemas and align status enums; verify owner-filtered history. | Predictable 4xx validation and user isolation. |
| P1 | Unify execution behind one gateway and normalize orders, fills, positions; add idempotency/reconciliation. | Durable consistent lifecycle across manual and bot trading. |
| P1 | Add server-side deterministic risk checks and kill switch before order submission. | Auditable risk bounds enforced independently of UI. |
| P2 | Add canonical instrument catalog and adapters for crypto, metals, oil, S&P 500, SENSEX. | Data/execution eligibility and market-specific specs drive UI. |
| P2 | Extract versioned strategy interface, retain RSI/MA, disable unsupported PineScript. | Same deterministic strategy code serves live, paper and replay. |
| P2 | Build historical backtest and isolated paper broker with costs, fills and calendars. | Repeatable simulations cannot invoke live adapters. |
| P2 | Add fill-based position accounting and partial/trailing profit exits. | Profit booking reflects actual fills, fees and contract multipliers. |
| P3 | Add OpenAPI and frontend/backend contract and lifecycle tests. | CI catches route/schema/auth drift. |

## Assumptions and limitations

Route absence is based on checked-in Predator mounts/handlers, not any external proxy. Exchange availability and deployment configuration were not tested. Bot history controller ownership/response shape requires separate inspection/tests. Static audit only; no tests or services contacted. No credentials or sensitive configuration values included.
