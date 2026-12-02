# TradeAstra Codex Evidence Pack

This directory is the authoritative project evidence location for planning and implementation work across Predator and BitbotUI. Read repository `AGENTS.md` files and task prerequisites before changing code. Evidence does not replace source inspection or test execution.

## Layout

- `01-understand/` — U01–U06 baseline and audits.
- `02-plan/` — P01–P04 product, strategy, roadmap and governance plans.
- `03-design/` — reserved for Stage 3 decision records and detailed interfaces.
- `04-implementation/` — reserved for task evidence, test outputs and implementation records.
- `05-verification/` — reserved for system, security, performance and release verification.
- `MODEL-DECISIONS.md` — actual model/capability records when runtime metadata is available, plus explicit unknowns.
- `ARCHITECTURE-DECISIONS.md` — accepted decisions and unresolved decision register.
- `TASK-TRACKER.md` — authoritative task state/dependency index for U01–U06, P01–P04 and R01–R22.

## Evidence rules

1. Link to source snapshot commit SHA and identify repository/branch for findings.
2. Distinguish verified facts, proposed requirements, assumptions and unresolved decisions.
3. Record tests only when executed. Include exact command, environment class (mock/synthetic/sandbox), result and commit SHA. Do not label planned tests as passed.
4. Never include credentials, tokens, secret values, private account identifiers or unredacted provider responses.
5. Record secret revocation/rotation, current-tree scanning, history scanning and authorized history remediation as distinct evidence items without disclosing values.
6. Keep evidence-only changes in documentation commits. Keep app code, tests and unrelated cleanup in appropriately scoped commits.
7. Actual model, reasoning effort, capability, session reference and rationale are recorded only when exposed. Missing metadata remains marked unavailable.

## Current readiness

Stage 1 Understand U01–U06 and Stage 2 Plan P01–P04 are recorded in the tracker. Stage 3 Design is not started. Production/live execution remains blocked by security containment and the release gates in P01/P03/U05. Proposed capacity objectives are unmeasured. No strategy profitability is established.
