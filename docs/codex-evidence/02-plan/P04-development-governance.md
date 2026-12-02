# P04 — TradeAstra development governance

**Baseline:** U01–U06 and P01–P03. **Scope:** repository rules, evidence governance and P03 roadmap corrections. This document does not select infrastructure reserved for Stage 3 or authorize live execution.

## 1. Governance objectives

- Production-grade, horizontally scalable, loosely coupled and broker-agnostic design with modular boundaries, hexagonal ports/adapters, SOLID, DI and typed contracts.
- Dynamic UI discovery for brokers, accounts, instruments, strategies, timeframes, order types and capabilities.
- Independent worker scaling, shared data, durable state, idempotency, distributed concurrency control and deterministic accounting/risk.
- Security, tests, observability and performance measurement introduced incrementally from the beginning.
- Preserve safe behavior; avoid unnecessary rewrites, premature microservices and infrastructure complexity.
- No unverified claims of strategy profitability, provider capability, live readiness or benchmark achievement.

## 2. Repository boundaries

### Predator

Predator owns identity enforcement, canonical domain/application logic, instruments/capabilities, provider adapters, strategy orchestration, risk decisions, order lifecycle, ledger/accounting, workers, API/events and server-side mode enforcement. Strategies cannot call broker APIs or persistence/network services. All intents pass through centralized risk and execution control. Backtest and paper must not read live credentials or instantiate live adapters. LIVE stays disabled until a separate release approval closes containment and operational gates.

Backend detailed coding rules are in the repository root `AGENTS.md`.

### BitbotUI

BitbotUI owns presentation and user workflows, not financial authority. It consumes one typed environment-aware API client and server-provided discovery/capability metadata. It must not hardcode broker/instrument lists, API origins, credentials or financial assumptions; fabricate chart/portfolio data; silently substitute strategies; or display missing financial values as zero. Loading/error/stale/empty/unavailable/simulated/verified states are distinct.

Frontend component, state, accessibility, responsive and testing rules are in `BitbotUI/AGENTS.md`.

## 3. Task and evidence governance

- Every work item uses a unique task ID, bounded scope, dependencies, acceptance criteria, owner/reviewer, exact tests and linked evidence. Tracker status is not complete until implementation and verification evidence exists.
- Before work, read applicable AGENTS.md, task instructions, dependencies and linked evidence. Freeze shared identity/mode/instrument/data/strategy/risk/order/fill/API/event contracts before parallel implementation.
- Use isolated branch/worktree per bounded stream; do not push to `main`. Parallel agents may start only after contract freeze and each owns a non-overlapping scope. One owner maintains shared schemas/states.
- Require independent review for credential/security, tenant isolation, risk, financial accounting and execution-critical changes. Reviewers inspect tests and adverse-path handling, not only happy path.
- Never silently skip failing checks or claim tests, benchmarks, accessibility tests, security scans or provider validation that did not run. Record exact command, environment (mock/synthetic/sandbox), result and limitations.
- Tests use synthetic data and mocked adapters. No production credentials/accounts or trades. Sandbox access requires explicit authorized scope and separate credentials.
- Record actual model, reasoning effort, capability, session reference, rationale, test results and commit SHA when available. Unavailable fields remain unavailable. Suggested model/effort is not actual usage.
- Keep evidence-only commits, application implementation, generated artifacts and unrelated cleanup appropriately scoped. No credentials or sensitive provider values in evidence.

## 4. Security containment evidence is not one action

Track these separately and do not infer one from another:

1. **Revocation/rotation:** owner confirms affected credentials/keys invalidated/replaced, without recording values.
2. **Current-tree scan:** secret scanner checks present files and build artifacts with safe output.
3. **Historical exposure scan:** authorized, restricted secret-safe tooling checks Git objects/refs and reports finding metadata only.
4. **Logs/telemetry review:** access/retention review and redaction test, with no secret contents copied to reports.
5. **History remediation:** rewriting Git history is a separate owner-authorized action; forks/caches may retain copies. P04 neither rewrites history nor declares it remediated.

P0/P1 blockers from U05 remain release blockers until evidence is attached. Planning or this governance document does not mean containment is complete.

## 5. P03 roadmap corrections and authoritative graph

The P03 roadmap and dependency matrix must use one graph. The authoritative adjacency list in this governance revision is:

```text
R01 -> R04
R02 -> R08
R03 -> R05,R06,R07,R10,R13,R19,R20
R04 -> R06
R05 -> R08,R09,R14,R15,R19,R20
R06 -> R17,R18
R07 -> R08,R10,R12,R13,R14,R15,R17,R22
R08 -> R09,R11
R09 -> R10,R11,R12,R14,R15,R19
R10 -> R11,R12,R13,R14,R15,R19
R11 -> R14,R15,R17
R12 -> R15,R17,R19
R13 -> R14,R15,R17,R22
R14 -> R15,R17,R22
R15 -> R17
R16 -> R22
R17 -> R21
R18 -> R20
R19 -> R20,R21
R20 -> R21
R21 -> capacity signoff (R22 is not a prerequisite)
```

Corrections applied to P03:

- **Visible rebrand moves early.** R18 is a frontend milestone starting after identity/API contract R03/R06, with non-auth branding separable from coordinated project/auth identity migration. No BitBot1 auth claim changes without backend/auth migration plan.
- **Tests/CI and observability begin early.** R19 scaffolding and R20 CI/test gates start at M0 alongside contract work. Full operational signoff/deployment remains dependent on durable domains and runbooks. Each feature adds tests/telemetry incrementally.
- **Performance testing begins at M0.** Establish workload assumptions and module baselines as components land. Competition-target load validation can complete after R17. Full capacity signoff needs telemetry/deployment gates R19/R20; remaining family implementation R22 does not block competition-scale tests.
- **Security evidence separates revocation, current-tree scan, history scan and authorized remediation**, as §4 states. P03 no longer treats these as a single “rotate/history” checkbox.
- **One graph only.** Dependency Matrix is the canonical graph; roadmap milestone text must reference its gates and must not add a contradictory prerequisite.

## 6. Roadmap milestones

- **M0 Containment/contracts/instrumentation:** R01–R04; start R19 observability schemas and R20 CI/test infrastructure; begin workload assumptions and baseline performance fixtures for each existing module. This work does not enable orders.
- **M1 Domain/data/adapters:** R05–R08 with mocked conformance; visible rebrand R18 can proceed after R03/R06 without identity change; benchmark modules incrementally.
- **M2 Durable simulated execution/risk:** R09–R12; no live adapters. Run concurrency, correctness and performance tests together.
- **M3 Competition slice:** R13–R17, four P0 strategy families, five asset categories verified or clearly simulated, backtest and paper only, mock broker registration proof. Complete competition capacity tests after R17, independent of R22.
- **M4 Research/sandbox:** R16/R22 in P02 family priority order; sandbox only after its own adapter/security gate. Research references are verified deliverables.
- **M5 Production readiness:** full R19–R21 operations/capacity signoff; live remains separately gated and disabled absent approval.

Detailed implementation task criteria and capacity objectives remain in P03. P01 capacity numbers remain proposed/unmeasured.

## 7. Known decisions and unresolved architecture

Accepted direction and deferred design questions are recorded separately in `ARCHITECTURE-DECISIONS.md`. Do not choose specific database, queue, cache, cloud, orchestration, KMS, API framework or microservice topology in Stage 2. Stage 3 must use workload, recovery, data-rights, cost, tenancy and adapter evidence to resolve OPEN-01–OPEN-12.

## 8. Evidence index and status

`TASK-TRACKER.md` indexes U01–U06, P01–P04 and R01–R22. R01–R22 remain Pending until implementation and tests have actually been completed. P04 is a governance artifact, not evidence that any release blocker is resolved.

Actual model available for P04: `gpt-6-luna`. Reasoning effort and stable session reference were not exposed. Capability used: repository shell/Git, static evidence review and documentation editing. No application source, production credentials, accounts or trades were involved.
