# B03 · PostgreSQL operational foundation

Predator baseline `1b58715de916c7ed9f37e603414a425c0b4c111d`. Implementation `4bf91c5211b7a62cd9bf72abf5922c7ece3aa4b8` on `codex/build-b03-postgresql-foundation`. [Local setup and recovery rehearsal](../../../db/README.md) · [Versioned SQL](../../../db/migrations/) · [Typed transaction boundary](../../../src/storage/operationalStore.ts) · [Integration tests](../../../integration/)

## Storage boundary

PostgreSQL 16.11 is pinned by image digest, pg 8.16.3 and its types by lockfile. Plain transactional SQL keeps deferred constraints, row locks, policies and privileges inspectable. The setup is loopback-only. Two databases in one disposable cluster have separate app logins and separate NOLOGIN writers. Per-mode pools admit one to eight connections. A transaction verifies database, session role and environment, sets tenant/member/account locally, checks active membership and grant, and locks the ready account. Roles cannot create temporary objects or change their grants. Server-resolved scope and restricted credentials are prerequisites: the shared service login itself does not authenticate an end user.

| Implemented tables from D02 | B03 use |
|---|---|
| environment, tenant, member, account, account_grant | Mode binding, membership, serialization and account sequence |
| currency, provider, calendar, instrument, contract_spec, capability, family, strategy_version, manifest, strategy_config | Versioned simulation inputs and immutable terms |
| bot, checkpoint, strategy_decision, risk_policy, budget, risk_decision, intent, child_plan, reservation, venue_order | Scoped lifecycle and execution fact storage; composite references bind approved decisions and beneficiaries |
| fill, fill_alloc, fill_fee, fee_alloc, fill_bust, position, open_lot, lot_match, portfolio_mark, fx_fix | Tick/lot and allocation checks, attribution and valuation foundations |
| journal, posting, experiment, backtest, run_result | Per-currency balanced, same-transaction sealed postings and isolated replay wallet/run identity |
| job, risk_stream, inbox, outbox, relay_cursor, audit | Durable lease epochs, receipt identities and account-ordered event/audit foundations |

The application role can submit a two-line synthetic funding journal, enqueue work, claim a bounded lease and complete it conditionally. Funding compares the normalized request hash before repeating an effect, then atomically writes journal, postings, outbox sequence, audit and account version. An accepted repeat returns the original journal ID. Make a worker's protected effects and its fenced completion in **one** transaction so a stale completion rolls back those effects. Handle serialization conflicts by retrying a safe, entire idempotent unit. An ambiguous commit needs lookup/replay with the original key. Table availability alone grants no financial write capability.

Deferred D02 tables are permission/app_role/role_permission/member_role, qualification, connection/credential_ref, cancel_request/reconcile, migration_map, opening_lot/opening_match and settlement_fact. Their owners will add reviewed authorization, qualification, external connectivity, reconciliation, cutover and settlement workflows when needed. Full strategy evaluation, risk admission, fill processing, FIFO realization and checkpoint advancement belong to later tasks. MongoDB retains its existing application path. PostgreSQL is opt-in, with no startup backfill or dual financial writes.

## Verification and review

- On disposable PostgreSQL, installed both databases, reran provisioning and migration, rejected an altered applied digest, interrupted an upgrade after DDL, observed rollback and retried. Also upgraded an initialized installation through trigger search-path hardening. The runner records each applied file and checksum in the same transaction. Test recovery covers failed migrations and store/worker restart; operational disaster recovery remains a separate gate.
- Nine PostgreSQL integration tests passed. The direct SQL negatives cover CONNECT, CREATE/TEMP, role escalation, ungranted account reads, writes to protected tables, composite ownership, imbalance by currency, late balanced lines and append-only journals. Repository tests cover exact 18-place values, off-quantum rejection, concurrent identical commands, mismatched retries, real lock waits, a one-connection pool after failure, expired transaction handles, atomic audit/sequence rollback and stale/reclaimed job leases. The D02 USD 1,000 funding pair and the D05 sim-paper-ledger-recovery deposit are storage-level checks. No simulated order or trade was executed.
- Local no-emit typecheck, build, all 42 B01/B02 tests, deterministic generator drift and tracked/build secret-signature scans passed. Frozen v1.0.0 contract files and B01 containment code have no diff against the baseline.
- Independent database/security/financial review requested explicit CREATE/TEMP cleanup on reprovisioning, pinned trigger search paths and direct SQL negatives beyond repository checks. These changes and the fencing/atomicity regressions are in the implementation commit. Review was source-based; the implementation team ran the database tests.
- Codex (GPT-6 family) used isolated worktrees for tooling and repository work, Node/TypeScript, PostgreSQL, Docker Compose, Git and an independent read-only reviewer. Exact serving model variant, reasoning effort and session reference unavailable.

R05's offline simulation foundation is ready for integration. Account authentication/tenant authority in application routes, full risk/execution/accounting commands, production operations and owner-side R01/R02 containment remain open. No broker adapter is connected and LIVE remains disabled.

GitHub Actions independently passed both workflows on implementation SHA 4bf91c5. [PostgreSQL integration CI](https://github.com/SolutioneersInfotech/predator/actions/runs/47469407591) · [Contract and containment CI](https://github.com/SolutioneersInfotech/predator/actions/runs/47469407468). One local fresh-cluster attempt exhausted disposable volume space during provisioning; after removing the task's earlier test volumes, the full fresh rehearsal and all nine tests passed, and the disposable cluster was removed.
