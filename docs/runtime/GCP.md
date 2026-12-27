# B17-A · Debian 13 single host

Use the existing e2-micro, Node 24 on the system PATH, PostgreSQL 16 and the standard HTTPS Pages build. Keep 3000, 3080 and 5432 closed in the VPC firewall. No new container. The limits below are starting budgets for 1 GB RAM plus 2 GB swap, not measured capacity. Check Docker memory, swap and disk before releasing. Build away from the running services if memory is tight.

## Release

From a reviewed clean Predator checkout with Node 24, as a deployment user, run:

```bash
set -e
node -v
docker port tradeastra-postgres 5432/tcp
docker stats --no-stream tradeastra-postgres
free -h
df -h /
npm ci
npm run build
release=/opt/tradeastra/$(git rev-parse HEAD)
sudo mkdir -p /opt/tradeastra
sudo mkdir "$release"
sudo cp -a dist contracts db deploy node_modules package.json "$release/"
sudo chown -R root:root "$release"
sudo chmod -R go-w "$release"
sudo ln -sfn "$release" /opt/tradeastra/current
id tradeastra >/dev/null 2>&1 || sudo useradd --system --no-create-home --shell /usr/sbin/nologin tradeastra
sudo install -d -m 700 /etc/tradeastra
```

Require exactly 127.0.0.1:5432 from docker port. Stop if the cluster contains another database (including a Docker-created administrator database), user objects or other roles. Inspect with the DBA. Never delete a volume to clear a refusal. Back up the cluster before changing privileges. The operator must confirm dedicated use including unmodified templates.

## First installation only

Use a root shell from the reviewed release. The existing administrator must own the cluster and have a password of at least 24 characters. The prompt reads it without shell history. Existing roles, vault or nonempty database cause refusal. Bootstrap is multi-step. On partial failure preserve roles.env.vault and investigate before recovering from backup. Never rerun role activation scripts against active accounts.

```bash
sudo -i
set -e
umask 077
cd /opt/tradeastra/current
export B03_HOST=127.0.0.1 B03_PORT=5432 B03_ADMIN_USER=tradeastra_admin
read -rsp 'Existing PostgreSQL password: ' B03_ADMIN_PASSWORD
export B03_ADMIN_PASSWORD
TA_BOOTSTRAP=fresh-dedicated-pg16 node deploy/gcp/bootstrap.mjs
mv -n /etc/tradeastra/roles.env.onboarding /etc/tradeastra/api.env
cp -n deploy/gcp/runtime.env.example /etc/tradeastra/runtime.env
unset B03_ADMIN_PASSWORD B03_ADMIN_USER
exit
```

Store the root-only vault in encrypted backup. Only restricted credentials in roles.env go to both services. API-only credentials reside in api.env. No admin environment file. Keep TA_TESTNET_ARMED=0. Leave TESTNET secret unset for PAPER-only operation.

In SecureFlow register an authorization code client with PKCE S256, RS256, issuer https://auth.solutioneers.in and exactly https://tradeastra.solutioneers.in/api/v1/auth/callback as redirect. Use https://tradeastra.solutioneers.in as allowed web origin. Set TA_OIDC_CLIENT_ID via sudoedit /etc/tradeastra/runtime.env. For client_secret_basic append TA_OIDC_CLIENT_SECRET via sudoedit /etc/tradeastra/api.env. No secrets in Pages. Preserve secure HttpOnly cookies and same-origin CSRF headers.

To explicitly approve synthetic onboarding for up to five users for seven days, run the following only after owner approval. The policy covers eligible identities from this issuer. Review the cap and renew deliberately. To disable new onboarding apply enabled false.

```bash
sudo -i
set -e
umask 077
cd /opt/tradeastra/current
export B03_HOST=127.0.0.1 B03_PORT=5432 B03_ADMIN_USER=tradeastra_admin
read -rsp 'Existing PostgreSQL password: ' B03_ADMIN_PASSWORD
export B03_ADMIN_PASSWORD
export TA_ONBOARDING_POLICY_FILE=/etc/tradeastra/policy.json
node -e 'console.log(JSON.stringify({issuer:"https://auth.solutioneers.in",enabled:true,maxUsers:5,expiresAt:new Date(Date.now()+604800000).toISOString()}))' > "$TA_ONBOARDING_POLICY_FILE"
TA_ONBOARDING_APPROVAL=synthetic-paper-v1 node db/scripts/configure-onboarding.mjs --apply
unset B03_ADMIN_PASSWORD B03_ADMIN_USER
exit
```

## Services and private ingress

Use a dedicated host with nginx and cloudflared installed from their official Debian packages. Disable nginx's default public site on a fresh install. Verify no public listeners. Use an existing Cloudflare zone and free Worker/Tunnel quotas. Stop if paid activation is required.

```bash
cd /opt/tradeastra/current
sudo install -m644 deploy/gcp/tradeastra@.service /etc/systemd/system/
sudo install -m644 deploy/gcp/journald@tradeastra.conf /etc/systemd/
sudo systemd-analyze verify /etc/systemd/system/tradeastra@.service
sudo systemctl daemon-reload
sudo systemctl enable --now tradeastra@api tradeastra@worker
sudo systemctl is-active tradeastra@api tradeastra@worker
curl -fsS -H 'Host: tradeastra.solutioneers.in' -H 'X-Forwarded-Proto: https' http://127.0.0.1:3000/health
sudo journalctl --namespace=tradeastra -n 30
sudo install -m644 deploy/gcp/ingress.conf /etc/nginx/conf.d/tradeastra.conf
sudoedit /etc/tradeastra/ingress.inc
sudo chmod 600 /etc/tradeastra/ingress.inc
sudo nginx -t
sudo systemctl reload nginx
sudo ss -lnt
```

In ingress.inc put the following line with a random 64-hex-character password-manager value replacing REPLACE. Store the same value as the Worker's encrypted INGRESS_KEY binding. Never commit either.

```nginx
if ($http_x_tradeastra_ingress != "REPLACE") { return 403; }
```

1. Create a remotely managed Cloudflare Tunnel. Install the connector on this VM using the dashboard's Debian service instructions with the protected token. Route only ta-origin.solutioneers.in to http://127.0.0.1:3080. Use HTTPS-only edge access. Verify direct access to its /api/v1/session gives 403.
2. Deploy deploy/gcp/edge.mjs as a module Worker. Disable workers.dev and preview URLs. Assign the proxied zone route tradeastra.solutioneers.in/api/v1/* only. Keep Pages on the primary hostname. Bypass cache on both hosts for /api/v1/*, disable request logging of cookies and callback queries, and enable WebSockets. The Worker preserves paths, queries, Origin, cookies, upgrades and redirects. nginx strips proxy headers and the ingress secret and pins canonical Host and HTTPS. Health stays local.
3. Confirm anonymous https://tradeastra.solutioneers.in/api/v1/session returns 401, sign in via /api/v1/auth/login, confirm the exact callback, restricted account discovery, session restoration and logout. Check worker restarts and memory via systemctl show tradeastra@worker -p NRestarts -p MemoryCurrent. Verify the API rejects a foreign Origin.

## Upgrade and rollback

Before switching current, record its resolved path, take a verified PostgreSQL backup including roles, and stop both services. Stage the new release as above without bootstrap. In the same protected root shell pattern as policy approval, set B03_HOST, B03_PORT, B03_ADMIN_USER and read B03_ADMIN_PASSWORD. From the new release run only:

```bash
node db/scripts/admin.mjs migrate
unset B03_ADMIN_PASSWORD B03_ADMIN_USER
systemctl start tradeastra@api tradeastra@worker
```

Repeat health checks. If compatible with the applied schema, stop both services, run sudo ln -sfn "$previous" /opt/tradeastra/current with previous set to the recorded release, restore matching unit and Worker versions and repeat startup. Otherwise keep both stopped and recover the verified backup under DBA supervision or apply a reviewed forward fix. Never edit migration history or replace role passwords.

## B17-B autonomous TESTNET

GCP accepts TA_TESTNET_ARMED=1 with the original persistent TA_TESTNET_SECRET_KEY (minimum 32 characters) and restricted B10_OPERATOR_PASSWORD. Keep TA_EXECUTION_MODE=PAPER. This preserves virtual workspace semantics. The health response retains status and live and adds paper, backtest and TESTNET capability metadata. It describes the API process.

Stop both services, back up protected configuration and database, and install the reviewed release using the upgrade steps above. Run only admin.mjs migrate with the existing administrator. Migrations 026/027 already provide the TESTNET schema, generations, receipt idempotency and grants to ta_paper_operator. The B17-A roles.env already contains B10_OPERATOR_PASSWORD. No new migration or role activation is required. Never rerun bootstrap or rotate existing role passwords.

Using sudoedit /etc/tradeastra/runtime.env, set TA_TESTNET_SECRET_KEY to the original enrollment encryption key and TA_TESTNET_ARMED=0. Both services must inherit identical values. Check api.env and worker.env for overrides. If no encrypted records have ever existed, create a random key once in the protected file and retain it in encrypted backup. Never replace an existing encryption key.

Run from the compiled release with Node 24. The doctor reads only these explicit protected files and never contacts the exchange or reads developer.env.

```bash
sudo node deploy/gcp/doctor.mjs /etc/tradeastra/runtime.env /etc/tradeastra/roles.env /etc/tradeastra/api.env
sudo node deploy/gcp/doctor.mjs --worker /etc/tradeastra/runtime.env /etc/tradeastra/roles.env
sudo systemctl restart tradeastra@api tradeastra@worker
sudo systemctl is-active tradeastra@api tradeastra@worker
curl -fsS -H 'Host: tradeastra.solutioneers.in' -H 'X-Forwarded-Proto: https' http://127.0.0.1:3000/health
sudo journalctl --namespace=tradeastra -n 30
```

Include worker.env in its doctor command if it exists. The doctor checks configuration, migrations and restricted privileges. It cannot prove the key decrypts historical records, successful OIDC discovery, worker liveness or venue qualification.

Owner acceptance proceeds as follows.

1. Refresh the existing broker while disarmed. Verify account identity, permissions, balances, products and open positions in the venue. If credentials cannot decrypt, restore the original key.
2. Follow TESTNET-ACCEPTANCE.md and independently qualify the product, margin, size and account. Use a dedicated TESTNET account.
3. After explicit owner approval, change TA_TESTNET_ARMED to 1 in runtime.env, rerun both doctor commands and restart both services. Start a stopped bot separately.
4. Record strategy signal, journal intent, exchange order ID, confirmed fill and reconciled position. Restart the worker and confirm no duplicate order.
5. Exercise pause, stop and emergency stop. Emergency stop cancels only attributed orders and reports residual account exposure. Confirm venue state rather than inferring flatness.
6. Resolve outstanding exposure using the approved owner procedure before disarming. Setting TA_TESTNET_ARMED=0 blocks external cancellation as well as submission. Restart both services after changing it.

No new paid infrastructure is required. Actual venue acceptance and GCP resource performance remain owner-operated checks.

For automated upgrades see [GCP release workflow](GCP-CD.md).
