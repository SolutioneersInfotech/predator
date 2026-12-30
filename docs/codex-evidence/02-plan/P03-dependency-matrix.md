# P03 — Engineering dependency matrix

**Companion to:** `P03-engineering-roadmap.md`.  
**Scheduling authority.** The [canonical dependency graph](P03-dependencies.json) owns the R01–R22 DAG. The roadmap owns task scope and acceptance. The tracker owns status. Every task key has implementationPrerequisites for starting bounded module work and mergePrerequisites for additional upstream integrations. The union is acyclic. Release gates reference integrated tasks and independently required evidence. A local scaffold may merge incrementally under the general review policy while the full task remains pending.

R01/R02 containment and R03 contract drafting can start immediately. R16 literature review and R19/R20/R21 instrumentation, CI and performance baselines can also start early. Core implementations can use frozen R03 contracts and mocks. Completion requires their integrated dependencies. An order-capable surface must stay unreachable until all applicable safety and release gates pass. Timing estimates depend on staffing and measured work durations.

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
| M3 Competition target | R13–R15 and R17; competition R21 | Four P0 families, five asset categories with data/sim labels, backtest/paper demo, mock broker registration proof, no live path, measured slice load and resource isolation results. |
| M4 Research/sandbox | R16/R22 and verified sandbox adapters | Verified reference register, candidate validation artifacts, sandbox-only conformance and paper-forward evidence. |
| M5 Production scale/readiness | R19–R21 plus coordinated auth identity changes from R18 | Operational/restore runbooks, security review, measured broad capacity reports and separate live gate decision. Visible rebrand is already started in M1; remaining families do not gate competition capacity. |

## 6. P02 corrections and research dependency

- **CR-02** is dated-futures cash-and-carry, distinct from CR-03 perpetual funding arbitrage. Requires dated futures/spot, financing, expiry and (where relevant) storage/insurance inputs.
- **SP-04** primary hypothesis is opening-period return predicting final-half-hour return. Late-session auction momentum is only a separately labelled experimental variant.
- Verified primary research references remain outstanding. R16 must deliver a citation/source register with exact claims verified independently; no strategy gets evidence credit based on family label or unverified citation.

## 7. Capacity planning dependencies

P01 objectives are proposed and unmeasured: initial 1,000 users, 1,000 WS, 1,000 bots, 500 REST req/s, cached read p95 <100ms, risk p95 <20ms, 10 backtests, 99.9% monthly availability; long-term 100,000+ users/WS/bots, 10,000+ REST req/s, 99.99% aspirational.

R21 begins with M0 workload assumptions and per-module baseline fixtures; component performance tests are added as modules land. Competition capacity validation follows R17 with R19 telemetry and R20 test/deployment gates; broader production signoff requires reproducible deployment. Benchmark independently scalable API, data, strategy, execution/reconciliation and research workers. Test concurrent users, connections, bots, REST mix, backtests, provider quotas, queue lag, DB load, backpressure, CPU/memory, noisy-neighbor fairness, graceful shutdown, reconnect storms and worker failure. Report workload assumptions, p50/p95/p99, errors, saturation, cost and correctness invariants. A target is not marked achieved until measured in a documented environment with correctness/security suites passing.
