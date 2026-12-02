# P03 — Engineering dependency matrix

**Companion to:** `P03-engineering-roadmap.md`.  
**Authority:** U01–U06 and P01–P02, reconciled by P04. The adjacency list below is the single authoritative dependency graph for this roadmap revision; milestone prose describes timing but does not add hidden prerequisite edges.
**Purpose:** expose prerequisites, safe parallel work, test evidence and critical path. A dependency is a merge/integration gate, not permission to skip security review.

## 1. Task index

| Task | Priority | Outcome | Depends on | May parallelize after |
|---|---|---|---|---|
| R01 | P0 | Secret containment/key rotation/history response | None | Immediately with R02/R03 drafting |
| R02 | P0 | Remove unauthenticated order route | None | Immediately; integrate after R03 |
| R03 | P0 | Shared domain/API/event contract v1 | U06/P01/P02 | Review subcontracts in parallel; implementation waits for freeze |
| R04 | P0 | Tenant-scoped REST/WS, redacted logging | R01,R03 | Backend/frontend substreams after auth/event contracts |
| R05 | P1 | Domain persistence and migrations | R03 | Model areas after shared IDs/states freeze |
| R06 | P1 | Typed API/client and missing route reconciliation | R03,R04 | Front/back after API schemas freeze |
| R07 | P1 | Instrument and market-data gateway | R03 | Mock provider/data tests after market contracts freeze |
| R08 | P1 | Broker/order gateway and adapter conformance | R02,R03,R05,R07 | Mock broker first; venue-specific adapters in parallel |
| R09 | P1 | Durable order/fill lifecycle, idempotency, reconciliation | R03,R05,R08 | Persistence/event processing after state machine freeze |
| R10 | P1 | Risk Guardian, atomic reservations, kill switch | R03,R07,R09 | Pure risk evaluator with fixtures; integration after reservation contract |
| R11 | P1 | BACKTEST/PAPER/SANDBOX/LIVE isolation | R03,R05,R08,R09,R10 | Mode-specific tests after adapter contract |
| R12 | P1 | Fill-based accounting and profit policies | R03,R05,R07,R09,R10 | Pure accounting fixtures while adapter work proceeds |
| R13 | P2 | Strategy runtime, feature library, four P0 families | R03,R07,R10 | Individual pure family implementations after evaluator context freeze |
| R14 | P2 | Historical backtest and qualification runner | R05,R07,R09,R10,R11,R13 | Simulated broker/UI test fixtures after run manifest freeze |
| R15 | P2 | Forward paper bot lifecycle and view | R05,R07,R09,R10,R11,R12,R13 | UI can use mocked paper event stream |
| R16 | P2 | Research references and 50 candidate briefs | P02 catalogue; data needs R07 | Research by family in parallel with source verification |
| R17 | P2 | Competition UI/e2e five-class demo | R06,R07,R11,R13,R14,R15 | Frontend mock screens after schemas freeze |
| R18 | P3 | Early visible TradeAstra brand; separate auth identity migration | R03,R06 | Brand/UI cleanup in M1 after route/API contract; auth claim migration separately coordinated |
| R19 | P3 | Observability, audit recorder, DR/runbooks | R03; integrate R05,R09,R10,R12 | Telemetry/redaction contracts in M0; instrument features as modules land; DR signoff after durable paths |
| R20 | P3 | CI/test infrastructure, then CI/CD, migrations, staged deploy and shutdown | R03; integrate R05,R18,R19 | Test/lint/security checks scaffold in M0; deploy gates after contracts are agreed |
| R21 | P3 | Phased capacity/performance and isolation testing | Workload model from M0; modules as they land; R17/R19/R20 for competition validation | Baseline in M0, per-module benchmarks incrementally, competition validation after R17; R22 is not a prerequisite |
| R22 | P3 | Remaining families/candidates in priority order | R07,R13,R14,R16 | Teams by family once common interface and feature registry stable |

## 2. DAG adjacency list

```text
R01 -> R04
R02 -> R08
R03 -> R05, R06, R07, R08, R09, R10, R11, R12, R13, R14, R15, R19, R20
R04 -> R06
R05 -> R08, R09, R14, R15, R19
R06 -> R17, R18
R07 -> R08, R10, R12, R13, R14, R15, R17, R22
R08 -> R09, R11
R09 -> R10, R11, R12, R14, R15, R19
R10 -> R11, R12, R13, R14, R15
R11 -> R14, R15, R17
R12 -> R15, R17, R19
R13 -> R14, R15, R17, R22
R14 -> R15, R17, R22
R15 -> R17
R16 -> R22
R17 -> R21
R18 -> R20
R19 -> R20, R21
R20 -> R21
R21 -> operational capacity signoff
```

### Critical path

`R01/R02 → R03 → R05 + R07 → R08 → R09 → R10 + R11 → R13 → R14 → R15 → R17 → R21` (competition validation); full capacity signoff also requires R19/R20. R18 branding, R19 instrumentation, R20 CI/test scaffolding and R21 baseline fixtures start early. R22 is not on the competition-capacity path.

R03 must freeze before parallel coding. R08 adapter coding may use mocks before R05 migrations complete but cannot integrate against live credential paths. R10 risk math can be prototyped in isolation, but order gateway integration is gated by R09 account reservations and R07 instrument metadata. Backtest work is gated by mode isolation and deterministic strategy contract. Competition capacity validation follows R17 and can run before R22; full production capacity signoff requires R19/R20 and production-like workload profiles.

## 3. Interface freeze checklist

| Interface | Required fields / decisions | Consumers | Freeze gate |
|---|---|---|---|
| Principal/tenant | tenant/user/account IDs, roles, service actor, ownership predicates | API, credentials, bots, WS, ledger | No REST/WS implementation can assume caller-supplied user ID. |
| Execution mode | mode enum, environment/account namespace, allowed capabilities, live arm state | Bot, API, broker, paper, backtest, UI | Mode immutable on run and order intent; fail-closed mapping. |
| Instrument | canonical ID, class, venue symbol, units/currencies, tick/lot/multiplier, sessions, expiry/roll, eligibility | Data, strategy, risk, broker, UI | No generic quantity without unit metadata. |
| Market data | OHLCV/quote/funding/curve/event schemas, timestamps, completeness, watermark, source/version/entitlement | Data, feature engine, strategy, backtest, UI | Closed-bar/revision semantics fixed. |
| Strategy evaluation | context, config version, state/checkpoint, target/intent, reason/no-trade, idempotency key | Strategy, automation, paper/backtest/live | Pure deterministic contract with injected time/data. |
| Risk evaluation | account snapshot, positions/open intents, limits version, reservation, allow/deny/reason, protective action | API, execution, portfolio, exit manager | Atomic reservation and risk-service failure behavior set. |
| Order/fill | idempotency/client ID, normalized statuses, unknown semantics, quantities, price/fee/currency, timestamps, cancel/reconcile | Broker, ledger, UI, recorder | Retry behavior cannot duplicate accepted intent. |
| Position/accounting | fill source, cost basis, multiplier/FX/financing, realized/unrealized, correction event | Ledger, risk, portfolio, profit manager | Financial consistency policy defined. |
| Provider capabilities | data/execution, instruments, order types, auth, mode endpoints, quota, permissions, health | Integration marketplace, selectors, gateway | UI options generated from capability data. |
| API/events | route/version, pagination, error/status enums, event ID/order/replay, tenant scope | Frontend/backend, WS, jobs | Contract tests block incompatible change. |

## 4. Parallelization and merge policy

- **Before freeze:** parallel work is limited to discovery, threat modeling, contract proposals, synthetic test data and research literature verification. Avoid parallel edits to shared interfaces.
- **After freeze:** assign one bounded module per worktree/agent, one owner for contract registry, contract test required before merge. Mock adapters provide independent integration seams.
- **High-risk modules:** R01, R04, R09, R10, R11 and R12 require an independent reviewer not authoring the implementation. No agent merges its own security/risk/accounting work without review.
- **Agent use:** useful for bounded adapters, family-specific pure strategies, test harnesses, UI components and reference checks. Not suitable for independently inventing order states, units, tenant semantics or risk accounting.
- **Integration:** merge in dependency order; run shared schema/provider contract suites and failure-injection suite. Rebase only within assigned branch/worktree. Never bundle application changes into evidence-only commits.

## 5. Phased gates

| Milestone | Required tasks | Exit evidence |
|---|---|---|
| M0 Containment/contracts | R01–R04; start R19/R20/R21 | Secret containment evidence without values, route/tenant negative tests, frozen contracts, CI/test scaffolding, telemetry/redaction contracts, initial workload assumptions and baseline fixtures. |
| M1 Domain and adapters | R05–R08; early R18 | Migration rehearsal, instrument/data contract, mock broker conformance, verified venue capability matrix, visible TradeAstra brand pass, incremental module benchmarks. |
| M2 Durable simulated trading | R09–R12 | Lost-response/partial-fill/restart/concurrency tests, risk and mode isolation, ledger reconciliation. |
| M3 Competition vertical slice | R13–R17; competition R21 | Four P0 families, five asset categories with data/sim labels, backtest/paper demo, mock broker registration proof, no live path, measured slice load and resource isolation results. |
| M4 Research/sandbox | R16/R22 and verified sandbox adapters | Verified reference register, candidate validation artifacts, sandbox-only conformance and paper-forward evidence. |
| M5 Production scale/readiness | R19–R21 plus coordinated auth identity changes from R18 | Operational/restore runbooks, security review, measured broad capacity reports and separate live gate decision. Visible rebrand is already started in M1; remaining families do not gate competition capacity. |

## 6. P02 corrections and research dependency

- **CR-02** is dated-futures cash-and-carry, distinct from CR-03 perpetual funding arbitrage. Requires dated futures/spot, financing, expiry and (where relevant) storage/insurance inputs.
- **SP-04** primary hypothesis is opening-period return predicting final-half-hour return. Late-session auction momentum is only a separately labelled experimental variant.
- Verified primary research references remain outstanding. R16 must deliver a citation/source register with exact claims verified independently; no strategy gets evidence credit based on family label or unverified citation.

## 7. Capacity planning dependencies

P01 objectives are proposed and unmeasured: initial 1,000 users, 1,000 WS, 1,000 bots, 500 REST req/s, cached read p95 <100ms, risk p95 <20ms, 10 backtests, 99.9% monthly availability; long-term 100,000+ users/WS/bots, 10,000+ REST req/s, 99.99% aspirational.

R21 begins with M0 workload assumptions and per-module baseline fixtures; component performance tests are added as modules land. Competition capacity validation follows R17 with R19 telemetry and R20 test/deployment gates; broader production signoff requires reproducible deployment. Benchmark independently scalable API, data, strategy, execution/reconciliation and research workers. Test concurrent users, connections, bots, REST mix, backtests, provider quotas, queue lag, DB load, backpressure, CPU/memory, noisy-neighbor fairness, graceful shutdown, reconnect storms and worker failure. Report workload assumptions, p50/p95/p99, errors, saturation, cost and correctness invariants. A target is not marked achieved until measured in a documented environment with correctness/security suites passing.
