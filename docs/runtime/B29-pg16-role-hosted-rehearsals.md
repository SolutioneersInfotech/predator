# B29 hosted isolated role rehearsals

The existing PostgreSQL foundation retains both idle-probe matrices and the
protected GCP drain rehearsal. A separate mandatory four-entry hosted matrix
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
- `api-data`: dedicated exact API data roles, mixed-job read-only wrappers,
  synthetic PAPER preview/confirm, all 735 BACKTEST replay events with
  complete result and durable final cursor, scoped fill visibility and
  actual loopback HTTP route through the injected store; reject role and
  wrapper drift. No external transport. The three original entries retain
  their 360-second container bound, while the full replay gets 600 seconds
  (14-minute step, 16-minute job) without increasing memory, CPU or privileges.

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

## Bounded resource and owner continuity evidence

Each hosted role fixture has a two-vCPU container CPU quota and a 1 GiB
container memory limit, not a promise of capacity on a 2 GiB GCP VM. The
session/retirement fixture runs 12 real catalog checks, 16 real passive
session-plus-anchor checks, eight scoped board reads, and one ordinary
snapshot refresh through the existing GET-only **synthetic** transport.
The first three workstreams each use at most two concurrent tasks, with
unchanged production role pool limits. Assertions ensure no false session
revocation, no idle/revision mutation, no bot state/revision or intent-count
change, and a nonzero mocked GET request count.

The dedicated kernel fixture measures real startup/reconciliation, storage
and identity ACL drift denial without false revocation, genuine scoped
revocation, and owner-loss join after a held mock GET. The latter must remain
unacknowledged for the deliberately held 100 ms and admit no further GET;
after release it joins the current request and preserves the existing durable
intent receipts. No external orders or requests are made.

Both fixtures emit aggregate sample count/median/p95/max durations, overall
wall time, Node CPU/RSS and actual isolated cgroup CPU/memory. Cgroup memory
peak is labeled since container start (including PG/bootstrapping), not
per-operation peak. Cache state and synthetic small data volumes differ
from actual staging. These measurements do not include a separate API,
legacy PAPER worker, other scanner jobs, operating system overhead, or real
network latency; production headroom and protection acceptance remain
separate requirements. No performance threshold or cloud tuning is implied.
