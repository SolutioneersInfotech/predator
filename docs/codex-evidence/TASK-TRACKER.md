# TradeAstra task tracker

Status is authoritative as of D01. `Done` means the requested evidence document was produced and committed, not that production capabilities or release gates passed. `Pending` means implementation work has not started. R01–R22 are roadmap implementation tasks and remain pending.

## Understand tasks

| ID | Status | Dependencies | Evidence |
|---|---|---|---|
| U01 | Done — baseline recorded | None | [U01](01-understand/U01-baseline.md) |
| U02 | Done — static backend audit | U01 | [U02](01-understand/U02-backend-audit.md) |
| U03 | Done — static frontend audit | U01 | [U03](01-understand/U03-frontend-audit.md) |
| U04 | Done — integration audit | U02,U03 | [U04](01-understand/U04-integration-audit.md) |
| U05 | Done — trading/security audit; blockers remain unresolved | U02–U04 | [U05](01-understand/U05-trading-security-audit.md) |
| U06 | Done — consolidated baseline; not production approval | U01–U05 | [U06](01-understand/U06-consolidated-findings.md) |

## Plan tasks

| ID | Status | Dependencies | Evidence |
|---|---|---|---|
| P01 | Done — requirements proposed; targets unmeasured | U01–U06 | [P01](02-plan/P01-product-requirements.md) |
| P02 | Done — research spec/catalogue/protocol; references outstanding | U01–U06,P01 | [Specification](02-plan/P02-quantitative-strategy-specification.md), [Catalogue](02-plan/P02-strategy-catalogue.md), [Validation](02-plan/P02-validation-protocol.md) |
| P03 | Done — engineering roadmap/dependency graph; technology selection deferred | U01–U06,P01,P02 | [Roadmap](02-plan/P03-engineering-roadmap.md), [Dependency matrix](02-plan/P03-dependency-matrix.md) |
| P04 | Done — governance/tracker/decision records; no application implementation | U01–U06,P01–P03 | [P04 governance](02-plan/P04-development-governance.md), [Backend rules](../../AGENTS.md), [Frontend rules](../../../BitbotUI/AGENTS.md) |

## Design tasks

| ID | Status | Dependencies | Evidence |
|---|---|---|---|
| D01 | Done — architecture selection and capacity model documented. Validation remains pending. | U01–U06, P01–P04, governance rules and decision register | [Architecture](03-design/D01-system-architecture.md), [ADRs](03-design/D01-technology-decisions.md), [Capacity](03-design/D01-capacity-model.md) |
| D02–D06 | Pending — proposed detailed design scopes | D01 and relevant shared contracts | [Proposed handoff](03-design/D01-system-architecture.md#proposed-handoff-to-d02d06) |

## Roadmap implementation tasks

All R tasks are **Pending**. Dependencies are merge gates from P03. Evidence links point to planning criteria; task-specific implementation evidence must be added under the appropriate `04-implementation/` or `05-verification/` path after work actually occurs.

| ID | Priority | Status | Dependencies | Planning evidence |
|---|---|---|---|---|
| R01 | P0 | Pending — security containment/rotation/history response not evidenced complete | None | [P03 R01](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R02 | P0 | Pending — public test-order path containment not evidenced complete | None | [P03 R02](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R03 | P0 | Pending — shared contract freeze | U06,P01–P03 | [P03 R03](02-plan/P03-engineering-roadmap.md#3-shared-interfaces-to-freeze-before-parallel-implementation) |
| R04 | P0 | Pending — tenant/REST/WS/log containment | R01,R03 | [P03 R04](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R05 | P1 | Pending — typed persistence/migrations | R03 | [P03 R05](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R06 | P1 | Pending — API/frontend contracts | R03,R04 | [P03 R06](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R07 | P1 | Pending — instruments/data gateway | R03 | [P03 R07](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R08 | P1 | Pending — broker/execution gateway | R02,R03,R05,R07 | [P03 R08](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R09 | P1 | Pending — durable order/fill/reconciliation | R03,R05,R08 | [P03 R09](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R10 | P1 | Pending — risk guardian/reservations | R03,R07,R09 | [P03 R10](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R11 | P1 | Pending — mode isolation | R03,R05,R08,R09,R10 | [P03 R11](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R12 | P1 | Pending — fill accounting/profit policies | R03,R05,R07,R09,R10 | [P03 R12](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R13 | P2 | Pending — deterministic strategy runtime/four P0 families | R03,R07,R10 | [P03 R13](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R14 | P2 | Pending — historical backtest/qualification | R05,R07,R09–R11,R13 | [P03 R14](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R15 | P2 | Pending — isolated forward paper | R05,R07,R09–R13 | [P03 R15](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R16 | P2 | Pending — research references/candidate briefs | P02,R07 | [P03 R16](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks), [P02 research protocol](02-plan/P02-validation-protocol.md#10-primary-research-references--required-research-deliverable) |
| R17 | P2 | Pending — competition UI/e2e slice | R06,R07,R11,R13–R15 | [P03 R17](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R18 | P3 | Pending — early TradeAstra visible rebrand; auth identity separately gated | R03,R06; coordinate R17 | [P03 R18](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R19 | P3 | Pending — observability/DR; scaffolding starts at M0 | R03,R05,R09,R10,R12 | [P03 R19](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R20 | P3 | Pending — early CI/test infrastructure, delivery/migrations | R03,R05; later deploy integration R18,R19 | [P03 R20](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R21 | P3 | Pending — incremental performance/capacity validation | Start baseline at M0; module benchmarks incrementally; full signoff R19,R20 | [P03 R21](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |
| R22 | P3 | Pending — remaining families/candidates, must not block R21 competition tests | R07,R13,R14,R16 | [P03 R22](02-plan/P03-engineering-roadmap.md#2-work-breakdown-and-implementation-tasks) |

## Status evidence policy

Do not change a task to complete because a plan exists. Require merged implementation commit, exact test commands/results, independent review for critical paths, known limitations and linked evidence. Security containment status distinguishes: secret revocation/rotation (owner evidence), current-tree scan, Git-history scan, log exposure review, and any authorized history remediation. Never place secret values in tracker.
