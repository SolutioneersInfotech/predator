# India deployment from testing

The API and worker share one VM and one current symlink. This release process has downtime. No infrastructure is created by CI. Keep the repository variable TA_CD_ENABLED unset until the following controls have been installed and reviewed.

## One-time owner setup

Use an existing India VM, project, dedicated deploy service account and dedicated GitHub workload pool. The commands below describe owner changes only. Obtain approval before creating any missing identity resources, enabling APIs or changing firewall rules. Use the existing Compute, IAP, IAM Credentials, STS and OS Login services. Require IAP access to TCP 22 from 35.235.240.0/20 only. Keep the existing HTTPS ingress and loopback database. Do not give the deploy account project editor, OS Admin Login, docker membership or a service account key.

In an authenticated administrator shell fill in the existing resource names. Record the numeric VM ID and check its zone and attached identity.

```bash
export P=YOUR_PROJECT Z=asia-south1-a VM=YOUR_INSTANCE POOL=YOUR_DEDICATED_POOL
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
gcloud iap tcp add-iam-policy-binding --project="$P" --zone="$Z" --instance="$VM" \
 --member="serviceAccount:$SA" --role=roles/iap.tunnelResourceAccessor \
 --condition='expression=destination.port == 22,title=ssh-only'
```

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

Protect testing and require reviewed changes including workflow and deploy files. Restrict the gcp-india-maintenance environment to testing, set required maintenance reviewers, prevent self-review and disable administrator bypass. Use the default GitHub OIDC subject format. Set these environment variables under Settings → Environments.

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

If a migration fails or health checks fail, automatic application rollback requires unchanged digests in both databases, an intact previous release with its own readiness marker and maintenance helper, a passing doctor and safe reconciliation. The first pre-CD release lacks these markers and requires manual recovery. Any uncertainty leaves services stopped with /opt/tradeastra/maintenance.hold. Do not remove it until both database histories, backup SHA256SUMS, protected files and account state are verified. For a partial migration, repair forward with the same reviewed release and existing admin.mjs migrate procedure in GCP.md. Never blindly downgrade or restore over newer execution evidence. Rehearse restoration into an isolated cluster before any DBA-directed recovery. After verification, atomically repoint current to the compatible release, remove the hold under operator supervision, restart both units and repeat health checks. An interrupted SSH transfer can leave an incomplete attempt. Inspect the journal and hold before retrying.

Successful retention keeps the latest three managed releases plus active and predecessor and five verified backup sets. Incomplete attempts are preserved for recovery. Review and archive them before exceeding three incomplete backup sets or four unmanaged SHA slots. The receiver refuses more attempts at those limits. Existing non-CD directories are never pruned.
