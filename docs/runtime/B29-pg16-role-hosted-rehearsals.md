# B29 hosted isolated role rehearsals

The existing PostgreSQL foundation retains both idle-probe matrices and the
protected GCP drain rehearsal. A separate mandatory three-entry hosted matrix
runs the exact pre-existing role acceptance fixtures, without selective skips:

- `kernel-privileges`: schema050 kernel composition, kernel and narrow
  authority role inventory, GET-only synthetic recovery, ACL drift and owner
  loss, poll and spot isolation.
- `kernel-session-retirement`: restrictive current-session role, primary PAPER
  grant and revocation lock, actual narrow retirement transaction + durable
  receipt/replay, lost response and between-fence revocation.
- `api-identity`: actual PAPER and BACKTEST identity/onboarding roles and
  exact ACLs, session lifecycle, guest/profile permissions and request-bound
  TESTNET token.

Each entry runs only in its own disposable hosted Linux container using the
same PostgreSQL 16.11 pinned digest as `compose.postgres.yml` and Node v24.22.3
as foundation. Source/dependencies are explicitly read-only mounts; no
repository credentials, host socket, existing database, exported password,
broker access, or network other than isolated loopback. No privileged
container or capability. The non-root PostgreSQL account creates a private
fresh cluster under disposable tmpfs with generated password and random port.
Every fixture independently verifies the physical cluster data directory
before bootstrapping the two local databases, and cleans up its own cluster.
The inherited PGDATA mount is explicitly read-only; no shared persistent
volume or published port. A fixed wrapper refuses invalid fixture names and
wrong runtime identity/version/custody. Outer timeouts and exact unique
container cleanup fail CI rather than leave an unbounded cluster.

Success here demonstrates real PostgreSQL behavior in isolated rehearsal,
not any actual production role/DDL, GCP adoption, external feed, account,
exchange action, or release authorization. No production settings are
modified.
