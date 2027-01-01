# B29 staged Spot deployment-admission read port

This branch is an **offline prerequisite**, not an activation or a role migration.
The current worker still uses its existing gate read and is intentionally
unchanged. No API, worker, host, migration numbering, existing poll role,
broker credential, provider request, release gate or quota writes are changed.

The planned exact PAPER-only ABI is the zero-argument stable SQL SECURITY
DEFINER function `ta_testnet.spot_admission_open()`:

```sql
select coalesce((select attempt_sha is null from ta_testnet.release_admission where singleton),false)
```

The result is true only for the existing open singleton. A missing row returns
false; the existing schema constrains the singleton and paired attempt/request
fields. A held gate returns false. The port only exposes `open()` and `close()`.
It fixes loopback TCP, PAPER database, caller `ta_paper_spot_admission`, and
an independent `TA_SPOT_ADMISSION_PASSWORD`, rejecting ambient/reused
credentials. No local/profile shortcut, cached approval, provider or quota
calls. The pool uses a read-only default transaction, bounded timeouts, fixed
search path; startup and each observation check the exact role/function/ACL
catalog facts. Failure, expiry/disconnect, drift or ambiguous result closes
admission; old process must not continue on administrative role edits.

## Future role adoption (separately approved, not a deploy command)

Once the final integrated B29 release and approved privilege migration are
reviewed, use a held/flat deployment maintenance procedure with root-protected
credentials. The dedicated fixture below demonstrates the exact sequence, not
an installation helper. No migration number is reserved here:

- Create distinct LOGIN NOINHERIT caller and NOLOGIN NOINHERIT definer
  `ta_paper_spot_admission_definer`; neither is superuser, bypassrls, createrole,
  createdb or replication. No role memberships, no ownership except the wrapper.
- Caller gets only connect to `ta_paper`, both get USAGE on `ta_testnet`; neither
  gets foreign database connect, create/temp, or other application schema rights.
- Definer gets precisely column SELECT on `release_admission.singleton` and
  `release_admission.attempt_sha`, no grant option. No direct table access to caller
  and no request-budget or other function privileges for either role.
- Revoke default PUBLIC EXECUTE for definer; create exact function without
  grants, revoke PUBLIC, temporarily grant schema CREATE only for ownership
  transfer then revoke it. Function owner definer, stable SECURITY DEFINER,
  search_path pg_catalog,pg_temp, no output other than Boolean; grant precisely
  caller EXECUTE without grant option. All DDL transactional and verify exact ACL
  before commit. Keep BACKTEST without role connection or callable wrapper.
- Existing protected privilege inventory and host secret provisioning must be
  updated separately, with distinct generated password stored in the minimum
  service-specific root-owned file; no shared operator or poll secret fallback.
  Shut down dependent workers for privilege/config changes and keep gate held
  until exact post-adoption readiness and runtime checks pass. Never change or
  reopen the gate from this read capability.

Standalone disposable PG16 fixture takes only an explicit local binary path,
creates its own ephemeral loopback cluster, bootstraps actual current PAPER and
BACKTEST migrations, creates fixture roles/ABI, validates hold/missing/open,
ACL/function drift while port is live, revoked ACL, wrong database, raw
permission denials and unchanged budget, then destroys that cluster only.

```sh
node --test tests/testnet-spot-admission.test.mjs
node tests/fixtures/b29-spot-admission-postgres.mjs /path/to/pgsql16/bin
```
