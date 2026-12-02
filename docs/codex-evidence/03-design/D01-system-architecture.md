# D01 · System architecture

**Design baseline.** Predator governance head `3fffd34cce75c8c36dba57f4d29c02a08a0b8082` and BitbotUI governance head `25e72248d69781959275aae2b3011d4c3c9619b5`. U01 pins the audited application revisions. U02–U05 describe existing code, U06 ranks blockers, P01 defines objectives, the three P02 documents govern candidate research, and P03/P04 govern delivery. This document proposes the target system. Technology rationale and sizing accompany it in [D01 decisions](D01-technology-decisions.md) and [D01 capacity](D01-capacity-model.md).

## Context

```mermaid
flowchart LR
  User[Trader or researcher] --> UI[TradeAstra React UI]
  Ops[Authorized operator] --> A[TradeAstra]
  UI -->|HTTPS and authorized subscriptions| A
  IdP[Identity provider] -->|verified principal| A
  Data[Licensed feeds or labelled fixtures] --> A
  A -->|separately gated sandbox only| Venue[Sandbox broker]
  A -->|redacted signals| Ops
```

The five catalog categories are crypto, metals (gold/silver), oil (WTI/Brent), S&P 500 and SENSEX. Distinguish an index used for signals from an executable constituent, future or other instrument. The instrument registry versions currency, tick, lot, units, multiplier, sessions/holidays, expiry, settlement, corporate actions, FX and roll policy. Missing required metadata makes the combination ineligible.

## Containers and deployments

```mermaid
flowchart TB
  UI[React static assets] --> LB[HTTPS ingress]
  LB --> API[Stateless REST replicas]
  LB --> WS[WebSocket replicas]
  Feed[Data adapter] --> Ingest[Shared ingestion]
  Ingest --> Bars[Closed bars and versioned archives]
  Bars --> Eval[Scheduler and strategy workers]
  API --> DB[(Operational PostgreSQL per mode boundary)]
  Eval --> DB
  DB <--> Exec[Risk / execution / reconciliation workers]
  Exec --> Sim[Paper simulator or isolated sandbox connector]
  DB --> WS
  API -->|async run request via scoped job table| Research[Isolated backtest workers]
  Bars --> Research
  Research --> Reports[Research manifests and results]
```

One Predator codebase and release artifact, with a composition root per process role and mode-specific images/dependencies for execution. Ingress terminates TLS and routes HTTP upgrades. API replicas keep transient request state only. WS replicas own local sockets. Both verify sessions against the same issuer and enforce tenant membership. Worker deployments claim durable work by role. Research has its own database/role, connection budget, compute limits and object-storage permissions. Production research runs on separate compute and storage capacity from the operational ledger. The UI serves static files and uses a versioned backend endpoint.

## Modules and repository seams

```mermaid
flowchart LR
  Transport[REST WS and job handlers] --> App[Application commands and queries]
  App --> Core[Strategy risk profit policy and ledger]
  App --> Ports[Application ports]
  Adapters[SQL archive data broker and simulator adapters] -. implement .-> Ports
  Boot[Mode-specific composition root] --> Adapters
  Boot --> Transport
```

| Proposed path | Owns | Allowed dependencies |
|---|---|---|
| Predator src/domain/{instruments,strategy,risk,portfolio,accounting,profit} | Pure values, deterministic transitions, indicators, exposure rules and exit quantities | Versioned value types, deterministic decimal arithmetic and explicit clock/input only |
| src/application/{catalog,bots,execution,reconciliation,backtests} | Commands, transactions, desired bot state, recovery and run manifests | Domain and ports for clock, market data, unit of work, journal, job store and broker |
| src/adapters/{postgres,legacy-mongo,archive,market-data,execution,simulation} | Storage mappings, normalized market data and provider-specific protocols | Port contracts and the respective external library |
| src/entrypoints/{api,ws,ingest,strategy,execution,reconcile,research} | Composition, role identity, shutdown, readiness and concurrency budgets | Application plus allowlisted adapter factories |
| contracts/{http,events,examples} in Predator | OpenAPI document, shared JSON schemas, compatibility fixtures and generated client release | Independent from persistence entities |
| BitbotUI client/src/{lib,hooks,components,pages} | Generated client wrapper, authenticated subscription and query cache, accessible views | Contract package through one API client, no SDKs or server policy |

Register trusted adapters at startup by ID, version and mode, reject duplicate or unsupported registrations. Registration combines adapter-declared features with verified product metadata, venue health, entitlement and tenant policy. A catalogue query returns eligible data sources, instruments, execution modes, strategies, schema versions and reasons for unavailable actions. Recheck capability revisions on submit. Mock registration must populate the UI without altering its selectors. Retain React pages and query primitives. Unknown balance, delayed quote and simulation require distinct display states.

## Market data, bots and order processing

1. Ingest once per entitled provider/instrument/feed group. Persist source and receive times, revision, completeness and sequence. Detect gaps, backfill under a shared quota and advance a closed-bar watermark only when complete. Store corrections as revisions. Use the original as-of view when replaying historical decisions.
2. Bot creation records tenant, account, immutable mode, versioned strategy/config, data entitlement, calendar and desired state. A due-time index drives claims. Start moves through STARTING and recovery to RUNNING. Pausing bars new entries while supervising outstanding orders. Stopping drains/reconciles before STOPPED. An unresolved order leaves the bot visibly blocked and supervised. Restart reads desired state and checkpoints.
3. Partition evaluations by bot/run. A transaction checks lease epoch and last processed input, persists new checkpoint, signal or no-trade reason and unique command. Key by bot/run, strategy version and bar identity to suppress repeated entry on redelivery. Pin revisions for decisions. Aggregate shared features only across identical versions, watermarks and entitlements. Regime classification and strategy composition use inputs known at decision time.
4. Manual commands, strategy targets, stops and profit policies enter one gateway. Authenticate owner, resolve immutable mode and eligibility, quantize against instrument units and validate bounded rounding. Under a serializable transaction lock applicable account and shared limit rows in stable order. Evaluate kill switch, margin, leverage, open orders, held reservations, available capital, exposure, drawdown, mark/FX freshness and remaining position. Atomically write decision, reservation, intent and outbox. Conflicting serializable transactions restart from fresh inputs with bounded retries. Same tenant/account/mode/idempotency key and payload returns the original outcome. Conflicting payload is rejected.
5. Commit before I/O. A fenced worker changes READY to SUBMITTING once and records a stable venue client ID. Acknowledgement advances to OPEN. Fill receipts can arrive before acknowledgements. Timeout or crash after the submission boundary yields UNKNOWN. A reconciler reads authoritative order/fill history, matches client ID and account, and freezes conflicting activity until resolved. External venues cannot enforce a database fence. A successor never resends an ambiguous command unless venue-specific idempotency and evidence of safe replay are established. Without reliable lookup, hold capital, escalate and block that capability.
6. Insert immutable fill uniquely by account, mode, provider and execution ID. Under the same account transaction update cumulative filled size, open remainder, reservation, position, cost basis, cash postings and outbox. Handle duplicate, partial, late and out-of-order fills. Confirm terminal status and cumulative fills before releasing unused reserve. Corrections use compensating postings. Rebuild balances from postings and compare against broker snapshots. Realized P&L uses actual fills, multiplier, fees, settlement currency, financing and FX. Unrealized P&L carries mark provenance and time. Incomplete costs or stale marks are reported explicitly.
7. Profit booking records policy version, triggering observation, quantity already exited and current reserved exit quantity. Partial targets and trailing stops compete through the same account controls. Cap reduce-only quantity at remaining position less pending exits. Reserve scheduling and provider budget for protective actions and reconciliation. Local triggers can miss prices during gaps. Expose protection state and reconcile any venue-native protective order.

## Historical and forward simulation

**BACKTEST** takes a tenant-scoped async request, returns a run ID and enqueues work in the research database. A replay clock reads immutable manifests in event-time order. Use point-in-time universe, warm-up, session and roll rules, funding/cost/slippage models and fill eligibility after the signal. Record code, data, calendar, strategy, simulator and seed hashes. Publish checksummed results after completion. Retry resumes a verified checkpoint or restarts deterministically. Cancellation stops at a checkpoint. Walk-forward, untouched holdouts, baselines and independent review precede promotion under P02.

**PAPER** consumes forward closed bars with provenance and a wall-clock watermark. It runs the same evaluator, risk policy and posting rules against a dedicated paper account and simulated fills. Persist latency, partial-fill and cost assumptions. BACKTEST and PAPER identities have no execution network route, production secrets, or real broker factory. Read-only feed acquisition runs outside both. SANDBOX requires separate endpoint allowlists, identities, credentials, database and reconciliation. LIVE has no deployed worker, credentials, egress or selectable capability.

Version the P02 registry by family, candidate and qualification for each instrument/timeframe. The first slice uses one synthetic instrument, one Trend Rider evaluator and a paper position from confirmed simulated fills. Competition adds Channel Breaker, Volatility Shield and Range Master and demonstrates all five asset categories with verified data or explicit simulation. The other eleven families and all fifty candidate specifications remain research scope. Multi-leg strategies require synchronized instruments, partial-leg exposure limits and unwind policies before qualification. Research approval and execution eligibility are independent.

## Consistency, degradation and restart

| Boundary or fault | Required behavior and acceptance probe |
|---|---|
| Worker lease expires mid-job | Claim using database time, increment epoch and condition every protected write on owner, epoch and expiry. Kill or pause the old process across expiry and prove it cannot commit. Reconcile SUBMITTING before takeover. |
| Duplicate delivery or scheduler crash | Journal/outbox commit with domain change. Unique inbox key and consumer effect commit together. Order per aggregate by version. Redeliver until checkpoint advances. Quarantine poison events and alarm. Never skip a financial event to unblock later ones. |
| Socket node lost or slow reader | Short-lived authenticated upgrade, origin allowlist, per-subscription ownership/entitlement checks, expiry/revocation and rate limits. Use a consistent snapshot with scoped version/cursor, then replay later committed events. On retention gap fetch a new snapshot. Coalesce quote updates, bound buffers and disconnect slow consumers. |
| SQL, data or provider unavailable | Refuse new exposure. Keep unknown orders and reservations durable. Display last observation with age. Prioritize reconciliation, cancel/protection operations when independently safe. Operator sees which positions lack confirmed protection. |
| Process shutdown or database failover | Stop admitting jobs, drain with deadline, checkpoint, give up leases. Single writable primary. Fence old writer on promotion. Following restore, quarantine submissions and reconcile external state before resuming. Test backup restore against explicit RPO/RTO. |
| Tenant crossover | Derive identity from verified session. Composite tenant/account/mode keys, FK constraints and owner policies on every private query. Set transaction-local tenant context on pooled connections. Enforce RLS with non-owner roles and no bypass. Test REST, WS replay, job results, object URLs and cache invalidation using two tenants. |

## Infrastructure by milestone

| Phase | Minimum components and isolation | Promotion evidence |
|---|---|---|
| Local and CI | React, Node API/WS, one simulated trading worker, local PostgreSQL and fixture archive on disk. Launch a separate resource-limited research process/database for replay jobs. Bind locally, inject synthetic auth/data, deny broker egress. | Deterministic replay, duplicate/timeout/partial-fill fixtures, tenant and mode denial, trace correlation and baseline latency. |
| Competition | Same image with configurable role commands. Static UI, modest container host, SQL, versioned files or object bucket and separate capped research worker. Scale the slow role first. Four families, five labelled categories, no venue execution. | Five-class UI demo, fresh/replay traces, mock provider discovery and slice capacity test independent of remaining families. |
| Initial production architecture | Managed container replicas across failure zones, managed HA PostgreSQL with PITR and restore drills, bounded per-role pools, private network, TLS, managed secret store/KMS and archive bucket. Split API, WS, ingest, strategy, execution/reconcile and research deployments. Reserve minimum execution/reconcile compute. | Restore and failover drills, data rights, access reviews, quota validation and capacity envelope. Production hosting preserves disabled LIVE. |
| Higher scale | Partition feeds by entitlement/instrument, strategies by bot, execution by account. Scale sockets by connection and egress pressure. Route analytics to archives/read projections. Partition journal by access pattern when measured. New transport, sharding or orchestration requires a benchmark and ADR. | Burst and noisy-neighbor evidence, account hotspot analysis, cost per workload unit and revalidated isolation after each change. |

## Migration and release gates

| Sequence | Existing seam and transition | Cutover / rollback condition |
|---|---|---|
| Contain (R01/R02/R04) | U05 identifies startup key logging, committed material, public test-order path and private WS broadcasts. Disable legacy execution at routing and network layers. Owner revokes affected material, reviews logs and historical exposure and records sanitized outcomes separately from current-tree scanning. | Negative auth/owner and secret-canary tests, revocation evidence and independent security signoff. Historical remediation requires explicit authorization. Keep execution disabled through rollback. |
| Read side and contracts (R03/R06/R07/R18) | Wrap safe Express analysis handlers and existing indicator functions with validated schemas and closed-bar fixtures. Migrate BitbotUI queryClient, auth hooks and analysis pages one query at a time. Introduce visible branding separately from auth issuer migration. | Compare contract fixtures on both clients, verify stale/missing states. Switch reads back to the previous safe adapter on mismatch. |
| Domain data (R05) | Map Mongoose IDs/ownership to canonical tenant/account keys. Backfill versioned rows with source IDs, counts and checksums. Quarantine orphan records and unsupported units. Treat TradeLog as legacy history. New capital requires a verified opening snapshot. | Rehearse on synthetic copies. Freeze writes per migrated aggregate, replay final delta, compare totals and designate one writer. After new writes, roll forward or replay verified changes during a write freeze before reverting. |
| Engine (R08–R15) | Replace process-local botManager, forced RSI mapping and duplicate orderExecutor/Delta paths behind new ports. Reuse RSI/MA only after golden fixtures. Compare shadow decisions without submissions. Replace simplistic profit arithmetic with fill postings. | Mock crash/timeout, stale epoch, unsafe multiplier, partial fills, simultaneous exits, restart and ledger invariants. Disable new run admission and drain/reconcile for rollback. |
| UI and deployment (R17/R19–R21) | Move bot, history, portfolio and chart screens onto typed catalogue and snapshots. Retire old execution entry points and placeholder values after parity. Observe boundaries and run CI checks from first increment. | Independent security, risk, accounting and execution review. Prove a second replica and a mock adapter work without core edits. Competition stays paper/backtest only. |

## Proposed handoff to D02–D06

D02 specifies owned aggregates, exact SQL constraints, decimal scales, postings and migration reconciliation. D03 freezes API/event schemas, auth lifecycle and capability contracts across both repos. D04 specifies feed entitlements, instrument mappings, bar revisions, provider limits and conformance fixtures. D05 specifies order/risk state transitions, replay and multi-leg simulations, recovery and adversarial concurrency tests. D06 specifies operational IAM/KMS, network policy, regional deployment, RPO/RTO, capacity trials, budget and incident procedures. These are proposed scopes for subsequent design work. R03 contract freeze and P03 delivery gates still apply.
