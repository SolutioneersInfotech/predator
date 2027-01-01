# B29 dedicated kernel process composition (staged)

The factory is not called by the deployed API/worker, no host/service unit
or role is provisioned here, and it cannot elect or take ownership. A trusted
external supervisor must retain the physical exclusive lock and continuously
provide a bounded verification callback plus owner-loss signal. The callback is
a dependency, not independent proof; diagnostics always report physical owner
unverified. Supervisor-authenticated PAPER readiness receipt is not wired.

The process opens one fixed-role PostgreSQL TESTNET store and three separate
narrow identity lanes (execution authority, session, retirement attester). The
exact protected environment accepts five distinct secrets; role-specific
projections contain only their own required values (the execution factory
retains its prior strict execution-only shape). No old B04/B10, broad directory,
ambient process environment, redis, or provider defaults are accepted. The
caller supplies the transport; isolated rehearsal only supplies mocked GET.
Private WebSocket ingress is intentionally not connected in this slice; the
existing REST synchronization path is rehearsed, not full WS latency parity.

Eight existing fixed private ABIs bind to their existing cross-UID socket
paths and pinned mTLS. No client-chosen protocol, path, caller scope or same-UID
fallback. Before all binds and startup reconciliation complete, dispatch is
disabled. Aggregate admission is nonqueued, at most two ordinary calls and
one independent lifecycle-command call; individual operation bounds still
apply. This is a conservative resource limit, not a production capacity or
emergency-latency proof. Owner verification is fail-closed, time bounded and
checked before new transport/authority/storage admissions. On owner loss the
process stops accepting, destroys listeners, joins every admitted dispatcher
and serial execution pass, and only then closes authorities and shared storage.
An already admitted request can be ambiguous: denial/lost response is not
proof of noncommit. No new business logic or partial-protection policy enabled.

A local first scan reports completed only for a successful recent pass with
no increment to failure count; the existing engine can defer reconciliation
and this does not prove every bot is healthy. Socket observations use actual
custody checks; process readiness is only local diagnostic information. The
explicit fixture factory cannot report real bound sockets even when its fake
binder accepts a request. Socket drift blocks private request/disclosure and
readiness; it does not itself transfer the still physically owned execution
loop.

Evidence:
- Self-owned schema050 PG16 with four actual restricted roles, isolated mock
  venue, real eight typed dispatchers and one pool; exact command/replay,
  owner-withdrawal during admitted GET, no further transport and joined
  shutdown. Direct fixture cannot claim actual socket custody.
- Existing mandatory hosted isolated cross-UID fixture extends its synthetic
  transport probe to all eight simultaneously bound real sockets, verifies
  actual fixed names and exact mTLS/ABI dispatch boundaries, and cleans them
  on close. This fixture requires the isolated hosted container; local
  unprivileged environment cannot establish host custody.

Outstanding: supervisor-authenticated fresh PAPER receipt, process-group and
cgroup/lock lifecycle, full OS/DB/IPC acceptance together, resource rehearsal
with actual e2-small workload and current API/PAPER role configuration,
existing protection-policy gap and approved live rollout. No real exchange
queries or orders, no production configuration/migrations or activation.
