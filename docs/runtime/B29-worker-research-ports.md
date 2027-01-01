# Staged dedicated PAPER worker research ports (not full worker readiness)

The new `createStagedPaperResearchPorts` accepts the existing validated
protected PAPER profile and matching sanitized split configuration. It opens
only `ta_paper_worker_identity` and `ta_paper_worker_linear`, with fixed
loopback database and distinct credentials. The exact catalog inventory
reuses the already tested API data role readiness predicate: fixed login,
database/user, no inherited/membership/owner/grant-option privileges, foreign
database CONNECT or excess schema/table/column/function/sequence privileges.
The worker identity lane gets just current runtime bindings and profile grant
reads. The linear lane gets `environment` SELECT and the existing
`notice_project` definer, plus only the existing job functions required by
enabled PAPER flags. No API inbox/settings/identity, TESTNET schema, kernel
role, provider key, raw SQL, remote DB or fallback to legacy credentials.
Readiness is verified at construction and before each relevant operation;
the producer functions keep their existing durable lease and scope fences.
No change to source grant, request budget, SQL semantics or production roles.

The returned directory exposes just list/profile grants. Notice, market and
LAB use scoped transactions and fixed SQL statements; each global
intelligence, onchain ingestion/evaluation and strategy store retains its
existing bounded operation and independent connection. Pool count is fixed by
flags (2 one-connection probes, one 2-connection directory, one
1-connection notice, at most 6 further 1-connection producers). Idempotent
close joins all owned pools. The old public constructors still default to
their existing legacy path; the new injection seams are used only by this
explicit staged factory. No provider transport or scheduler is instantiated
by this adapter. It never labels itself a complete `SplitPaperPorts` or
worker-ready result.

## Remaining dependencies, not activation

- Continuous PAPER requires a separately reviewed narrow worker-only control
  wrapper and owner/definition/ACL proof: `ta.continuous_control` mixes worker
  claim/heartbeat/done and user enrollment/lifecycle operations. This change
  deliberately does **not** grant it, any continuous fence, or generic linear
  run mutation authority. The existing continuous factory still uses the
  legacy constructor and must acquire a dedicated safe worker seam.
- `marketScanner` currently constructs its legacy B12 store internally; a
  later explicit store-injection/composition change is required before it can
  use the staged market store. Global schedulers already accept injected
  stores but must be composed with the authenticated owner receipt and
  existing poll/spot admission ports; do not call existing defaults with a
  renamed password. The intelligence history/API read lane is not granted.
- Declared BACKTEST-linear/replay and legacy PAPER-operator/forward worker
  keys remain unused by this bounded slice. They are not provisioned or
  validated as operational roles. Inventory/actual adapters for any needed
  worker path must be completed or the whole declared profile intentionally
  revised and reviewed; no implicit privilege alias, dummy role or grant.
- Physical split configuration/supervisor, full workload continuity,
  provider rights and protected deployment are independent requirements.

The fifth hosted PG16 role matrix uses the prior isolated non-root,
zero-capability/network-none/read-only container and self-owned random
cluster. It rehearses actual directory and scoped notification/market/LAB
operations, empty licensed-source claims, daily lease/fail, raw role denial,
scope removal and exact ACL drift refusal. Synthetic fixture SQL establishes
only disposable roles and scopes. No real provider call, source grant,
exchange action, production DDL or activation.
