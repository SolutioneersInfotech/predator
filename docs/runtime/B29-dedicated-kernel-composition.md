# Staged dedicated TESTNET execution composition

This is **not a production process, role migration, activation or host
configuration**. The existing compatibility, worker and stable composition
factories remain unchanged. The new `createDedicatedStableTestnetKernel`
is an unwired execution-only lifecycle, not the future control/retirement
owner or a replacement for the protected deployment verifier.

It accepts only the explicit protected execution map, not ambient environment
variables: loopback B03 host/port, database identity mode, optional existing
PAPER execution/profile/runtime/armed values, and three distinct secrets
`TA_TESTNET_KERNEL_PASSWORD`, `TA_TESTNET_AUTHORITY_PASSWORD`,
`TA_TESTNET_SECRET_KEY`. Neither shared B10, B04, admin, workspace/API,
attester, research, Redis nor arbitrary credential/URL/config fields are
accepted. No identity directory, PAPER pool, retirement API/identity or
witness pool is constructed. Dedicated storage uses exact
`ta_paper_testnet_kernel` on `ta_paper` with explicit loopback, search
path, bounded connections and query/statement timeouts. The separate existing
`createTestnetScopeAuthority` narrow Boolean port uses only
`ta_paper_testnet_authority` and its own credential; its scope is derived by
the existing execution service from persisted account records.

The dedicated storage checker uses one catalog snapshot and a fixed,
flattened copy of the reviewed effective privilege manifest for schema
001–050. Focused tests and the actual role fixture compare this pinned set
byte-for-byte semantically to `fixtures/b29-kernel-privileges.json`.
It checks exact current and session role, database, search path, login/role
flags, missing/excess table and column rights, sequence/function rights,
PUBLIC privileges in TESTNET, schema access, unexpected direct grants,
ownership, inheritance, grant options, default ACL entries, foreign database
access, and critical intent constraints. Catalog-visible PUBLIC functions
in `ta` are specifically accounted for; schema USAGE remains forbidden.
No migration ledger privilege is required for the kernel. The disposable
fixture establishes actual exact schema version 050 separately. This check
is not a full migration-ledger checksum verifier or protection against a
privileged administrator replacing trusted objects during a statement.

Before creating the execution store, and at each startup/reconciliation
cycle, tick, current scope authorization and newly admitted transport call,
the same dedicated storage pool passes readiness. The narrow authority checks
its own exact function and role ACL independently on each predicate. Failure
throws fixed unavailable errors; it is not interpreted as verified member
revocation, and no new provider admission is allowed after owner loss or
detected drift. A verified current false authority can still cause the
existing worker to pause the bot. No change is made to any strategy, order,
release admission, reconciliation or stop behavior. Already admitted work is
joined according to existing semantics, not forcibly treated as absent.
Explicit fixture transport is required; no automatic live adapter is
constructed. The optional existing hint seam remains owner-fenced; this
rehearsal has no actual private stream, Redis or market network capability.

The actual combined self-owned PG16 fixture provisions both dedicated roles
on the same fresh schema050 and checks all existing ACL, PAPER isolation and
control regression tests. It exercises the exact new composition with injected
GET-only venue fixtures, including one pending intent recovered once, bad
kernel/authority/legacy credentials failing before any request, excess storage
and authority privilege changes denied without false bot pause, actual
membership grant removal causing the existing pause, restoration not
auto-resuming, and owner loss during an admitted held read with no additional
requests. It is a local rehearsal, never use it with a deployed endpoint.

No physical owner is established by the supplied AbortSignal; a protected
supervisor with independently proved UID/cgroup/socket/key custody remains
necessary. No DDL or actual role creation is performed by application source,
no B10/B04 fallback, no runtime activation flag, and no gate relaxation.
Future adoption requires separately reviewed protected role provisioning,
readiness/deployment verifier and rollback plan, and explicit retirement
attestation/coordinator and actual provider acceptance. All those are
independent prerequisites; this execution-only slice does not claim the full
split is deployable or continuous protection is proven.

```sh
node --import tsx tests/fixtures/b29-kernel-privileges-postgres.mjs /path/to/pgsql16/bin
```
