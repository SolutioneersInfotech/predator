# India deployment from testing

The API and worker share one VM and one current symlink. This release process has downtime. No infrastructure is created by CI. Keep the repository variable TA_CD_ENABLED unset until the following controls have been installed and reviewed.

## One-time owner setup

Use an existing India VM, project, dedicated deploy service account and dedicated GitHub workload pool. The commands below describe owner changes only. Obtain approval before creating any missing identity resources, enabling APIs or changing firewall rules. Use the existing Compute, IAP, IAM Credentials, STS and OS Login services. Require IAP access to TCP 22 from 35.235.240.0/20 only. Keep the existing HTTPS ingress and loopback database. Do not give the deploy account project editor, OS Admin Login, docker membership or a service account key.

In an authenticated administrator shell fill in the existing resource names. Record the numeric VM ID and check its zone and attached identity.

```bash
export P=YOUR_PROJECT Z=asia-south2-a VM=YOUR_INSTANCE POOL=YOUR_DEDICATED_POOL
export SA=YOUR_DEPLOY_ACCOUNT@YOUR_PROJECT.iam.gserviceaccount.com
export N=$(gcloud projects describe "$P" --format='value(projectNumber)')
gcloud compute instances describe "$VM" --project="$P" --zone="$Z" --format='yaml(id,zone,serviceAccounts)'
export WIF="projects/$N/locations/global/workloadIdentityPools/$POOL/providers/github-predator"
export PRINCIPAL="principalSet://iam.googleapis.com/projects/$N/locations/global/workloadIdentityPools/$POOL/attribute.repository_id/1050382640"
```

If the dedicated provider is missing, the following is the approved-owner creation procedure. For an existing provider use update-oidc with the same restrictions. No other provider in the pool may assert the same attribute. The GitHub repository and owner IDs were checked via the GitHub API.

```bash
gcloud iam workload-identity-pools providers create-oidc github-predator \
 --project="$P" --location=global --workload-identity-pool="$POOL" \
 --issuer-uri=https://token.actions.githubusercontent.com \
 --attribute-mapping='google.subject=assertion.sub,attribute.repository_id=assertion.repository_id' \
 --attribute-condition="assertion.repository_id=='1050382640' && assertion.repository_owner_id=='177202424' && assertion.ref=='refs/heads/testing' && assertion.workflow_ref=='SolutioneersInfotech/predator/.github/workflows/gcp-release.yml@refs/heads/testing' && assertion.sub=='repo:SolutioneersInfotech/predator:environment:gcp-india-maintenance' && assertion.event_name in ['push','workflow_dispatch']"
gcloud iam service-accounts add-iam-policy-binding "$SA" --project="$P" \
 --member="$PRINCIPAL" --role=roles/iam.workloadIdentityUser
gcloud compute instances add-iam-policy-binding "$VM" --project="$P" --zone="$Z" \
 --member="serviceAccount:$SA" --role=roles/compute.osLogin
```

In the [IAP console](https://console.cloud.google.com/security/iap) select the project, SSH and TCP Resources, then only the verified VM in asia-south2-a. Grant the deploy service account IAP-secured Tunnel User (roles/iap.tunnelResourceAccessor) with condition destination.port == 22. Check inherited grants for broader access. See [Google TCP forwarding](https://cloud.google.com/iap/docs/using-tcp-forwarding).

Grant a project custom role containing compute.projects.get, compute.instances.list and serviceusage.services.use to the deploy identity for CLI discovery. Grant compute.instances.get on this VM if missing. For a VM with an attached service account, grant roles/iam.serviceAccountUser to the deploy identity on that specific attached identity only. Review its privileges first since a shell on the VM may use instance credentials. Confirm an independent owner login works before enabling OS Login. Preserve the recovery session.

```bash
gcloud iam roles create tradeastraDiscovery --project="$P" --title=TradeAstraDiscovery \
 --permissions=compute.projects.get,compute.instances.list,serviceusage.services.use
gcloud projects add-iam-policy-binding "$P" --member="serviceAccount:$SA" --role="projects/$P/roles/tradeastraDiscovery"
gcloud compute instances add-metadata "$VM" --zone="$Z" --project="$P" --metadata=enable-oslogin=TRUE
gcloud iam service-accounts describe "$SA" --format='value(uniqueId)'
```

## VM trust boundary

From a reviewed checkout on the VM, install the receiver separately from the releases. Debian 13 needs Python 3.13, PyJWT with cryptography, Docker, Node 24 at /usr/bin/node and PostgreSQL client tools compatible with PostgreSQL 16. Confirm the existing admin owns both application databases. Use the original password, never regenerate it. The file below contains only that password on one line. No GitHub secret stores database or broker credentials.

```bash
sudo apt-get install --no-install-recommends python3-jwt python3-cryptography postgresql-client curl
sudo install -d -m 755 /usr/local/libexec
sudo install -o root -g root -m 755 deploy/gcp/receive.py /usr/local/sbin/tradeastra-release
sudo install -o root -g root -m 755 deploy/gcp/activate.py /usr/local/libexec/tradeastra-activate
sudo install -o root -g root -m 644 deploy/gcp/tradeastra@.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo install -d -m 700 /var/backups/tradeastra
sudo sh -c 'umask 077; touch /etc/tradeastra/deploy-password'
sudo chmod 600 /etc/tradeastra/deploy-password
sudoedit /etc/tradeastra/deploy-password
sudo visudo -f /etc/sudoers.d/tradeastra-release
sudo visudo -c
sudo cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub
```

Use the verified OS Login username (normally sa_ followed by the numeric service account uniqueId). Substitute it in the following single sudoers entry. Empty argument quotes are required.

```text
sa_NUMERIC_ID ALL=(root) NOPASSWD: /usr/local/sbin/tradeastra-release ""
```

Keep /opt/tradeastra, release directories, both helper scripts, unit files and the current symlink root-controlled. The existing current release must have both migration directories, compiled TESTNET service, runtime config and identity modules. Preserve the original root-only /etc/tradeastra files including roles.env, runtime.env, api.env, optional worker.env and encryption keys. Confirm TA_PROFILE=gcp-loopback, TA_EXECUTION_MODE=PAPER, TA_TESTNET_ARMED=1 and the existing TA_TESTNET_SECRET_KEY. Never put administrator credentials in service environment files. Provide outbound HTTPS for GitHub OIDC public keys and Delta TESTNET reads. Lock down access to the instance metadata service for untrusted workloads.

## GitHub controls and dispatch

Protect testing and require reviewed changes including workflow and deploy files. Restrict the gcp-india-maintenance environment to testing, enable Required reviewers, add the authorized repository maintainer directly as a User and disable administrator bypass. For single-maintainer operation uncheck Prevent self-review and save the protection rule. Keep the required reviewer in place. For separate approval, enable Prevent self-review and add another authorized user. Use the default GitHub OIDC subject format. Set these environment variables under Settings → Environments.

| Name | Value |
|---|---|
| GCP_PROJECT, GCP_ZONE, GCP_INSTANCE | P, Z and VM values above |
| GCP_INSTANCE_ID | Numeric ID from instance description |
| GCP_DEPLOY_SA, GCP_WIF_PROVIDER | SA and WIF values above |
| GCP_HOST_KEY | Verified public host key including ssh-ed25519 prefix |

Set repository variable TA_CD_ENABLED to true only after setup. No persistent SSH key or cloud JSON secret is needed. The runner obtains a short-lived OS Login key over IAP. The receiver checks a separate GitHub OIDC proof bound to the instance ID, full release SHA and SHA-256 digest. It verifies the workflow, repository, environment, expiry and single-use token ID. A deployment job is privileged code. Require owner review for all changes to that workflow.

Every testing push waits for the five existing push workflows for that SHA. No suite is rerun by the release workflow. The five-day Actions artifact includes production dependencies and replay sources. Manual runs require an exact validated testing ancestor with the readiness marker and maintenance helper. GitHub requires the workflow file on the default branch (currently main) before dispatch is available. Select testing as the execution ref. A changed testing tip requires a new run. Rerun all jobs of this release workflow if its artifact expired.

```bash
gh workflow run gcp-release.yml --ref testing -f sha=FULL_40_CHARACTER_TESTING_SHA
```

## Maintenance and recovery

The maintainer must still open the waiting GCP release run, select **Review deployments**, select **gcp-india-maintenance**, then **Approve and deploy**. Pushing, dispatching or having repository write access alone grants no approval. Team-only rules are unsupported. Before cloud authentication the job reads the environment and this run’s approval history with the existing GitHub token. It checks the environment ID and name, approved state and current direct reviewer ID. A matching initiator is allowed only when GitHub explicitly permits self-review.

If validation fails, inspect the first Actions error annotation. For missing or conflicting history, verify the protection settings and start a fresh run with a new approval. For API errors check Actions read permission and environment visibility. For a moved tip or digest mismatch, rebuild from a validated testing commit. Resolve VM identity, OS Login or pinned key errors through the trusted console. Never bypass the gate by removing the environment or disabling SSH verification.

Before approval, confirm the SHA, backups, VM disk space and one operator in charge. Quiesce UI mutations at ingress for the window, retaining anonymous GET /api/v1/session for health. Stop bots through existing controls, resolve emergency stops and confirm no open orders or exposure. Confirm no other processes trade on the same venue accounts. Approval authorizes downtime. The restricted worker checks grants and reconciles pending intents using GET only. Unresolved orders, authorization failures, unverified accounts and non-flat states block release. The API and worker stop together and a second check precedes backup. Release scripts never call bootstrap or issue test orders.

The helper records results with logger. Check the release, holds and services from the VM.

```bash
sudo journalctl -t tradeastra-cd -n 20
readlink -f /opt/tradeastra/current
sudo systemctl is-active tradeastra@api tradeastra@worker
sudo journalctl --namespace=tradeastra -u tradeastra@worker --grep=tradeastra_worker_ready -n 1
sudo ls -l /var/backups/tradeastra
```

Success requires the worker's current invocation marker, matching process working directories, local armed TESTNET and LIVE-disabled health, anonymous public JSON 401, exact migration digests and a final reconciliation. Restore normal ingress only after verification. Keep encrypted off-host recovery copies through the existing owner backup process. Dump verification decodes each archive and verifies checksums. Restore rehearsal remains an owner responsibility.

If a migration fails or health checks fail, automatic application rollback requires unchanged digests in both databases, an intact previous release with its own readiness marker and maintenance helper, a passing doctor and safe reconciliation. The first pre-CD release lacks these markers and requires manual recovery. Any uncertainty leaves services stopped with /opt/tradeastra/maintenance.hold. Do not remove it until both database histories, backup SHA256SUMS, protected files and account state are verified. For a partial migration, repair forward with the same reviewed release and existing admin.mjs migrate procedure in GCP.md. Never blindly downgrade or restore over newer execution evidence. Rehearse restoration into an isolated cluster before any DBA-directed recovery. Use only the supervised recovery procedure below. An interrupted SSH transfer can leave an incomplete attempt. Inspect the journal and hold before retrying.

## CD-R4 helper upgrade on an existing R3 VM

These helpers live outside the application symlink. Upgrade **both** before approving the first deployment with the new workflow. The old receiver does not emit the activation receipt. Leave TA_CD_ENABLED false, drain any previously approved jobs and have the maintainer confirm no owner recovery or maintenance operation is active. Keep the existing environment approval rule, IAP tunnel, OS Login, pinned host key, WIF and exact no-argument sudoers entry. Do not grant the deploy identity direct activator access.

Use a trusted administrator shell in the reviewed Predator checkout on the VM. The following commands verify this revision's helper bytes and hold the VM deployment lock while replacing the helpers. They do not deploy an application, run migrations, restart services or touch keys. If either install fails, keep CD disabled and rerun the complete verified pair before approval. Never replace just one helper to resume normal deployments.

```bash
set -euo pipefail
git diff --exit-code HEAD -- deploy/gcp/receive.py deploy/gcp/activate.py
sudo flock -n /run/tradeastra-release.lock /bin/bash -s -- "$PWD" <<'ROOT'
set -euo pipefail
umask 077
src=$1/deploy/gcp
test ! -e /opt/tradeastra/maintenance.hold
test ! -e /opt/tradeastra/.recovery
test ! -e /opt/tradeastra/.rolling
test -L /opt/tradeastra/current
test "$(stat -c %u /opt/tradeastra)" = 0
test -z "$(find /opt/tradeastra -maxdepth 0 -perm /022 -print)"
/usr/bin/python3 -I -c 'import jwt,cryptography'
visudo -c
tmp=$(mktemp -d /root/tradeastra-cd.XXXXXXXX)
install -m 0600 /usr/local/sbin/tradeastra-release "$tmp/previous-receiver"
install -m 0600 /usr/local/libexec/tradeastra-activate "$tmp/previous-activator"
install -m 0600 "$src/receive.py" "$tmp/receive.py"
install -m 0600 "$src/activate.py" "$tmp/activate.py"
cd "$tmp"
sha256sum --check <<'HASH'
611da9848cf08f2a4a81f289445aaa31368bdf52371665b367e90dda9fd60631  receive.py
ad38b7bd5708ec858d13567975331ceec3904c16496f3f9a26a1dfc3e5b21982  activate.py
HASH
/usr/bin/python3 -I -m py_compile receive.py activate.py
install -o root -g root -m 0755 activate.py /usr/local/libexec/.tradeastra-activate.new
install -o root -g root -m 0755 receive.py /usr/local/sbin/.tradeastra-release.new
mv -Tf /usr/local/libexec/.tradeastra-activate.new /usr/local/libexec/tradeastra-activate
mv -Tf /usr/local/sbin/.tradeastra-release.new /usr/local/sbin/tradeastra-release
cmp activate.py /usr/local/libexec/tradeastra-activate
cmp receive.py /usr/local/sbin/tradeastra-release
printf 'Previous helpers retained in %s\n' "$tmp"
ROOT
```

Review the retained helper copies under the existing administrative backup policy. No unit changes or daemon reload are required for this upgrade. If the VM is held, follow the existing recovery procedure first. Never remove a hold or recovery record to get past the installer.

R3 through 029 stays on the existing runtime with TA_TESTNET_ARMED=1 and LIVE disabled. This CD change contains no migration 030. When a separately reviewed target includes 030, both live histories must first match the current manifest exactly and the target must extend that prefix. Keep all backup, doctor, worker, HTTP and GET-only reconciliation gates. Once either database advances, never restart the 029 application against the changed schema. If histories diverge, repair forward under maintenance. Use supervised target recovery only after both match the target, with a verified backup and fresh reconciliation. No bootstrap or migration ledger edits.

After helper verification and owner approval, re-enable CD for an approved testing release using the dispatch procedure above. Check the exact SHA and service health independently. The receiver prints verified-staged only after authenticated payload verification and publication or exact payload comparison. A hold with both units inactive produces maintenance-held and staged-only, with a failing job and no activation. A stale recovery record, uncertain service state or failed check requires investigation. Only matching activator and receiver receipts for the requested SHA after readiness and reconciliation allow the workflow to report activation. A lost SSH response is inconclusive. Inspect the VM before retrying.

### Retention and diagnosis

| VM contents | Capacity and cleanup |
|---|---|
| New CD SHA release or timestamp-SHA deployment backup | The helper writes a .cd-managed marker bound to the directory name. Only a separate trusted cd-success marker after activation allows pruning. |
| Managed staging or backup without verified success | Preserve and count toward four incomplete stages or three incomplete deployment backups. Existing identical stages can be verified again at the stage limit. |
| Legacy releases, pre-upgrade backups and ambiguous directories | Never adopt or prune automatically, even with SHA names or an old success file. |
| Owner-resolution owner-* sets, manual archives and preserved recovery records | Excluded from attempt limits and automatic deletion. Preserve referenced releases and backups. |

Keep the newest three managed successful releases and five successful deployment backups plus protected active, predecessor and recovery dependencies. Successful roll-forward through manual recovery does not create a CD success marker. Do not manufacture either marker. Review incomplete attempts with an administrator before moving resolved sets to separately protected storage. Preserve unresolved evidence. All files still consume space. Staging requires over 2 GiB free and backup requires more than twice the summed database sizes plus 1 GiB with over 1 GiB on the release filesystem.

The reviewed receiver logs a bounded `receiver outcome=<fixed-code> phase=<fixed-phase>` to the existing `tradeastra-cd` journal independently of SSH stderr. Header, proof, payload, digest and exceptions are never printed by this diagnostic. `failed` identifies the named check phase (not a guaranteed root cause); staged-only outcomes distinguish unsafe metadata, a verified maintenance hold, uncertain hold/service state, unresolved recovery and activation-helper failure. `activation-receipt` failure means the exact helper stdout/current/recovery checks did not confirm success. `activated` means the receiver verified those checks, not that GitHub received the receipt. Logging is best-effort; absence of a receiver journal entry does not distinguish SSH/IAP loss from a local logging problem. Do not retry solely because a record is absent. The workflow still requires its existing exact positive stdout receipt and a successful transport; no journal event is a substitute.

For a capacity or disk phase inspect the following locally. For proof or digest failure verify workflow provenance and rebuild through CI. For maintenance diagnostics resolve the indicated execution condition. For a retention warning the release passed health but cleanup needs review. Check archived recovery references before the next deployment.

```bash
df -h /opt/tradeastra /var/backups/tradeastra
sudo find /opt/tradeastra /var/backups/tradeastra -mindepth 2 -maxdepth 2 -name .cd-managed -print
sudo journalctl -t tradeastra-cd -n 30 --no-pager
sudo readlink -f /opt/tradeastra/current
sudo systemctl show -p ActiveState tradeastra@api.service tradeastra@worker.service
```

## First rollout and recovery (B19-A-CD-R1)

Leave TA_CD_ENABLED absent or false until the owner approves setup. No bootstrap of existing databases. Install the reviewed receiver, activator and systemd unit above **before** the first approved attempt. Keep ingress mutations blocked through independent operator acceptance. Confirm the existing processor and database manifests match on both databases. Retain the previous root-controlled release under /opt/tradeastra.

* With history through 027, the old service always fetches under its refresh lock. After backups, migration 028 adds the shared request budget and restricted operator functions. With 028 already installed, the staged reader uses the active store, authorization, venue locks, quotas, backoff and generation checks. It bypasses the snapshot age shortcut only. Every connected account requires observed fresh GETs for orders and margined positions. Cooldown, non-flat exposure, unresolved intents or uncertain reads block activation. A proven advisory-lock conflict before a maintenance snapshot performs any network I/O is retried with bounded backoff (at most 7.7 seconds of total waiting), because the just-started worker can own the refresh lock. No broker, storage, identity or validation failure is retried by this helper. Exhausted lock contention remains FRESH_READS_REQUIRED and blocks activation.
* Confirm numeric instance ID and asia-south2-a via Compute description. Both workflow and receiver enforce that zone. Verify instance-level enable-oslogin=TRUE, independent emergency access, IAP-only firewall, deploy account IAM and exact WIF attributes above. Pin the public Ed25519 key from the trusted console without a comment. Verify its fingerprint independently. Do not trust an initial network scan.
* Before enabling, verify the environment exists, requires an authorized user reviewer, prohibits bypass and permits testing only. The job checks approval history before requesting cloud access. Verify the repository variable directly under Actions settings. An inaccessible setting is unverified. A PR run cannot dispatch this workflow. Until the file exists on the default branch, use the first reviewed testing push with deployment disabled to validate packaging. Manual dispatch requires registration on main and execution on testing. Never change the trusted ref to main to work around dispatch. Review the package and all five validations before approving a subsequent run.

### Standard flat release drain for TESTNET

The first release containing `entry-drain-v1` and migration 038 must still pass
the existing strict maintenance preflight. After deploying the admission-aware
worker and then verifying/installing the reviewed receiver/activator pair above,
later protected testing releases can carry **running-but-flat** TESTNET bots
without changing their running state or requiring a customer to stop them.

The root-only activator closes the persisted `ta_testnet.release_admission` fence
for the exact approved release under the existing exclusive release lock. Its
update serializes with the shared gate check inside the entry-intent journal
transaction. New entry intents are rejected, even if a signal raced a fast read
of the old gate. Existing authorized protective reduce-only exits and
reconciliation are not disabled by this fence. The gate cannot be changed by
the application/worker role. Credential enrollment, replacement and disconnect also
share the admission lock during the short drain, preserving the account set.
User stop/emergency-stop controls remain available. The maintenance helper accepts the matching drain
SHA only when the persisted gate agrees; fresh identity, venue flatness,
working-order absence, pending-stop, and unresolved-intent checks remain
mandatory before collecting the drain's fresh flatness proof and before stopping services, while held, and after worker readiness.

If an account has open exposure, a working order, unknown intent or uncertain
read, activation is deferred. The existing runtime is not stopped or the bot
paused merely to deploy, and no position/order is closed or canceled by the
deployment. A healthy unchanged runtime reopens admission when a preflight
defers; an uncertain held deployment keeps it closed. A compatible verified
rollback or exact verified target recovery reopens it only after health,
migration parity and reconciliation pass. A replacement approved attempt may
rebind a stale preflight drain under the exclusive lock only with the unchanged
active runtime verified and no hold/recovery record. A gate-capable active
worker cannot be downgraded to an unfenced target. For open exposure use the optional B29 handover below or wait for natural flatness. Never force liquidation.
LIVE remains disabled and PAPER accounting is unchanged.

The ordinary protected workflow remains the only release authorization. Do
not manually set the admission row, clear the hold, alter bot state or bypass
the root helper. The disposable PostgreSQL CI rehearsal proves running-flat
acceptance, nonflat deferral preserving a connected snapshot, unresolved
intent deferral preserving bot state, and the gate's atomic journal boundary.

### B29 single-VM worker handover

This is opt-in. The first release containing `rolling-v1` must be installed by the existing approved **flat** process. Use the reviewed helper upgrade procedure above with CD disabled, then approve the first release normally. Keep the original systemd template. The VM owner must enable the worker host separately in an approved flat window. This requires an existing managed, successful release and migration 038. No new database migration, secret, network listener or cloud service is required.

**Install once.** Disable CD again and drain other release jobs. Block new ingress mutations for adoption and verify the approved SHA and backups. Use the reviewed checkout at that same SHA. The small supervisor runs under the existing restricted worker identity. Install these files only on a host with the existing systemd namespace and unit limits, Node 24 and util-linux flock. Review memory headroom under realistic load before enabling.

```bash
set -euo pipefail
sudo flock -n /run/tradeastra-release.lock /bin/bash -s -- "$(git rev-parse HEAD)" <<'ROOT'
set -euo pipefail
cd /opt/tradeastra/current
test "$(basename "$(pwd -P)")" = "$1"
test -f cd-success
test -f deploy/gcp/rolling-v1
test ! -e ../maintenance.hold
test ! -e ../.recovery
test ! -e ../.rolling
cd deploy/gcp
sha256sum --check <<'HASH'
794d4bbcbd5cf32c98bc09f4fcae729a691cdd533d85cee6a3616a93a71a48f2  worker-host.mjs
efe2869c3c0000d35bbdfcac5fe1e4b912aeaeb0d67f02b1b5c14aee7012ca8f  rolling-worker.conf
HASH
/usr/bin/node --check worker-host.mjs
install -o root -g root -m 0644 worker-host.mjs /usr/local/libexec/tradeastra-worker.mjs
install -d -m 0755 /etc/systemd/system/tradeastra@worker.service.d
install -o root -g root -m 0644 rolling-worker.conf /etc/systemd/system/tradeastra@worker.service.d/rolling.conf
systemctl daemon-reload
ROOT
sudo /usr/local/libexec/tradeastra-activate --adopt-worker-host
sudo systemctl is-active tradeastra@api tradeastra@worker
sudo journalctl --namespace=tradeastra -u tradeastra@worker -g '^tradeastra_worker_owner ' -n 1 --no-pager
sudo journalctl -t tradeastra-cd -n 10 --no-pager
```

Adoption obtains the same deployment lock, verifies the currently active release, closes admission, checks flatness, restarts only the worker and repeats health and flatness checks before reopening. If adoption fails, keep CD disabled, inspect the phase and correct the condition before repeating adoption. A post-restart failure leaves entries held. Never manually edit the gate. Confirm the owner SHA matches the activated SHA at adoption, fresh scans, healthy API, armed TESTNET and disabled LIVE before restoring ingress and normal approvals.

**Recover a failed adoption, not a release.** A post-restart adoption failure can leave both services healthy with the exact activated SHA still bound to the closed TESTNET admission gate. In particular, the systemd namespace belongs to the reviewed unit (`LogNamespace=tradeastra`); the helper accepts only `LOG_NAMESPACE=tradeastra` and still refuses any mismatched explicit configuration or other environment difference.

If a reviewed helper-only correction is necessary, keep CD disabled and drain any prior release jobs. Keep ingress mutations blocked and TESTNET flat. Before installing anything, independently verify the current symlink is the same previously activated, managed release with its original trusted `cd-success`; both database histories exactly match that release, with no `maintenance.hold`, `.recovery` or `.rolling`; and a read-only check of `ta_testnet.release_admission` reports the active SHA as the exact closed gate, not a different attempt. Both units must be healthy, with the pinned unchanged host and drop-in, the locked host inode, matching systemd invocation, and a single child whose owner receipt and working directory match the same active SHA. If any check is uncertain, keep the fence and escalate. Do not print the protected environment or any credentials.

Use the **CD-R4 helper upgrade** above from the exact newly reviewed helper correction checkout: under the exclusive lock, preserve both previously installed helpers, verify both new checksums, and atomically replace and compare the pair. This repairs only the root helpers; do not switch the active application symlink, reinstall or restart the supervisor outside adoption, change runtime environment, or migrate the databases. After installation and independent approval, retry only:

```bash
sudo /usr/local/libexec/tradeastra-activate --adopt-worker-host
```

A failed retry that starts with the same closed adoption gate preserves that gate. Do not manually clear it, remove a recovery record or bypass a check. On success, independently verify the worker-owner receipt, exact active SHA and histories, healthy services and fresh flat evidence, open gate, TESTNET armed and LIVE disabled before restoring ingress mutations and CD.

**Subsequent releases.** Keep the existing GitHub environment approval, signed artifact verification, VM lock, two database backups, configuration backup and doctor. Do not edit configuration during a release. The activator checks the running host against the reviewed files and worker environment. Worker configuration or helper changes need a separately reviewed flat service window. A new host does not pick up edited environment files until systemd starts it.

| Approved change | Operational behavior |
| --- | --- |
| Identical worker inputs | Restart only the API. Compare the packaged source, compiled files, dependencies, package metadata, contracts and database tree, excluding only the runtime API entry point and its build artifacts. Keep the real worker release during retention. |
| Worker changes with the same handover protocol | Prepare a standby under the locked systemd host. The standby validates storage without constructing schedulers. After clean physical exit of the old child, grant ownership over private IPC, reconcile on startup and require a successful scan, matching child PID, working directory, journal receipt and fresh GET evidence. |
| Reviewed online expansion | Only a file named `NNN-online-add-*.sql` in `db/migrations` containing a single statement such as `ALTER TABLE ta.example ADD COLUMN label text NULL;` qualifies. Allowed types are text, integer, bigint and boolean. Review old/new readers, positional inserts and grants. Lock timeout is one second and statement timeout is five seconds. |
| Other migrations | Existing flat, held maintenance with both services stopped. Changed migration history is rejected. An incompatible supervisor protocol requires operator review. |

Running bots keep their durable state. New TESTNET entries wait throughout backup and verification. Protective exits, emergency handling and reconciliation retain existing authority. The GET-only checks before backup, before switch and after readiness consume the existing shared quota. Working orders, unresolved intents, pending stops, stale snapshots, missing authorization, ambiguous attribution, daily loss or protective thresholds and unverified positions defer handover. Open TESTNET inventory must match one running bot, its generation, venue identity, terminal journal, retained fill history and exact loss calculation. Evidence over the existing history bounds requires flat maintenance. No automatic flattening, cancellation or bot restart command is issued.

This is a single-host continuity improvement. HTTP and WebSocket clients can briefly reconnect during API restart. A worker change has a protection gap between the old child's final pass and successor reconciliation. There is no overlapping execution or promise of uninterrupted protection. Validate that gap on a disposable replica before carrying exposure. The worker cgroup allows a temporary standby within 440 MiB and the existing CPU limit. Handover requires 192 MiB of available system memory. Check cgroup memory events and deployment duration on the 1 GB VM.

**Failure handling.** Read the tradeastra-cd journal and compare current, worker owner and service state. A worker receipt may identify an earlier byte-equivalent release after an API-only update. A preflight deferral keeps the previous runtime. After switching, automatic application rollback requires both histories unchanged, verified previous binaries, health and fresh reconciliation. The workflow still fails for the attempted SHA. An ambiguous handover or partial expansion keeps admission closed and preserves `.rolling` and backup evidence. Reapprove the **same SHA** after correcting the cause. Recovery checks the backup checksum and both migration prefixes and only advances missing history. If the release itself is defective after expansion or systemd has exhausted its restart limit, keep admission held and escalate for reviewed forward repair. Never delete the record, downgrade schema, force process ownership or use offline owner resolution as a deployment shortcut. No activation receipt is issued while recovery remains pending.


### Operator recovery while held

Keep the maintenance window open. Inspect the failed stage, root-owned .recovery record (previous, attempt, backup directory and both history hashes), both database histories, protected environment and keys, current symlink, release ownership and venue state. Check backup sums where created. Do not proceed if any execution evidence is missing or uncertain.

```bash
sudo journalctl -t tradeastra-cd -n 25
sudo cat /opt/tradeastra/.recovery
sudo systemctl is-active tradeastra@api tradeastra@worker  # both must be inactive
sudo test -f /opt/tradeastra/maintenance.hold
```

Run **one** command locally as the approving administrator. Never delegate recovery sudo access to the deploy identity.

* Both histories exactly match the previous release and its recorded digest, including an unchanged 028 → 028 upgrade or 027 before migration. Use `sudo /usr/local/libexec/tradeastra-activate --recover previous`.
* Both histories match the attempted release after migration, verified backup present and root cause repaired. Use `sudo /usr/local/libexec/tradeastra-activate --recover target`. After 027 → 028 the 027 binary is ineligible. Split histories require reviewed forward repair before retrying. No recovery command runs migrations or restores dumps.

The same VM lock serializes recovery. A failed doctor, execution check or startup keeps or reinstates the hold. For markerless previous workers, successful process checks prove only a stable invocation over 15 seconds, service paths, API health and post-start reconciliation. Independently confirm worker scans and broker freshness before reopening ingress. If inconclusive, reapply the hold and stop both units. Escalate to manual incident recovery if the record is missing. Never discard newer journals or execution evidence.

### Disposable rehearsal

Implementation 3c5d835 passed 11 Python deployment tests and 30 focused Node tests. With Node 24, installed dependencies, compiled current dist and disposable PostgreSQL 16 binaries, run the following from the repository. The historical sources require full Git history. Use a temporary location outside version control with access to the matching installed modules.

```bash
python3 -B tests/gcp_deploy.py
node --import tsx --test tests/{testnet-service,sync-hints,standard-runtime,containment}.test.mjs
export F03_PG_NATIVE=/path/to/postgres16-native
for ref in 60d3a79 3b8dd05; do
  prior=$(mktemp -d)
  git archive "$ref" src db contracts deploy tsconfig.json package.json package-lock.json | tar -x -C "$prior"
  ln -s "$PWD/node_modules" "$prior/node_modules"
  (cd "$prior" && node_modules/.bin/tsc) || exit 1
  TA_PRE_CD_FIXTURE="$prior" bash integration/gcp.sh || exit 1
done
bash integration/gcp.sh
```

Both archived releases and current passed disposable startup, mocked GET checks, migration replay and four storage tests per run. The warm 3b8dd05 ordinary refresh performed zero GETs. The deployment check read both endpoints. Systemd failures and recovery were simulated. No VM, exchange or cloud deployment acceptance is implied.

## B19-A-CD-R3 — one historical closed observation with missing attribution

This procedure is **only** for a single TESTNET unknown with a matching earlier closed observation, no recorded fill for that intent, and latest unknown event HTTP 400. The owner must independently verify that the historical order cannot execute and that no other process can trade on this venue account. An HTTP 400 and a flat account do not establish a fill or cancellation. If in doubt, keep the hold and obtain exchange evidence.

### Prepare the approved recovery release

1. Keep ingress mutations blocked and both units stopped. Keep the original keys, roles, runtime configuration, TESTNET arming, symlink and databases. Never run bootstrap. The active migration histories must match the current release exactly, through 027 or 028 on both databases.
2. Use the authorized OS Login owner's interactive shell on the India VM. Confirm the hold before approving any staging attempt. Do not grant these local commands to CI or the application account.

```bash
set -eu
sudo touch /opt/tradeastra/maintenance.hold
for role in api worker; do
  unit="tradeastra@$role.service"
  test "$(sudo systemctl show -p ActiveState --value "$unit")" = inactive
  sudo systemctl cat "$unit" | grep -Fx 'ConditionPathExists=!/opt/tradeastra/maintenance.hold'
done
sudo readlink -f /opt/tradeastra/current
sudo journalctl -t tradeastra-cd -n 20 --no-pager
```

3. An older staged 028 bundle cannot perform this recovery. After review and CI, stage the approved **R3** release through the signed receiver described above, with the hold in place. The receiver verifies and unpacks the artifact before activation checks the hold. The activation job will fail closed at the hold. Verify the staging result and digest with the operator. Never edit the old artifact, clear the hold, run from a writable checkout or treat any other failed validation as successful staging.
4. From the same shell select that exact approved SHA. Install the reviewed root helper from the verified root-controlled release. Stop if the path, ownership, unit guard or artifact provenance is uncertain.

```bash
read -rp 'Approved staged R3 commit SHA: ' SHA
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]]
R="/opt/tradeastra/$SHA"
test "$(sudo realpath "$R")" = "$R"
test "$(sudo cat "$R/RELEASE")" = "$SHA"
sudo test -f "$R/db/derivative-migrations/029-owner-quarantine.sql"
test -z "$(sudo find "$R" \( ! -user root -o -perm /022 -o -type l \) -print -quit)"
sudo install -o root -g root -m 0755 "$R/deploy/gcp/activate.py" /usr/local/libexec/tradeastra-activate
id -u
```

### Verify the owner and exact intent privately

Use the protected VM console only. Compare the tenant/member IDs with independently approved account records. The SQL below is read-only. Keep identifiers, database output and the full client ID out of logs, issue comments and AI prompts. Never source environment files into an interactive shell.

```bash
owner_sql() {
  sudo sh -c 'set +x; export PGPASSWORD="$(cat /etc/tradeastra/deploy-password)"
    exec psql -X -v ON_ERROR_STOP=1 -P pager=off -h 127.0.0.1 -p 5432 -U tradeastra_admin -d ta_paper'
}
owner_sql <<'SQL'
BEGIN READ ONLY;
SELECT max(version) FROM b03_admin.migrations;
SELECT i.tenant_id,i.member_id,b.symbol,i.client_id,i.state,
 (SELECT count(*) FROM ta_testnet.fill f WHERE f.client_id=i.client_id) AS fills,
 (SELECT e.facts->>'status' FROM ta_testnet.event e WHERE e.client_id=i.client_id ORDER BY sequence DESC LIMIT 1) AS latest_status
FROM ta_testnet.intent i JOIN ta_testnet.bot b ON b.id=i.bot_id
WHERE i.state NOT IN ('observed_filled','observed_canceled');
SELECT tenant_id,member_id,symbol,state,stop_pending FROM ta_testnet.bot
WHERE state IN ('running','paused') OR stop_pending;
COMMIT;
SQL
sudo sh -c 'umask 077; test -e /etc/tradeastra/recovery-owner || touch /etc/tradeastra/recovery-owner'
sudoedit /etc/tradeastra/recovery-owner
sudo chown root:root /etc/tradeastra/recovery-owner
sudo chmod 0600 /etc/tradeastra/recovery-owner
```

The designated administrator must authorize exactly one whitespace-separated line in recovery-owner containing the nonzero numeric OS Login UID, tenant UUID and member UUID, in that order. Use the actual caller UID, never root or the deployment service account. The bound member must retain effective bot.manage and audit.read authority. A pending emergency stop, another running account, mismatched tenant or ambiguous history blocks this path.

### Commit disposition while held

```bash
sudo /usr/local/libexec/tradeastra-activate --owner-resolve "$SHA"
sudo test -f /opt/tradeastra/maintenance.hold
owner_sql <<'SQL'
SELECT disposition,verified_at,recorded_at,operator_uid,release_sha,
       v.client_id IS NOT NULL AS valid
FROM ta_testnet.owner_resolution r LEFT JOIN ta_testnet.valid_owner_resolution v USING(client_id);
SELECT state,count(*) FROM ta_testnet.intent GROUP BY state;
SELECT state,stop_pending,count(*) FROM ta_testnet.bot GROUP BY state,stop_pending;
SQL
```

Check DOGEUSD, the displayed suffix and the total number of running/paused bots on that account. At the hidden prompt type `QUARANTINE <full-client-id> STOP <count>` with actual values. This confirms stopping **all running and paused TESTNET bots on that account**. The helper acquires the release lock, verifies backups and uses the restricted worker identity for fresh signed preferences, wallet, positions, open orders and fills GETs. A mismatch, incomplete pagination, nonzero position, open order or stale proof blocks the decision. Only the privileged offline transaction can install the additive 029 objects early and record the disposition. It never advances the migration ledger. It records each stop, preserves the UNKNOWN intent and existing evidence and permanently fences that bot. No reservation release, P&L correction or fabricated execution occurs.

### Separately authorize resumption

Only proceed after reviewing the valid disposition and matching SHA. This next command **migrates and starts services**. It reuses the approved staged release and all normal deployment checks.

```bash
sudo /usr/local/libexec/tradeastra-activate --resume-held "$SHA"
sudo systemctl is-active tradeastra@api tradeastra@worker
sudo journalctl -t tradeastra-cd -n 20 --no-pager
sudo readlink -f /opt/tradeastra/current
owner_sql <<'SQL'
SELECT version,name FROM b03_admin.migrations WHERE version>=27 ORDER BY version;
SELECT count(*) AS valid_quarantines FROM ta_testnet.valid_owner_resolution;
SQL
```

Resume is scoped to the same UID, member, tenant and release. Migration 028 installs quotas where missing. Migration 029 adopts the existing evidence. Retain the extra protected owner backup and any previous recovery record. Recheck the worker readiness marker, TESTNET flatness, disabled LIVE and stopped bots before restoring ingress. Do not restart the quarantined bot. New events, fills or broker binding changes invalidate the exception. Escalate any inconsistent attribution to a separate financial review.

On failure inspect the protected tradeastra-cd journal. PENDING_STOP and RUNNING_BOTS require operator review. IDENTITY_UNVERIFIED, AUTHORITY_DENIED and AUTHORITY_CHANGED require identity and grant checks. FLATNESS_UNVERIFIED, SNAPSHOT_UNSAFE and FRESH_READS_REQUIRED require fresh complete exchange evidence after any cooldown. UNRESOLVED_INTENT blocks activation until every exception is valid. CHECK_FAILED includes transport, service and storage failures. Never suppress a failed check. If an owner transaction committed, do not repeat it. If migrations advanced, use the forward recovery rules above and never downgrade history.

## Explicit independent spot research flag reload (root-only configuration maintenance)

The ordinary rolling host inherits its existing process environment and checks it against protected files; a same-SHA retry does not reload either service. Do **not** use worker-host adoption as a general flag reload. The separately reviewed `--configure-onchain-spot` command is local-root-only (not available to the signed-release deploy identity). Adopt the reviewed receiver/activator pair through the existing CD-R4 helper upgrade (with exact reviewed hashes), then deploy the exact reviewed release including both helpers. Do not invoke against a different active release or unreconciled schema. Disable new CD dispatches, drain pending releases, review verified backups/capacity, and obtain approval for the flat service window. User bots must already be safely idle, no active exposure/working orders/unresolved intents; failed flatness defers the unchanged runtime rather than stopping users' bots or submitting/canceling orders. This procedure never instructs any bot to stop.

First follow `onchain-spot-operator.md`: install **only** the qualified source using exact manifest-bound dry run/apply after schema 049 and its reviewed operator tool are deployed. Keep both service flags OFF. The expected source must be the only nonrevoked grant, exact UUID and terms digest, current valid qualified prospective identity, no leases/partial/history/quality yet, future aligned hour more than 15 minutes away, and expiry sufficient for 193h of coverage. If the time window expires before reload, do not backdate approval or start; retain the flag off and obtain a fresh reviewed source procedure.

After separate owner/operator approval of this exact source and service window, run (replace placeholders only with exact approved source UUID and protected dry-run/apply sourceTermsDigest):

```bash
sudo /usr/local/libexec/tradeastra-activate --configure-onchain-spot '<source UUID>:<sourceTermsDigest>'
```

The helper acquires the same exclusive release lock; verifies exact deployed schema, active release and adopted helper pair; original effective API/worker/worker-child flags and protected runtime config; absence of override in roles/api/worker env; no prior pending recovery; open gate; exact current source scope. Before closing the gate, it persists a root-private/fsynced `.spot-config` intent marker. Under that gate proves flat GET-only reconciliation; conditionally fences only the already approved exact source by disabling it (immutable terms unchanged, lease invalidated by existing trigger), verifies backups and exact runtime bytes; then existing stop/check/doctor/start functions change only that flag under the same lock. Both effective API and host/ready child worker flags, readiness, LIVE disabled, exact schema and post-start flat reconciliation must pass while the source is fenced. Only then re-enable the same unexpired qualified source with future reviewed start, and recheck the original process identities, both effective flags, health and flat reconciliation again through the source enable while the gate remains closed. The GCP spot scheduler reads the existing platform deployment admission gate through its existing restricted operator SELECT permission before every claim and provider guard/consume/transport; no user broker credentials required. Closed or unavailable gate blocks any new research claim/provider read even after the source SQL enable. Process replacement/mismatch fences the exact source again, leaves marker/gate pending. Clear the exact gate only after the final verified state. During normal future deployments an in-flight read can finish but the next guard denies further provider calls; no claim is started under a closed gate. An already-enabled exact healthy configuration is idempotent and does not restart. Never enable a different grant or alter terms.

Failure after preflight cannot be recovered by blindly re-running normal deployment or manually removing markers. Receipt ambiguity stays pending. The existing receiver and activator reject normal rollout/recovery while `.spot-config` exists. Production operator source and quality writes also check this root-owned marker under the same DB advisory transaction lock; only separately approved exact source emergency revocation is permitted and it can never be reenabled during recovery. No replacement can be granted until marker recovery completes. The operator CLI revalidates the exact deployed artifact before privileged mutation, rejecting direct invocation from retained prior releases. Before the reviewed helper-pair adoption, ensure no previous operator process remains in flight, and retain the existing release-lock wrapper. Inspect sanitized phase in tradeastra-cd journal, current/held service state and marker metadata without printing protected files. Use the explicit separately reviewed local recovery only:

```bash
sudo /usr/local/libexec/tradeastra-activate --recover-spot-config
```

Recovery verifies exact release/schema/gate/marker and backup SHA256SUMS; if the original config is proven unchanged (intent only), restores only the same still-valid previously approved source enabled state while original flags remain off, then reopens exact gate. For interrupted changed config under the closed gate, independently re-proves flatness, fences that same exact grant, stops services within the existing hold, restores only original root-private runtime.env bytes from verified config archive, doctor/start/reconcile, verifies original effective flag and restores prior source enabled state only if still-current exact grant; then clears exact gate. A changed/revoked/expired grant is never reenabled. Uncertain state stays held/pending; do not remove marker or gate, force restart or flatten accounts. If verified receipt had already opened the gate, recovery only checks exact effective runtime and removes marker without stopping services. No DB restore, migration ledger rewrite, source term mutation, broker credentials or new role grant. If DB scope/expiry makes recovery impossible, escalate under owner-approved maintenance; no manual gate bypass.

Verify after successful receipt: both unit health and current SHA/worker owner, matching active DB histories, source exact enabled, no pending markers, gate open, LIVE disabled; authenticated spot board warming/actual coverage and independent monotonic scanner progress. Do not claim picks before 192 complete qualified hours.


B29 split ownership requires independently reviewed protected first adoption.
Before any split owner starts, both installed legacy helpers must include the
same reviewed split-mode fence and the root marker must be durable. The pinned
source hashes above identify candidate helper bytes, **not** evidence of actual
installation or permission to activate split mode. Do not install or start a
split dispatcher from release-local bytes or bypass the existing maintenance
approval. Ordinary verified releases defer while split mode is unqualified;
only a separately installed trusted slot dispatcher may later accept an exact
API-compatible release. See B29-offline-split-privilege-plan.md.

The uninstalled independent kernel entrypoint selects the existing Delta TESTNET private hint protocol only under current physical owner evidence and scoped account generation/authorization. Every actual socket open/reconnect and outbound authentication/subscription frame requires a new bounded scope check; periodic scope checks and immediate local ownership checks close stale sockets. Hints are invalidations only; REST reconciliation remains authoritative. Mock socket tests prove the guard boundaries, not live provider compatibility or activation. The ordinary uninstalled rehearsal kernel remains transport-only and does not open a real venue socket.

The exact retained-owner class of Linux transient uninterruptible I/O wait (D) is not responsive readiness. The two physical identity/lock samples must still match; stopped/traced/dead/unknown or any identity/FD/cgroup mismatch immediately fail. The strict physical/scan/repin/admission issuers do not renew proof during D. Only the already-published, unchanged, unexpired PAPER receipt may be retained after that exact typed state (or a genuine no-peer timeout), never from generic accepted-peer failures. If D is observed after a new publication attempt, withdraw; after recovery a fresh R/S challenge is mandatory for renewal. The replacement window remains bounded; no timeout extension, order authority, new owner or release activation is inferred. Synthetic state tests plus the mandatory actual disposable full-composition fixture cover this boundary; no actual GCP activation is performed.

The uninstalled installed-local health shape exposes only protected configuration (armed means configured, not actual execution authority) after actual peer readiness. Production activation and execution health remain explicitly false/unverified. The root-only health verifier independently checks exact pinned role, protected selector/profile digests, loaded unit/invocation, current root scan and static PAPER successful-scan heartbeat with trusted journal monotonic recency (emitted only on a newly verified, recent local scan), plus fixed bounded anonymous loopback /health and /api/v1/session checks. The root service and lifecycle share one digest-verified module graph; the owned hosted root helper/SCM_RIGHTS fixture verifies exact shared class identity. The standalone role preflight opens only existing restricted local PG role constructors and verifies privilege readiness, then closes; no provider, scheduler, enrollment, credential output or order operation. Actual production role installation, protected first adoption, active marker, post-split admission and public browser health remain separate and unqualified.

Source-only installed root controller candidate: first adoption requires a separate fixed root-protected approval bound to the exact signed one-use release, archive and receiver lock, current role bundle, old PID/start/cgroup pins, legacy helper and permanent masks. The ephemeral dispatcher verifies actual role ACLs first, then uses the existing exact same-schema legacy drain/backup/physical exit and masks; persistent root supervisor never receives DB-admin credentials. Same claimed connection coordinates final split activation and exact drain/HOLD clearance, no automatic rollback/retry. The normal API-only protected slot candidate independently measures retained kernel/PAPER/current/candidate release bytes/ABI, prepares only opposite inactive slot from exact retained API configuration and old inactive witness, uses old physical exit/limited root scan gap, fresh re-pin and current PAPER/health, and requires signed dispatcher read-only open drain proof before active commit. Continuing API operational authority is separate from one-shot startup: root-only fixed short receipt bound to exact active process/release/boot, no authenticated routes or stream before final approval, transient 503/WS1013 and fresh ticket recovery, typed same retained D withdraw/recover only on fresh strict proof, no broad retry. Installed root supervisor unit privilege/actual DB role preflight and protected host install remain unqualified; this source is not installed and no provider/order/production action occurred.


### Staged split first-host setup (not authorized or installed)

The fixed supervisor service descriptor and effective-property validator are a candidate only. An owned host must prove the exact root cgroup, capability mask, writable paths including the root-only nonce-claim journal, loaded fragment, no coupled role lifecycle and current physical owner/peer operations. Failure holds; capabilities are not widened automatically. SIGTERM closes the current controller connection and fences additional authority checks/publication. No new automatic restart or successor.

The fixed setup helper source is independently reviewed/pinned and must not be invoked from a candidate release. Existing trusted receiver/legacy helper changes remain through the separately protected procedure and exclusive release lock. Setup uses separate root-only canonical approval `/var/lib/tradeastra-cd/split-setup.approval.json`, fixed `split-setup.bundle` root-owned inputs and role-install receipt; binds exact release/archive/artifact, database cluster fingerprint/schema, role plan/profile templates, independent helper/fragment/capability digests and current physical legacy pins. No roles, secrets, service activation, owner lock or legacy masks are created by setup. A root-only single-use preparing journal precedes O_EXCL staged files and final scoped database preflight. Partial state blocks automatic retry/cleanup. Installed files are not readiness: separately qualify the actual root supervisor and effective unit graph in the owned environment before first-adoption approval.

First adoption requires a separate fresh root-only `split-first-adoption.intent.json` binding exact setup/role receipt and artifact plus current legacy pins. Setup alone is never authority. The protected signed receiver obtains the real nonce from the verified request; no future JTI is fabricated. The exact inherited release lock and durable signed proof fence deterministic sealing of the three protected selector templates and final exact first-adoption approval, with a single-use seal journal. A missing/changed intent, mismatched release/archive, stale roles/physical identity, partial seal or uncertain result remains held, not legacy fallback or another nonce. Existing guarded first-adoption controller then performs its independent protected transition. Actual installation/adoption and authenticated runtime acceptance remain unverified until separately approved and witnessed.

The signed setup reservation publishes a distinct root-only `split-signed-stage.receipt.json` (status `signed_staged_not_activated`) exclusively under the verified receiver's existing release flock, bound to the actual consumed nonce proof and exact approved setup manifest, archive, artifact, role bundle and database-cluster fingerprint. Both role installation and filesystem setup require this historical receipt plus its retained nonce proof; the role/setup receipts bind its exact digest. The old nonce cleanup preserves the referenced staging proof and defers pruning if receipt custody is uncertain. A subsequent first-adoption intent is separate and cannot reuse the stage nonce. This receipt is not an activation or permission to start services.


#### Protected bundle preparation (separate install-only prerequisite)

The staged source-only `installed-split-prepare.py` is a separate protected local preparer, not the role installer, setup installer, receiver or activation path. Its independently installed fixed root helper requires a separately authorized canonical root-owned 0400 `/var/lib/tradeastra-cd/split-prepare.approval.json` and its exact SHA256, under the current exclusive release lock. The approval schema is `b29-protected-split-prepare.1` / `protected_split_prepare.1`; it binds the exact current legacy physical pins/schema/cluster, independently measured candidate release/archive/closure, actual node/entrypoint/builder and reviewed helper hashes, distinct fixed OS identities, bounded stop/cert validity, current ≤30-minute approval and required `apiConfigProvenanceDigest`. Compute this metadata-only proof with the reviewed helper's `api_config_provenance()` on the independently reviewed root-owned runtime.env, roles.env and optional api.env. It binds ordered fixed files by exact device/inode, ownership, mode, link count, size and nanosecond modification/change times (or exact optional absence), not credential values or secret hashes. The actual loaded API EnvironmentFiles order must match the reviewed template (runtime, roles, optional API override), verified under the release lock before reading config. Existing setup, role, stage, first-adoption, bundle or preparing evidence refuses another preparation. The fixed root-only source directory contains the exact prior immutable downloaded archive and independently extracted, measured candidate (not a signed-installed release).

The preparer independently cross-checks every projected API value and presence/absence against protected files using the existing worker verifier's Node dotenv precedence, without exposing values. It repeats the check immediately before persistent preparation and rechecks approved metadata during every protected write. A process-only key, additional/deleted selected value, replaced file or changed approval evidence refuses preparation. The preparer projects only the exact selected effective legacy API/worker fields locally, preserves the existing TESTNET key and OIDC method, the authorized API-only news configuration/current flags, and refuses divergent or unavailable evidence. Both actual read-only workspace-broker row counts must be zero before preparing a separate key for the old fallback vault; nonzero/unknown is a separate compatibility/recovery review, never a migration or reset here. New candidate role tokens and private CA/distinct leaf material are generated only within the authorized root operation, using private scoped inherited descriptors and root-only scratch, never printed or sent off host; no CA key is included in any role profile. The pure builder runs existing attestation, exact packaged role plan, installed profile/certificate and Python template validation; the nine role files and reviewed helpers/units are written exclusively in the fixed root0700 bundle, files0400. The durable preparing record precedes writes; partial state holds for review. Only a static status and sanitized receipt digest are emitted. The root-only preparation receipt contains an inert setup proposal, **not** the later independently authorized setup approval and not a first-adoption authorization. No DDL, unit installation/start, masks, providers, broker orders or runtime activation are performed here.
