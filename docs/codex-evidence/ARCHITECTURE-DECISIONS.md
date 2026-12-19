# Architecture decisions and open questions

P04 records the original constraints and questions. The D01 dispositions below specify the current design choices and the evidence still required.

## Accepted direction

| ID | Decision | Basis | Status |
|---|---|---|---|
| ADR-P04-01 | Start with a modular monolith and explicit module/port boundaries; allow independently scaled worker processes. Avoid premature microservices. | P01/P03 | Accepted direction; detailed topology deferred. |
| ADR-P04-02 | Strategy, risk, accounting, backtest and portfolio core must not import broker/provider/HTTP/database implementations. Strategies emit targets/intents only. | P01/P02/P03 | Accepted constraint. |
| ADR-P04-03 | One canonical, versioned contract set owns identity/tenant/account, mode, instrument/units, market data, strategy intent, risk decision, order/fill/position and events before parallel implementation. | P03 | Accepted sequencing gate; exact schemas deferred to Stage 3. |
| ADR-P04-04 | BACKTEST and PAPER cannot load live credentials or instantiate live execution adapters. SANDBOX is separately credentialed and routed. LIVE stays disabled until independent release approval. | U05/P01/P03 | Accepted safety rule. |
| ADR-P04-05 | Only confirmed fills update positions/accounting; ambiguous order submission is reconciled before retry. Durable intents and idempotency are required. | U05/P01/P03 | Accepted financial correctness rule. |
| ADR-P04-06 | UI integration discovery comes from backend capability metadata; unsupported combinations are rejected and never silently substituted. | P01/P03 | Accepted contract direction. |
| ADR-P04-07 | Use synthetic data and mocked adapters for routine tests; no production credentials/accounts/trades in development or CI. | U05/P01/P04 | Accepted rule. |
| ADR-P04-08 | P01 scale values are proposed/unmeasured; capacity reports require workload assumptions, correctness checks and measurements. | P01/P03 | Accepted evidence rule. |
| ADR-P04-09 | Five market categories may be represented in competition via verified data or explicitly labelled simulation; competition scope does not authorize live trading. | P01/P03 | Accepted product boundary. |
| ADR-P04-10 | P02 CR-02 is dated futures cash-and-carry, distinct from perpetual funding; SP-04 primary hypothesis is opening-period returns predicting final-half-hour returns. | P02 correction in P03 | Accepted research specification. |

## Unresolved decisions for Stage 3: Design

| ID | Question | Required evidence/owner |
|---|---|---|
| OPEN-01 | Persistence technology, transaction boundaries, financial ledger schema, migration and partition strategy? | Data consistency, legacy data, workload and recovery review. |
| OPEN-02 | Durable queue/event transport, delivery guarantees, replay, dead-letter and priority-exit semantics? | Failure modes, latency, throughput, operational ownership. |
| OPEN-03 | Worker lease/fencing, scheduler and shared-state coordination model? | Multi-replica concurrency/restart tests and deployment topology. |
| OPEN-04 | Secret manager/KMS, key versioning, envelope encryption and rotation runbook? | Containment findings and security owner decision. Do not reuse exposed key material. |
| OPEN-05 | Cloud/hosting/network/isolation and disaster recovery architecture? | Data residency, threat model, RPO/RTO, capacity and cost. |
| OPEN-06 | Broker/data vendors and instrument support for metals, WTI/Brent, S&P 500, SENSEX and constituents? | Product-level capability, licensing, geography, market hours and adapter conformance verification. |
| OPEN-07 | Delta product/environment capabilities and exact contract units/ticks? Upstox/other broker viability? | Provider docs and mock/sandbox conformance; no production account probing in planning. |
| OPEN-08 | API schema/version, auth session model and coordinated BitBot1-to-TradeAstra project identity migration? | Auth service owner, backend/frontend contract and tenant migration plan. |
| OPEN-09 | Market data correction/vintage, futures roll, corporate-action, FX and accounting conventions? | Quant/accounting review per asset class. |
| OPEN-10 | Workload mix, autoscaling signals, noisy-neighbor quotas and P01 target measurement environment? | Baseline telemetry and cost envelope. |
| OPEN-11 | Who may arm LIVE, required approvals, account permissions, kill-switch authority and jurisdictional constraints? | Product, security, risk, legal/compliance and operations owners. LIVE remains disabled pending decision. |
| OPEN-12 | Verified primary references for 15 families and 50 market candidates? | R16 quantitative research register with independent citation/claim review. |

No unresolved decision above should be treated as selected by these governance documents.

## D01 dispositions

Accepted for architecture design at D01. The numbered ADRs in the [technology matrix](03-design/D01-technology-decisions.md) record alternatives, failure modes and adoption gates. [System boundaries](03-design/D01-system-architecture.md) govern migration and recovery. [Capacity scenarios](03-design/D01-capacity-model.md) are unmeasured.

| P04 question | Decision / remaining work |
|---|---|
| OPEN-01 | PostgreSQL owns new operational aggregates, transactional outbox and exact ledger. MongoDB read compatibility is temporary. D02 owns schema, migration proof and rounding. ADR 02/08. |
| OPEN-02 | SQL jobs, durable versioned journal, idempotent consumers and replay. Bounded wake-up hints for gateways. Dedicated brokers deferred until measured need. ADR 04/05/12. |
| OPEN-03 | DB-time leases with monotonic epochs, conditional writes and reconciliation after ambiguous sends. ADR 06/07. D05 specifies race tests. |
| OPEN-04 | Managed workload identity, versioned secrets/KMS and separate mode roles. Host, key policies and revocation proof remain open. ADR 15. |
| OPEN-05 | Managed containers and independent process roles. Multi-zone topology for initial production. Region, vendor, RPO/RTO and measured cost remain open. ADR 01/10/13. |
| OPEN-06 / OPEN-07 | Trusted registration plus versioned capabilities. Venue, entitlement and contract-unit proofs remain outstanding for D04. |
| OPEN-08 | OpenAPI 3.1, runtime validation, generated TS client and versioned WS schemas. D03 owns session revocation, contract freeze and identity migration. ADR 11/12. |
| OPEN-09 | Immutable versioned Parquet manifests and as-of reads. D04 owns market conventions, D02 owns correction postings and D05 owns decision/replay parity fixtures. ADR 08/09. |
| OPEN-10 | Adopt staged synthetic workload model and incremental telemetry. Measurements, cost limits and operational thresholds remain open. ADR 03/14. |
| OPEN-11 | LIVE disabled. Separate legal, risk, security and operational decisions required. |
| OPEN-12 | Verified primary research and independent qualification remain pending under R16. |

## D01-R refinements

The approved D01 technology selections continue to apply. The [account coordination and control refinement](03-design/D01-R-architecture-refinement.md) adds account-wide serialization and capital allocation, per-bot fill attribution, independent protective monitoring and distinct pause/cancel/flatten/disconnect commands. Extension ports remain optional. The [design ownership table](03-design/D01-R-architecture-refinement.md#design-ownership) assigns final specification authority for each open design area. R16 and the project owner hold research-source and submission evidence respectively.

## D02 · Domain and ledger

R03/R05 use scoped identities, one canonical account per mode/provider/external identity, pinned product terms and a single-writer migration. R09/R10 serialize reservations, approvals and dispatch facts at that account. R11 assigns each mode a database, scoped runtime identities and egress policy. R12 uses signed native-currency balanced postings, FIFO attributed lots, explicit settlement and compensating corrections. See the [D02 domain contract](03-design/D02-domain-model.md) and [accounting fixtures](03-design/D02-financial-ledger.md). D03 owns wire compatibility. D04 must verify product terms, including settlement, fees and margin, before admission. SQL runtime enforcement, recovery, migration and concurrency evidence remain implementation gates.

## D03 · Canonical interfaces

Select the [v1 HTTP contracts](03-design/D03-openapi.yaml), shared [JSON definitions](03-design/D03-contracts-v1.schema.json) and [stream protocol](03-design/D03-event-contracts.md) for the D02 domain. Same-origin cookie sessions bind tenant/account authority. Typed operations distinguish asynchronous acceptance from venue and ledger outcomes. Authorized snapshots and replay cursors carry account scope and provenance. The [provider ports](03-design/D03-integration-ports.md) isolate data, identity, execution and recovery. UX01 is a provisional contract input pending visual design approval. D04 owns product and venue verification. R03/R06 implementation and release gates remain pending.

## D04 · Data acquisition, product identity and eligibility

Use the [provider matrix](03-design/D04-provider-feasibility-matrix.md) to distinguish documented product behavior from granted rights and independently verified capability. Resolve venue/environment and dated spec before using units. Share upstream subscriptions only within a proven entitlement partition. Protect publication with DB-time leases, epochs and atomic feed cursors separately from financial account state. Pin as-known observations and immutable Parquet manifests. Keep the existing chart renderer behind the [shared presentation contract](03-design/D04-adapter-conformance.md). Use seeded fixtures and internal paper execution for competition coverage unless a real feed is explicitly approved for the intended audience. OPEN-06/07 product eligibility and R16 research qualification remain open per product and candidate.

## D05 · Quantitative and execution policy

Adopt versioned incremental [features](03-design/D05-quantitative-engine.md) and pure closed-observation [strategies](03-design/D05-strategy-specifications.md). Preserve Classic and use a common versioned frame for renderer comparisons. Protective monitoring has a separate event clock. A single account coordinator serializes [allocation, holds and protective actions](03-design/D05-portfolio-risk-and-profit-management.md). [Execution transitions](03-design/D05-execution-state-machines.md) distinguish a local dispatch ticket from an external execution guarantee. Ambiguous submission retains the hold until authoritative reconciliation.

BACKTEST and PAPER share the [simulator](03-design/D05-backtest-and-paper-engine.md) through isolated wallets and clocks. Provider-hosted testing requires a distinct qualified [SANDBOX profile](03-design/D05-execution-environment-isolation.md). Research, simulator correctness, provider protocol conformance and production eligibility have [separate evidence gates](03-design/D05-qualification-protocol.md). The first slice is a synthetic crypto Trend Rider trace with restart and confirmed simulated postings. All 50 research candidates await qualification, benchmark targets remain unmeasured, and external execution and owner containment remain gated.

## D06-A · Operating boundaries and admission

| Register item | Design decision | Outstanding proof and decision owner |
|---|---|---|
| OPEN-04 | Short-lived workload identities and per-mode secret grants. Envelope-encrypt broker credential material with versioned KMS wrapping and context-bound authenticated encryption. Separate enrollment, dispatch, rotation and backup recovery authority. | Security and issuer owners must attest containment, validate policies, perform restore/rotation drills and approve any provider-specific enrollment. [Security](03-design/D06-A-security-architecture.md) |
| OPEN-05 | Isolated replay/PAPER processes and a small host for a synthetic competition demo. Prefer private managed containers, independently scaled pools, private PostgreSQL and an immutable archive for beta/production. Isolate recovery before re-enabling any financial writer. | Hosting region, plan rights, egress enforcement, key and backup access, RPO/RTO trial and spending authorization remain open. [Topology](03-design/D06-A-deployment-architecture.md) · [Recovery](03-design/D06-A-disaster-recovery.md) · [Cost scenarios](03-design/D06-A-infrastructure-costs.md) |
| OPEN-10 | Stage admission by measured cohorts. Isolate protection and reconciliation from entry and research. Sample operational traces separately from durable scoped trading audit. Preserve SQL ownership until a specific measured bottleneck justifies an alternative. | Engineering and risk owners must run the cohort tests, publish tails, invariants and cost, and approve product-specific freshness and protection limits. [Capacity](03-design/D06-A-scalability-and-capacity.md) · [Recorder](03-design/D06-A-observability-and-flight-recorder.md) |
| OPEN-11 | Independently attest release gates per artifact, audience and mode. CI cannot arm external execution. LIVE has no deployment, identity, grant or route. | Separate legal, product, owner, security, risk and operational approvals required for any future proposal. All 50 strategy candidates remain empirically unqualified. [Release checklist](03-design/D06-A-cicd-and-release.md) |

## D06-B · Frontend and chart decisions

Keep the existing React/Vite, Wouter, React Query and Radix/Tailwind foundations. Use one private shell, a generated D03 client, a generation-scoped cache and one stream manager per session. The typed display boundary preserves scope, quality, units, provenance and valuation time. Authoritative risk, commands, holdings and P&L stay in the backend. [Frontend architecture](03-design/D06-B-frontend-architecture.md)

Classic stays functional and selected by default. An optional lazy renderer shares the immutable D04/D05 frame, presentation state and upstream subscription. Owner approval follows measured parity; retiring Classic requires a separate decision. Research selection, indicator version and renderer comparisons have distinct controls. [Chart governance](03-design/D06-B-chart-preservation-and-ab-testing.md) · [BitbotUI instructions at the governance commit](https://github.com/SolutioneersInfotech/BitbotUI/blob/373ef5e97275d23323054d588355d3c3fccffa22/AGENTS.md)

Astra Terminal identity, palette, density and visual concepts remain proposed. D03 extension requests, observed data rights, provider conformance, release authority, commercial eligibility and empirical qualification remain open. Stage 3 evidence enables the bounded synthetic Build path. [Visual decisions for review](03-design/D06-B-ux02-visual-concepts.md)

**D06-B-R.** Preserve the protected Workspace route and a deterministic, broker-independent read model. Bind historical observations to immutable plans. Deliver member-scoped notifications through existing outbox/jobs. Competition prioritizes the in-app inbox. [Design and gates](03-design/D06-B-R-expert-picks-design.md)

B01 quarantines external execution and legacy signed account paths at HTTP, worker and adapter entrypoints until separately reviewed controls exist. The allowlist is empty. Existing ciphertext retains its legacy authenticated format. [B01 evidence](04-implementation/B01-security-containment.md)

B02 freezes a single Predator OpenAPI/schema package. The frontend consumes generated bytes and pins the producing commit plus specification digest. Optional profiles require explicit implementation and entitlement checks. [B02 evidence](04-implementation/B02-contract-foundation.md)

B03 pins PostgreSQL 16 for two isolated simulator databases. Apps use bounded pools and account-scoped, serializable operations. The restricted financial command atomically records synthetic funding, postings, sequence and audit. Later commands require independent grants and invariant tests. [B03 evidence](04-implementation/B03-postgresql-foundation.md)

B04-A keeps the canonical session directory in PAPER and rechecks account grants in the requested simulator database. Passive socket checks must respect idle expiry. The browser fences results by scope generation. Both profiles remain gated pending issuer and stream integration. [B04-A evidence](04-implementation/B04-A-session-api-foundation.md)

**B08-A.** Bind current staged entry holds without reserving twice. Keep risk admission and dispatch roles separate. Persist submitting before recording-adapter I/O and recover ambiguities through lookup only. Use durable b08_work rows for this bounded offline increment. Execution observations await B08-B accounting. LIVE remains disabled. [Evidence](04-implementation/B08-A-durable-execution.md)

**B08-B.** Book only explicit fee-complete synthetic execution facts. Persist raw notional and half-even cumulative settlement basis, exact native fee allocations and cumulative-original FIFO residuals. Require matched completeness evidence for terminal hold release. Keep grouped public admission, non-USD charges and correction processing gated. Current portfolio projections expose valuation quality and unavailable values. [Evidence](04-implementation/B08-B-financial-ledger.md)

B14-A selects a Windows DPAPI-protected local reviewer supervisor over additional infrastructure. API and worker remain separate processes using existing durable PostgreSQL state. Process heartbeats are separate from financial/protection readiness. This topology does not qualify production deployment. [Evidence](04-implementation/B14-A-operational-readiness.md)

**B15-A3.** Keep manual identity admission compatible while introducing an opt-in private PostgreSQL identity directory. Enrollment requires cryptographically verified issuer/subject plus explicit operator policy; runtime has only restricted enrollment functions, and workers have read-only directory authority. Use pending/ready state across separate PAPER/BACKTEST commits with idempotent recovery rather than claiming distributed atomicity. Import existing mappings without rewriting identities/accounts/financial facts. [Evidence](04-implementation/B15-A3-database-onboarding.md). Real provider activation and multi-replica login remain unresolved.
