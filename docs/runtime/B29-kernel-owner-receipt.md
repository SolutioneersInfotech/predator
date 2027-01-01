# Staged supervisor-authenticated PAPER readiness receipt

This is an unwired prerequisite, not an owner-transfer protocol or permission
to enable the TESTNET engine. No production service, listener, key, publisher,
directory or environment is provisioned by this change.

The dedicated kernel may answer one bounded fresh nonce challenge only while
its actual socket composition is running and its last successful serial scan
is under 15 seconds old. The explicitly synthetic binder cannot answer. The
response is a local monotonic scan observation, not physical ownership proof.
A future trusted supervisor must route the exact bounded challenge frame to
that method on an authenticated local connection (no public HTTP or ninth
control RPC). The new root-only issuer accepts an already-connected Linux
AF_UNIX stream and validates actual peer credentials against the independently
pinned host kernel PID, UID and GID. It checks actual root-observed PID/starttime,
cgroup, release-closure evidence, distinct API identity and exclusive physical
flock before/after the bounded nonce exchange. A stopped kernel cannot mint a
receipt. The socket is caller-owned, single use and must be closed by the
supervisor on completion/failure. The kernel cannot claim a host PID: the root
uses SO_PEERCRED, not a self-declared field.

The issuer returns a small exact canonical UTF-8 record, not a publisher. To
activate eventually, a separately reviewed root supervisor must create the
root-only publication directory and atomically replace a root-owned, exact
0640 regular single-link file at /run/tradeastra-kernel-readiness/paper.json
with group set to the pinned PAPER service group. It must promptly withdraw
that file on owner loss, artifact/scope drift or timeout. The unprivileged
PAPER reader authenticates the source via actual root-owned nonwritable
ancestors, fixed path, O_NOFOLLOW and exact fstat/lstat identity/mode checks
before and after bounded read. It rejects unknown or duplicate fields,
mismatched pinned release/closure/PID/start/lock inode/boot ID, or monotonic
expiry. A positive receipt has at most 1500ms lifetime and cannot outlive the
scan's 15s bound. No positive permission is cached. Expiry bounds stale proof;
instant loss between gate checks is not proven. Root is trusted; the mount
namespace/ACL/atomic publisher, actual connected supervisor channel, and
worst-case scheduler/host capacity are still activation gates.

The staged nonfixture PAPER coordinator no longer accepts arbitrary
kernelScan positive claims. Its exact reader is constructed from the protected
pin (matching configured PAPER UID). Existing test-only injection is isolated
under an explicit fixture factory. Independent PAPER and LAB scheduling,
shared cooldown propagation, and existing withdraw-and-join semantics remain
unchanged; the receipt is required only for existing kernel-dependent gates.
No broker orders, provider data, real credentials or production writes.

Local checks exercise canonical/stale/foreign/boot/unknown receipt denial,
fixture-vs-actual reader distinction, and PAPER withdrawal. The separate
mandatory isolated hosted custody fixture uses an actual root-local connected
peer and verified physical lock plus a synthetic challenge responder; this
does not constitute full deployed kernel-supervisor/PAPER publication proof.
The isolated hosted cross-UID transport fixture also exercises the actual
reader under an unprivileged UID with synthetic root-owned receipt data,
wrong mode/owner, stale, symlink and explicit withdrawal.
