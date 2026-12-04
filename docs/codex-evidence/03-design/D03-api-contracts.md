# D03 · Canonical HTTP and frontend integration

Proposed contract v1.0.0, based on D02 at `dbd394947e8486d7a552db813e3a728f0c4d23de`. Predator owns the [OpenAPI document](D03-openapi.yaml) and its local [Draft 2020-12 schema bundle](D03-contracts-v1.schema.json). The adjacent [stream protocol](D03-event-contracts.md), [adapter ports](D03-integration-ports.md) and [fixture pack](D03-contract-fixtures.md) share the same types. UX01 is provisional input pending visual design approval. A contract listed here is a design target. Endpoint availability, verified studies and provider eligibility must come from implemented, reviewed evidence.

## Authority and identity

The same-origin browser backend starts an authorization-code flow at /auth/login, binds state, nonce, PKCE verifier, approved callback and short expiry to the initiating browser, exchanges the one-time code server-side and checks issuer, audience, signature, expiry and nonce. Only a fixed local return route is allowed. Denied consent or invalid callback returns a sanitized login error. Issue an opaque Secure, HttpOnly, SameSite=Lax, Path=/ __Host-ta_session cookie with no Domain attribute. Keep issuer tokens and session store inaccessible to JS. Serve private replies with Cache-Control: no-store. Keep CSRF token in memory and bind it to the current session revision. Validate Origin and CSRF token for every authenticated non-GET operation, including socket ticket issuance. Reject cross-origin credentialed calls by default. Scrub auth callback query strings, ticket frames, enrollment handles and headers from logs.

Sessions have server-enforced idle and absolute expiry. Renewal rotates the cookie and CSRF token atomically, invalidates the old session and preserves absolute expiry. A racing tab gets 401 and rereads the session through the shared same-origin login flow. On logout revoke immediately and close sockets. Tenant switch checks current membership, rotates session, invalidates tickets, socket subscriptions, snapshots and prior scoped cursors. On auth/role changes stop private delivery and invalidate cached data. Identity migration from the legacy project needs a separately verified issuer/subject mapping before cutover. Display branding has no authority over this mapping.

Resolve tenant from session and mode/account from path and verified grant. All account reads/writes require the operation permission plus active account grant. Private run/operation/snapshot IDs also resolve through tenant, member and resource grants. Tenant members see only authorized objects. Tenant-admin role changes cannot elevate beyond the actor's delegated grant or alter another tenant. Public catalogue entries still require entitlement and active mode. Resolve a connection to the canonical account before acting. The beta link command consumes a short-lived handle from an approved server-side enrollment process bound to owner, provider, tenant, mode and verified account. Raw credentials and arbitrary callback/adapter URLs have no place in these payloads. Surface sandbox linking only after D04/D06 approve that flow.

## Commands, errors and projections

Use the relative server base /api/v1. Headers and route-specific permissions appear in OpenAPI. Every 202 response includes an Operation and Location for polling. A successful operation reports its command effect: a request to start may set desired running while runtime remains starting, and creation of an order intent can succeed before venue acknowledgement. Follow the linked order, confirmed fills and reconciliation state. A rejected risk decision can yield a failed operation with reason. UNKNOWN is a visible state requiring reconciliation. Disconnect success requires confirmed flat/no working orders or verified, accepted external handoff. A lost connection alone produces a blocked/unknown outcome.

Validate structure, strict formats, sizes and known keys before admitting work. Validate canonical strings again against D02 ranges, currency quantum, signed 64-bit limits, lot/tick grid and immutable spec revision. API decimals use base-10 strings with up to 20 integer and 18 fractional digits. For identity hashing normalize negative zero to zero, trim fractional trailing zeros, and canonicalize key ordering. Reject exponent notation, non-finite numbers, overflow, unknown strategy/config fields and ineligible instruments. Preserve source precision in the financial ledger. Validate parameter descriptors by version using allowlisted keys, kinds, ranges, units and choices. Treat price sign according to product terms. A nonpositive inverse-contract price is invalid.

For effectful commands use the scoped Idempotency-Key. Store canonical request hash (including semantic headers, resource and version), outcome/operation ID and outbox in the same authoritative transaction. Serialize by account for financial writes. After authentication/authorization, check for a stored result **before** version checks on replay. Same hash returns the same operation/location or created watchlist. Reused key with changed hash yields 409. A bounded client poll respects Retry-After. Retry safe reads with jitter. A lost write response can be recovered with the unchanged key. Automatic venue resubmission is outside this protocol. Retain dedup keys through recovery/replay horizon and permanent financial business identity afterward.

If-Match carries a quoted decimal resource version. Read it from the indicated account, bot or watchlist (ETag or equivalent returned version). A missing required version yields 428 and a changed version yields 412. Re-preview on version changes. Emergency pause skips If-Match so stale dashboards can still fence new exposure. It remains authenticated, scoped, audited and idempotent. Cancellation preserves capital until terminal reconciliation. Bulk cancel preserves protective orders. Flatten separately checks grant, free attributed lots, hedge leg, reservations, price freshness and venue reduce-only semantics. A client cannot remove protection with the bulk cancel route.

| HTTP | Problem code examples | Caller behavior |
|---|---|---|
| 400 / 422 | invalid_schema, invalid_units, unsupported_combination | Show issues with JSON Pointer, reason and corrective action. Empty pointer means whole document. |
| 401 / 403 / 404 | session_expired, permission_denied, resource_not_found | Clear revoked scope. Use indistinguishable 404 for opaque resources outside grants. Return 403 only when existence is already authorized. |
| 409 / 410 / 412 / 428 | key_conflict, invalid_state, cursor_expired, stale_revision, precondition_required | Fetch fresh state/snapshot. Expired preview or handoff requires new proof. Result queried before completion gives 409. |
| 429 / 503 | quota_exceeded, temporarily_unavailable | Retry-After in seconds and correlation ID. Bound concurrency by tenant/principal/account, expensive research and market-data entitlement. Reserve control/reconciliation capacity. |
| 500 | internal_error | Show correlation ID. Server retains redacted diagnostics. Never infer empty results after failure. |

Cursors are opaque authenticated tokens bound to tenant/member grant, mode/account, resource, normalized filters, sort order, expiry and optional pinned snapshot. Reject tampering/scope changes. Default page 50, max 200. Lists use a stable keyset (e.g. fill occurredAt then fillId descending). Absence of nextCursor means exhausted. Live mutations use stream updates or a new snapshot. The shell overview reads account projections in a single consistent snapshot with asOf and account sequence. A cross-account display may sum eligible comparable valuations with dated FX and missing-data indicators. D02 enforces risk only within each canonical account.

## UX01 workflow criteria

| Surface | Contract behavior |
|---|---|
| Shell and command center | Session → account list → one overview query on entry/scope change. Overview carries mode, account, connection health, quote provenance, equity, P&L, bot count, unknown orders and protection. Fetch detail pages on demand. |
| Search and Strategy Marketplace | Search by category/query and page. Intersect verified capability revision, entitlement, product terms and account-specific eligibility. Render parameter controls from versioned descriptors. A study identifies period, metric unit, costs, config, timeframe, instrument, method and review evidence. Missing studies produce an empty evidence list. Never infer expected returns from a family name or simulated curve. |
| Alpha Lab | Submit BACKTEST-only experiment, follow operation to run, poll progress or subscribe, cancel at checkpoint. Read result and trade history with grants. Pin benchmark and cost assumptions, data/run/result hashes. Compare equity, benchmark and drawdown on aligned timestamps. |
| Automation Studio | (1) choose granted mode/account, (2) select eligible spec, (3) choose eligible strategy/version and parameters, (4) set policy and budget, (5) request server preview, (6) confirm valid preview with account version. Preview never reserves funds. Bind preview ID/hash to tenant, account, mode, actor, bot if editing, canonical draft and revisions. Reject expirations, replay with changed inputs and policy/capability drift. Creation returns stopped. Start is a separate command with fresh risk checks. An edit requires a stopped bot and its revision. |
| Charts and monitoring | Link chart, signals and confirmed execution annotations using spec, source, timeframe, quote currency and UTC window. Open bars are display-only. Closed-bar evaluation continues independently from protective monitoring. Bound /analysis and bars range by requested timeframe, reject oversized windows with permitted range. Show annotation and signal as different facts. |
| Data states | Loading is a local pending request. A successful empty collection is items: []. Zero requires a known measurement. Unavailable/undefined money carries reason and no value. Stale values carry their observation time. Show provenance independently from freshness (simulated data may be fresh). Unsupported operations yield structured reasons. LIVE cannot be selected. |
| Account operations | Require deliberate, separately labelled pause, cancel, flatten and disconnect actions. Show accepted vs terminal state, protected orders, unresolved orders and supervision status. A bot action never implies liquidation of the entire shared account. |

## Deployment slices and compatibility

Slice enables one labelled/verified product, one registered simulator, one Trend Rider configuration, essential bot control, paper account and isolated replay with ledger/trace. Slice-tagged operations define the relevant contracts. Seeded catalog, scoped test sessions and bounded one-page results suffice for its fixtures. Activate storage by feature path. Competition adds four foundational families across five labelled market categories, richer analysis, discovery, watchlists and scoped operator flows. Full strategy qualification and all D02 relations are independent milestones. Beta adds a separately verified sandbox connection lifecycle. Optional notifications, tenant administration UI and AI advice can be feature-gated; operational authorization, incident controls and critical alerts remain baseline requirements. No LIVE capability or credential-backed development operations.

Use the versioned source bundle for an offline OpenAPI bundle, generate a pinned TypeScript fetch client into the frontend dependency build, wrap it with one same-origin query/cache layer, and use compiled 2020-12 validators at HTTP, adapter and WS boundaries. Wire types preserve string decimals and tagged unions. Cache keys include tenant/session revision, mode, account, resource and filters. Clear scoped cache before rendering a switched session. Coordinate a schema/fixture release, regenerate and diff clients, typecheck consumers and validate old/new examples before deploy. Do not edit generated types by hand. Existing U04 /bots auto-start, hardcoded provider/history URLs, direct manual executor, global sockets and missing close/disconnect/portfolio calls require explicit coordinated cutover. Keep safe analysis reads behind compatibility adapters until parity. Retire unsafe routes independently of UI rollout.

Contracts are pinned by major path and immutable bundle revision. With strict object validation, even adding a wire property can break an existing reader. Keep returning the negotiated old shape, deploy tolerant/new consumers before switching, or introduce a new media/subprotocol version. Changes to enum, unit, nullability, authority or idempotency semantics require explicit compatibility review and version negotiation. Publish deprecation and retirement windows after measuring active clients. An unknown variant yields unsupported with resync/reload guidance. Never map it silently to a supported enum.

## Endpoint-to-workflow index

Stages denote intended availability, subject to server feature and capability checks. Permissions are evaluated with the scope checks above.

| Operation ID | Route relative to /api/v1 | Stage | Required authority | Frontend action |
|---|---|---|---|---|
| `beginLogin` | GET `/auth/login` | slice | `public` | Begin same-origin identity-provider sign-in |
| `finishLogin` | GET `/auth/callback` | slice | `public` | Complete code exchange and redirect to the application |
| `getSession` | GET `/session` | slice | `authenticated` | Read active principal and anti-forgery token |
| `renewSession` | POST `/session/renew` | slice | `authenticated` | Rotate session and expiry |
| `endSession` | POST `/session/revoke` | slice | `authenticated` | End current session and close subscriptions |
| `listTenants` | GET `/tenants` | slice | `authenticated` | List authorized organizations |
| `switchTenant` | POST `/session/tenant` | slice | `authenticated` | Activate membership and rotate session |
| `listMembers` | GET `/members` | extension | `tenant.admin` | List tenant members |
| `listRoles` | GET `/roles` | extension | `tenant.admin` | Discover tenant roles and permissions |
| `changeRole` | POST `/admin/role-changes` | extension | `tenant.admin` | Audit and apply an authorized role assignment |
| `getOperation` | GET `/operations/{operationId}` | slice | `operation.read` | Poll command outcome and affected resource |
| `listProviders` | GET `/modes/{mode}/providers` | slice | `catalog.read` | Discover approved provider registrations |
| `listCapabilities` | GET `/modes/{mode}/capabilities` | slice | `catalog.read` | Filter eligible provider products and limitations |
| `listAccounts` | GET `/modes/{mode}/accounts` | slice | `account.read` | Select a granted account in this mode |
| `getAccount` | GET `/modes/{mode}/accounts/{accountId}` | slice | `account.read` | Read canonical account and concurrency version |
| `listConnections` | GET `/modes/{mode}/accounts/{accountId}/connections` | slice | `account.read` | Show connection health and lifecycle |
| `linkConnection` | POST `/modes/{mode}/accounts/{accountId}/connections` | beta | `connection.manage` | Bind verified sandbox enrollment to canonical account |
| `disconnect` | POST `/modes/{mode}/accounts/{accountId}/connections/{connectionId}/disconnect` | beta | `connection.manage` | Drain account and verify flat inventory or handoff |
| `findInstruments` | GET `/modes/{mode}/instruments` | slice | `catalog.read` | Search multi-asset instrument catalogue |
| `listWatchlists` | GET `/modes/{mode}/watchlists` | competition | `watchlist.read` | List member watchlists |
| `getWatchlist` | GET `/modes/{mode}/watchlists/{watchlistId}` | competition | `watchlist.read` | Read watchlist version |
| `createWatchlist` | POST `/modes/{mode}/watchlists` | competition | `watchlist.write` | Create a personal watchlist |
| `replaceWatchlist` | PUT `/modes/{mode}/watchlists/{watchlistId}` | competition | `watchlist.write` | Replace the selected instruments |
| `readBars` | GET `/modes/{mode}/bars` | slice | `market.read` | Read bounded chart history with quality and provenance |
| `listIndicators` | GET `/modes/{mode}/indicators` | competition | `market.read` | Discover supported indicator units and warm-up |
| `readAnalysis` | GET `/modes/{mode}/analysis` | competition | `market.read` | Synchronize indicators, signals and chart annotations |
| `listStrategies` | GET `/modes/{mode}/strategies` | slice | `strategy.read` | Browse strategy families and evidence |
| `getStrategy` | GET `/modes/{mode}/strategies/{strategyVersionId}` | slice | `strategy.read` | Read immutable version and parameter descriptors |
| `getEligibility` | GET `/modes/{mode}/accounts/{accountId}/strategies/{strategyVersionId}/eligibility` | slice | `account.read` | Check exact instrument and strategy eligibility |
| `submitBacktest` | POST `/backtests` | slice | `research.run` | Allocate isolated BACKTEST wallet and enqueue experiment |
| `getRun` | GET `/backtests/{runId}` | slice | `research.read` | Read research progress and run scope |
| `cancelRun` | POST `/backtests/{runId}/cancel` | slice | `research.run` | Request cancellation at a checkpoint |
| `getRunResult` | GET `/backtests/{runId}/result` | slice | `research.read` | Page aligned equity, benchmark and drawdown samples |
| `getRunFills` | GET `/backtests/{runId}/fills` | slice | `research.read` | Inspect simulated trade history |
| `previewBot` | POST `/modes/{mode}/accounts/{accountId}/bot-previews` | slice | `bot.manage` | Validate configuration, policy and indicative risk |
| `confirmBot` | POST `/modes/{mode}/accounts/{accountId}/bots` | slice | `bot.manage` | Consume valid preview and create a stopped bot |
| `listBots` | GET `/modes/{mode}/accounts/{accountId}/bots` | slice | `account.read` | Page account bots |
| `getBot` | GET `/modes/{mode}/accounts/{accountId}/bots/{botId}` | slice | `account.read` | Read configuration and desired and runtime state |
| `replaceBotConfig` | POST `/modes/{mode}/accounts/{accountId}/bots/{botId}/configuration` | slice | `bot.manage` | Apply scoped preview to a stopped bot |
| `setBotState` | POST `/modes/{mode}/accounts/{accountId}/bots/{botId}/lifecycle` | slice | `bot.manage` | Request start, pause or stop |
| `getOverview` | GET `/modes/{mode}/accounts/{accountId}/overview` | slice | `account.read` | Read one consistent command-center and shell snapshot |
| `getPortfolio` | GET `/modes/{mode}/accounts/{accountId}/portfolio` | slice | `account.read` | Read scoped balances and valuation |
| `listPositions` | GET `/modes/{mode}/accounts/{accountId}/positions` | slice | `account.read` | Inspect positions by instrument and net or hedge leg |
| `getAttributedPnl` | GET `/modes/{mode}/accounts/{accountId}/bots/{botId}/pnl` | slice | `account.read` | Read fill-attributed bot performance |
| `listOrders` | GET `/modes/{mode}/accounts/{accountId}/orders` | slice | `account.read` | Page order history |
| `listFills` | GET `/modes/{mode}/accounts/{accountId}/fills` | slice | `account.read` | Page confirmed executions and child allocations |
| `submitIntent` | POST `/modes/{mode}/accounts/{accountId}/order-intents` | competition | `order.create` | Submit a manual intent to account risk and reservation |
| `getRiskPolicy` | GET `/modes/{mode}/accounts/{accountId}/risk/policy` | slice | `account.read` | Read effective account limits |
| `listRiskDecisions` | GET `/modes/{mode}/accounts/{accountId}/risk/decisions` | slice | `account.read` | Inspect account policy decisions |
| `listReservations` | GET `/modes/{mode}/accounts/{accountId}/risk/reservations` | slice | `account.read` | Inspect monetary and exit-lot reservations |
| `getProtection` | GET `/modes/{mode}/accounts/{accountId}/risk/protection` | slice | `account.read` | Read current coverage and source age |
| `pauseAccount` | POST `/modes/{mode}/accounts/{accountId}/emergency-pause` | slice | `risk.pause` | Fence new exposure and continue protection monitoring |
| `cancelOrder` | POST `/modes/{mode}/accounts/{accountId}/orders/{orderId}/cancel` | slice | `order.cancel` | Request one scoped order cancellation |
| `cancelOpenOrders` | POST `/modes/{mode}/accounts/{accountId}/cancel-open-orders` | competition | `order.cancel` | Cancel scoped working entries and preserve protective orders |
| `flattenPosition` | POST `/modes/{mode}/accounts/{accountId}/flatten` | competition | `position.flatten` | Request explicitly authorized reduce-only position closure |
| `getFlightRecorder` | GET `/modes/{mode}/accounts/{accountId}/audit` | slice | `audit.read` | Page sanitized decisions and operations |
| `listNotifications` | GET `/notifications` | extension | `notification.read` | Read private delivery inbox |
| `getAdvice` | POST `/modes/{mode}/accounts/{accountId}/advice` | extension | `advice.read` | Request optional advisory proposal |
| `issueTicket` | POST `/ws-tickets` | slice | `authenticated` | Issue single-use short-lived socket ticket |
| `createSnapshot` | POST `/snapshots` | slice | `stream.read` | Pin authorized stream snapshot and resume cursor |
| `getSnapshotPage` | GET `/snapshots/{snapshotId}` | slice | `stream.read` | Read a bounded page of pinned initial state |
| `getAnnotations` | GET `/modes/{mode}/accounts/{accountId}/chart-annotations` | competition | `account.read` | Overlay only scoped confirmed entry and exit facts |
| `listHandoffs` | GET `/modes/{mode}/accounts/{accountId}/connections/{connectionId}/handoffs` | beta | `connection.manage` | Select an independently verified external supervision receipt |

The additive [Expert Picks profile](D06-B-R-contract-refinements.md) specifies scoped REST reads, subscriptions, previews and internal facts. Competition clients poll the authorized inbox.
