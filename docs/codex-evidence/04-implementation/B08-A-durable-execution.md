# B08-A durable execution foundation

Baseline `a6ff434e6328a4a12786b993010861cf1078704f` is the parent of implementation `78c55d929fe8dd70326ad8a07bd7d3a2f9a871a6`. Branch `codex/build-b08a-durable-execution`. R08/R09/R11 remain partial.

## Implemented boundary

- Migration 007 and storage execution queries persist B06 checkpoints and complete decision documents together under account locks, bot/run leases, expected digest, increasing cut and worker epoch. Immutable decisions retain their original inputs. Conflicting replay records a discrepancy that blocks their order admission. Assigned configuration hashes and active bot state are checked.
- B07 admission pins the original policy, decision, owner, instrument revision, cost ceiling and earliest exclusive freshness deadline. One risk-role transaction can stage and bind to canonical risk_decision, intent, child_plan, reservation and venue_order plus durable b08_work and audit/outbox. Binding transfers the existing hold obligation without posting another reserve journal. Current staged approvals can bind once. Legacy approvals without the profile, stale approvals and changed account versions fail closed.
- Explicit recording-fixture BACKTEST/PAPER roots instantiate only a recording adapter. Risk admission and dispatch use distinct restricted mode roles. Dispatch cannot call b07_record or bind. Admission cannot prepare/send. Mode pools retain loopback validation, tenant context, RLS and serializable account locks.
- Durable scoped claim-next recovers work without an in-memory order list. prepare validates DB-time lease, epoch, monotonic injected cut, original owner, pause epoch, bot/config checkpoint, current policy, account version and intact hold. It persists submitting and a first-send cut before returning one send ticket.
- A successor can only look up submitting/unknown/open work. Lost replies, restart and inconclusive lookups preserve the same client ID and obligations. Pause after prepare cannot prove non-submission.
- Unsent expiry/cancel and definitive correlated rejection release cash with balanced postings once. B07's active staged projection excludes released reservations. Contradictory evidence blocks entry and records UNKNOWN. ACKs produce no fills.
- Restricted observation intake validates correlation, allowed fields, units and submit chronology. Canonical execution IDs deduplicate normalized prices and quantities. Conflicting, excessive or contradictory evidence is retained for reconciliation. Separate execution facts await B08-B. No position or fill-accounting projection is synthesized.

Affected implementation files are migration 007, execution role provisioning, src/execution, storage execution queries/operational store, risk admission and the B06 runner conflict hook. The CR-01 test fixture was extracted for integration reuse. Database setup and CI enroll the disposable execution roles.

## Actual checks

All checks below passed locally.

| Check | Result |
|---|---|
| npm test | 70 tests, including existing B01–B07 regressions |
| npm exec -- tsc --noEmit | Passed |
| npm run build | Passed |
| node scripts/check-generation.mjs ../BitbotUI/client/src/api/canonical.generated.ts | Frozen contract and generated-client checks passed |
| python3 scripts/scan-secrets.py dist | Passed signature scan of tracked tree/build output |
| git diff --cached --check | Passed before implementation commit |
| Fresh disposable PostgreSQL migration rehearsal and integration/*.test.mjs | 21 tests passed, zero skipped |

PostgreSQL verification used the existing pinned local Docker configuration with new disposable databases. Rehearsal covers interrupted upgrade, rollback, checksum rejection and repeated migrations in both modes. New cases cover concurrent admission and claims, duplicate intents, CAS, worker takeover, stale fence, expiry, pause/resume, missing durable decision rollback, configuration mismatch, lost ACK, crash before I/O, restart lookup, contradictions, execution deduplication, hold conservation, cross-member denial, cross-database denial and role privileges.

A socket recorder in the positive PAPER path allowed only loopback PostgreSQL. A configuration proxy permitted only host, port and the fixture mode's execution-role password. External transport attempts were zero. Existing B01 recording tests continue to cover legacy credential and adapter containment.

D05 execution-dedup-decision-and-intent, execution-stale-worker, execution-lost-ack-restart, execution-expired-after-approval and execution-pause-after-dispatch projections were exercised. B06 conflict behavior also persists discrepancy evidence. ENV-PAPER's zero-external-request projection was checked. Fill-before-ACK, cancel-with-late-fill and simulator matching vectors await B08-B and later increments.

Hosted checks passed at the implementation commit, independently of local results.

- Contract foundation run 47623590624.
- PostgreSQL foundation run 47623590602.

A subsequent documentation-head CI run (47647262782) exposed a confirmed SQLSTATE 40001 abort during concurrent synthetic fixture funding. Fixture setup now retries only known whole-transaction serialization/deadlock aborts with the same deposit key, bounded to three retries. Execution I/O retry behavior is unchanged. Final hosted status is reported with the delivery commit.

## Independent review

Agent /root/b08_execution_review performed a targeted read-only execution review with Medium configured effort. Findings resolved in this increment included the reservation child foreign key, config binding, durable account-scoped recovery, canonical execution identity, submit-time validation and separation of admission/dispatch database privileges. Its final review reported no remaining release blockers for this offline increment. PostgreSQL runtime verification was performed by the primary agent.

## Deferred and operational boundaries

B08-B owns fill allocation, FIFO, realized P&L, consumption of reservations and accounting. Durable exits, cancel protocols, full simulator matching, run rollover and automated reconciliation scheduling/backoff remain future increments. Acknowledged orders remain supervised reconciliation work with holds.

Pre-existing unbound B07 holds without current authority remain staged. Automated release/recovery of those legacy staged obligations requires a separately scoped procedure. The normal B08 admission path avoids orphan stages by rolling back stage and bind together. Unverified policy/fact sourcing remains a release gate. Fixed short fixture leases have no production renewal/orchestration service.

No route or automatic runtime worker was activated. B01 external containment remains authoritative and LIVE disabled. R01/R02 owner revocation and historical exposure actions remain open. No production accounts, external brokers, real notifications, deployments or trades were used.

## Execution metadata

Git, TypeScript/Node, PostgreSQL/Docker, recording fakes, an independent review agent and GitHub Actions were used. Medium effort was requested and configured for the review. The resumed primary session explicitly reports gpt-6.1-sol. Earlier primary serving model/effort and session identifiers are unavailable in the resumed runtime and are not inferred. Primary effective reasoning effort is unavailable.
