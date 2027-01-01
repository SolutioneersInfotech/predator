# Staged TESTNET identity and retirement custody ports (offline)

No production DDL, new migration number, runtime wiring, provider call,
deployment, or identity grant is part of this branch. The SQL bodies exported
from `narrowIdentityPorts.ts` are exercised only in a self-owned disposable
PG16 fixture after schema 001–050 bootstrap.

## Worker Boolean authority

`ta_paper_testnet_authority` (distinct `TA_TESTNET_AUTHORITY_PASSWORD`) gets
only EXECUTE on `ta_testnet.execution_scope_allowed(uuid,uuid)`. Its NOLOGIN
definer has only schema USAGE and EXECUTE on existing
`ta.runtime_bindings(text,text,uuid,uuid)` and the one wrapper, with baseline
PUBLIC immutable/trigger functions inaccessible to the caller. Fixed wrapper
requires both non-null scope IDs, exact current primary row, ready state and
both `bot.manage` and `audit.read`; count must equal one. This deliberately
matches the existing stable worker's `executionScopeAuthority([],directory)`:
no environment fallback, invitation/guest or profile overlay, session/token
creation, account/identity enumeration or anchor projection. Database
uniqueness rejects contradictory duplicate scope. The Boolean query accepts a
scope already discovered from the trusted kernel's own persisted TESTNET
account record; it is not HTTP authorization or a proof from user-supplied
tenant IDs. Current role/function ACL checked at startup and every call;
failure throws a fixed unavailable error (not Boolean revocation) and no cache, so transient DB/ACL failure does not falsely pause a bot. Only a verified Boolean false records a denial. The existing kernel must still independently
check venue binding, generation, risk and current ownership.

## Retirement witness

`ta_paper_testnet_attestation` (distinct `TA_TESTNET_ATTESTATION_PASSWORD`)
gets only EXECUTE on
`ta_testnet.attest_retirement(xid8,bytea,bigint,jsonb)`. Its NOLOGIN definer
has minimal column SELECT on `ta.web_session` (token hash, scope,
issuer/subject, revision and expiry fields), EXECUTE on existing
`ta.runtime_bindings`, and INSERT(tx,digest) on existing
`ta.retirement_attestation` only. Neither role can read the attestation table,
read account credentials, issue, mutate, revoke or enumerate sessions, or
directly insert witness rows. Wrapper derives scope from the current token
digest, compares revision, expiry and ready primary membership and exact
required permissions, rejects mismatched proof scope and bounded malformed
proof. Inserts only the actual PostgreSQL canonical JSONB SHA256 digest and
xid8, once; no raw token/proof persisted by this wrapper. The old retirement
function already requires exactly that digest, current transaction ID,
receipt, fresh generation, venue/account state, local evidence, scope and
decision. This does not alter those checks and does not execute any
broker order.

The TS `withWitness` accepts the **trusted existing session authority**
implementation and its verified Session; runs the witness inside
`auth.withSession`, which maintains the actual session/membership lock and
checks current permissions and identity revision. Never accept a caller's
arbitrary scope or issue credentials from this port. The witness is single
use; cannot escape the fenced callback; always await any started witness
before releasing the session fence. It hashes the bearer locally; raw token
never sent to the DB wrapper or logged. Readiness and SQL recheck independently
deny role drift, revoked/expired session, guest/missing permission, mismatched
scope and stale revision. No retry, generic callable SQL capability, or old
B04/operator fallback.

**Trust boundary and integration blocker:** the attester must live with the
trusted session-fenced authority and must never be exposed as an arbitrary
kernel/user RPC. The definer's session read does not itself acquire the
existing session authority row lock (that would risk lock inversion while
the real authority holds it); the outer trusted fence remains mandatory.
The attester cannot independently attest that a supplied transaction ID
belongs to a particular backend or reconstruct actual venue evidence.
Only the trusted final retirement coordinator may supply the transaction
ID from the live kernel transaction and its exact computed evidence. Existing
retire checks the same transaction ID/digest plus all existing durable state.
Do not put an unrestricted witness RPC or independent identity secret in an
untrusted execution process. A separate final coordinator and protected
custody adoption review are required for actual deployed use. The current
store and control dispatcher are intentionally unchanged. All ports require
held/offline maintenance before any administrative role or function changes;
catalog checks are not protection against a privileged DBA replacing the
function during a statement.

## Offline proof

```sh
node --import tsx tests/fixtures/b29-narrow-identity-postgres.mjs /path/to/pgsql16/bin
```

Fixture proves actual current primary/foreign/revoked/guest/pending/missing
scope predicate versus existing worker policy, duplicate scope rejection,
fixed role/column ACL isolation, permission drift, session revision and
foreign proof denial, and actual old retirement function's rejection without
a witness and with altered proof, then success with exact current session
and actual transaction witness. No production migration number reserved,
no changes to pre-existing identity roles, PAPER, sessions or broker records.
