# Offline B29 kernel privilege split rehearsal

This is NOT a migration, host role provisioning, readiness implementation or
runtime change. It originally targeted integrated 4b7a161 at schema 001–050; the current fixture also includes additive migration 051 and asserts the historical research table and function remain outside the kernel role.
The exact proposed capability manifest is
`fixtures/b29-kernel-privileges.json`. The self-contained PG16 fixture creates
and destroys its own fresh loopback cluster. Do not point it at a deployed
database; it takes a local PG16 binary directory, no credentials or endpoint.

## Scope and limitations

One distinct `ta_paper_testnet_kernel` LOGIN NOINHERIT role is the least
privileged compatible union for the current trusted in-process TESTNET control
and execution store. It performs control enroll/rotate/disconnect/create,
durable command receipts, read/reconcile/stop, scoped intent/event/fill and
daily-risk operations, via explicit column write rights. It may read TESTNET
encrypted credentials and journal only because the stable execution/control
owner needs them. No PAPER/research/identity schema USAGE, direct quota table
or gate writes, membership, ownership, grant options, foreign connect or
arbitrary deletion. Control-only writes to account credentials/generation
and receipt response are included for enrollment and disconnect; immutable
journal fields remain read-only after append. This is not a compromised-kernel
DB state-transition fence; the trusted service's canonical locks, gate,
generation, authority and evidence checks remain mandatory.

The previous C2b column-executor negative tests describe a potential *future*
separate executor role. They do not authorize separating credentials from
control/execute in the current shared store without a new composition and
independent proof: current emergency/resume/retirement paths use the journal.
No change to those methods or existing role grants is made here.

The actual `ta_paper_operator` currently serves both PAPER and TESTNET;
stripping TESTNET grants would break old API/worker and old deploy verifier.
The fixture only revokes within the disposable cluster and verifies exact
pre/post PAPER ACL plus actual retained PAPER create/start/status and denied credential/journal reads and intent mutation.
Do not apply the revokes to deployed roles.

**Remaining independent authority blocker:** current retirement attestation
uses `B04_PAPER_PASSWORD` / `ta_paper_identity` from the store's optional
identity connection. This broad identity credential must not enter the kernel.
A separately reviewed narrow capability is required for scoped bindings and
exact session-authorized, transaction-bound retirement attestation. Do not
grant kernel access to `ta.retirement_attestation`, session tables or the
unscoped `ta.runtime_bindings` function, or weaken existing retirement
attestation verification. This fixture checks that direct identity operations
are denied and does not claim successful new-role retirement without the
independent authority port. Existing staged handlers and service methods have
no production wiring in this branch.

Separate fixed poll and spot roles are tested in the same disposable cluster.
They cannot inspect TESTNET journal/credentials or switch roles; no
credential/quotas are shared beyond the original persisted request budget.
The fixture additionally exercises the actual integrated TESTNET enrollment, identifier reveal, create/start, keyed receipt replay, strict local intent admission and proven non-dispatch, rejected unqualified disconnect, and successful flat pristine disconnect against mocked GET only. The fixture checks current exact role inventory and detection of excess
privileges or PUBLIC/grant-option drift. Existing public functions in the
inaccessible `ta` schema are catalog-visible but not executable without
USAGE; the fixture deliberately verifies the latter is denied.

## Adoption and rollback prerequisite

A protected held maintenance procedure must explicitly approve a dedicated
kernel service identity, independent identity port, new host-specific
root-owned secrets, verifier/worker/API wiring and exact role readiness. Only
after every process is proven on its dedicated credentials and infrastructure
ports may a separately reviewed additive privilege migration revoke the old
TESTNET grants. Neither current deployment scripts nor a rollback to older
shared-operator server binaries may be assumed compatible afterward.
Rollback of a release that needs the old privilege model requires an explicit
reviewed protected ACL restoration or a forward fix while admission remains
held. Never silently fall back/reopen, restore overly broad role memberships
or distribute broker keys to the API. Existing user bots/positions are not
stopped or touched by this fixture.

```sh
node --import tsx tests/fixtures/b29-kernel-privileges-postgres.mjs /path/to/pgsql16/bin
```
