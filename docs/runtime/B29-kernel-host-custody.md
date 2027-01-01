# Staged root-only pinned kernel host custody

No deployment/adoption path calls the new `deploy/gcp/kernel-host-custody.py`.
It is evidence comparison/read-only Linux process and lock observation only. It
cannot start/stop a production process, establish a new owner, acquire a broker
lock, alter a DB, inspect a credential or read a provider. It intentionally has
no CLI. The existing deployment gate, protections, fallback and flat/incompatible
approval remain unchanged. This prerequisite is not zero-downtime proof.

Trusted root provisioner must produce an independent expected **full-bundle**
`kernel-closure.mjs` digest for exact SHA, immutable root-owned physical release
path (never `current`), verified release/CD receipt and trusted runtime executable;
self-measuring mutable current state is not approval. Desired exact owner/API
PID/starttime/cgroup/physical cwd+executable inode must come from trusted systemd
unit/invocation and physical process observation, not an API request. Four Linux
UID/GID values (real/effective/saved/fs), actual supplemental group state, no
capabilities and NoNewPrivs, independent non-root UIDs/gid match. Exact separate
cgroup-v2 paths must not overlap or be parent/child. Root owning lock inode
(0:0 0600 nlink1), retained exact kernel descriptor/inode/device, exclusive FLOCK
held by that exact PID and open-file description, verified through both
/proc/locks and the exact descriptor fdinfo lock record with starttime/inode
rechecks. Root-owned path and lock creation/transfer are separate
reviewed host setup. This is an OS owner lock, not a substitute for the existing
canonical venue advisory lock, durable journal, authorization or reconciliation.

Before an old owner exits, root opens a pidfd against exact PID/starttime/cgroup
and retains that physical handle; Linux pidfd readiness plus starttime no longer
matching and old cgroup absent/empty (`populated 0`) are required for exit
proof. Heartbeat expiry, `SIGSTOP`, missing ready marker or lock availability
alone never proves exit. No promotion or order mutation occurs in verifier. A
successor must also satisfy existing confirmed venue/journal/fence checks, same
owner lock inode, protected migration/release review and exact authorization;
no blind retry or forced liquidation. If `pidfd`, cgroup-v2, actual OS identity,
lock ownership or independent artifact digest is unavailable, hold.

## Actual disposable hosted fixture

Dedicated GitHub-hosted Linux runner uses **two separate** temporary Docker
containers (kernel/API), no runtime network, root filesystem read-only, synthetic
named volumes only for exact release path and fixed IPC directory. No host socket,
credential, namespace, cgroup writes or real host `/opt` changes. Fixture root
setup creates two synthetic root-owned release trees, computes independent initial
closure digest before processes start, then kernel opener retains exclusive root
lock FD7 while dropping UID/GID/supplementary groups and execing exact pinned
synthetic Node worker. An independently opened unlocked FD8 on the identical
inode must be rejected, while the actual retained FD7 passes. API distinct UID/GID has no private key or writable release/
socket directory access; both use fixed cross-UID path helper and exact modes
including no ACL. Actual host process snapshots are read-only, tied to trusted
Docker IDs and exact separate actual cgroup-v2 paths. Kernel uses old fixed cwd
while `current` changes and API container is replaced; lock owner/PID/starttime/
libc identity/inode unchanged, measured closure still equals initial root digest.
`SIGSTOP` synthetic old kernel still holds original lock and pidfd has no exit
proof; only after killing/removing that exact disposable owner, pidfd physical
exit and its cgroup empty/gone are verified, original inode lock is available.
No successor started. Docker host operations apply only uniquely named fixture
containers/volumes; never run outside explicitly GitHub-hosted fixture context.

This proves actual container identities/cgroups/physical lock and fixture exit
only, not systemd invocation and cgroup placement on deployed GCP, root manifest
trust, dedicated group global membership, filesystem ACL absence for real host,
secret/key custody, actual venue advisory locks, broker protection, or release
compatibility under active exposure. Those are external privileged setup and
protected runtime validation prerequisites. Existing separate cross-UID mTLS
fixture and all mandatory normal tests are preserved, and no local sandbox socket
workaround is used.
