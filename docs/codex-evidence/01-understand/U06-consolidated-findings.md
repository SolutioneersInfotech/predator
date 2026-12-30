# U06 — Consolidated findings and engineering baseline

**Status:** Stage 1 Understand baseline consolidated from U01–U05.  
**Backend snapshot:** Predator `c499ccb1070022f66f8c02cb88fb065fdc645c32`  
**Frontend snapshot:** BitbotUI `04d08dba1c54c1d504f350f6247a55dedf2ffb9f`  
**Consolidation branch:** `codex/stage1-u04-integration-audit`  
**Scope:** engineering readiness and next-stage planning. This report indexes, deduplicates and resolves findings from prior audits. It does not claim profitability for any proposed strategy. No source modifications, production credential access, or trading actions were performed.

## 1. Authoritative baseline

TradeAstra is a product direction spanning two repositories, not yet a unified production trading platform. Predator is a TypeScript/Express/Mongoose service with a process-local bot loop, several exchange/data integrations and analytic endpoints. BitbotUI is a React/Vite SPA with analysis, bot and account screens. Existing code supports a limited RSI bot and analytical signals with partial frontend/backend route alignment. The target capability set—multi-asset strategy automation, backtesting, paper/sandbox/live isolation, deterministic portfolio risk and accurate fill-based accounting—does not exist end to end.

### Current versus target capability matrix

| Capability | Current verified baseline | TradeAstra target | Gap/readiness |
|---|---|---|---|
| Crypto analysis | Binance candles, indicator utilities, multi-timeframe score; CoinGecko/CryptoCompare enrichment. U02 `fetchCandles.ts:2505-2527`, `signalEngine.ts:125-175`, `cryptoIndicators.ts` | Consistent, timestamped feed abstraction with quality/freshness and reproducible bars | Partial analytics only; providers and normalization differ. |
| Gold/silver | Some Yahoo analysis and XAU/XAG symbol mapping in strategy code | Venue-verified instruments, units, calendars, contract metadata and execution | No confirmed production execution compatibility. |
| WTI/Brent | No verified full instrument/data/execution path in U02 | Separate explicit futures/CFD symbols, rolls, sessions and sizing | Unsupported pending provider/broker capability verification. |
| S&P 500/SENSEX | Yahoo-based analysis path can cover some symbols; not execution evidence | Venue/contract-aware data and execution paths | Analysis does not establish tradeability. |
| Delta | Custom REST and CCXT adapters; some paths hardcode Delta testnet. U05 `exchanges/delta.ts:4-6`, `services/orderExecutor.ts:50-65` | Explicit capability adapter with verified products, order lifecycle, mode separation | Existing integration is inconsistent; sizing assumptions unsafe. |
| Upstox/other brokers | Not verified as implemented | Add only after market-data, auth, order, product and environment capabilities pass adapter conformance | Unverified, no commitment implied. |
| Strategies | RSI bot; MA crossover and multi-timeframe signal analysis. Bot mapper forces RSI. U02 `Bot/botMapper.ts:1881-1900` | Fifteen strategy families with typed contracts and multi-asset support | UI has unsupported Custom/PineScript path; strategy runtime needs extraction. |
| Candidate strategy catalog | User-specified 50 market-specific candidates | Candidate matrix mapped to validated instruments, data and strategy family | None independently profitability-validated; treat as hypotheses for research only. |
| Backtesting | No verified simulator or persisted run model | Deterministic bar replay, realistic costs, reportable repeatable runs | Missing. |
| Paper trading | No separate paper broker/account ledger | Simulated orders/fills isolated from live credentials and adapters | Missing. |
| Sandbox | Some Delta testnet hardcoding, other paths separate | Explicit isolated sandbox credentials, host allowlist and state | Inconsistent, not a general mode boundary. |
| Live trading | Credential-backed manual/bot order paths exist | Explicitly armed, risk-gated, observable and reconcilable live execution | Release blocked by security, lifecycle and risk gaps. |
| Order lifecycle | Two execution paths; order polling ambiguous; TradeLog is not a normalized order/fill ledger | Durable idempotent intents, orders, fills, positions and reconciliation | High duplicate/partial-fill/restart risk. |
| Stops and targets | Calculator returns suggested percentages; bot exits by RSI | Enforced protective orders and tested policy lifecycle | No verified live stop/target enforcement. |
| Risk | No confirmed max loss/exposure/leverage/margin/kill switch | Deterministic account/portfolio-level controls | Missing and release blocking. |
| Profit booking / P&L | Simple entry/exit arithmetic, no observed fee/funding ledger; UI close endpoint absent | Fill-based position accounting and partial/trailing exits | Incomplete and inaccurate for real instruments. |
| Auth/security | JWT middleware; credential AES-GCM model; frontend localStorage token; weak socket/test route | Secret manager, owner-scoped APIs, private authenticated realtime, least privilege | P0/P1 blockers detailed below. |
| UI integration | Analysis and bot CRUD mostly map; several hardcoded URLs and missing endpoints | One typed API contract and consistent user-facing order states | Integration defects and misleading fallbacks. |

## 2. Deduplicated P0–P3 engineering backlog

Dependencies use **D1** security containment, **D2** identity/API contracts, **D3** instrument and data model, **D4** order/fill state, **D5** risk, **D6** strategy abstraction, **D7** simulation, **D8** UI/operations. Do not start live execution work before D1–D5.

| ID / priority | Engineering item | Dependencies | Acceptance criteria |
|---|---|---|---|
| E01 P0 | Contain exposed encryption key, remove source literal and startup secret logging; rotate encryption/master key and all affected exchange credentials; assess historical `.env` safely | None | Secret scan of current tree and full Git history reports no live values; no sentinel secret in logs; encrypted fixture rotation decrypts only through approved key version. |
| E02 P0 | Remove/gate unauthenticated test order path; all order authority derived from server-validated principal and explicit non-live mode | D1 | Unauthenticated and cross-user mocks cannot invoke any adapter; route unavailable in production profile unless policy explicitly allows it. |
| E03 P1 | Remove signature/request/response sensitive logging and implement structured redaction | D1 | Mock logging tests prove no key, signature, signed payload, raw account/order response emitted. |
| E04 P1 | Fix credential ownership model (`authId` vs legacy `userId`), history queries and WebSocket auth/subscription authorization | D1,D2 | User A cannot access user B credentials, bot history or websocket events; no private broad-broadcast behavior. |
| E05 P1 | Define typed API schemas, status enums and one environment-aware frontend API/WS client; reconcile missing portfolio, close-trade, disconnect and expert-picks routes | D2 | Contract tests enumerate every visible call; invalid state yields 4xx; missing capability has explicit UI state rather than fake/zero success. |
| E06 P1 | Unify custom/CCXT order paths behind a normalized execution gateway; create durable order intent, idempotency key and venue client ID; classify retry-safe operations | D2,D4 | Timeout-after-accept mock produces at most one exchange order; all adapters return normalized states. |
| E07 P1 | Correct Delta product sizing using explicit units and per-instrument lot/tick/multiplier metadata | D3,D4 | Product-specific fixture tests yield exact contract count and reject ambiguous/unsupported units before adapter invocation. |
| E08 P1 | Add order/fill/position persistence, partial-fill accounting, cancellation and venue reconciliation; durable worker lease and startup recovery | D4 | Concurrent workers acquire one lease; restart reconciles before resume; unknown order never becomes filled; position equals confirmed cumulative fills. |
| E09 P1 | Implement deterministic server-side pre-trade and portfolio risk, protective exits, loss/exposure/leverage limits and kill switch | D3,D4 | Risk boundary/property tests prove a rejected/stale/missing-equity order never reaches broker; all configured limits are auditable. |
| E10 P1 | Replace simplistic P&L with fill-level cost basis including fees, funding/financing, FX conversion and contract multiplier | D3,D4 | Hand-calculated fixtures for partial fills/fees/funding/multipliers match persisted realized and unrealized P&L. |
| E11 P1 | Add explicit BACKTEST/PAPER/SANDBOX/LIVE mode isolation and allowlisted endpoints/credentials | D1,D2,D4 | Dependency tests show paper/backtest cannot instantiate live adapter; mode mismatch fails closed; live requires explicit gated arming. |
| E12 P2 | Build instrument registry and normalized market-data adapters for crypto, gold, silver, WTI, Brent, S&P 500 and SENSEX | D3 | Every instrument record includes venue IDs, class, currency, units, precision, multiplier, sessions, calendar, data/tradability flags and freshness. Unsupported combinations are rejected. |
| E13 P2 | Extract versioned pure strategy contract; retain RSI and MA as initial implementations; add closed-bar cursor/idempotent signal evaluation and regime context | D3,D6 | Same input bars/config/clock yields same signals; duplicate bar cannot generate duplicate intent; incomplete candle is excluded. |
| E14 P2 | Build historical backtest runner using same strategy/risk interfaces and deterministic simulated broker | D3,D5,D6,D7 | Reproducible run stores config/data hashes; fees, slippage, funding/roll/session assumptions explicit; no live adapter reachable. |
| E15 P2 | Build paper broker/account ledger and order/fill simulation; implement target/trailing/partial profit policies on normalized positions | D4,D5,D7 | Paper orders alter only paper ledger; exits handle partial fills and never exceed remaining position. |
| E16 P2 | Strategy catalog and research validation protocol for 15 families and 50 market candidates | D3,D6,D7 | Each candidate has hypotheses, market/data requirements, parameter bounds, benchmark, costs, walk-forward/out-of-sample protocol and no profitability claim without evidence. |
| E17 P2 | Rebuild frontend instrument/strategy/order/risk/portfolio screens from typed contracts; label data source and execution mode | D2,D3,D5,D6,D8 | No mock chart data in trade UI; all state transitions/errors accessible and consistent; venue support explicitly displayed. |
| E18 P3 | Add CI secret scanning, API/adapter contract suites, lifecycle chaos fixtures, responsive/accessibility checks and API documentation | E01–E17 incremental | CI blocks secret regressions and contract/security failures; no production credentials used in tests. |
| E19 P3 | Retire commented duplicate implementations, consolidate overlapping indicator/data clients, remove stale generated artifacts as build policy permits | Stable replacement modules | One supported implementation per responsibility and reproducible build artifacts. |

## 3. Production release blockers and security containment

### Blockers

1. **P0 secret compromise:** U05 verified a hardcoded encryption key in `predator/src/utils/crypto.ts:3-8` and secret logging at `predator/src/index.ts:27-29`. Remove both, rotate key and exchange credentials, and inspect logs/history with restricted secret-safe tooling.
2. **P0 unauthenticated execution surface:** test order route is mounted without auth (`predator/src/index.ts:63`, `src/routes/testdelta.routes.ts:25-60`). Remove or gate and demonstrate zero adapter calls for unauthorized requests.
3. **P1 historical secret exposure:** `.env` was committed then deleted in latest backend commit. Do not assume deletion is containment. Revoke values potentially present and full-history scan; no historical contents are included in this report.
4. **P1 execution mode not isolated:** Delta testnet is hardcoded in some adapters while manual/custom execution paths differ. No persisted bot mode. Define enforced server-side separation before any live rollout.
5. **P1 unsafe contract sizing:** Delta code assumes a fixed multiplier/BTC conversion (`predator/src/exchanges/delta.ts:74-99`), not a verified per-product contract model. Reject live trading until product metadata controls units/precision.
6. **P1 user isolation:** bot runner credential query uses `userId`, while active credential connect/schema use `authId` (`services/orderExecutor.ts:38-41`, `models/ExchangeCredential.ts:67-100`). Public test endpoint accepts caller userId. WebSocket has no auth/ownership checks (`ws/wsServer.ts:21-50,70-90`).
7. **P1 duplicate/unknown execution:** generic retry wraps `createOrder` (`services/orderExecutor.ts:73-76`, `utils/retry.ts:3-34`); polling returns original order after unknown/disappearance/timeout (`orderExecutor.ts:111-131`). No idempotency or reliable fill-state gate.
8. **P1 concurrency and recovery:** process-local manager, no durable lease or venue state reconciliation (`Bot/botManager.ts:1808-1863`).
9. **P1 risk and accounting:** no verified deterministic loss/exposure/leverage guard or live protective SL/TP; simple P&L omits costs and may use Binance price regardless of venue (`Bot/tradingBot.ts:491-516,637-675`).
10. **P1 strategy intent mismatch:** Custom/PineScript accepted by UI but mapper forces RSI (`BitbotUI/client/src/components/trading/CreateBotModal.tsx:97-145`, `predator/src/Bot/botMapper.ts:1881-1900`). Reject unsupported strategy IDs.
11. **P1 route/API and status gaps:** frontend calls missing portfolio/close/disconnect paths; status enum mismatch; several hardcoded origins. Do not present missing data as zero or execution as successful.

### Containment requirements

- Suspend/disable all order routes until security controls and mocked regression criteria above pass. This is a recommendation from audit evidence, not an operational action taken.
- Rotate exchange credentials and master/encryption key; limit access to old logs and Git history. Do not paste secrets into issues or reports.
- Ensure test/sandbox credentials are distinct from live and least-privileged. Remove withdrawal permissions where venue supports permission scoping.
- Use an explicit live arming control with allowlisted account/venue/instrument, operator audit, limits and kill switch.
- Enforce ownership server-side for every REST object lookup and WebSocket subscription. Browser route guards and localStorage are not security controls.

## 4. Existing component disposition

| Disposition | Existing components | Rationale / future boundary |
|---|---|---|
| Retain | Indicator math helpers (`predator/src/utils/indicatorTechnicalCalculation.ts`), Candle shape (`services/fetchCandles.ts`), RSI/MA research logic, market-analysis cards, chart/timeframe/indicator controls, TanStack Query primitives | Useful primitives after deterministic fixtures, data provenance, schema and coverage improvements. These are not validated trading strategies by themselves. |
| Refactor | `Bot/tradingBot.ts`, `Bot/botManager.ts`, `Bot/botMapper.ts`, `services/orderExecutor.ts`, `services/tradeExecutor.ts`, `exchanges/*`, `TradeLog` | Split pure strategy/risk evaluation from durable execution lifecycle. Normalize adapters and persisted intent/order/fill/position entities. |
| Refactor | Frontend `config.ts`, API sources/hooks, `CreateBotModal`, portfolio and active-trades UI, `useBotWs` | Single typed API client, instrument catalog, explicit environment/mode, auth and error states. |
| Replace | `utils/crypto.ts` key handling and current exchange-credential key management; signature/raw response logging | KMS/secret-provider based envelope encryption and redacted telemetry. Preserve data through controlled rotation. |
| Replace | Current ambiguous retry/fill polling semantics and simplistic position/P&L accounting | Idempotent order state machine, fill ledger, reconciliation and canonical accounting. |
| Replace | Static trading chart sample series and hardcoded symbol arrays | Provider-backed data with freshness and venue/instrument metadata. |
| Retire | Unauthenticated `testdelta` order endpoint and commented legacy routes/implementations | Remove public order bypass and reduce confusion after migration. |
| Retire or disable | Custom/PineScript UI path until sandboxed interpreter/compiler and risk policy exist | Prevent silent substitution of RSI for requested strategy. |
| Evaluate | CCXT plus custom Delta/Bybit/Binance wrappers; duplicate chart libraries and overlapping data/indicator modules | Keep only adapters that pass conformance and security tests; choice depends on required venue capabilities, not library presence. |

## 5. Cross-repository dependencies and unresolved decisions

### Dependencies

- **Identity/auth:** auth provider’s `Bitbot1` project claim, Predator JWT middleware, per-user credential records and websocket auth must be migrated together with TradeAstra project identity.
- **API contract:** frontend uses endpoints that Predator lacks (`/portfolio`, `/trades/:id/close`, `/exchange/disconnect`, `/expert-picks`). Decide whether to implement, remove UI, or designate another service before UI integration.
- **Instrument model:** UI symbol arrays, backend provider aliases, Delta product IDs, sizing and risk need one versioned instrument source.
- **Execution/mode contract:** UI must render server-authoritative mode and order states; frontend cannot select or enforce safety mode alone.
- **Strategy contract:** UI strategy IDs/config schemas must match the backend registry; existing mapper currently hardcodes RSI.
- **Realtime:** client URL must target Predator API host `/ws`; server must scope data to authenticated owner and provide stable event schemas.
- **Testing:** frontend/back API contracts, order state, security and lifecycle tests should use mocks. No account credentials in CI.

### Unresolved decisions (evidence absent, not inferred)

1. Which data vendor and executable venue will support gold, silver, WTI/Brent, S&P 500 and SENSEX, including licensing, market hours, rolls and corporate actions?
2. Will Delta be limited to verified crypto/derivative products, or which specific asset contracts are genuinely supported? Product-by-product metadata and account permissions are unverified.
3. Which broker candidates, including Upstox, support required market data, order types, idempotency, paper/sandbox and position reconciliation? Do capability diligence before selection.
4. What database/queue/worker topology and deployment single-writer or lease model will own bot execution?
5. What exact live enablement, approvals, kill-switch authority, limits and operational response are required?
6. Which accounting convention handles fees, funding/borrow, FX, futures rolls, dividends and tax reporting?
7. Which strategy family/candidate is prioritized for competition MVP? No candidate has independently validated profitability evidence.
8. What are user/portfolio boundaries, tenancy model and realtime event retention requirements?

## 6. Competition MVP boundary

**Proposed scope, subject to Stage 2 planning:** a research-first vertical slice using one verified crypto instrument and one venue/data source, with historical replay, a deterministic paper broker, one transparent baseline strategy (RSI or MA crossover), instrument metadata, order/fill ledger, closed-bar processing, simple fees/slippage, basic max-position and max-loss controls, and reproducible results. UI should show data provenance, paper-only mode, signal rationale, fills, equity curve and drawdown. No live execution in competition MVP.

**Explicit exclusions:** profitability claims, 50 candidates as production strategies, simultaneous multi-asset portfolio allocation, unsupported PineScript, unverified Upstox/brokers, real-money order routes, leveraged products without verified liquidation/margin models, automated live profit booking and unsupported metal/oil/index execution. Add asset classes only after product, data, calendar, sizing and risk acceptance criteria pass.

## 7. Understand-stage evidence index U01–U06

| Evidence | Location | Coverage / status |
|---|---|---|
| U01 baseline | `docs/codex-evidence/01-understand/U01-baseline.md` | Backend and frontend commit SHAs. |
| U02 backend audit | `docs/codex-evidence/01-understand/U02-backend-audit.md` | Predator architecture, routes, exchanges, strategies, lifecycle, risk, models and findings. |
| U03 frontend audit | `docs/codex-evidence/01-understand/U03-frontend-audit.md` | BitbotUI architecture, pages, calls, security, mock/hardcoded functionality, target UI. |
| U04 integration audit | `docs/codex-evidence/01-understand/U04-integration-audit.md` | Cross-repository API contracts, lifecycle, gaps and backlog. |
| U05 trading/security audit | `docs/codex-evidence/01-understand/U05-trading-security-audit.md` | Credential/history review, order risks, threat model and release checklist. |
| U06 consolidated baseline | `docs/codex-evidence/01-understand/U06-consolidated-findings.md` | This deduplicated authoritative baseline, target matrix, backlog and planning boundaries. |

**Model/session metadata:** The current session identifies the active model as `gpt-6-luna`. Prior session records in the available conversation identify `gpt-6-luna` for the U05 turn, but do not expose complete per-task model metadata for U01–U04. No reasoning-effort metadata or stable session reference identifiers for U01–U05 are available in the evidence set. These fields are therefore **unavailable and intentionally not inferred**. U06 itself was produced in the current session; reasoning effort/session ID were not exposed.

### Baseline commit SHAs

- Predator backend: `c499ccb1070022f66f8c02cb88fb065fdc645c32`
- BitbotUI frontend: `04d08dba1c54c1d504f350f6247a55dedf2ffb9f`
- Evidence history before U06: `ad53eb8da4f27e1087fa23494da720897590e6b5` on `codex/stage1-u04-integration-audit`.

## 8. Stage 2 readiness

**Ready to enter Stage 2: Plan, with explicit carry-forward gates.** The evidence is sufficient to plan sequencing, MVP boundary, architecture seams, acceptance tests and risk containment. It is not evidence of production trading readiness. Stage 2 should prioritize P0 containment and P1 safety/identity/order correctness before feature expansion. No strategy profitability or production venue capability should be assumed.
