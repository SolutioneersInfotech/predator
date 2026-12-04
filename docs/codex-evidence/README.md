# TradeAstra Codex Evidence Pack

This directory is the authoritative project evidence location for planning and implementation work across Predator and BitbotUI. Read repository `AGENTS.md` files and task prerequisites before changing code. Evidence does not replace source inspection or test execution.

## Competition lifecycle

The owner confirms the following provisional mapping from Understand through Automate. Directory numbers are stable. If organizer terminology changes, update the label/alias in this index and retain existing paths and evidence. Register official confirmation before submission.

| Stage | Provisional label | Evidence directory | Expected record |
|---|---|---|---|
| 1 | Understand | [01-understand/](01-understand/) | Baselines and audited findings |
| 2 | Plan | [02-plan/](02-plan/) | Requirements, qualification plan, roadmap and canonical graph |
| 3 | Design | [03-design/](03-design/) | Architecture, contracts, decisions and unresolved proofs |
| 4 | Build / Implement | [04-implementation/](04-implementation/) | Implementation task, code commit and acceptance mapping |
| 5 | Test / Verify | [05-verification/](05-verification/) | Commands, fixtures, results, limitations and failing checks |
| 6 | Review | [06-review/](06-review/) | Independent reviewer findings, resolutions and signoff |
| 7 | Deploy | [07-deploy/](07-deploy/) | Approved environment, release artifact, rollback and recovery evidence |
| 8 | Automate | [08-automate/](08-automate/) | Automation definition, trigger, permissions and observed runs |

## Registers

- `MODEL-DECISIONS.md` — actual model/capability records when runtime metadata is available, plus explicit unknowns.
- `ARCHITECTURE-DECISIONS.md` — accepted decisions and unresolved decision register.
- `TASK-TRACKER.md` — task status and evidence index. The [canonical graph](02-plan/P03-dependencies.json) owns roadmap dependencies.

## Evidence rules

1. Link to source snapshot commit SHA and identify repository/branch for findings.
2. Distinguish verified facts, proposed requirements, assumptions and unresolved decisions.
3. Record tests only when executed. Include exact command, environment class (mock/synthetic/sandbox), result and commit SHA. Do not label planned tests as passed.
4. Never include credentials, tokens, secret values, private account identifiers or unredacted provider responses.
5. Record secret revocation/rotation, current-tree scanning, history scanning and authorized history remediation as distinct evidence items without disclosing values.
6. Keep evidence-only changes in documentation commits. Keep app code, tests and unrelated cleanup in appropriately scoped commits.
7. Actual model, reasoning effort, capability, session reference and rationale are recorded only when exposed. Missing metadata remains marked unavailable.

## Current readiness

The [task tracker](TASK-TRACKER.md) records U01–U06, P01–P04 and D01 through D06-B. [D06-B consolidates UX01/UX02](03-design/D06-B-ux02-visual-concepts.md) and closes core technical design. The proposed visuals await owner approval. [Frontend Build sequence](03-design/D06-B-frontend-migration-roadmap.md). The [Build handoff](03-design/D06-A-build-readiness.md) specifies containment and the local synthetic vertical slice. Owner containment, release and runtime capacity evidence remain open. LIVE remains disabled.

[D06-B-R Expert Picks](03-design/D06-B-R-expert-picks-design.md) · [Lifecycle and delivery](03-design/D06-B-R-signal-lifecycle-and-notifications.md) · [Contracts](03-design/D06-B-R-contract-refinements.md) · [Offline review ZIP](03-design/D06-B-visual-evidence/offline-prototype.zip)
