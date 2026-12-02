# P03 — TradeAstra engineering roadmap and dependency plan

**Stage:** 2 — Plan  
**Authoritative baseline:** U01–U06; P01 Product Requirements; P02 Strategy Research Specification, Strategy Catalogue and Validation Protocol.  
**Evidence branch at planning:** `codex/stage1-u04-integration-audit`, P02 head `fd3e7bd337ea0645e0117baa96cd3659d953de4d`.  
**Scope:** actionable planning only. Technology and infrastructure selection remains Stage 3: Design. No production credentials, accounts or order execution used.

## 1. Executive direction

Proceed with security containment before credential-backed activity. Build stable domain/interface contracts before parallel engine or adapter implementation. Keep the initial system a modular monolith with explicit module boundaries; scale independent worker processes for resource-heavy or latency-sensitive workloads without pre-committing to microservices. Live execution remains disabled throughout competition work.

The existing code is a partial starting point rather than a safe trading foundation. The U05 blockers include a source-embedded encryption key, master-key logging, historical `.env`, unauthenticated order route, Delta sizing assumptions, credential owner-field mismatch, ambiguous order retries/fill states, process-local bot concurrency, absent deterministic risk and mode isolation. Roadmap completion must be demonstrated with mocks, synthetic data and isolated paper/sandbox environments.

## 2. Work breakdown and implementation tasks

Effort is T-shirt sizing for planning, not a schedule commitment: **S** days, **M** roughly 1–2 weeks, **L** roughly 2–4 weeks, **XL** multiple coordinated increments. Team capacity and legacy data migrations may change estimates. Suggested model/reasoning and Codex capabilities are recommendations, not statements about what model performed this planning.

### P0 — Containment and shared contracts

| ID / priority | Task and scope | Dependencies / parallel work | Deliverables and measurable acceptance | Required automated tests | Complexity; suggested Codex; capabilities | Evidence |
|---|---|---|---|---|---|---|
| R01 P0 | Secret containment in Predator: remove source key and key logging, managed key-provider boundary, rotate affected material, assess history/logs safely. No values in artifacts. | Start immediately. Parallel with R02, R03 only after source path boundaries agreed. | No secret literals in source or full Git history scan; app fails closed without key provider; rotation plan and affected credential revocation ownership documented. | Secret scan current/history using synthetic canary; startup log sentinel test; encryption round-trip/tamper/key-version tests. | M/L; gpt-6.2-astra high for security design, gpt-6.2-sol medium for scoped implementation; shell/Git, secret scanner, independent security review, isolated worktree. | Containment report, scan evidence without values, rotation checklist, test results. |
| R02 P0 | Remove production mount for unauthenticated test order path and establish server-derived identity, explicit sandbox-only access gates. | Start immediately, coordinate API route ownership with R03. | Unauthenticated and cross-user requests cannot invoke an order adapter; production route table contains no public order endpoint; no request-body userId authority. | Mock adapter call-count remains zero for unauthorized requests; route registration test across production/test profile; owner A/B test. | S/M; gpt-6.2-sol medium; test fixtures, branch/worktree; independent review by security-capable reviewer. | Route inventory diff, mock test output, security signoff. |
| R03 P0 | Finalize shared contracts v1: identity/tenant/account, execution mode, Instrument, market data/bar, strategy config/intent, RiskDecision, order/fill/position, error and event schemas. | P01/U06/P02; inputs from R01/R02 findings. Can parallelize review of each contract, but publish one versioned contract bundle before implementation agents split. | Schema docs + examples; compatibility/version policy; no unresolved unit/owner/mode fields; API event/data ownership documented. | Schema validation fixtures and compatibility tests; negative tests for unknown mode/units/status. | L; gpt-6.2-astra high; architecture/design review, repository search; no implementation yet; independent cross-functional review. | Contract decision record, diagrams, schemas and examples. |
| R04 P0 | Identity and audit containment across REST/WebSocket: owner-scoped queries; authenticated websocket, authorized subscription; remove broad private broadcasts; redact logs/signatures. | R03 identity and event contracts. Backend and frontend work parallel once API/event schema frozen. | Cross-user reads/subscriptions rejected; private events only to authorized owner; signature/raw sensitive payloads absent logs. | A/B tenancy tests on APIs and WS; redaction sentinel tests; subscription lifecycle tests. | L; gpt-6.2-astra high for security-critical paths; mock WS, threat-model review, two independent reviewers. | Test reports, route/access matrix, redaction evidence. |

### P1 — Correctness foundation and isolated research execution

| ID / priority | Task and scope | Dependencies / parallel work | Deliverables and measurable acceptance | Required automated tests | Complexity; suggested Codex; capabilities | Evidence |
|---|---|---|---|---|---|---|
| R05 P1 | Domain persistence and migrations: typed tenant/account/instrument/bot/strategy version/mode/order intent/order/fill/position/risk decision/backtest run/paper ledger. | R03; can parallelize model families by schema areas once shared IDs/units/states fixed. | Versioned migration plan; financial facts append-only; unique idempotency constraints; indexes and pagination; old data mapped or quarantined. | Migration forward/backward compatibility on synthetic snapshots; uniqueness/concurrency tests; financial record immutability tests. | XL; gpt-6.2-astra high; coding worktree, migration harness, independent data review. | Data dictionary, migration rehearsal, query/index plans. |
| R06 P1 | Unified API contract and frontend client; repair missing portfolio/close/disconnect/expert-picks paths by implementing agreed contracts or removing unsupported UI. Normalize errors/status enum. | R03; can run frontend and backend implementation streams after schemas; R04 auth precedes exposing APIs. | Every frontend request has a contract; no hardcoded host literals; missing data explicit rather than fabricated zero; type-safe status and error states. | Consumer/provider contract tests, auth-negative tests, route inventory test, component error-state tests. | L; gpt-6.2-sol medium/high; frontend+backend separate worktrees, API contract checker, independent integration review. | OpenAPI or equivalent, route matrix updated, CI results. |
| R07 P1 | Instrument registry and market data gateway v1: normalized metadata/bars, data quality/watermark, market calendar, source entitlement, capability status. | R03; interface first. Broker/data adapter skeletons can proceed in parallel against mock adapter. | Verified instrument records distinguish analysis/simulation/sandbox/live eligibility; missing precision/session/source blocks trading. | Golden instrument unit/lot/tick fixtures; stale/gap/timezone/corporate-action tests; adapter contract tests. | XL; gpt-6.2-astra high for domain; mocked providers, data-quality harness, market-data reviewer. | Instrument catalog, source/entitlement matrix, data quality report. |
| R08 P1 | Broker/execution gateway and conformance harness. Reconcile CCXT/custom adapter duplication; initially support Delta only where product capabilities and sandbox endpoints are verified. | R03/R05/R07. Independent mock adapter can start before provider-specific implementation. | No adapter can bypass normalized intent/risk; capabilities reported dynamically; unsupported product/order type rejected; credentials scoped per mode/account. | Mock provider contract for create/query/cancel/partial fills/timeout/rate limits; duplicate accepted-then-timeout test; no live network test. | XL; gpt-6.2-astra high; mock framework, adapter conformance harness, security review. | Capability matrix, conformance output, environment mapping decision. |
| R09 P1 | Durable execution workflow: intent journal, idempotency, order state machine, partial-fill ledger, cancel/replace, reconciliation and account reservations. | R03/R05/R08; Risk integration R10 before paper/live order route. | Ambiguous submit becomes UNKNOWN and reconciles before retry; order/fill/position state recovers after restart; per-account concurrency fenced. | Lost response, duplicate delivery, partial fills, concurrent reservation, worker crash/restart and mismatch mocks. | XL; gpt-6.2-astra high; worktree, state-machine model/property tests, independent correctness review. | Failure-injection suite, lifecycle diagrams, reconciliation evidence. |
| R10 P1 | Risk Guardian v1: deterministic pre-trade + portfolio constraints, account capital reservation, stale-input fail-closed, kill switch and protective-exit priority. | R03/R05/R07/R09 contract; can develop pure risk evaluator in parallel with data gateway against fixtures, integrate after schema. | Every order path has auditable allow/deny; concurrent intents cannot exceed configured allocation; stale/unreconciled account stops new exposure. | Property/boundary tests, race tests, stale price/equity tests, kill-switch fail-closed tests, protect-exit degraded-mode tests. | XL; gpt-6.2-astra high; property testing, risk quant review, independent security/risk approval. | Risk policy spec, test vectors, threat/failure review. |
| R11 P1 | Explicit mode isolation BACKTEST/PAPER/SANDBOX/LIVE. LIVE remains unavailable; paper has independent ledger and cannot instantiate live adapters. | R03/R05/R08/R09; integrate before any order-shaped interface. | Mode persisted and immutable on intent; credentials/hosts/ledgers isolated; only approved adapter capabilities available in each mode; live arming absent/disabled. | Dependency graph test; mode-to-host matrix; cross-ledger isolation; paper test proving live adapter factory not called. | L/XL; gpt-6.2-astra high; architecture tests, mock adapters, security review. | Mode threat model, isolation test output, deployment configuration review without secret values. |
| R12 P1 | Fill-based accounting and Profit Manager core policies. | R03/R05/R07/R09/R10; pure accounting can proceed with fixtures while adapter work proceeds. | Position derives only from confirmed fills; fees/funding/FX/multiplier represented; exits capped by remaining reconciled position. | Hand-calculated partial-fill/fee/funding/FX fixtures; duplicate fill/idempotency; stop gap and partial-exit tests. | XL; gpt-6.2-astra high; accounting reviewer, deterministic ledger fixtures. | Accounting policy, reconciliation report, exit policy test matrix. |

### P2 — Strategy engine, backtesting and target competition slice

| ID / priority | Task and scope | Dependencies / parallel work | Deliverables and measurable acceptance | Required automated tests | Complexity; suggested Codex; capabilities | Evidence |
|---|---|---|---|---|---|---|
| R13 P2 | Strategy runtime/registry: pure deterministic evaluator, closed-bar cursor, injected clock, checkpoint/replay, composition DAG; initially implement four P0 families and retain RSI/MA baselines. | R03/R07; pure feature libraries can parallelize after data and config schemas freeze. | No broker/DB/HTTP/time dependency in strategy package; same inputs produce byte-equivalent intents; duplicate bar emits one signal; unsupported strategy rejected. | Causality/future-data perturbation, incomplete-bar, checkpoint replay, deterministic golden tests, output bound tests. | XL; gpt-6.2-astra high for architecture, gpt-6.2-sol medium for family modules; test harness, independent quant review. | Strategy contract, family specs, replay artifacts. |
| R14 P2 | Backtest engine and qualification pipeline per P02; simulated broker, point-in-time data manifest, costs, walk-forward and holdout. | R03/R05/R07/R09/R10/R11/R13; independent research worker can build once simulator interfaces fixed. | Reproducible run manifest/hash, realistic fills/costs, leakage checks, no live adapter path; qualification includes uncertainty and all trial records. | Deterministic replay; look-ahead/survivorship/vintage macro tests; cost stress; artifact hash repeatability; concurrency/cancel tests. | XL; gpt-6.2-astra high; mock data, quant independent review, isolated research worktree. | Validation reports, experiment manifests, data lineage and protocol evidence. |
| R15 P2 | Paper trading forward engine and operations view. | R05/R07/R09/R10/R11/R12/R13; frontend can build mock-driven UI in parallel after event/API contracts. | Paper account separated; decisions/fills/fees recorded; restart, duplicate event and stale data recovered; explicit non-live banner. | Mode-isolation, forward-event replay, worker crash, partial fill and reconciliation tests with mocks. | L/XL; gpt-6.2-sol medium/high; mock provider, UI test harness, independent risk review. | Paper test evidence, operational runbook, known simulator limitations. |
| R16 P2 | Strategy catalogue research program for 15 families / 50 candidates, including verified primary references and candidate data/cost definitions. | P02 catalogue corrections; R07 data contract. Quant research can proceed in parallel with core software; no code promotion before evidence. | 50 IDs mapped; primary references verified and claims categorized; datasets, costs, regimes, failure and acceptance criteria reviewed; no unsupported efficacy claims. | Citation/source verification checklist; candidate schema completeness; research dataset provenance checks. | XL / ongoing; gpt-6.2-astra high for synthesis plus qualified human quant independent review; web research if authorized, citation verification skill if available, no autonomous profitability claims. | Reference register, candidate research briefs, evidence-quality log. |
| R17 P2 | Competition UI and end-to-end vertical slice across five asset categories via verified data or clearly labelled simulation, four P0 families, backtest and paper only. | R06/R07/R11/R13/R14/R15; UI foundations may begin with mock contract while backend builds. | User sees five categories; each instrument shows VERIFIED or SIMULATED; P0 families selectable only when valid; no live credential path; one mock broker addable by registration without core/UI hardcoding changes. | Frontend/backend contract tests; Playwright journeys with mocks; accessibility basic checks; capability discovery test; live-adapter-not-called assertion. | XL; gpt-6.2-sol medium/high; separate frontend/backend worktrees after contracts, browser test tooling, independent UX/security review. | Demo script, test evidence, capability matrix, release checklist. |

### P3 — Rebrand, scale validation, operations and subsequent families

| ID / priority | Task and scope | Dependencies / parallel work | Deliverables and measurable acceptance | Required automated tests | Complexity; suggested Codex; capabilities | Evidence |
|---|---|---|---|---|---|---|
| R18 P3 | Early visible TradeAstra rebrand and UI integration cleanup. Coordinate project/auth identity migration separately; remove old URLs/mock chart and stale routes only when replacements are verified. | R03/R06; visible branding can proceed in M1, before R17; auth identity migration requires its own compatibility plan. | User-visible naming, package/docs/assets/config consistent; no BitBot production URLs; audit strings and accessibility/errors. | Source string/url scans; route build tests; auth project claim integration tests; visual regression smoke. | M; gpt-6.2-sol medium; frontend worktree, visual/browser verification, independent review. | Rebrand checklist, screenshots/test output, identity migration record. |
| R19 P3 | Observability and secure operations: metrics/traces/log redaction, health/readiness, alerting, audit Flight Recorder, backup/restore and recovery drills. | R03; establish schemas/hooks in M0, integrate with R05/R09/R10/R12 as they land; operational signoff follows durable paths. | Correlation across decision-intent-order-fill; no secret telemetry; health distinguishes degraded data/execution/reconciliation; restore meets approved RPO/RTO. | Redaction canary, trace completeness, backup restore and failure alert simulations. | L; gpt-6.2-astra high for threat/reliability, medium for instrumentation; observability tooling, ops/security review. | SLO dashboard definitions, runbooks, restore and incident drill reports. |
| R20 P3 | CI checks/test infrastructure, then CI/CD, migrations, staged deployment, autoscaling and graceful shutdown. | R03; scaffold test/lint/security gates in M0, integrate deployments after R05/R18/R19 contracts. | Reproducible signed build, migration gate, rolling rollback, graceful worker drain/lease transfer; no secrets in artifacts. | Pipeline policy tests, migration rehearsal, shutdown/restart recovery, rollback smoke. | L; gpt-6.2-sol medium; CI tooling, release engineering independent review. | Release evidence, SBOM/provenance as selected in Stage 3, deployment/runbook. |
| R21 P3 | Phased performance/capacity validation for API, WS, bots, backtests and resource isolation. | Start baselines in M0; module-specific tests as R07 onward land; competition-scale validation after R17 with R19/R20 instrumentation/deployment gates. R22 is not a prerequisite. | Targets measured and report p50/p95/p99, error rate, saturation, cost and workload assumptions; correctness/isolation tests pass under load. | Load, stress, spike, endurance, concurrency, noisy-neighbor and worker-priority tests. | XL; gpt-6.2-astra high for benchmark plan, gpt-6.2-sol medium for test tooling; load-test capability, isolated environment, independent SRE review. | Benchmark reports and capacity plan per milestone. |
| R22 P3 | Subsequent family/candidate implementation: P1 families then P2 then P3 per P02; verified data and qualification gates per instrument. | R07/R13/R14/R16; each family team parallel after strategy contract, feature registry and research source packages freeze. | Family-specific deterministic tests, candidate acceptance, no promotion without independent validation/paper and instrument capability. | Family unit/property/replay + candidate validation protocol; multi-leg fault tests. | XL/continuous; gpt-6.2-astra high for complex multi-leg, gpt-6.2-sol medium for bounded features; worktrees/agents only after interface freeze; independent quant/risk approval. | Strategy specs, references, validation packages and paper evidence. |

## 3. Shared interfaces to freeze before parallel implementation

Do not split agents or worktrees across core modules until these v1 contracts are reviewed and recorded under R03:

1. **Identity/tenancy:** tenant/user/account ownership IDs; service vs user principal; authorization scope and audit actor.
2. **Mode:** immutable BACKTEST/PAPER/SANDBOX/LIVE execution mode, environment/account namespace and allowed adapter capabilities.
3. **Instrument:** canonical ID, asset class, venue symbol, units, currencies, tick/lot, multiplier, calendar/session, expiry/roll and capability flags.
4. **Market data:** timestamp, timezone, source/entitlement, closed/completeness watermark, corrections, OHLCV/quotes/funding/curve/event schema.
5. **Strategy:** versioned config schema, deterministic context, checkpoint/state, intent/target-position output, no-trade reason and idempotency key.
6. **Risk:** exposure snapshot, reservation token/version, deterministic allow/deny, risk limit version, protective-exit priority.
7. **Execution:** durable intent and idempotency ID; normalized order/fill state; fee/currency; cancellation; unknown/reconciliation contract.
8. **Position/accounting:** fill-ledger source of truth, position projection, cost basis, FX and funding semantics.
9. **Events/API:** event IDs, ordering/replay cursor, tenant scope, error/status enums, pagination and compatibility policy.
10. **Provider capability:** data-only vs executable, supported assets/instruments/modes/order types, auth lifecycle, quota and health.

After freeze, bounded tasks can be delegated to independent agents/worktrees against mock adapters and contract tests. Never let separate workers define competing order states, instrument units or tenant IDs.

## 4. Dependency DAG and critical path

```mermaid
graph TD
  R01[Security containment] --> R04[Tenant isolation]
  R02[Remove public order route] --> R08[Execution gateway]
  R03[Shared contracts v1] --> R05[Domain persistence]
  R03 --> R06[API client/contracts]
  R03 --> R07[Instrument/data gateway]
  R03 --> R10[Risk Guardian]
  R03 --> R13[Strategy runtime]
  R03 --> R19[Observability scaffolding]
  R03 --> R20[CI/test infrastructure]
  R04 --> R06
  R05 --> R08
  R05 --> R09[Durable order/fill/reconciliation]
  R05 --> R14[Backtest]
  R05 --> R15[Paper forward trading]
  R05 --> R19
  R06 --> R17[Competition UI slice]
  R06 --> R18[Early visible rebrand]
  R07[Instrument/data gateway] --> R08
  R07 --> R10
  R07 --> R12[Accounting/profit policies]
  R07 --> R13
  R07 --> R14
  R07 --> R15
  R07 --> R17
  R07 --> R22[Remaining strategy families]
  R08 --> R09
  R08 --> R11[Mode isolation]
  R09 --> R10
  R09 --> R11
  R09 --> R12
  R09 --> R14
  R09 --> R15
  R09 --> R19
  R10 --> R11
  R10 --> R12
  R10 --> R13
  R10 --> R14
  R10 --> R15
  R10 --> R19
  R11 --> R14
  R11 --> R15
  R11 --> R17
  R12 --> R15
  R12 --> R17
  R12 --> R19
  R13 --> R14
  R13 --> R15
  R13 --> R17
  R13 --> R22
  R14 --> R15
  R14 --> R17
  R14 --> R22
  R15 --> R17
  R16[Research references/candidate specs] --> R22
  R17 --> R21[Competition capacity validation]
  R18 --> R20
  R19 --> R20
  R19 --> R21
  R20 --> R21
```

**Critical path to competition demo:** R01/R02 → R03 → R05/R07 → R08/R09 → R10/R11 → R13 → R14 → R15 → R17. R06, early R18 branding, R19 instrumentation and R20 CI/test scaffolding proceed as soon as their contracts are available. R21 baseline tests start in M0; competition capacity validation follows R17 and does not wait for R22. Full capacity signoff still requires R19/R20.

**Safety gates cannot be parallelized away:** no order-capable implementation merges without R01/R02 and R03 review; no paper/backtest integration without R11 mode isolation; no competition acceptance without risk and tenant-isolation tests.

## 5. Phased milestones and parallel workstreams

### M0 — Containment and contract freeze

- Complete R01–R04. Disable credential-backed paths while containment is incomplete.
- Start R19 telemetry/redaction contracts and R20 test/CI scaffolding; establish initial workload assumptions and baseline performance fixtures (users, REST, WS, bots, workers).
- Publish R03 interface package and mock examples. Decide ownership of current repository modules and API endpoints.
- Entry to M1 requires no exposed test order route, secret logging removed and tenant/WS tests green in mocked CI.

### M1 — Safe domain foundation

- Implement R05–R08 in parallel against frozen R03. Create synthetic instrument catalog and mock broker/data adapters before provider assumptions. Start visible TradeAstra branding under R18 after R03/R06; keep auth identity/claims migration on a separately reviewed path. Add module performance tests as components land.
- Verify Delta capabilities per product and environment; do not infer broader markets. Create one additional mock broker for extension proof.
- Entry to M2 requires schema migrations, capability discovery and adapter contract suites passing.

### M2 — Durable simulated execution and risk

- Implement R09–R12. No live adapter enabled. Prioritize unknown order reconciliation, idempotency, partial-fill correctness, account reservation and hard kill switch.
- Entry to M3 requires crash/restart and concurrent-worker tests pass, paper cannot reach live adapter, and fill-derived ledger reconciles synthetic examples.

### M3 — Competition vertical slice

- Implement four P0 families with deterministic bar engine. Support five market categories using either verified eligible market data or unmistakably labelled simulation. It is acceptable that some categories have no executable broker in this slice.
- Complete reproducible backtest and isolated paper journey; show data provenance, costs, risk decision, fills and P&L. Add no live execution.
- Demonstrate a new mock broker through registry/capability metadata without modifying core strategy/risk/backtest engines or hardcoded UI selectors.
- Complete competition-scale capacity validation for the slice after R17, using R19/R20 instrumentation and environment gates; remaining strategy families R22 do not block these tests. Entry requires tests, demo script and P01 acceptance mapping, with all unsupported combinations rejected clearly.

### M4 — Research expansion and sandbox

- Complete verified research references and candidate briefs (R16), implement P1 families when data exists, expand backtest datasets, test forward paper; add sandbox adapter only after conformance and isolation review.
- P2/P3 families remain sequenced by P02 research readiness. No candidate considered approved due only to implementation completion.

### M5 — Production readiness and staged rollout

- Complete operational rebrand/auth migration coordination, R19–R21 audit/runbooks, deployment/restore, resilience and full phased scale validation. Visible branding is already delivered earlier; R22 is not a prerequisite for competition capacity signoff.
- Live eligibility is separate project gate after R01–R12, provider/legal/instrument/risk reviews and operational kill-switch exercise. P03 does not authorize live enablement.

### Parallel workstreams after R03

- **WS-A Security/Identity:** R01–R04 then continuous security verification.
- **WS-B Domain/Data/Integrations:** R05, R07, mock adapter, R08.
- **WS-C Execution/Risk/Accounting:** R09–R12, tightly coordinated on shared states.
- **WS-D Quant Research/Strategy:** R13, R16 and later R22 using frozen context/intent contract.
- **WS-E Simulation/UI:** R14–R18 using only mocked contracts until integration gate.
- **WS-F Reliability/Delivery:** R19–R21, scaffold early and validate against real architecture later.

## 6. Vertical slice versus competition and production

| Scope | Included | Explicitly excluded |
|---|---|---|
| First working vertical slice | One verified crypto instrument or deterministic synthetic instrument; one mock/verified market-data adapter; one simple Trend Rider or Channel Breaker; deterministic bars, paper ledger, basic risk checks, flight recorder event chain. | Other assets, multi-leg strategies, live credentials/orders, unverified performance. |
| Competition target | Five asset classes represented via verified data or clearly marked simulation; Trend Rider, Channel Breaker, Volatility Shield, Range Master; Alpha Lab backtest and paper; dynamic instrument/broker discovery; mock broker onboarding proof; cost-aware reporting. | Live execution, false claims of provider support/profitability, remaining families as completed features. |
| Subsequent production roadmap | Remaining 11 strategy families and 50 candidates via research gates; verified providers; sandbox; independent workers; security, reliability, capacity and operational readiness; separately approved live release. | Any release that bypasses security/risk/tenant correctness for speed or benchmark results. |

## 7. Performance and capacity validation plan

Performance work is incremental: establish workload assumptions and baseline fixtures in M0, run component benchmarks as modules land, complete competition-slice load validation after R17, and continue broader endurance/noisy-neighbor/resource-isolation tests for production readiness. These phases do not imply P01 targets have been achieved; every number remains unverified until benchmark evidence records environment, workload and results. R22 strategy expansion is not a gate for competition capacity testing.

P01 goals are proposed and unmeasured: 1,000 concurrent users, 1,000 WS, 1,000 bots, 500 REST req/s, cached read p95 <100 ms, risk p95 <20 ms, 10 concurrent backtests, 99.9% monthly availability; long-term design 100k+ users/WS/bots, 10k+ REST req/s, 99.99% aspirational.

| Phase | Workload/acceptance |
|---|---|
| Baseline | Define workload mixes, request payload sizes, bot cadence, bars/features, market-data fanout, account concentration, backtest horizon, provider quotas and cost envelope. Benchmark each critical path with correctness assertions. |
| Competition | Demonstrate 100 concurrent user sessions, 100 WS, 100 paper bots and 50 REST req/s as provisional smoke targets, not P01 fulfillment. Ensure resource caps keep backtests from delaying risk/event handling. |
| Pre-production initial objective | Load toward P01 1k user/WS/bot, 500 req/s, 10 backtests. Measure p50/p95/p99, error rate, queue lag, risk latency, event lag, memory/CPU, DB saturation, provider quota and cost. Targets pass only on measured reports. |
| Scale-out design validation | Independently add API replicas, data workers, strategy workers, execution/reconciliation workers and research workers; test 10x long-term user/WS/bot/throughput objectives in staged experiments. Long-term numbers are design targets, not a promise. |
| Resilience/endurance | Spike/reconnect storm, provider throttling, partial outage, worker kill/restart, database failover, long endurance and noisy-neighbor tests. Verify leases, backpressure, dead letters, priority exits, tenant fairness and no duplicate intents/fills. |

At every scale, rerun tenant isolation, order idempotency, risk reservation and paper/live isolation checks. If performance optimization changes accounting or risk result, it is rejected regardless of throughput.

## 8. Codex delivery workflow and independent review

- Use one worktree per parallel workstream after R03 is frozen. Branches stay isolated; integration through contract tests and small PRs.
- Agents are appropriate for bounded parallel tasks such as independent provider mock conformance, UI screens against frozen schemas, research reference verification and test fixture authoring. Do not delegate security key removal, risk policy semantics or accounting changes without a named independent reviewer and shared contract.
- Suggested implementation models are in R01–R22 tables. Use high-capability model/reasoning for security, data model, execution state machine, risk, accounting and strategy contract design; efficient coding models for bounded UI, tests and adapters. Actual U01–P03 model/reasoning/session metadata must be recorded from runtime when available and never inferred from suggestions.
- Keep tests mocked/synthetic in normal CI. No production credentials/accounts/trades. Any integration requiring provider credentials uses isolated sandbox only after explicit capability and security gate.
- Each task records design decision, changed files, contract version, automated tests, failure-injection evidence, known limitation and reviewer approval. Preserve audit artifacts without secrets.

## 9. Stage 3 decisions deliberately deferred

Stage 3: Design will choose persistence/queue/cache/topology, event delivery guarantees, worker lease/fencing implementation, secret manager/KMS, deployment/cloud, autoscaling, API schema mechanism and migration strategy. Inputs required: workload model, data rights, broker capability matrix, RPO/RTO, operational ownership, cost envelope and failure-test results. Avoid selecting tools before these constraints are known.

## 10. Evidence and metadata

- U01–U06: `docs/codex-evidence/01-understand/`.
- P01: `docs/codex-evidence/02-plan/P01-product-requirements.md`.
- P02: `P02-quantitative-strategy-specification.md`, `P02-strategy-catalogue.md`, `P02-validation-protocol.md` in this directory. P03 corrects CR-02 and SP-04 in the catalogue and makes verified primary references an explicit P02 validation deliverable.
- Planning artifact requirements: each R01–R22 task must create task-specific decision, test and review evidence described above; no secret values.

**Metadata:** Active model available to this session is `gpt-6-luna`. Reasoning effort and stable session reference are unavailable in the visible task metadata. Capability used: shell/Git and static evidence/document review. Recommended model/reasoning in task rows is planning guidance, not actual model-use history.
