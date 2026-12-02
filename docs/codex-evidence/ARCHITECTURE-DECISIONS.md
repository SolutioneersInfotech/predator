# Architecture decisions and open questions

This register separates current accepted direction from choices deferred to Stage 3: Design. It does not select cloud, database, broker SDK, queue, cache or deployment products.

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
