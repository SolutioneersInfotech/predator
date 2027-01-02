# B29 offline physical privilege candidate (not a provisioner)

`deploy/gcp/split-privilege-plan.py` consumes only the existing sanitized
`b29-split-config.3` descriptor (JSON serialization of
`attestSplitConfiguration`, never the protected environment maps), the
independently approved release SHA and full-artifact digest, and proposed
distinct socket/PAPER GIDs. It never inspects actual host state, credentials,
network, database or a running process. It emits no secret values or
credential digests. The exact role-password **variable names**, role names and
database scopes mirror the fixed source inventory, with poll and spot
conditional only on the existing flags. A test checks their correspondence
to the source. All 14 baseline and optional two role mappings are candidate
requirements, not claims that those roles are created or their effective
privileges supported.

The plan proposes separate explicit non-root named service identities and
per-service root-owned 0600 protected environment files under
`/etc/tradeastra/split` (0700 root-owned parent). These are **candidate paths**;
the existing deployed `tradeastra@.service` still loads the shared runtime and
roles files. Do not create or switch to them from this file. Kernel and API
share only the dedicated socket group; PAPER is explicitly excluded and has
its own distinct group. The root-owned release folder and its contents remain
immutable to service users, with root-owned ancestors and no named/default
ACL. The proposed root-owned 0600 owner lock path is also not installed by
this plan. No private TLS material layout or secret-loading unit is claimed;
the protected supervisor/service manager design must establish it without
making private key files broadly readable.

`compare_layout` and `compare_processes` perform pure comparisons of
independently collected offline root evidence. They reconstruct the plan from
the descriptor rather than trust a caller-modified plan. Layout comparisons
reject mismatched UID/GID/mode/type/physical path, named/default ACL, hardlink
or duplicate inode, missing object and socket-group membership contamination.
The process comparison reuses the actual kernel custody verifier's
PID/starttime/lock-FD/closure/PID+UID+GID/cgroup invariants and adds the
PAPER process with a different GID and independent, nonoverlapping cgroup.
At first adoption, all three launch facts must point at the same exact
candidate release inode and pinned Node executable; the lock must match
the independently observed root lock inode. The outputs explicitly remain
offline matching facts, not current owner proof. Trusted collection,
cross-UID socket custody, process liveness/readiness, actual privilege/ACL
verification, and old owner pidfd physical exit remain distinct. A snapshot
alone cannot eliminate time-of-check/use races.

## Adoption and rollback are blocked until separate review

The plan always reports `activation: FORBIDDEN`, including matching synthetic
observations. It enumerates required adoption and rollback checks but provides
no shell, DDL, key generation, role grant, systemd, lock, service restart or
other privileged execution path. The current source is still staged:

- Dedicated PAPER worker real-role adapters behind `openPorts`, exact
  effective ACL attestations and supervisor-authenticated kernel first-scan
  receipt are incomplete. Fixed declared roles are insufficient.
- Protected split unit environment and actual TLS private key custody/
  loading, scoped API/PAPER functionality and stream parity, and operational
  protection remain unproven. The existing process custody helper alone
  is not an activation mechanism.
- Existing workspace ciphertext may use the TESTNET fallback key; never
  generate or replace the workspace or TESTNET vault key until independent
  compatibility/approved migration or proven emptiness. Do not copy
  legacy broad credentials into split roles.
- Initial installation must retain the existing protected flat/held release
  safeguards. Preserve legacy roles, keys, state and artifacts during
  additive staging. Do not start a second owner until the old exact process
  physically exits and its cgroup is empty, the single physical lock and
  canonical venue lock are qualified, and durable reconciliation is verified.
- If a candidate starts, rollback is not a blind symlink or role reversal:
  require its drain/physical exit, reconcile current durable intents and
  venue state, and review schema/config compatibility before separately
  authorized restoration. If uncertain, maintain the hold. Remove only
  exact proven candidate-owned additive resources after approval.

Synthetic tests prove fail-closed comparison behavior only. They run in
the existing hosted physical-custody gate; no production host/DB operation
or provider query is involved.

The static planned layout now includes the separate root-owned 0750 PAPER readiness publication directory. The staged supervisor creates only its fixed socket and receipt inside already-provisioned directories; production supervisor/scheduler wiring and live custody remain unverified.

## Independent physical-owner receipt (staged)

The root-only physical publication primitive is distinct from the existing
scan-qualified PAPER receipt: `/run/tradeastra-control/kernel-owner.json`
belongs to the socket group and has a maximum 1,500ms monotonic lifetime. It
requires the exact launch-pinned kernel PID/start time, independently measured
artifact digest, sole flock device/inode/FD and live process identity. It does
not require an API process or a first scan: an API rollout must not invalidate
physical ownership solely because the API is restarted. The kernel reader
checks its own UID/GID, PID/start time, boot, immutable path ancestry and
root-owned 0640 single-link receipt; a scan receipt cannot be substituted.

This is only an independently issued physical proof primitive. No service,
polling daemon, role provisioning, owner transfer or production integration is
installed. Expiry or missing publication is **not** proof that the predecessor
has physically exited, and by itself cannot permit starting a successor.
Before wiring the kernel guard, distinguish unavailable supervisor telemetry
from actual lost physical ownership so verified protective exits are not
interrupted unnecessarily; no new-entry/adoption authorization based on this
primitive alone. Hosted disposable custody tests exercise API restart and
suspended owner negatives; local pure tests do not qualify actual GCP custody.

Two separate staged heartbeat loops now refresh the physical publication and
the API-pinned scan publication on independent waits. A stalled scan
challenge cannot block the physical publication loop. The dedicated kernel
has an explicit staged wrapper that answers the fixed root readiness
channel serially; absence of that channel does not itself signal lost
physical ownership or stop the protective loop. Existing independent kernel
owner checks are unchanged. Startup, heartbeat lifecycle, actual service
ownership and API pin replacement still require protected orchestration and
real physical acceptance before activation.

The staged retained-owner observer combines a successful *initial* independent
root publication with the actual inherited local lock FD, exact root-owned
0600 inode and sole exclusive Linux FLOCK record in both fdinfo and
/proc/locks. It rechecks process identity, boot-root pin, FD identity around
the read and permanently marks a certified-but-lost local lock unverified.
A subsequent missing root publication is reported separately from the retained
descriptor evidence; it does not prove physical exit. The observer does not
authorize entries, protective orders, promotion, service startup or deployment.
The dedicated runtime still needs reviewed distinct admission versus existing
protection wiring and a real disposable cross-UID/retained-FD acceptance test
before any production use. No operator host resource is installed by this code.

### Exact staged role inventory and remaining port gaps

`buildSplitRoleProvisioningPlan` produces a **non-executable, offline-only**
inventory derived directly from existing API identity/data and PAPER
research/continuous readiness specifications, the dedicated TESTNET kernel
manifest, and narrow identity/definer source digests. It accepts only the
five reviewed explicit boolean feature flags (no credentials, environment,
arbitrary roles or targets). It distinguishes effective PUBLIC kernel
function facts from direct grants, identifies fixed NOLOGIN definer roles,
and inventories only actual staged source consumers. Revision
`b29-split-role-plan.2` and `b29-split-privilege-plan.2` no longer list the
four former unused worker placeholders: BACKTEST linear/replay, PAPER
operator/forward. The legacy active worker has no such runtime consumer;
its continuous, research and notice paths are represented by dedicated
PAPER identity/linear roles, plus conditional poll/spot. Existing API
BACKTEST replay/linear and PAPER operator roles are unchanged. The dormant
licensed history port has no admitted configuration or scheduler wiring;
legacy demo-forward advancement remains unsupported in the staged API.
Provider rights, private stream, assistant and protection parity are separate
adoption gates. The current fixture-proved role inventory intentionally is
not complete worker feature parity. This
plan cannot create login credentials, execute SQL, install grants, make
network calls, or activate a service. All roles are initially unqualified
and actual effective privileges remain unverified.

The existing disposable role fixtures cover the listed narrow contracts.
A future protected installation must use the reviewed exact SQL for
definer ownership, column/lock/RLS policy and default ACLs, then validate
effective privileges as each actual current role. Separately qualify
remaining demo-forward, licensed history, provider, private stream, assistant
and operational adoption gates. Do not infer missing grants from a legacy broad role.


### Offline launch descriptor and synthetic boot ordering

`build_launch_manifest` adds the exact four proposed unit identities, distinct
independently supplied approved unit fragment digests, first-adoption pinned
physical release and closure, service-specific protected environment paths and
role credential **names**, fixed kernel lock FD7, and ordered evidence gates.
It is a pure offline descriptor, not unit contents, a launch command, or
permission to install anything. No credential values or TLS material are
accepted. The kernel's physical owner must be verifiable before first scan;
root physical publication is independent of API, while scan-qualified PAPER
requires kernel listeners/scan and current API readiness. An expired heartbeat
is not physical exit. Separate approved API release/ABI remains unresolved.

The existing mandatory hosted Linux custody fixture adds a third synthetic
distinct-UID/cgroup PAPER child. Root independently verifies the synthetic
kernel PID/starttime/lock FD and issues physical evidence before the synthetic
listener starts. API observes the socket; the existing root authenticated scan
challenge provides fresh evidence before PAPER's synthetic scan. Root-owned
fixture marker files are isolated within uniquely named disposable Docker
volumes, **not** production receipt paths or readers (PID namespaces differ).
PAPER withdraws on expiry while the original kernel retains its lock/PID. Prior
wrong-FD, separate API physical replacement, suspended-owner and pidfd exit
negatives remain. No actual systemd install, grant, key or provider operation.


### Independent API artifact re-pin comparison (offline only)

The pure `compare_independent_api_repin` checks a separately approved exact
API release, full artifact digest and fixed unit fragment digest against two
independent observations, while the original kernel release/closure pin and
retained FD7 identity remain unchanged. All eight exact private protocol
revisions must match, but version labels alone never qualify compatibility:
independently reviewed ABI-content and schema digests must equal the approved
identical pair on both sides. The expected unit identity is fixed; actual
systemd observation and content qualification must be separately trusted.
Mismatched or changed artifact, release inode, unit, ABI, schema, process
pin, or stale/backward observations (bounded offline comparison window of
10 seconds) fail closed. It reuses the existing pure physical custody
comparison for exact current kernel and API PID, cgroup, UID/GID, executable,
and physical lock evidence. No kernel pin is changed and no physical owner
or admission is granted by matching offline evidence.

The hosted disposable test measures the second immutable API artifact before
startup and twice after the existing actual isolated API replacement, while
retaining the same kernel PID/cgroup/lock. Fragment, ABI and schema digest
inputs are explicitly synthetic, not real systemd or actual ABI compatibility
qualification. Rejected stale or mismatched evidence leaves the physical owner
unchanged. The root supervisor remains unwired to this helper; production
independent API artifact approval, ABI/schema tests, trusted measurement,
actual service installation and protected first adoption still require separate
review. There are no runtime or deployment changes.


### Exact offline unit/launcher expectations (not installable units)

`build_unit_launcher_requirements` is a pure first-adoption descriptor from the
approved launch manifest and independently supplied Node/interpreter digests.
It pins each proposed unit, physical release/working directory, UID/GID/group,
root-owned protected map path and role **names**; only the kernel retains lock
FD7, with a same-PID trusted bootstrap still unimplemented. No runnable
entrypoint, executable command, raw environment, TLS bytes or password is
accepted. Proposed hardening includes no new privileges, strict protected
filesystem/home/kernel/cgroup, private tmp, restricted SUID, umask 0077, no
ambient capabilities, no auto-restart or forced-kill successor semantics.
Writable runtime paths are limited to the kernel socket directory and root
publication directories; API and PAPER receive none. Root supervisor capability
bounding, resource and stop deadlines, actual network policy and executable
custody remain explicitly **unqualified**. These settings are expectations,
not installed systemd fragments or a guarantee of actual effective limits.

`compare_unit_launcher_descriptor` requires exact structure, types and values,
rejects mutable release, wrong FD/digest/identity, broader capabilities, shared
or ambient credentials, unexpected writable paths, commands and automatic
successor behavior. Matching facts remain `activation: FORBIDDEN`. Real
entrypoints cannot be built safely without a separately trusted protected-map
and fixed peer-material loader, exact same-PID lock bootstrap, supervisor
qualification, role/identity ACL proof and protected adoption/rollback. Actual
unit installation, ABI compatibility, load behavior and provider/stream/history
parity remain separate. No real unit operation is performed by this plan.


### One-shot protected-loader boundary (disposable fixture only)

The fixture-only synthetic selector accepts three explicit disposable protected
maps at its trusted root test boundary, validates their exact sanitized split
configuration and cross-role secret distinctness, compares the separately
supplied attestation exactly, and returns only one scoped service profile.
The complementary pure kernel map check also verifies the requested arm state.
No ambient environment, credential fallback, unknown role, stale descriptor or
cross-role secret reuse is admitted. Never pass the root selector/bundle to a
service. An individual sanitized attestation intentionally contains no secret
values/digests and cannot independently prove cross-service secret reuse.

For this synthetic self-signed certificate fixture only, two independently
pinned bounded single PEM certificates and matching distinct private keys are
validated in memory. Kernel/API receive only their own fixture key, the two
public trust certificates and the approved opposite peer fingerprint. API peers
use the eight fixed operation/socket mappings; PAPER receives no key or peer
configuration. There is no filesystem, key generation, DB, provider, runtime
entrypoint or activation in the selector. Existing hosted isolated cross-UID
fixture generates disposable certificates and tests positive projections, swapped
or rogue keys/certs, invalid pins, accessors, mixed roles and stale attestation.
The earlier independent physical/mTLS child tests remain unchanged.

All selector results explicitly report physical custody, effective privileges
and production activation unverified/false. A real loader still needs trusted
root-protected exact map provenance/ACL and cross-service distinctness,
workspace vault compatibility, independently approved actual CA chain/peer key
custody (the fixture's self-signed trust is not real CA policy), same-PID FD7
bootstrap, explicit kernel HTTPS origin pin, actual role/UID/GID/fragment and
resource/egress qualification, and protected first adoption. No production
loader, secret path, service installation or invocation is provided.


### Measured fixed ABI content and executable disposable preflight

`control-abi-content.mjs` measures the fixed eight private protocol source and
compiled bytes, transport/error/authority/API/validation boundary files,
canonical contracts and package manifests, and separately all schema source
and migration/script bytes. It verifies exact protocol declarations and the
independently approved full SHA-root artifact digest before and after the
bounded immutable file measurement. A matching digest is **content evidence
only**, not a transitive dependency closure or proof of effective database
schema, actual mixed-version runtime compatibility, trusted installation,
physical ownership or admission. No production caller invokes it.

The existing hosted three-child custody rehearsal copies these actual code
and schema bytes into two different sealed synthetic SHA roots. Independent
fixture root measures both prior to child startup and supplies a root-owned
nonsecret fixture-only preflight descriptor outside the measured artifacts.
The actual synthetic kernel/API/PAPER entrypoints then verify their exact
approved artifact and fixed ABI/schema digests, UID/GID, immutable working
path, and kernel-only retained FD7 identity, BEFORE their mock readiness
paths. A separate wrong digest child refuses before using its socket. The
existing root physical publication, scan challenge, PAPER withdrawal and
physical exit tests are preserved. API replacement compares fresh independent
measured ABI/schema source bytes instead of synthetic digest labels; the
unit fragment digest remains synthetic. All I/O is within the existing
isolated Docker fixture and read-only checkout mounts, no actual keys, DB,
provider or trading requests. Actual production entrypoints, trusted root
loader and lock/bootstrap, effective schema verification and protected first
adoption remain unimplemented; no activation or installation authority.


### Actual same-code independent service composition (disposable PG only)

The existing mandatory API-data PG16 fixture now closes its prior role pools
and uses the same self-owned cluster for a combined service process rehearsal.
Only previously reviewed fixture-only kernel and PAPER role manifests/definers
are installed; the existing distinct API role lanes are preserved. Synthetic
protected profiles are projected individually to three bounded independent Node
children, never ambient/legacy/all-role credentials. The kernel child runs the
actual dedicated process fixture against real restricted PG roles and rejects
all provider calls; the API child runs the actual staged router/identity/data
ports with the existing read.2 encoder/decoder and fixed kernel dispatcher over
**parent fixture IPC only**. The PAPER child runs the actual composed worker
against its real dedicated roles, with all external/research flags off.

An authorized mock session creates/starts one existing virtual synthetic PAPER
bot through actual HTTP; a real PAPER cursor advances. A scoped TESTNET status
read uses the actual kernel read dispatcher and returns disconnected, with no
venue request. The API child is drained/reaped, the original PAPER cursor
advances while API is absent, and kernel/PAPER PIDs are not replaced. A new
same-code API child reads the existing session and bot projection plus kernel
status. All provider/mutation transport calls are refused; graceful exits and
failure-only cleanup are bounded to disposable child processes. No real
account, signing key, actual deployment or external request is involved.

This proves same-code actual composition and role/loop continuity in a
synthetic cluster, not distinct real host UIDs, real supervisor/retained FD7
ownership, mixed-release actual ABI compatibility or runtime readiness on GCP.
Existing isolated cross-UID mTLS and physical custody tests are independent
and required. The parent fixture IPC and synthetic kernel scan observation
are **not** production substitutes for fixed mTLS or root publication. Actual
trusted protected loader/physical lock bootstrap, systemd lifecycle, approved
roles/keys and egress/resource acceptance, complete protected adoption and
rollback still require separately qualified implementation; no activation.

### Independently compiled prior and candidate API artifact acceptance

The combined disposable PG fixture now independently compiles two complete
staged API source trees. The prior staged composition is reconstructed from
one reviewed API-only difference and checked against its exact prior Git blob;
all emitted executable JS bytes except the staged API composition itself must
match. Candidate behavior is a bounded Retry-After hint on unhealthy staged
HTTP readiness (no changed private ABI, role, session, or provider behavior).
Distinct artifact digests are verified immediately before each launch and after
exit. The prior digest cannot authorize the candidate artifact. Both independently
compiled API children use real existing restricted role ports, encoded read.2,
and HTTP, with the original actual kernel and PAPER processes retained while
API is absent and replaced. The old and new readiness responses demonstrate
an actual executable API behavior difference. No external dependency fetch;
compilation uses the existing mounted dependencies. The disposable 1 GiB runner uses TypeScript's bounded emit-only `--noCheck` mode (same compiler and JavaScript emission options; declaration outputs disabled). Prior exact revision passed its required typecheck, and candidate must separately pass the mandatory full exact Contract foundation typecheck/build before acceptance. No typecheck is claimed from the disposable compiler itself. Source snapshots and emitted
JS are fixture-owned, not root-protected production artifacts; parent relay and
same UID are still synthetic. This proves only these two exact distinct API
builds and this fixture's measured behavior; not arbitrary API release
compatibility, physical custody with the combined PG process, or activation.

### Disposable shared namespace topology qualification

The existing hosted root custody driver additionally runs a bounded separate
namespace probe with its unchanged allowed capabilities and a uniquely tagged
build from the existing pinned PG16 role fixture recipe. A self-owned,
non-root capless PG16 anchor listens only on the isolated loopback. Three
read-only fixture containers independently join only that exact disposable
container's PID and network namespaces; host root verifies same namespace
identities, not host namespaces, distinct container cgroups, non-root UIDs/GIDs,
no effective/permitted/inherited service capabilities and no-new-privileges.
Each connects using a different synthetic SCRAM role, verifies its own receipt
and denials to the other two role scopes. The anchor and each child check only
loopback/no IPv4 routing entries; no ports published, no providers.

The kernel probe holds a root-owned mode 0600 exact retained descriptor 7
across UID transition. Its actual lock matcher validates the namespace PID
(>1) and exact local descriptor/global lock evidence; hosted root independently
checks the host PID's descriptor/lock, maps NSpid, and verifies the kernel's
same-namespace SO_PEERCRED at a bounded root-owned socket. pidfd physical
exit precedes lock-free proof. No successor or broker operation. Cleanup is
restricted to uniquely labeled synthetic containers, volume and image.

This proves the disposable environment topology and real PG reachability with
three separate illustrative probe roles (not the production role manifest or
complete service composition). The existing independent actual role, mixed API
handover, mTLS and root custody suites remain mandatory and unmodified. Next
requires the exact real sealed artifacts/dependencies/role profiles, actual
kernel/API/PAPER execution and root publisher/loader in this topology; still
not a production qualification, installation or activation.

### Explicit bounded staged API replacement readiness policy

The original root scan receipt policy intentionally requires current API and
kernel custody before and after each challenge. Its 1.5-second expiry means an
API outage would otherwise withdraw PAPER readiness even while the separate
kernel retains its exact FD7 and continues scanning. The prior disposable
same-code/mixed-code process tests used the explicitly fixture-only
kernel-scan callback; they did not prove continuous actual root receipts.

The separate root-only `StagedApiReplacement` review primitive is not wired to
any supervisor or deployed release. Its normal branch retains the original
publisher's checks. A gap starts only from exact currently verified custody,
independently measured and explicitly preapproved compatible target artifact,
ABI/schema/protocol and fragment digest, an expiring root window and actual
old API pidfd plus physical exit/empty old cgroup. During the bounded gap it
may issue only PAPER scan receipts using the identical real root peer,
challenge, fresh scan and original retained kernel identity/role/cgroup/FD7
checks before and after each exchange. The old API remains absent, its cgroup
must stay empty/gone; target uses a distinct reviewed cgroup. The deadline
cannot be extended and also caps individual receipt expiry. Owner-proof loss
closes that gap. The normal exact independently measured re-pin must complete
within the window before switching back to original two-process receipt policy.
No method grants API admission, exposes a listener, permits a provider or
order action, elects a successor or alters release gates. A future trusted root
launcher must enforce a single active approved window and keep the candidate
API closed until exact re-pin; that wiring is not provided or qualified here.

Hosted custody fixture retains the original unapproved outage/withdrawal test,
adds actual root-peer challenge after old API physical exit and before the
candidate exists, expired/wrong-target/wrong-ABI/wrong-peer/uncertified-exit
negative cases, actual suspended-kernel refusal with sticky gap closure and
normal exact re-pin. No actual PAPER worker consumes these fixture receipts in
this step. Combined sealed service artifacts and root receipt namespace mapping
remain separate qualification, then real production first adoption only after
review. No production activation.

### Complete disposable sealed composition acceptance candidate

The exact existing self-owned unprivileged PG16 API-data role bootstrap now
has a separate guarded root-fixture mode: it prepares the already reviewed
kernel/API/PAPER profiles and actual synthetic current session, independently
emits both API artifact versions, and writes one mode-0600 synthetic role
profile per service to a private anchor directory. No all-role file or
credential output. Normal mandatory PG fixture uses the same extracted role
preparation without any handoff. Host root copies just the exact role's
synthetic material to its own read-only root-owned file/descriptor; separately
seals complete actual source, compiled output, dependencies, schema and
contract bytes into immutable closure-measured fixture release roots, with
both ABI/schema content digests checked. No actual protected credentials.

The qualified disposable shared PID/net topology uses real reviewed staged
physical kernel (retained FD7 and actual eight mTLS listeners), actual staged
API assembly (synthetic issuer and real pinned private clients), and fixed
actual PAPER worker with real root receipt reader and restrictive existing PG
roles. Root proves host physical custody and authenticated fresh actual kernel
scan challenge via the original root issuer, mapping only its independently
verified namespace-local PID in a fixture-only atomic receipt adapter. This
translation is necessary solely for nested fixture namespaces; **not** the
production root publisher or actual installed host. API starts closed until
an exact root fixture admission marker; approved bounded gap confirms old API
physical exit and preserves actual PAPER receipt issuance while old API is
absent, then separately verifies measured target re-pin before candidate
listener becomes available. Cursor must advance on a real virtual PAPER bot
through absence longer than original receipt lifetime; actual current session
and kernel status must survive. Kernel physical loss must withdraw actual
PAPER readiness. Every role denies provider transport, TESTNET remains unarmed
and all external/scanner flags off. Graceful isolated exits, no real orders.

This remains disposable and synthetic. Exact hosted positive evidence is
required before claiming acceptance; independent review of trusted installed
loader, real root publisher, effective service property/role/key custody,
unchanged separate artifact selector on service restart, actual compatible
unit admission/rollback and protected first adoption on GCP remain required.

### Shared executable staged bootstrap and independent restart selection

The full disposable composition now uses the shared staged root bootstrap
with an exact per-role, root-owned mode-0400 selector and one role's private
FD projection. It rejects mismatched role, UID/GID, exact approved full SHA
closure, Node executable bytes, trusted closure helper bytes, entrypoint
bytes and profile/release binding before execution. It never reads the
legacy mutable `current` symlink. The kernel acquires the existing root
mode-0600 FD7 in the same physical PID, then drops supplementary groups,
GID and UID before exec. A second kernel with the valid selector must refuse
the retained lock. Fixtures advance the legacy shared symlink to the candidate
API release, verify kernel/PAPER still select their original independent SHA,
and reject foreign-role/wrong-executable selectors before any service work.
The API target remains closed until a fresh exact root-owned canonical
admission receipt binds its PID/starttime, release and closure; old markers
cannot authorize the replacement. Shared reusable actual kernel/PAPER
entrypoint functions and API pre-admission listener run in the same existing
full hosted acceptance; a separate real staged API prepare function uses
the existing verified OIDC composition (not invoked with external traffic in
this fixture). All old full continuity and genuine loss assertions remain.

The executable bootstrap has **only a disposable fixture execution branch**;
ordinary GCP invocation is closed. The separately reviewed installed-host
bootstrap must be provisioned from trusted root-owned immutable launcher
bytes, fixed per-role protected maps and independent reviewed CA/peer pins,
not a release-local mutable path. A systemd User=nonroot empty-capability
bootstrap cannot open/acquire the root lock and then drop privileges in the
same PID; using a shared manager-held flock description or privileged
ExecStart shortcut is not qualified. Proposed trusted root bootstrap uses
only CAP_SETUID/CAP_SETGID before final nonroot exec (the disposable actual
role launches use precisely those two capabilities, no DAC override). The
existing root lock is opened read-only and locally flocked without recreating
or making its path writable; actual filesystem/FD semantics must be verified
on the target host. Actual post-drop PID,
UID/GID, empty capability sets and NoNewPrivs require independent proof.

The new staged read-only loaded-unit preflight compares fixed effective
properties, pinned WorkingDirectory, exact fragment/no drop-ins, no automatic
restart or SIGKILL and no role-trigger/stop-propagation or unknown dependency.
Synthetic negatives reject mutable current, cross-role or arbitrary target
relationships, inherited privileged caps and runtime path ownership. Actual
installed units must separately pass this read-only comparison and exact
fragment digest and PID/role/cgroup/lock observations; no actual systemd
operation or unit installation occurs here. The default target allowance is
conservative; unexpected effective properties are a hold for review, not a
fallback or inferred installer permission.

Shortest protected first adoption still needs: (1) independent review of
real installed root-loader/supervisor authority and exact non-activating unit
fragments, per-role selectors and all role/key/CA maps; (2) additive role/ACL
and schema compatibility, real artifact + Node + fragment measurement,
post-drop effective property/egress/resource/stop verification; (3) protected
fresh account/venue flat/open-order/intent/reconciliation and bot-state check,
existing owner drain and independently observed physical exit (no forced kill);
(4) separately approved same-PID FD7 first kernel, fresh publisher proof,
API admission/role parity, PAPER receipt and user-visible read smoke tests;
(5) rollback only after proved exact old-owner exit and independently reviewed
artifact/ABI compatibility, never follow API selector or heartbeat loss.
No user TESTNET bot should start until the actual protected adoption and
explicit runtime acceptance are complete. LIVE remains disabled.

### Fixed alternating API slots and dynamic root publisher

The single proposed API systemd unit is insufficient for the independently
proved retained-gap policy: an ordinary restart reuses the same cgroup name,
where the gap requires the proved old cgroup remain empty/gone until an exact
new candidate is re-pinned. The new staged read-only pin/comparison variant
allows exactly two alternating API slots a/b, separate fixed units/cgroups
and fragments, same API identity, explicit old and target slot, independently
approved target artifact/ABI/schema/fragment and actual old PIDFD exit. The
original single-unit comparator remains available unchanged for prior evidence.
No arbitrary service, slot, shared current pointer, same-slot replacement,
unknown successor or kernel-directory rollback is admitted. In particular
rollback to initial API artifact sharing the kernel release remains
unqualified; independently reviewed prior artifact/slot history and physical
exit are required. Initial legacy rollback is a separate protected procedure.

The separate actual root dynamic readiness supervisor keeps one fixed root
socket and owned publication across the explicit bounded slot gap. Physical
heartbeat remains independent. A true socket accept timeout before any peer
is accepted may retain only the original root-issued **still unexpired** scan
wire, exact owned publication stamp and independently freshly verified
physical owner/lock/current API or approved gap proof. It never refreshes or
extends expiry. Accepted peer/challenge error, stale wire, unknown/mismatching
owner or old-cgroup failure withdraws immediately. The actual full disposable
composition exercises this same root proof/retention rule (host receipt before
namespace translation) and genuine loss withdrawal. Explicit preapproved gap
may recognize physical old API exit itself using its already-open pidfd and
empty cgroup, not timeout/heartbeat inference; a canceled pre-exit window can
return only to verified current old API proof. Expired windows cannot renew.

The new root slot admission publication binds an independently approved and
fully re-pinned slot to its exact loaded unit/fragment/API release and local
port inventory (both TCP families) before publishing a one-shot bounded
PID/starttime/closure marker. It never closes an already admitted listener;
trusted root lifecycle must explicitly withdraw startup marker, stop exact old
slot, prove physical exit and listener closed before any target admission.
Only the repinned branch is implemented here; protected first-adoption
admission still requires actual independent authority. No writer or systemd
mutation is wired to deployed runtime. Initial root supervisor effective
privilege and lifecycle installation remain unqualified.

Deterministic concrete role-unit fragments are rendered with exact per-role
SHA working directories, fixed trusted bootstrap path/role selector and narrow
pre-drop caps, no automatic Restart/Install, sibling dependencies, mutable
current or privileged ExecStart shortcut. Effective-unit preflight accepts
only reviewed fixed units/slot names and conservative normal system targets.
These are real fragment bytes for independent review, **not installed units**;
the production bootstrap branch is still deliberately closed pending trusted
root loader/approval integration. No actual supervisor unit is rendered until
its necessary real host privileges have been independently qualified.

### Protected receiver/legacy activator dual-owner fence and release routing

Before any split installation, both trusted installed legacy receiver and
activator must be updated under the existing protected release authority. A
root-owned durable `.split-owner` marker persists from preparation through
active ownership and rollback review. Even a missing marker is not proof of
legacy mode: any split lock/config/runtime/unit indication (including invalid
or dangling symlinks), loaded/transient/deleted-fragment split unit, or unknown
fixed-unit absence proof refuses legacy actions. Normal legacy mode requires
exact known absent properties from all fixed split units and no indicators,
rechecked under the existing release lock. Existing legacy local admin paths
are fenced before lifecycle work. No setter/remover or forced rollback here.

The existing signed single-use receiver/OIDC maintenance gate still verifies
and stages the complete artifact first. When the valid exact root active split
marker exists, only a separately independently installed fixed root-owned
slot dispatcher whose executable hash matches its protected marker may
receive the verified target SHA+archive digest and inherited release lock.
Missing/invalid marker, preparation/rollback hold, unapproved dispatcher or
unknown receipt defers staged-only. There is no legacy fallback. Receiver
accepts a split activation receipt only when the same retained kernel and
PAPER pins and protected helper identity remain, the target API logical
release is exact and its slot changed for a distinct release (idempotent
same-release must preserve the exact API record). Shared `current` cannot
authorize split mode. Real root mode marker publication, installed dispatcher
lifecycle controller and first adoption are still unimplemented: this staged
classifier explicitly refuses standalone activation.

A conservative actual sealed-artifact classifier now compares every
non-API byte/mode/path in source, compiled output, dependencies, contracts,
schema and deployment helpers against both retained kernel/PAPER and current
API lineage. Only the exact staged API composition source/emitted module
files are excluded (required real source and emitted JS must be present),
with independently measured full artifacts and exact ABI/schema/protocol
content compatibility. Candidate still requires separately approved target
unit and actual old API exit/slot re-pin. Actual sealed A/B disposable fixture
qualifies that real API-only change and rejects shared worker changes and
unapproved kernel-directory rollback. Ordinary kernel/PAPER/shared changes
remain a protected deferral, not falsely reported as activated. Split
artifact retention must separately preserve every current/previous approved
physical owner pin; the legacy prune/activator cannot run in split mode.
No actual host receiver/activator installation, dispatcher activation,
provider call or order operation is made here.

The legacy SHA helper and signed receiver must be reviewed and installed as one protected pair before first adoption. The receiver explicitly passes its inherited exclusive release-lock descriptor; the legacy helper compares it with the exact protected root-owned lock inode, proves a separate shared flock cannot acquire while the same inherited open description can retain exclusive ownership, and keeps that lock through the entire absence check and legacy deployment. A direct root legacy SHA invocation still requires its original authorization and now obtains the same independent exclusive lock. Missing, wrong-owner, symlink, wrong inode, unheld or foreign-description locks deny rather than racing the preparing marker. Never install either helper independently during a live release or use mixed helper protocol. The activation/dispatcher controls are not installed by these staged tests.

The independent closure helper now has a distinct installed-CD evidence path (strict original pre-install bundle checks unchanged): only the actual root `.cd-managed` exact release text, and optional empty root `cd-success`, both 0600/single-link files, are verified and omitted from the payload digest. Other root names still deny, and nested names remain payload bytes. The installed ABI evidence repeats exact full closure verification before and after measuring ABI/schema content. Existing signed archive extraction still refuses candidate-supplied success/management metadata. This does not confer activation authority or require any candidate to carry a success marker. The protected dispatcher must use the installed measurement only after its signed receiver stages the artifact; the fixture demonstrates exact same payload digest and rejects missing, altered, symlinked, writable, hard-linked or extraneous metadata.

Atomic root receipt publication can replace an inode while a worker reads its fixed path. The staged PAPER and physical-kernel readers now allow at most three complete sequential attempts, and only retry when a different currently trusted root-owned inode at that same path demonstrably supersedes the captured inode while the same trusted ancestor identities remain. Discard prior bytes entirely; do not reread missing/foreign/mutated same-inode evidence, change expiry, cache proof, or infer owner death/admission. The final fresh bytes must still pass exact owner, boot, nonce and original monotonic expiry checks. Tests deterministically interrupt before open and after read, and verify all contradictory/unavailable cases stay denied. Fixture-only diagnostics identify bounded physical recheck reason and PAPER exit/withdrawal without raw process/config output.

The staged protected lifecycle records exact signed-release-shaped request/independently approved scope, prior active owner pins and current phase in a root-owned canonical `.split-owner` record under the existing exclusive release flock. Before an irreversible old-stop or target/start action it durably advances to the exact admitted phase; a failure remains `held`, and a stale previously active marker cannot be replayed. The actual owned disposable kernel/API/PAPER fixture now exercises this full journal through physical old API exit, retained PAPER cursor, closed target startup, exact re-pin and admission, then marks `rehearsed` (NOT active). First-adoption sequence tests are explicitly synthetic and require separate exact approval, persistent legacy-restart fence, existing fresh flat/drain and verified backup before stop, exact physical exit before split start, and no advance on uncertainty. The dormant fixed-systemd slot actions reference only the two reviewed slots and existing real owner/admission classes; they are not wired to any installed root service or signed dispatcher, and cannot produce production success from the current staged API. Actual first adoption requires persistent reviewed legacy unit condition or mask preventing an independently restarted legacy worker, installed protected loaded role selectors/profile/credential loader, root supervisor actual privileges and entrypoint, current fresh GET-only drain, durable backup, reviewed role/schema transition and rollback, and independently approved production runtime health contract. Never clear legacy maintenance hold until that persistent legacy restart fence is proven. No production activation receipt is generated by this module.

The existing approved signed receiver now passes the consumed nonsecret nonce digest to the fixed protected split helper, only after exact archive hash/extraction/staging and active marker/helper digest checks. Its root-owned nonce inode is updated once from the empty replay tombstone to a canonical exact release/archive digest, original receiver PID/start time and held release-lock inode proof; partial or repeated proof writes refuse. The future independently installed child must validate the still-living original receiver as its actual parent and the inherited same exclusive flock before binding the request. No raw OIDC token, approval record, provider or secret is relayed/logged. The disposable fixture exercises the actual receiver proof writer and exact proof validation with explicitly synthetic fixture approval and rejects mismatched/replayed evidence. Root-owned dispatcher installation and first-adoption-specific approval remain distinct and unqualified.

A distinct uninstalled built `installedSplitService.js` now consumes only the fixed root 0400 read-only FD9 for its exact protected role/slot profile, validates role, UID/GID, release/closure and sanitized attestation, peer CA/leaf and private key correspondence; kernel derives its actual same-PID retained FD7 identity and awaits existing physical owner/scan control, API uses real verified OIDC and fixed private mTLS factory only after exact root startup admission, PAPER uses exact combined worker and root kernel pin. No current unit/launcher/fixture invokes the real executable successfully; ordinary unprotected invocation denies before DB/network. The current API-only authorized news/technical config has its own exact `b29-api-news-profile.1` envelope selected solely by new API role path. Existing active entitlement keys, Gemini key, exact rate/model/provider/display/weights/fallback configuration are validated and injected ONLY to existing intelligence router; per-tenant rights/expiry/source/provenance/budget remain unchanged. Kernel/PAPER/original staged profile reject these fields; no alternate provider keys, feed rank license or grant invented. Root still must project actual existing protected values and compare secrets across all service maps without exposing them. The installed-role CA/leaf proof in hosted fixture is synthetic and no provider accessed. Still outstanding: installed root launcher/selectors/credential and supervisor systemd qualification, actual production health parity, real TESTNET private hints, market ticker/private provider streams, risk snapshots, licensed history optionality and remote Ask Astra parity. No real activation or new provider use is inferred from this source.

The separate source-only `installed-split-bootstrap.py` now defines the actual fixed root role launcher path (never installed). It requires an independently approved exact selector digest in the current protected transition, exact root 0400 selection/profile and installed helper/node/entrypoint/fragment hashes, original living signed receiver and exclusive release-lock proof, permanent exact legacy instance masks and inactive loaded units, real root supervisor, loaded own fixed systemd unit/MainPID/cgroup and bounded root UID/GID-drop capabilities. First adoption has distinct `split-start-admitted` kernel-only selector and `split-aux-start-admitted` auxiliary selector phase only after a freshly verified actual retained kernel pin; API-only replacement permits only the independently approved opposite slot, never kernel/PAPER start. It refuses active/held/fixture scope or shared selector restart. It independently measures exact installed payload, retains same PID exclusive kernel FD7 and root read-only profile FD9, revalidates current marker/selector/profile/owner, drops UID/GID/supplementary groups, scrubs systemd and ambient environment to PATH/UV only, and executes exact immutable installed role `.js`. Deterministic installed unit fragments use this real path separately from original staged fixtures; neither is installed or enabled. Actual root controller must still provide reviewed first-adoption-specific signed proof, exact role selectors/profile/owner pin and persistent legacy masks, qualify effective loaded systemd and root supervisor credentials/privileges and actual memory/closure/30s slot timing on target before live activation. Hosted fixture validates policy and refuses direct checkout invocation, not host activation.

The bootstrap additionally requires the actual protected controller's captured legacy API, legacy worker-supervisor and worker-child old PID/starttime/cgroup witness (all three distinct, exact known legacy template cgroups, worker child same group). The actual root controller must first hold and prove old pidfd exits; launcher then independently rechecks no original PID/starttime remains and each old exact cgroup empty/gone, as well as both permanent loaded legacy masks. It may not substitute a masked unit, heartbeat, unknown owner or inferred restart for physical exit. The root protected controller must retain this witness for later API repins without exposing identities or credentials.

The mixed API artifact rehearsal now pins the exact previously reviewed `5792443` staging API module Git blob `5a13a2d4499d7bca71b916d0cbf4d53753745f44`, rather than reconstructing a stale predecessor by deleting an old readiness line after new API functionality changed that source. Both prior and current candidate use independently emitted current shared sources, with byte-difference assertion still exactly one compiled API module; no claim of full historical release identity or production approval. The new optional installed-news API factory is loaded only after exact profile and identity validation, never as a static dependency of the old compatible ordinary staged API path. Owned anchor startup now reports only bounded exit/OOM/known phase/compile or artifact assertion classes; no raw log/config/private data.

The root-only control channel source uses fixed SOCK_SEQPACKET UDS, root SO_PEERCRED and original signed receiver parent/start and nonce/archive proof, verifies exact inherited release flock via SCM_RIGHTS plus original global lock owner, durable exclusive nonce claim to prevent retries, and only a bounded staged-only response. The owned no-network root subprocess fixture exercises actual descriptor transfer and denies wrong descriptor/digest/additional FDs/consumed nonce. It never accepts a generic command or active release assertion. Distinct initial slot-a admission now requires a claimed actual (nonfixture) live root dispatch session, preparing auxiliary phase, exact root selector and verified physical kernel+current API, actual fresh first-scan publication and current legacy masks/exit/supervisor proof before one short root admission; existing compatible re-pin remains unchanged. First adoption's pre-stop ordinary maintenance-condition/drain/backup fence is explicitly separate from post-pidfd-exit permanent loaded masks; keep ordinary HOLD throughout adoption until actual production success, never auto rollback/reopen. Installed auxiliary transition accepts only freshly physically verified kernel and exact fixed API-a/PAPER selector hashes while keeping preapproved kernel selector unchanged; no restart from active or uncertain state.

Separate uninstalled fixed dispatcher and root control service executables now require exact independently approved protected root control-helper manifest and helper bytes, fixed own loaded root supervisor unit PID/cgroup/fragment/no restart and reviewed actual capability mask; current implementation only returns staged-only after signed one-shot root local control proof, so a signed receiver never receives a forged `activated` line. The dormant owner-publication composition can retain an actual qualified independent physical kernel publisher, bind exact closed initial API with separate scan challenge thread, and invoke only the strict initial admission adapter while both threads are live. No root supervisor unit/profile installed; actual first-adoption/slot command and health controller must explicitly bind these objects after production parity qualification, never infer active state from this control socket.

Installed API parity now expressly selects the already-active existing Delta INDIA TESTNET public ticker source (or explicit disabled), never an arbitrary provider. The distinct installed API factory reuses `testnetTickers()` and exact existing market REST universe/32-feed bound, maximum eight symbols per scoped WS watch, 15s freshness, demand release and display-only projection; existing scoped stream pre/post authorization remains, no broader data rights or new provider. The ordinary staged API remains unchanged. The owned native PG/API fixture tests ticker/REST/WS using only injected synthetic mock provider/ticker, current scoped session, foreign/unknown watch refusal and closure on health withdrawal. Generic risk snapshot was already unsupported in the active legacy stream router (no RiskStreamSource); installed parity now returns the same exact authenticated 403 unsupported_combination and 410 unknown cursor contract, never invented financial evidence. New installed protected API envelope requires explicit ticker mode and API-only news; kernel/PAPER reject both. No real provider connection or production activation in stage.

Installed Ask Astra now selects only the same existing technical-only `intelligence.research` callback that active API uses: exact TESTNET symbol and up to three supported frames, current pinned member/tenant entitlements/display/retention/expiry/revision, existing discovery/request budgets, finalized candle evidence and current output authority; no news or model/AI/private execution request. Ordinary staged API still omits technical provider. The real isolated PG/mock fixture proves qualified technical rows, separate session revocation while bounded research waits, foreign/expired denial before evidence, and no news/model/IPC calls; existing local Astra and private TESTNET reads unchanged. Actual current remote Astra model config is absent, no new model/paid lane introduced.
