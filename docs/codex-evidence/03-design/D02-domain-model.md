# D02 · Domain model and PostgreSQL contract

Design baseline is D01-R at `9b2ef874e9e643f2b84eebaf5d8c7225686a9a9a` with the D01 technology selections. The target is one trusted writer per account transaction boundary. The [DDL](D02-postgresql-schema.sql) specifies table and column types, nullable fields, keys, indexes and triggers. Read it with the [journal rules](D02-financial-ledger.md), [mutation protocols](D02-transactions-and-concurrency.md) and [cutover plan](D02-migration-plan.md). This is a proposed schema for future migrations. Role creation in the specimen assumes fresh cluster-wide role names. Reuse the reviewed role bundles on subsequent mode databases in the same cluster.

## Relationships

```mermaid
erDiagram
    TENANT ||--o{ MEMBER : identifies
    MEMBER ||--o{ MEMBER_ROLE : holds
    APP_ROLE ||--o{ ROLE_PERMISSION : authorizes
    TENANT ||--o{ ACCOUNT : owns
    ACCOUNT ||--o{ CONNECTION : binds
    CONNECTION ||--o{ CREDENTIAL_REF : versions
    INSTRUMENT ||--|{ CONTRACT_SPEC : versions
    CONTRACT_SPEC ||--o{ CAPABILITY : verified_for
    FAMILY ||--|{ STRATEGY_VERSION : versions
    STRATEGY_VERSION ||--o{ STRATEGY_CONFIG : configures
    ACCOUNT ||--o{ BOT : coordinates
    STRATEGY_CONFIG ||--o{ BOT : drives
    BOT ||--o{ CHECKPOINT : resumes
    CHECKPOINT ||--o{ STRATEGY_DECISION : emits
    MANIFEST ||--o{ EXPERIMENT : pins
    EXPERIMENT ||--o{ BACKTEST : runs
    BACKTEST ||--o| RUN_RESULT : publishes
```

```mermaid
erDiagram
    ACCOUNT ||--o{ RISK_POLICY : limits
    RISK_POLICY ||--o{ RISK_DECISION : governs
    RISK_DECISION ||--o| INTENT : approves
    INTENT ||--|{ CHILD_PLAN : allocates
    INTENT ||--o{ RESERVATION : holds
    INTENT ||--o| VENUE_ORDER : submits
    VENUE_ORDER ||--o{ CANCEL_REQUEST : cancels
    VENUE_ORDER o|--o{ FILL : confirms
    FILL ||--|{ FILL_ALLOC : attributes
    FILL_ALLOC ||--o{ FEE_ALLOC : shares
    FILL o|--o{ JOURNAL : causes
    JOURNAL ||--|{ POSTING : balances
    ACCOUNT ||--o{ OUTBOX : sequences
```

## Data dictionary and ownership

In the SQL, the tenant is part of every private primary key. Every account child uses the full tenant/account key to reference its parent. UUIDs are assigned before dispatch. The authenticated service resolves issuer/subject to membership and authorized accounts. Absolute timestamps use timestamptz. Record source time separately from ingestion time for financial facts. Use database sequence order within an account to order commits.

| Aggregate and tables | Owner, lifecycle and interpretation |
|---|---|
| tenant, member, permission, app_role, role_permission, member_role, account_grant | Identity service owns membership and grants. Permission requires active tenant, active verified member, role permission and account grant together. Revocation applies to subsequent commands and WS subscriptions. Subject uniqueness is issuer scoped. |
| environment, provider, account, connection, credential_ref | One database has one immutable mode. Account is canonical per mode, provider and keyed fingerprint of the verified external identity including venue account namespace. Tenant-excluding uniqueness rejects cross-tenant registration. Rotate the fingerprint key only via collision-checked reindex. Connections and credential versions are aliases. The secret store binds authenticated context to tenant/account/provider/mode/version. Disconnect uses D01-R's drain or handoff. |
| currency, instrument, contract_spec, calendar, capability | Catalog owner publishes versioned economic terms, calendars and eligibility evidence. A reference index is data-only. Cash, linear and inverse payoffs have distinct settlement rules. Validate enum/terms compatibility, timezone, lot quantum, expiry, margin and units before admitting a product. Withdraw capability without changing historical terms. |
| manifest, family, strategy_version, strategy_config, qualification | Immutable data hash and entitlement plus immutable code/parameter versions define replay input. Qualify per candidate, spec and timeframe, record review provenance with evidence hash. Bind qualification and policy to each admission. Latest approved stage must still apply. |
| bot, checkpoint, strategy_decision | Bot owns desired state and configuration revision. A run pins config/spec. Changing terms starts a new run. Runtime can be blocked or draining while desired state is stopped. Process closed-bar sequence once per run. Store target in signed integer lots or record no-trade reason. Checkpoint, decision and resulting work commit together under lease. Real-time protection consumes separate account events. |
| risk_policy, budget, risk_decision, reservation | Account owns effective immutable limits and bot ceilings. Limits JSON has a typed versioned schema for equity, exposure, margin, stale inputs and allocation policy. Missing values deny admission. Record normalized request hash, snapshot hash and account version even for denial. Cash/margin holds use currency, exit holds use whole lots. Changes to holds require ledger/audit events. |
| intent, child_plan, venue_order, cancel_request, reconcile | An approved parent pins spec, side, leg, request terms and child lots before any send. Bot/decision may be absent for an authorized manual command. Request envelope includes actor, order type, time-in-force, trigger/limit, intent expiry and source IDs. Unique client identity survives retries. UNKNOWN holds remain open. Corrections and replacements require explicit new facts. |
| fill, fill_alloc, fill_fee, fee_alloc, fill_bust, lot_match, opening_lot, opening_match, settlement_fact | Immutable executions and child facts. Source key includes provider-defined execution identity scope (e.g. product, venue order and execution ID). Canonicalize before deduplication. Unidentified executions open reconciliation cases. A verified opening_lot seeds an independently evidenced quantity/basis at cutover. opening_match consumes it. settlement_fact pins the dated derivative basis reset to its journal. Full bust references the confirmed fact. Partial bust uses a full reversal and a new, independently documented corrected fact. |
| open_lot, position, portfolio_mark | Rebuildable attributed FIFO remainders, account-leg position and dated valuation. NET leg for netted products, stable venue leg/position ID for hedge mode. Keep matched confirmed quantities separately from pending exits. Stale/unavailable FX or marks makes base valuation incomplete. |
| fx_fix, journal, posting | Immutable rates, economic-event headers and signed native-currency postings. Each header pins one external/source event identity. Funds are available only when confirmed. Fee/funding/financing are distinct posting categories. See ledger for clearing and reversal rules. |
| experiment, backtest, run_result | BACKTEST-only run has a private simulation account. Pin seed, clock, code, simulator/cost and calendar hashes. Queued → running → complete/failed/canceled. Publish result and completed state together after archive checksum. Never reuse its wallet for another run. |
| job, risk_stream, outbox, inbox, relay_cursor, audit | Job and resource leases have separate monotonic epochs. Account event sequence plus versioned envelope supports replay. Inbox makes local consumer effects idempotent. Audit records actors and reasons. Restrict/redact all JSON and free text at the boundary. |
| migration_map | Verified owner-scoped source ID, digest, disposition, target and reason. An isolated restricted staging area holds unresolved-owner quarantine outside application access. |

## Authority, routines and trust boundaries

D02 DDL enforces ownership FKs, scope of the approved risk decision, per-mode account identity, receipt uniqueness, tick validation, native-currency balance and allocation totals. Some invariants span mutable state or depend on authenticated external facts. The command routine must verify capability/provider/mode alignment, identity and position-mode immutability, contract units, allowed transitions, freshness and quantity limits while holding the account lock. All mutation privileges remain closed until these routines and independent tests exist. The ledger owner role alone maintains constraints. Runtime roles cannot disable triggers, change schema, truncate facts, set roles to table owner or bypass RLS.

Use separate databases, service identities, connection pools, secret policies and execution egress per environment. Seed a single environment row as deployment owner. Deploy simulator-only workers in BACKTEST/PAPER. Only the scoped sandbox connector may resolve a sandbox secret locator. LIVE has no deployment and its database mode is rejected. Research workers receive private run-scoped commands, archive ACLs and separate compute/database budgets. Their grants exclude operational connections and ledgers.

After authenticating a trusted caller, begin transaction, set tenant via bound `SELECT set_config('ta.tenant',$1,true)`, validate role/account grant, then execute fixed parameterized routines. Commit or roll back before returning the connection. Reset session state or discard a connection that cannot be reset. Never set session-wide tenant identity. RLS filters tenant reads and writes, including joins, and fails closed with missing context. A custom PostgreSQL setting is not proof of identity. Only trusted middleware sets it. End users cannot submit arbitrary SQL. In SECURITY DEFINER routines use a fixed safe search_path, fully qualified objects, narrowly scoped non-owner/NOBYPASSRLS definer, revoked PUBLIC EXECUTE and explicit caller authorization. Shared workers receive tenant assignments from a trusted dispatcher and open one tenant transaction per claim. Sanitized errors must not disclose IDs through uniqueness violations.

## Handoff to D03 and engineering

| Work | Canonical semantics D03 must preserve |
|---|---|
| R03 | IDs opaque, account always scoped by tenant and immutable mode. Decimal wire values are strings with explicit unit/currency, lots integer strings, UTC times and signed side. Catalog, config and schema revisions travel with commands. |
| R05 | Composite FK ownership and public IDs, version-checked writes, scoped keyset cursors, immutable historical terms. Return stale revision/conflict distinctly from validation failure. |
| R09 | Idempotency-key reuse with different hash is conflict. Accepted command, venue acknowledgement, confirmed partial fill and final reconciliation are distinct. Include client ID, filled/remainder, state/version, cursor and as-of time. |
| R10 | One account budget across bots/connections. Surface authorized decision, reason, policy version, held/released quantities and risk quality. Emergency pause, cancel and flatten have separate commands. |
| R11 | Derive and validate mode on server and persist with run/account. Enforce mode-specific capability/credential boundaries for REST, events, archives and replay. |
| R12 | Return realized and unrealized separately, with currency, FX timestamp, mark quality and incomplete-cost state. UNKNOWN or unavailable is distinct from zero. Corrections reference original fact. |

D03 owns HTTP/WS spelling, auth session and envelope compatibility. D04 verifies instrument/payoff/venue terms. D05 owns strategy and risk algorithms. D06 owns operational roles, backup targets and drills. D02's tables do not confer provider capability, qualification or release approval.

## D02 verification record

Offline design checks used pglast 8.9 (`parse_sql`, `parse_plpgsql` and AST inspection). The DDL parsed as 292 statements defining 59 tables. Static checks resolved 119 foreign keys to declared primary or unique targets, found forced tenant RLS and a policy on all 49 tenant-bearing tables, and parsed seven PL/pgSQL bodies and five SQL example blocks. Relative links among the D02 documents resolved. These checks do not execute PostgreSQL or exercise privileges, locks, triggers or query plans. Implementation must run the accounting vectors, two-session race cases and mock migration/restore rehearsals before using the schema. Owner-side public-repository containment remains open.
