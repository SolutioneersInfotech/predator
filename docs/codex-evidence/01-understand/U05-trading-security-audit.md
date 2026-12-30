# U05 — Trading-engine and security audit

**Backend snapshot:** Predator `c499ccb1070022f66f8c02cb88fb065fdc645c32`  
**Frontend snapshot:** BitbotUI `04d08dba1c54c1d504f350f6247a55dedf2ffb9f`  
**Context:** U01–U04 evidence in this directory.  
**Method:** static inspection of both checked-out source trees and Git history metadata. No historical secret values were opened or reported. No live/test accounts were accessed, no orders executed, and no executable tests were run.

## Confirmed release assessment

**Do not release this code to a trading environment until P0/P1 items are resolved and tested.** The most severe verified issues are (1) encryption key hardcoded in source, (2) encryption key logged during startup, (3) `.env` is present in repository history, (4) Delta signing data/signature logged, (5) unauthenticated test order endpoint, and (6) bot credential lookup queries a field not present in the active credential schema. The key exposure and unauthenticated order path are treated as P0 per instruction. Historical `.env` presence means deleting it from the current tree does not revoke credentials. Secret values are intentionally omitted.

## Severity definitions

- **P0:** immediate secret compromise or unauthenticated order/execution path. Release blocking.
- **P1:** trading correctness, cross-user isolation, duplicate execution, environment separation or risk-control failure that can cause unauthorized or materially incorrect trading. Release blocking.
- **P2:** important robustness/correctness gap requiring completion before scaled production use.
- **P3:** maintainability, monitoring or lower-impact defense-in-depth gap.

## Findings

### P0 — Encryption key embedded in source

**Verified.** `predator/src/utils/crypto.ts:3-8,14-32` defines the AES-256-GCM key as a source literal, while the validation error says it must come from environment. Every encrypted exchange credential is recoverable by anyone with source/repository access. A later environment key does not override this literal. The key is deliberately not reproduced here.

**Impact:** Exchange credential confidentiality is defeated; rotation/decryption is coupled to code and deployments. Given public repository visibility in repository metadata, assume compromise until proven otherwise.

**Remediation:** Remove key from source, load it from a managed secret/KMS, fail closed at startup, support key versioning/rotation and re-encryption. Revoke/rotate all exchange credentials encrypted under the exposed key. Treat historical copies as compromised.

**Regression acceptance:** repository secret scan finds no key-like literal; unit tests inject key provider and verify AES-GCM round-trip, tamper rejection, missing-key startup failure and old/new key migration using synthetic fixtures only.

### P0 — Master key printed during startup

**Verified.** `predator/src/index.ts:27-29` logs the master-key environment value. Current source also has a hardcoded key in crypto utility as above.

**Impact:** Any log reader, log sink or retained backup can obtain material used to decrypt stored exchange secrets.

**Remediation:** Remove secret logging, review log retention/access, rotate key and affected exchange keys. Add structured redaction as defense in depth.

**Regression acceptance:** bootstrap test with a sentinel fake key asserts captured logs contain neither sentinel nor key field; CI secret-log scan passes.

### P0 — Unauthenticated order placement endpoint

**Verified.** `predator/src/index.ts:63` mounts test routes without auth. `predator/src/routes/testdelta.routes.ts:25-67` exposes POST `/api/test/test-delta-order`, accepts caller-supplied `userId`, product ID, side, size and optional price, then calls `executeOrderForUser` at lines 48-60. The endpoint does not validate caller ownership or authenticate. `tradeExecutor.ts:8-15` retrieves credentials using the supplied identity. Despite “test” naming, the call reaches the same credential-backed order dispatcher.

**Impact:** An unauthenticated caller who knows/guesses a user ID and product details can attempt order placement using that user’s stored exchange credentials. Testnet routing is not a security boundary for an endpoint mounted in the app.

**Remediation:** Remove endpoint from production build or require authenticated identity derived only from JWT, explicit sandbox credentials/environment, strict schema and allowlist, and no production execution capability. Do not accept userId as authority.

**Regression acceptance:** unauthenticated request gets 401/404 and exchange adapter mock receives zero calls; authenticated user A cannot submit for user B; production config cannot mount sandbox test routes.

### P0 — Exchange credentials appeared in Git history

**Verified metadata, values not inspected.** `git log --all --name-status` shows `.env` added at commit `988e9c4f35b2e0dd652af4e80dcdab3f83a2414d`, modified in later commits, and deleted at current `c499ccb1070022f66f8c02cb88fb065fdc645c32`. This audit did not read historical file contents.

**Impact:** Deletion from HEAD does not remove historical objects. Any credentials or keys present in those versions should be treated as compromised.

**Remediation:** Rotate all credentials/config secrets that may have been present; inspect history locally with secret-safe tooling and restricted output. Purge history only under repository owner’s process, recognizing forks/caches may retain copies. Add `.env` to ignore rules and secret scanning/pre-receive checks.

**Regression acceptance:** secret scanner covers full Git history and fails CI on synthetic canary; `.env` stays untracked/ignored; rotation inventory confirmed by owners without putting values in audit output.

### P1 — Delta signatures and credential verification responses logged

**Verified.** `predator/src/services/exchangeVerifiers.ts:63-76` logs signature data and generated signature; `:80-100` logs verification response/error payload. Active Delta order signing also logs signature material and signature in `predator/src/exchanges/delta.ts:26-48`. Older commented code in `controllers/tradecontrollers.ts` includes plaintext credential logging, but commented lines are inactive; active lines 108-165 do not print keys.

**Impact:** HMAC material can expose sensitive request metadata and facilitate replay analysis within timestamp windows; provider responses can contain account details. Logs become an additional sensitive-data store.

**Remediation:** Remove signature/header/body logging and redact provider responses. Log only sanitized event ID, exchange, status code and correlation ID. Restrict and expire existing logs.

**Regression acceptance:** mock logger assertions prove API key, signature, signed payload, balances, order payload and provider error bodies are absent from logs.

### P1 — Bot credential lookup uses legacy owner field

**Verified source mismatch.** Credentials are stored with `authId` (`predator/src/routes/exchange.routes.ts:402-429`, schema `models/ExchangeCredential.ts:67-100`). Bot runner passes `botDoc.authId` as `userId` to `placeOrderAndAwaitFill` (`Bot/tradingBot.ts:469-470,564-570,623-629`), but `services/orderExecutor.ts:38-41` queries `{userId, exchangeName}`. Active schema has no `userId` field. This lookup will not match records created by the active connect flow.

**Impact:** Bot orders fail to locate credentials and bots repeatedly error/retry. Any legacy document containing `userId` could behave differently, creating inconsistent tenant selection.

**Remediation:** Use one canonical owner key and type across bot/order/credential service. Add migration for legacy records; never broaden lookup to an untrusted identifier.

**Regression acceptance:** mock DB contains active authId-only credential and bot order finds only that owner’s credential; cross-user credential lookup test returns none; legacy migration test is explicit.

### P1 — Unclear/mixed Delta testnet and production routing

**Verified.** `predator/src/exchanges/delta.ts:4-6` hardcodes testnet API base for custom REST calls. `predator/src/services/orderExecutor.ts:50-65` forces CCXT testnet URLs. Credential verification base URL is separately defined in `exchangeVerifiers.ts` and must be reviewed alongside target configuration. Manual order path uses `tradeExecutor.ts:47-82` dispatching custom adapters and is separate from testnet-forced CCXT `orderExecutor`. No explicit persisted environment/mode is present in bot schema (`models/BotModel.ts:27-72`).

**Impact:** Different execution paths may send to different environments or verify keys on a different endpoint. The word “test” in route/file names does not establish mode isolation. An environment change or adapter refactor can redirect orders unexpectedly.

**Remediation:** Require explicit server-controlled `BACKTEST|PAPER|SANDBOX|LIVE` account/execution mode. Separate credentials and adapter instances by mode, use distinct allowlisted hosts, require a second live enablement gate and startup assertions. Never allow request payload to choose arbitrary host.

**Regression acceptance:** mocked adapter tests assert each mode maps only to its allowed host/credential namespace; PAPER/BACKTEST reject live adapter construction; LIVE requires explicit enablement; unknown mode fails closed.

### P1 — Retry around order creation can duplicate orders

**Verified.** `orderExecutor.ts:73-76` retries `exchange.createOrder` via generic `retry`. `utils/retry.ts:3-34` retries timeouts, network resets and other errors without checking whether the exchange accepted the first request. No client order id/idempotency key is passed in this call.

**Impact:** If exchange accepted an order but response was lost, retry can submit a second order. This is a direct duplicate exposure risk.

**Remediation:** Use provider-supported idempotency/client order IDs, persist intent before send, reconcile ambiguous timeout by client ID/order history before retry, and distinguish retry-safe reads from non-idempotent writes.

**Regression acceptance:** mock exchange accepts first create but throws timeout; retry flow queries/reuses same client ID and creates at most one exchange order. Verify exactly-once intent state under process restart.

### P1 — Fill polling can treat pending/disappeared/timed-out order as terminal

**Verified.** `orderExecutor.ts:89-131` returns `order` if absent from open/closed lists and returns original order after timeout. It logs pending fills but only returns a closed order as success. `tradingBot.ts:575-610` infers filled amount as `order.filled ?? order.amount`, so an original unfilled order with `amount` may be treated as filled. Buy price falls back to last candle close (`tradingBot.ts:575-576`). Sell requires `average` (`:634-637`).

**Impact:** Bot can record a position that was never filled, miss partial fills, use requested rather than filled quantity, or reset state inconsistently. A timeout is ambiguous and must not become a fill.

**Remediation:** Normalize order state (`pending/partial/filled/cancelled/rejected/unknown`), persist exchange order/client IDs, reconcile authoritative fills, use cumulative filled quantity and weighted average, never substitute requested amount for filled amount, and cancel/reconcile unresolved orders.

**Regression acceptance:** mocked open/partial/closed/cancelled/disappeared/timeout responses assert positions and TradeLog reflect only confirmed fills; no position opens on unknown/pending state.

### P1 — Bot manager has no durable concurrency/ownership lock

**Verified.** Active runners are stored in process-local Map (`predator/src/Bot/botManager.ts:1808-1834`). `resumeAllOnStartup` starts every DB document marked running (`:1853-1863`). No distributed lock or lease is visible. Stop flag and loop live in process (`tradingBot.ts:461-463,523-530`).

**Impact:** Multiple replicas or overlapping start requests can run the same bot concurrently and submit duplicate orders. A crash loses in-memory stop state and may leave persisted status and exchange position divergent.

**Remediation:** Durable per-bot worker lease/heartbeat with atomic claim, unique active-run constraint, idempotent signal/order keys, explicit lifecycle states and startup reconciliation before resume.

**Regression acceptance:** two concurrent managers compete for one bot and only one acquires lease; restart test reconciles outstanding order and position before runner activation; repeated start is idempotent.

### P1 — No confirmed position reconciliation and restart state is insufficient

**Verified.** Runtime persists only `inPosition`, `entryPrice`, last action/cooldown (`tradingBot.ts:480-492`; schema runtime is Mixed in `BotModel.ts:63-70`). Startup reloads bots but not exchange position/order state (`botManager.ts:1853-1863`).

**Impact:** Restart, partial exit, manual intervention or exchange liquidation can leave internal state different from actual exposure; bot may add or fail to close positions.

**Remediation:** Model positions and fills as durable records, reconcile venue positions/orders on startup and periodically, halt on mismatch and require controlled recovery.

**Regression acceptance:** mocked venue state differs from DB and runner remains halted with mismatch event; matching state resumes exactly once; partial position quantities remain accurate.

### P1 — No deterministic loss/exposure/leverage/liquidation protection

**Verified absence in reviewed paths.** Bot config/schema has quantity and thresholds but no typed per-trade risk, leverage, margin, max exposure, daily loss, drawdown or kill switch (`BotModel.ts:27-72`; `botTypes.ts:1919-1938`). Live runner submits configured quantity and only RSI exits (`tradingBot.ts:461-478,561-675`). SL/TP function only returns suggested percentages/history high (`services/sltpCalculator.ts:2151-2175`) and is not used in this loop.

**Impact:** Position size is not derived from bounded loss; liquidation and portfolio concentration are not controlled by this application. UI values cannot enforce backend safety.

**Remediation:** Pure deterministic pre-trade risk evaluator using normalized instrument metadata, account equity/margin, tick/lot, stop distance, existing exposure and market state. Enforce server-side max risk/notional/leverage, daily loss/drawdown and global kill switch before all order paths. Add protective exit confirmation.

**Regression acceptance:** property/boundary tests show rejected requests never reach adapter when any risk limit is exceeded; rounding respects instrument ticks/lots; stale prices or missing equity fail closed.

### P1 — P&L and position accounting are incomplete

**Verified.** Buy logs fill but no fees/PnL (`tradingBot.ts:575-610`). Sell computes `(price-entryPrice)*filled*contractSize` (`:634-662`) without observed fee/funding/slippage/currency conversion or weighted-average entry handling. Unrealized PnL uses Binance last close and quantity (`:494-516`), even when venue/asset may differ.

**Impact:** Reported PnL, win rate and risk limits can materially diverge from realized account equity, especially partial fills, inverse contracts, fees, funding and non-crypto instruments.

**Remediation:** Fill-ledger accounting with fee/currency, contract multiplier, funding/financing, realized/unrealized separation and authoritative venue reconciliation. Use selected venue/instrument price feed.

**Regression acceptance:** synthetic fixtures with partial fills, fees, funding and multiplier produce hand-calculated realized/unrealized PnL; reconciliation matches mock account totals.

### P1 — Cross-user data and WebSocket isolation not established

**Verified risk surface.** Unauthenticated test endpoint accepts caller-supplied userId. Bot REST history routes delegate to controller (`botRoutes.ts:317-326`); ownership must be checked inside controllers. WebSocket server accepts arbitrary bot IDs with no auth (`ws/wsServer.ts:21-50`) and broadcasts to all if no client has any subscription (`:70-90`).

**Impact:** A user can attempt to subscribe to another user's bot events. REST history may disclose another bot’s trades if controller does not scope both botId and authenticated owner. Public test route directly trusts userId.

**Remediation:** Authenticate WebSocket handshake, derive user identity server-side, authorize each bot subscription, always scope history queries by `{botId, userId}`, remove userId body authority, and never broad-broadcast private events.

**Regression acceptance:** user A cannot fetch user B bot history or subscribe to B bot; no-subscription state broadcasts to zero unauthorized clients; unauthenticated socket/REST action is rejected.

### P2 — Delta instrument/contract sizing assumptions are unsafe across assets

**Verified.** `predator/src/exchanges/delta.ts:74-99` converts non-integer size to contracts using a hardcoded multiplier 1000 and BTC terminology; test route hardcodes `BTCUSD` (`testdelta.routes.ts:48-60`). Bot loop normalizes slash by string removal (`tradingBot.ts:465-467`). Product contract size is computed elsewhere but not a generalized instrument catalog.

**Impact:** Contract sizing can be wrong for other products, decimal quantities or inverse contracts; exchange minimums/tick sizes may be violated. Delta derivative support does not establish spot/metals/index support.

**Remediation:** Load market metadata from validated venue catalog, make sizing units explicit (base quantity, quote notional, contracts), use contract multiplier/precision per product, reject ambiguous units and symbols.

**Regression acceptance:** mocked BTC, metal, oil and index instruments with differing lot/multiplier specs produce exact expected contract quantities; unsupported product fails before adapter call.

### P2 — Strategy evaluation may use incomplete candle and repeats signals

**Verified source behavior; provider candle semantics assumption.** `tradingBot.ts:533-560` fetches latest candle/RSI in each four-second loop and does not persist last processed candle/signal ID. RSI function uses closing values through end of fetched array (`:432-455`).

**Impact:** If source includes a still-forming candle, signals can flip intrabar. Re-evaluating same bar can trigger repeated attempts after cooldown or ambiguous order completion. Whether Binance endpoint includes current partial candle depends on request timing/provider.

**Remediation:** Evaluate only closed bars, persist last processed bar timestamp and deterministic signal ID, make one decision per bar, separate signal from order state. Inject clock/data for deterministic replay.

**Regression acceptance:** fixture containing partial candle is ignored; same closed-bar event processed repeatedly emits one order intent; historical replay and live path produce same signal for same data.

### P2 — BACKTEST/PAPER/SANDBOX/LIVE lack isolated modes

**Verified absence in inspected model and execution interfaces.** Bot model has no execution mode or environment field (`BotModel.ts:27-72`). UI/backend expose live credential-based paths. Delta testnet is hardcoded in some code, while other paths use separate adapter implementations.

**Impact:** No enforceable boundary prevents a research or paper workflow from reaching a credentialed exchange adapter; testnet/live assumptions are inconsistent.

**Remediation:** Explicit mode enum persisted on bot and order; separate data/broker adapters and credentials; compile/runtime guard forbidding live gateway from backtest/paper; separate account namespaces and UI labels.

**Regression acceptance:** architecture test proves backtest/paper dependency graph cannot construct live broker; mode mismatch rejects before credentials lookup; sandbox and live host allowlists are tested with mocks.

### P2 — Unsupported strategy is accepted and silently converted

**Verified.** UI sends `strategy_type: Custom` and pineScript (`BitbotUI/client/src/components/trading/CreateBotModal.tsx:97-145`). Backend schema accepts Custom (`predator/src/models/BotModel.ts:41`) but mapper hardcodes RSI (`Bot/botMapper.ts:1881-1900`).

**Impact:** User believes chosen strategy is running while RSI actually trades. This is a material execution-intent mismatch.

**Remediation:** Reject unsupported strategy at API boundary; persist versioned strategy ID and validated parameters. Never silently substitute a live strategy.

**Regression acceptance:** Custom request returns explicit unsupported validation until implemented; supported strategy selection maps to exact strategy evaluator and parameters.

### P2 — Error/status semantics can misrepresent execution state

**Verified.** Bot create catches all errors as 500 (`botRoutes.ts:218-220`); status handler lacks explicit schema validation (`:248-270`). Order executor returns ambiguous original order on timeout/disappearance (`orderExecutor.ts:111-131`). Frontend status type differs from model (`BitbotUI/client/src/sources/bots-source.ts:174-184`; `BotModel.ts:57-61`).

**Impact:** User may see running despite failing credential resolution, unknown order state as success, or invalid state surfaced as generic server error.

**Remediation:** Define lifecycle/order state machines, distinguish rejected/unknown/partial, validate requests and expose safe actionable error codes.

**Regression acceptance:** contract tests cover every allowed/invalid transition and order state; unknown remains non-terminal and cannot mark position filled.

## Trading-engine failure-mode matrix

| Failure mode | Current observed behavior | Severity | Required control / regression test |
|---|---|---|---|
| Key leaked in source/logs/history | Hardcoded encryption key, startup logs env key; `.env` historical | P0 | Rotate/revoke; no secrets in repo/logs; synthetic canary scan |
| Anonymous order request | Test route calls executor without auth | P0 | Reject/no adapter invocation for unauthenticated request |
| Bot credential not found | Bot passes authId but CCXT service filters `userId` | P1 | Same-owner lookup succeeds; cross-user lookup fails |
| Exchange accepts order, response lost | Generic retry resubmits createOrder | P1 | Idempotency key/reconciliation ensures <=1 accepted order |
| Partial fill | Poll logs `filled` but caller may use `amount` fallback | P1 | Position equals cumulative confirmed fills only |
| Order disappears from open/closed lists | Returns original order object | P1 | State becomes UNKNOWN; reconcile, never infer fill |
| Poll timeout | Returns original order object without cancellation | P1 | Persist unknown and reconcile/cancel before next intent |
| Two workers start same bot | Process-local Map only | P1 | Atomic durable lease permits one runner |
| Restart with open position | Restores small runtime snapshot, no venue reconciliation | P1 | Halt until order/position reconciliation completes |
| RSI repeated on same candle | 4s polling, no processed-bar cursor | P2 | One idempotent signal per closed candle |
| Incomplete candle changes signal | Latest candle used; provider may include current bar | P2 | Ignore unclosed bar; fixture test |
| Stop-loss/target breach | Suggested calculator not wired into runner | P1 | Protective exits and simulated breach tests |
| Loss/leverage/exposure threshold | No verified enforcement | P1 | Risk check blocks adapter invocation |
| P&L mismatch | Simplistic entry/exit calculation, no costs; Binance mark for unrealized | P1 | Fill-based accounting fixtures and venue reconciliation |
| Wrong product sizing | Hardcoded multiplier and BTC assumption | P2 | Instrument metadata driven sizing test |
| Paper/backtest reaches live adapter | No mode field/isolation | P2 | Dependency/mode guard test prohibits live adapter |
| Unauthorized WS subscription | No handshake/auth/ownership check | P1 | Cross-user subscribe denied and no broad broadcast |

## Security threat model

| Asset | Threat actor / path | Weakness and evidence | Impact | Controls |
|---|---|---|---|---|
| Exchange API credentials | Anyone with source/history/log access | Hardcoded crypto key `crypto.ts:3-8`; key log `index.ts:27-29`; `.env` tracked history | Decrypt/API account compromise | Rotate all affected keys, KMS-backed versioned encryption, history scan, no secret logs |
| Order authority | Anonymous internet caller | Test endpoint mount and body-supplied userId `index.ts:63`; `testdelta.routes.ts:25-60` | Unauthorized trades | Remove/gate endpoint, derive identity from JWT, server-side mode guard |
| User/bot records | Authenticated user probing IDs | history controller delegation `botRoutes.ts:317-326`; controller scope not proven | Cross-tenant trade/PnL disclosure | Owner-scoped query and negative cross-user tests |
| Private bot events | Any WebSocket client | no auth, arbitrary bot ID subscription, broad fallback `wsServer.ts:21-50,70-90` | Trade/position disclosure | Authenticated socket, per-bot owner checks, no global private broadcast |
| Order integrity | Network timeout/retry | `orderExecutor.ts:73-76`; retry policy `utils/retry.ts:3-34` | Duplicate orders/exposure | Idempotency key, durable intent, query-before-retry |
| Trading state | Process failure/multiple replica | in-memory manager `botManager.ts:1808-1863` | Concurrent orders/stale positions | Durable leases and reconciliation |
| Mode boundary | Misconfiguration/route confusion | Mixed hardcoded testnet and custom adapters | Sandbox/live leakage | Explicit mode, separate credentials/hosts, fail-closed allowlist |

**Trust boundaries:** browser is untrusted; JWT identity must be server-derived; API adapter boundary must normalize venue responses; exchange is external source of order truth; logs and Git history are sensitive-data stores. Client-side route guards do not enforce authority.

## Production release-blocker checklist

Release remains blocked until each item is resolved with evidence:

- [ ] Remove source-embedded encryption key and startup key logging; rotate encryption key and all exchange credentials that could be affected.
- [ ] Review `.env` history with secret-safe tooling and revoke any historical credentials; enable full-history secret scanning.
- [ ] Remove or strongly authenticate/authorize test order endpoint; prove unauthenticated request cannot reach any adapter.
- [ ] Remove HMAC signature/request material and provider response bodies from logs; test redaction.
- [ ] Fix credential owner-field mismatch and add cross-user isolation tests.
- [ ] Ensure all order creation is idempotent across timeout/retry and process restart.
- [ ] Treat unknown/pending/partial/cancelled order states distinctly; account only confirmed fills and reconcile before additional orders.
- [ ] Add durable single-runner lock, lifecycle state machine, startup/external-position reconciliation and kill switch.
- [ ] Enforce deterministic max loss, exposure, leverage/margin and protective exit rules server-side.
- [ ] Calculate P&L from confirmed fills including fees, funding/financing and correct contract multipliers.
- [ ] Explicitly isolate BACKTEST, PAPER, SANDBOX and LIVE credentials/adapters/hosts; demonstrate mocks cannot reach live from non-live modes.
- [ ] Validate supported Delta instruments and contract size/precision from instrument metadata, not BTC assumptions.
- [ ] Process only closed bars with persisted per-bar signal idempotency; verify strategy behavior with deterministic fixtures.
- [ ] Reject unsupported Custom/PineScript strategies rather than silently running RSI.
- [ ] Authenticate and owner-scope all REST history and WebSocket subscriptions; prove cross-user requests fail.
- [ ] Add mocked contract, failure-mode and security regression suites to CI. Do not use production credentials for tests.

## Confirmed findings and remaining assumptions

**Confirmed by source/history metadata:** hardcoded encryption key; master key logging; `.env` was committed and later deleted; Delta HMAC signature data/signature logged; unauthenticated test order path; bot credential lookup uses `userId` while active credential schema/connect flow use `authId`; generic create-order retries; ambiguous order return on timeout/disappearance; process-local bot registry; no verified risk/stop management in runner; simple P&L; no explicit execution-mode field; websocket subscription unauthenticated; custom strategy UI silently mapped to RSI.

**Assumptions requiring owner or integration verification:** historical `.env` may have held live credentials, but contents were deliberately not inspected; actual Delta account permissions and which environments have been used are unknown; external deployment proxies and runtime flags may alter route exposure; provider semantics for current candle and order history were not exercised; bot history controller ownership behavior needs dedicated negative tests. No testnet/live exchange was contacted.
