# P01 — TradeAstra Product Requirements

**Stage:** 2 — Plan  
**Status:** Proposed product requirements, grounded in Understand evidence U01–U06.  
**Baseline:** Predator `c499ccb1070022f66f8c02cb88fb065fdc645c32`; BitbotUI `04d08dba1c54c1d504f350f6247a55dedf2ffb9f`.  
**Evidence branch at authoring:** `codex/stage1-u04-integration-audit`, head `02aea4a810bec30d136924acca5659cc07a54dd4`.

## 1. Problem, users and product outcomes

TradeAstra will provide a controlled environment to research, validate, deploy and monitor quantitative strategies across crypto, metals, oil, US equities/index instruments and Indian markets. The current system has partial analytics and a limited RSI bot, but lacks reliable separation between research and execution, normalized market/broker contracts, deterministic risk controls and durable order/position accounting (U02–U06).

### Target users

- **Quant researcher:** explores instruments, creates strategy versions, runs repeatable backtests and compares results after costs.
- **Systematic trader:** configures paper/sandbox automation, reviews fills/risk and promotes an approved configuration through controlled gates.
- **Portfolio/risk operator:** monitors aggregate exposure, limits, drift, reconciliation and kill-switch events.
- **Integration operator:** onboards providers, validates capabilities, manages connection health and handles revocation.
- **Platform administrator:** manages tenant access, operational health, capacity and release controls.

### Differentiators sought

Broker-agnostic orchestration, market-aware instruments, reproducible research, explicit mode isolation, explainable risk decisions, accurate fill-based accounting and safe promotion from simulation toward live execution. These are target outcomes, not current verified capabilities.

## 2. Product modules and boundaries

| Module | User-visible responsibility | Core boundary |
|---|---|---|
| Market Intelligence | Instrument discovery, market context, regime and data-quality views | Consumes normalized data; does not submit orders. |
| Alpha Lab | Historical backtests, validation and comparison | Uses deterministic strategy/risk interfaces and simulated execution only. |
| Strategy Marketplace | Discover/version/configure supported strategy implementations | Registry metadata and schemas; unsupported strategies cannot launch. |
| Integrations Marketplace | Discover/connect/verify/manage/disconnect providers and accounts | Credential vault and capability adapters; data-only and executable providers distinguished. |
| Automation Studio | Configure bots, schedules, eligible instrument/account, strategy and mode | Persists versioned automation spec; delegates evaluation and execution. |
| Risk Guardian | Pre-trade, account and portfolio constraints, incident and kill switch | Independent deterministic core; server-authoritative allow/deny decisions. |
| Profit Manager | Target, scale-out, trailing/break-even exit policies | Operates against reconciled positions and actual fills. |
| Portfolio Intelligence | Positions, exposure, P&L, fees and performance | Derived from normalized ledger and provider reconciliation. |
| Trading Flight Recorder | Immutable audit timeline of decisions, intents, orders, fills, risk and recovery | Append-only event evidence with redaction and retention policy. |
| Unified Market Data Gateway | Provider-neutral instruments, quotes, bars, sessions and data-quality state | Provider adapters separated from strategy and execution. |
| Unified Broker and Order Execution Gateway | Accounts, capabilities, order intents, cancellation, fills and reconciliation | Broker adapters implement stable ports and conformance suite. |

Prefer a modular monolith with explicit module interfaces initially. Separate latency-sensitive execution/risk and resource-heavy backtesting into independently scalable worker processes while preserving module contracts. Service extraction is a later operational decision, not an MVP prerequisite.

## 3. Target markets and instrument requirements

Initial product scope includes cryptocurrency; gold and silver; WTI and Brent; S&P 500; SENSEX and eligible constituent equities. A market/index label does not establish that a tradable instrument exists through a selected broker.

Every enabled instrument must publish canonical ID, asset class, venue symbol, quote/settlement currency, unit convention, tick size, lot/min/max size, contract multiplier and type, trading calendar/session/timezone, expiry/roll rules where applicable, supported order types, data source/entitlement, freshness and tradability state. The catalog must distinguish **analysis-only**, **simulated**, **sandbox executable** and **live eligible**.

TradeAstra will accommodate 50 market-specific strategy candidates grouped under 15 families. Candidate count is roadmap capacity, not a profitability assertion. No candidate has independently validated profitability evidence per U06.

## 4. Functional requirements

### 4.1 Integration marketplace

- Users can discover/filter providers by asset, data/trading capability, geography, auth type and supported account mode.
- Users can connect, verify, inspect health/expiry, rotate/revoke and disconnect connections.
- Multiple broker connections and multiple accounts per broker are supported where provider permissions allow.
- Each bot selects an eligible account, instrument, strategy version, timeframe and execution mode independently.
- Broker, asset, instrument, timeframe, order-type and capability selectors are driven by backend metadata, never hardcoded frontend arrays.
- Provider auth may be API key/secret or OAuth. Secrets are stored encrypted server-side, scoped by tenant/user, provider, account and mode, and never returned in readable form.
- Data-only providers cannot be selected as execution venues. Unsupported combinations fail with actionable reasons and are never silently substituted.
- Every adapter passes a versioned conformance suite for instruments, account data, orders, fills, cancellation, errors, rate limits, precision, fees and environment routing before activation.
- Provider licensing, geography, API permissions, quota and data redistribution restrictions are recorded as integration metadata and reviewed before launch.

**Acceptance:** a new mock broker with market metadata and deterministic mocked responses can be implemented and registered, then discovered in UI and used by mocked paper flow, without modifying strategy, risk, backtest core or hardcoded frontend selectors. A missing capability returns a typed unsupported result before any order call.

### 4.2 Market intelligence and unified data

- Market data has canonical timestamps, timezone, symbol mapping, source, entitlement, freshness, missing-bar and correction metadata.
- Shared subscriptions and request coalescing avoid duplicated upstream polling. Provider quotas are enforced by distributed limiter with per-tenant fairness.
- Regime features are versioned and reproducible from closed data. UI distinguishes observed data from inferred regime and surfaces stale/insufficient history.
- Core indicator calculations are deterministic pure functions. Provider adapters convert to normalized OHLCV and cannot make strategy decisions.

**Acceptance:** same normalized dataset and version produce the same indicator/regime output; stale, missing, partial or unsupported data causes explicit non-action status.

### 4.3 Alpha Lab and strategy validation

- Backtests run against immutable/versioned strategy configuration and data snapshots or content hashes.
- A run records instrument universe, time range, resolution, timezone/calendar, strategy version/parameters, initial capital, fees, spread/slippage, financing/funding, contract rolls, data gaps, broker simulation version and code/build version.
- Report equity curve, gross/net P&L, drawdown, turnover, exposure, trade/fill ledger, benchmark and sample/training/test windows.
- Prevent look-ahead, survivorship and incomplete-bar bias. Make warmup, signal timestamp and simulated fill timestamp explicit.
- Support out-of-sample and walk-forward experiments. Statistical significance and capacity limits are reported as research outputs, not guarantee.
- Backtests use no live broker credentials or live adapter construction.

**Acceptance:** deterministic fixture replay yields identical event ledger and metrics; future bars cannot affect earlier decisions; backtest mode cannot instantiate a live adapter by dependency-level test.

### 4.4 Strategy Marketplace and Automation Studio

The registry supports strategy family, version, parameter schema, supported asset classes/instruments/timeframes, directionality, required data, risk constraints, execution modes, warmup and lifecycle. Strategy execution is a pure deterministic function over normalized closed-bar context and state. Strategy emits a target/intent; risk and execution remain separate.

The platform must eventually accommodate these 15 reusable families: Trend Rider, Channel Breaker, Volatility Shield, Range Master, Funding Hunter, Basis Hunter, CurveTrend, Relative Strength, Session Alpha, PairSync, Squeeze Hunter, LeadLag, Event Pulse, MacroTrend and Volatility Premium. Product planning must map each candidate to a family/instrument/data requirement and validation protocol before implementation. No family or candidate is considered profitable by name or design.

Bots have draft, validated, paper-running, sandbox-running, live-armed, running, paused, stopping, stopped, error and reconciliation-required lifecycle states. Every transition is authorized and durable. The UI shows selected strategy version, instrument, account, mode, risk envelope, health, last evaluated closed bar, open orders/positions, and last decision reason.

**Acceptance:** unsupported strategy/configuration is rejected before activation; repeated delivery of the same closed-bar event produces one intent; start/stop and restart preserve a single worker lease and recoverable state.

### 4.5 Risk Guardian and Profit Manager

- Pre-trade risk validates identity, mode, instrument status, market freshness, account buying power/margin, max order quantity/notional, per-trade loss, stop distance, leverage, concentration, correlated exposure, open orders and account/portfolio limits.
- Portfolio controls include max daily loss, max drawdown, max leverage/exposure, position concentration, rate-of-loss guard and global/account/bot kill switches.
- Risk checks are deterministic, versioned, auditable with input snapshot and allow/deny reason, and run server-side for every order path including manual orders.
- Missing/stale critical data, unrecognized instrument, unreconciled account or risk-service failure fails closed for new exposure. Protective exits retain priority and have a separately tested degraded-mode policy.
- Profit policies include full/partial target, trailing stop, break-even, time/session exit and explicit reduce-only behavior where supported. Policies operate on actual remaining position quantity.
- UI may configure and explain policies but cannot override server enforcement.

**Acceptance:** property tests prove exposure never exceeds configured maximum under concurrent submissions using atomic capital reservation; invalid/stale risk inputs cannot reach broker; scale-out never sells more than reconciled position.

### 4.6 Unified execution and portfolio accounting

- Persist order intent before external call with stable idempotency/client ID. Classify ambiguous responses as unknown, reconcile by client ID/history/positions before retry.
- Normalize accepted, pending, partial, filled, cancelled, rejected, expired and unknown states. Preserve provider IDs and raw payload only when redacted, access controlled and retention justified.
- Fills are append-only financial facts with price, quantity, timestamp, fee amount/currency, liquidity role where available, contract metadata and source order.
- Position projection derives from fills and reconciliation, supports partial closes, average-cost policy, contract multipliers, short positions, FX conversion and financing/funding.
- Manual UI, bot engine and exit manager use the same order gateway and safeguards.
- Account-level coordination atomically reserves capital/exposure across bots and users as defined by tenancy policy.

**Acceptance:** lost-response-after-acceptance mock results in at most one provider order; restart reconciliation restores fills/positions; fixtures containing partial fills, fees, funding, multiplier and FX match a documented ledger calculation.

### 4.7 Portfolio Intelligence and Flight Recorder

- Portfolio views use fill-based ledger with explicit realized/unrealized P&L, base currency, valuation timestamp, source freshness, fees and open risk.
- Users can navigate from aggregate metrics to position, order, fill, bot, strategy version, risk decision and source event.
- Flight Recorder captures actor/tenant, mode, decision, data versions, risk evaluation, intent/order/fill transitions, reconciliation and operator actions with correlation IDs and tamper-evident retention design.
- Sensitive credential material and authentication tokens must never be recorded. Redaction is tested at source and sink.

**Acceptance:** given an order ID, authorized operator can reconstruct decision-to-fill chain; tenant users see only their scope; sensitive canary values are absent from event/log snapshots.

## 5. End-to-end journeys

### Provider onboarding

1. User filters Integration Marketplace to eligible provider, data/trading capability, market and mode.
2. UI shows required permissions, region, supported assets/order types and data terms.
3. User authorizes through OAuth or submits masked API credentials over TLS. Credential values are never persisted by browser storage or emitted to telemetry.
4. Server encrypts/scopes credential and performs provider-specific verification using a least-privileged read-only check where possible.
5. Capability probe returns supported accounts, instruments, balances, order semantics, rate limits, sandbox/live endpoints and health.
6. UI shows connected/limited/expired/revoked state and actionable remediation. Unsupported capabilities remain disabled.

### Bot creation and controlled promotion

1. Select strategy/version, eligible instrument(s), timeframe/session, account and BACKTEST/PAPER/SANDBOX mode.
2. Validate parameter schema, data coverage, instrument metadata, fees and risk policy. Show projected maximum exposure and configured exits.
3. Run backtest with reproducible configuration and review results, limitations and out-of-sample evidence.
4. Start paper bot; inspect signal decisions, simulated orders/fills, P&L and risk events.
5. Promote to sandbox with separate credentials/account and adapter conformance; reconcile exchange state.
6. Live execution remains disabled until P0/P1 containment gates pass. Then require explicit live arm, least-privileged account, instrument allowlist, hard limits, operator audit and kill switch. This document does not authorize enabling live trading.

### Incident and recovery

1. Detect stale data, risk breach, provider failure, worker lease loss or reconciliation mismatch.
2. Stop new exposure, preserve/test protective exit path and mark account/bot state degraded.
3. Reconcile durable intents, provider order history, fills and positions before resuming.
4. Record cause, operator action and recovery evidence in Flight Recorder; require re-arm after defined critical events.

## 6. Non-functional requirements and proposed objectives

All numeric targets below are **proposed initial benchmarks**, not measured capabilities or contractual availability. Workload assumptions must be established in Stage 3 and validated in later load tests.

| Dimension | Initial proposed objective | Long-term design target |
|---|---|---|
| Concurrent users | 1,000 | 100,000+ |
| WebSocket connections | 1,000 | 100,000+ |
| Active bots | 1,000 | 100,000+ |
| REST throughput | 500 req/s | 10,000+ req/s |
| Cached read API latency | p95 <100 ms | Revisit by workload/region |
| Deterministic risk evaluation | internal p95 <20 ms | Revisit under load and contention |
| Concurrent backtests | 10 | Independently scale research worker pools |
| Monthly availability | 99.9% proposed | 99.99% aspirational, not committed |

### Workload assumptions to measure

- Ratio of reads, writes, market-data updates, order submissions and WebSocket fanout.
- Average/max bars per strategy, instruments per bot, active orders/positions per account and event rate.
- Backtest history length, compute/memory per job, cancellation rate and tenant concurrency.
- Provider quotas, burst behavior, websocket fanout and reconnect storms.
- Geographic deployment, market sessions/time zones and data storage/retention needs.
- Monthly active users, account count, bot schedules and peak correlated market events.

### Scalability and reliability requirements

- Stateless API replicas; independent worker pools for data ingestion, strategy evaluation, risk/execution, reconciliation and backtesting.
- Durable async jobs/events with bounded queues, priority for protective actions, backpressure, dead-letter review and tenant fairness.
- Shared subscriptions, distributed cache/request coalescing and reusable indicator computations without stale-result ambiguity.
- Database indexes, atomic state transitions, connection pooling, pagination, retention, backup/restore and future partitioning plan.
- Distributed rate limits by provider/account/tenant. Circuit breakers, timeouts, bounded retry only for safe operations, bulkheads and graceful shutdown.
- Durable idempotency, bot leases/fencing, order/fill/position recovery and account-level atomic capital reservation.
- Explicit consistency for financial ledger and risk decisions; eventual consistency only for clearly marked analytics.
- Isolate AI/research/backtest resources from latency-sensitive risk, order management and protective exits.
- Capacity limits, resource quotas, noisy-neighbor controls and horizontal autoscaling based on queue depth/latency as well as CPU.
- Distributed WebSocket delivery with auth, replay/cursor or snapshot recovery, heartbeats and reconnect behavior.
- Define backup/restore objectives and disaster recovery RPO/RTO during Stage 3. Do not invent values before data/business impact analysis.

## 7. Execution modes and security requirements

| Mode | Purpose | Credentials/adapters | State isolation | Promotion |
|---|---|---|---|---|
| BACKTEST | Historical deterministic research | No broker credentials; simulated execution only | Run-scoped immutable events and ledger | Cannot promote by changing a request flag; new paper run required. |
| PAPER | Forward simulation | No live credentials; paper broker only | Separate balances/orders/positions and explicit fill model | Requires validation and explicit sandbox setup. |
| SANDBOX | Provider test environment | Sandbox-only credentials and allowlisted sandbox host | Separate account, secrets, event namespace and visible label | Requires adapter conformance, risk tests and live approval gate. |
| LIVE | Controlled execution | Least-privilege live credentials isolated from other modes | Durable audited account state and high-integrity ledger | Disabled until all release blockers resolved; explicit authorized arming and hard limits required. |

Mode is server-authoritative, persisted and immutable for an order intent. UI selection alone cannot control the mode. Backtest/paper dependency graph must not construct live adapters. Sandbox/live endpoints must use allowlists and fail closed on mismatch. Credential records are scoped by tenant/user, provider, account and mode, encrypted with managed keys, rotated and revocable. Auth, owner authorization, CSRF/session policy, rate limits, input validation, audit redaction, encryption in transit/at rest and least privilege are mandatory.

Security containment from U05: remove exposed key material and secret logging, rotate potentially affected keys/credentials, handle `.env` Git history as potentially compromised without publishing contents, disable unauthenticated order endpoint, fix identity mismatch, authenticate and owner-scope REST/WebSocket, and retain no credential-backed trading until blockers pass.

## 8. Accounting, data and strategy correctness

- Financial records are append-only or corrected through explicit reversal/correction events; never silently overwrite fills.
- Define cost-basis, fee, funding/financing, FX, futures roll, dividend and mark-price rules per supported instrument class before enabling P&L or risk controls.
- Use provider timestamps and closed-bar watermark. Persist last processed bar and unique decision key. Replays of an event are idempotent.
- Backtest and live strategy receive equivalent normalized fields and versions; differences in fill simulation vs actual execution are explicit.
- Instrument contract metadata is mandatory for sizing, stop distance, P&L and exposure; unknown metadata blocks execution.
- Regime detection, strategy output and risk decision are separate outputs with versioned inputs. Market regime may influence strategy only through configured, testable policy.
- Performance reports include data and survivorship limitations. No strategy is marketed as profitable without independent validation and appropriate disclosures.

## 9. Priorities, gates and U06 traceability

### Release gates

- **Gate A — Containment:** no embedded/logged secrets, rotate compromised credentials, history review, unauthenticated order path removed, cross-user REST/WS tests pass. Maps to E01–E04.
- **Gate B — Safe simulated core:** typed instrument/data/API contracts, versioned pure strategies, deterministic risk and paper/backtest isolation, order/fill ledger tested with mocks. Maps to E05–E16.
- **Gate C — Sandbox capability:** one verified broker/instrument adapter passes conformance, no ambiguous retry duplicates, restart reconciliation, mode/credential separation and observed operational runbook.
- **Gate D — Live eligibility:** explicit approval, per-instrument capability and risk signoff, all release blockers closed, resilience and security review, kill-switch exercise and staged rollout. P01 does not authorize or claim this gate is satisfied.

| U06 item | P01 requirement mapping | Priority |
|---|---|---|
| E01–E03 | Secret containment, order endpoint security, logging redaction | P0/P1 Gate A |
| E04–E05 | Tenant isolation, typed API, consistent client and missing route contracts | P1 Gate A |
| E06–E08 | Unified idempotent execution, safe sizing, durable orders/fills/leases/reconciliation | P1 Gates B–C |
| E09–E11 | Deterministic risk, accounting, strict mode isolation | P1 Gates B–D |
| E12–E13 | Instrument gateway and deterministic strategy framework | P2 Gate B |
| E14–E15 | Historical backtest, paper broker, profit policies | P2 Gate B |
| E16 | Research program for 15 families and 50 candidates | P2 Gate B |
| E17 | UI aligned to instrument/strategy/risk/order contracts | P2 Gates B–C |
| E18–E19 | CI coverage, documentation and cleanup | P3 continuous |

## 10. Competition MVP and production roadmap

### Competition MVP

- One verified crypto instrument and one mock/verified data source; one mock broker adapter is sufficient to prove extensibility.
- Backtest and paper only; no credential-backed live trading.
- One transparent baseline strategy implementation (RSI or MA crossover) with versioned config, closed bars and deterministic events.
- Minimal instrument catalog, source/freshness display, fee/slippage assumptions, basic per-bot notional/position and max-loss caps, paper order/fill ledger, equity/drawdown and Trading Flight Recorder trace.
- Demonstrate onboarding a second mock broker through adapter registration and backend capabilities without changes to core engines or hardcoded UI selectors.
- Competition target demonstrates the architecture can represent all five target asset groups through verified adapters or clearly labelled simulation. It must not imply all have live venue support.

### Subsequent roadmap

1. Close Gate A security containment and tenant isolation.
2. Establish typed instrument, data, identity and execution contracts and adapter conformance harness.
3. Implement deterministic core risk, event ledger and paper/backtest mode walls.
4. Add validated data adapters and instrument classes incrementally, with explicit licensing and contract reviews.
5. Expand strategy families and candidates through reproducible validation, not assumed performance.
6. Add sandbox adapters and operational recovery at controlled scale.
7. Consider explicitly gated live rollout only after Gate D, jurisdiction/provider review and risk-owner approval.

## 11. Explicit exclusions, assumptions and unresolved dependencies

### Exclusions

- No profitability, return, win-rate or strategy superiority claim.
- No claim that Delta, Upstox or another provider currently supports every target instrument, account type or mode.
- No authorization to enable live execution or connect user accounts.
- No detailed selection of cloud provider, queue, database partitioning, service mesh or microservice topology. Those are Stage 3 trade-offs.
- No promise that proposed capacity/availability objectives are achieved.
- No unrestricted user-supplied PineScript execution in MVP.

### Assumptions and dependencies

- U01–U06 accurately describe source snapshots; deployed proxies, flags and external auth/provider services remain unverified.
- Target market availability, data rights, geographic eligibility, instrument definitions and broker order semantics require provider and legal/compliance verification.
- Tenant model, custody/account ownership boundaries, live approval roles and incident responsibilities require product/security decisions.
- RPO/RTO, retention, data residency and support coverage require business impact and operational review.
- 15 strategy families and 50 candidate mappings need product/quant specification and test datasets; names alone are not detailed algorithms.
- Performance goals require measured workload model, cost envelope and benchmark environment.

## 12. P01 traceability and evidence references

- **U01:** `docs/codex-evidence/01-understand/U01-baseline.md` — baseline commit SHAs.
- **U02:** `docs/codex-evidence/01-understand/U02-backend-audit.md` — backend architecture, adapters, strategies, lifecycle, risk and persistence.
- **U03:** `docs/codex-evidence/01-understand/U03-frontend-audit.md` — client architecture and integration findings.
- **U04:** `docs/codex-evidence/01-understand/U04-integration-audit.md` — API and lifecycle crosswalk.
- **U05:** `docs/codex-evidence/01-understand/U05-trading-security-audit.md` — security threats, execution failure modes and release blockers.
- **U06:** `docs/codex-evidence/01-understand/U06-consolidated-findings.md` — authoritative target matrix, E01–E19 backlog and MVP boundary.

**Metadata:** Active model is `gpt-6-luna`. Reasoning effort and stable session reference are not exposed in the available task metadata, so they are not inferred. Capability used: repository shell/Git and static document/source review. No production integrations or credentials were used.
