# Staged supervisor-authenticated PAPER readiness receipt

This is an unwired prerequisite, not an owner-transfer protocol or permission
to enable the TESTNET engine. No production service, listener, key, publisher,
directory or environment is provisioned by this change.

The dedicated kernel may answer one bounded fresh nonce challenge only while
its actual socket composition is running and its last successful serial scan
is under 15 seconds old. The explicitly synthetic binder cannot answer. The
response is a local monotonic scan observation, not physical ownership proof.
The staged root socket adapter routes the exact bounded challenge frame to
that method on an authenticated local connection (no public HTTP or ninth
control RPC); a future trusted supervisor must invoke the staged lifecycle. The new root-only issuer accepts an already-connected Linux
AF_UNIX stream and validates actual peer credentials against the independently
pinned host kernel PID, UID and GID. It checks actual root-observed PID/starttime,
cgroup, release-closure evidence, distinct API identity and exclusive physical
flock before/after the bounded nonce exchange. A stopped kernel cannot mint a
receipt. The socket is caller-owned, single use and must be closed by the
supervisor on completion/failure. The kernel cannot claim a host PID: the root
uses SO_PEERCRED, not a self-declared field.

The issuer returns a small exact canonical UTF-8 record. Its staged root
supervisor publishes that record atomically as a root-owned exact 0640
regular single-link file at /run/tradeastra-kernel-readiness/paper.json
with group set to the pinned PAPER service group, and withdraws its own
file on refusal, timeout or explicit close. A future provisioner must create
the root-only directories and orchestrate this bounded lifecycle. The unprivileged
PAPER reader authenticates the source via actual root-owned nonwritable
ancestors, fixed path, O_NOFOLLOW and exact fstat/lstat identity/mode checks
before and after bounded read. It rejects unknown or duplicate fields,
mismatched pinned release/closure/PID/start/lock inode/boot ID, or monotonic
expiry. A positive receipt has at most 1500ms lifetime and cannot outlive the
scan's 15s bound. No positive permission is cached. Expiry bounds stale proof;
instant loss between gate checks is not proven. Root is trusted; the mount
namespace/ACL, actual combined supervisor/channel/publisher and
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


## Staged atomic publication and authenticated connected channel

The root-only `RootReadinessSupervisor` now has an explicit nonqueued,
single-pass lifecycle. It requires the already provisioned root-owned
`/run/tradeastra-control` (socket group, 0750) and
`/run/tradeastra-kernel-readiness` (distinct PAPER group, 0750) directories.
Their root/no-follow directory descriptors and exact inodes are pinned. The
supervisor binds only `/run/tradeastra-control/readiness.sock` (root:socket
group, 0660), never removes an existing foreign/predecessor socket, and must
already observe the actual pinned physical owner before construction.
The actual kernel factory can explicitly answer one fixed root socket
challenge using strict bounded framing, root path/inode/identity validation,
monotonic nonce/scan response and no retry. This does not create a new public
kernel ABI, and the fixture factory cannot supply a scan answer.

Each externally scheduled refresh verifies actual physical custody, accepts
one peer with a 0.5 second bound, invokes the existing 3-second nonce issuer
with exact SO_PEERCRED kernel identity, and publishes only the issuer-verified
short-lived canonical record. A same-directory random O_EXCL temporary
root file is written, moved to exact 0640 PAPER group, fsynced, and atomically
replaces only an absent target or this supervisor's exact previously
published inode and unchanged metadata stamp. The directory and file identity and receipt expiry are
rechecked before/after publication, and actual physical owner is checked
again after publication. On refusal/timeout or explicit serial close,
withdraw only this object's own exact inode; never delete a foreign or
predecessor file. Reader freshness remains bounded by the existing 1500ms
TTL if the supervisor crashes or its publication cannot safely be removed.
The root directory excludes unprivileged writers; uncoordinated privileged
root path mutation is outside the trust boundary and does not authorize
cleanup or takeover. A wrong member of the shared socket group can cause an
availability refusal, not a forged positive receipt. No scheduling or
process start/stop follows from this code.

Hosted disposable probes now exercise the private root writer with actual
root/other UID permissions on an isolated tmpfs and the actual fixed root
socket framing with a synthetic kernel scan responder. Combined physical
host custody, real dedicated process, root supervisor, actual publication
reader, cadence/latency and external owner-loss signal in a single deployed
supervision lifecycle remain unverified, including ordered first startup
(kernel ownership and private listener readiness before replaceable API
identity can be independently observed). No systemd unit, environment,
production host mutation, provider order or automatic owner election.
