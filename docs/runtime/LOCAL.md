# Standard TradeAstra PostgreSQL runtime (B15-A1)

The default `npm start` / `npm run dev` now selects the normal PostgreSQL API. It does not import MongoDB, construct credential ciphers or resume legacy bots. Normal runtime is **loopback-only synthetic BACKTEST/PAPER**; LIVE, real-market enrollment and autonomous Delta execution are not enabled. No normal-startup command provisions identities, creates tables, migrates legacy balances or changes existing records/volumes.

## Prerequisites

1. Node 24, locked npm dependencies, PostgreSQL 16 with existing versioned migrations through `db/derivative-migrations/023-standard-runtime-identity.sql`. Use the existing `db/README.md` and migration tooling under separately authorized database administration. Do not run disposable provisioning scripts against an existing cluster. Normal startup checks migrations and service connections, but never runs migrations itself.
2. Separate `ta_paper` and `ta_backtest` databases and restricted role credentials from B03 onward. Local connection is explicitly `B03_HOST=127.0.0.1`, `B03_PORT=<existing port>`; remote databases/ingress are outside this increment.
3. Previously enrolled **non-fixture** issuer/subject memberships, active account and applicable capability grants, and B11 anchor records in each applicable database. Accounts must be authorized for those members. Normal startup validates these against existing `identity_memberships` / `identity_accounts` SQL functions. It does not remap real subjects or seed fixture users.
4. An owner-registered OIDC client at the existing Solutioneers service (or another explicitly configured HTTPS issuer), with authorization code + S256 PKCE and exact redirect URI `http://127.0.0.1:3000/api/v1/auth/callback` for this local example. The built-in adapter uses discovery, RS256 ID-token signature verification and JWKS; no `approved-issuer.mjs` is required. Supply `TA_OIDC_CLIENT_ID` and, only for a confidential Basic-auth registration, `TA_OIDC_CLIENT_SECRET` through protected server environment injection. Register the actual redirect/client type with the owner; metadata discovery alone cannot prove registration.
5. Owner-controlled environment configuration outside Git. Never paste keys into prompts, log environment contents or store broker credentials in browser state. Standard runtime has no credential-backed broker adapter composition.

## Environment reference

| Name | Meaning |
|---|---|
| `TA_RUNTIME` | `postgres` (default); only explicit `legacy` selects the old server |
| `PORT`, `TA_ORIGIN` | Explicit canonical `http://127.0.0.1:PORT` (or HTTPS through separately qualified local ingress); port 1024–65535; API binds 127.0.0.1 |
| `TA_LOCAL_HTTPS_PROXY` | Set exactly `1` only for a trusted loopback HTTPS proxy with independent public/listener ports; default same-port behavior is unchanged |
| `TA_OIDC_ISSUER` | Defaults to `https://auth.solutioneers.in`; exact HTTPS OIDC issuer |
| `TA_OIDC_CLIENT_ID` | Owner-registered client ID; required by built-in adapter |
| `TA_OIDC_CLIENT_SECRET` | Optional server-only secret for `client_secret_basic`; omit for a public `none` client |
| `TA_OIDC_ALLOWED_ORIGINS` | Optional JSON HTTPS origin allowlist for cross-origin discovery endpoints; issuer origin is allowed by default |
| `TA_ISSUER_MODULE` | Optional advanced compatibility override; unset to use the built-in adapter |
| `TA_BINDINGS` | JSON array of server-authoritative membership/account/permission bindings (maximum 256) |
| `TA_EXECUTION_MODE` | Omit or `PAPER`; other values rejected. BACKTEST APIs still use their separate database |
| `B03_HOST`, `B03_PORT` | Explicit loopback PostgreSQL connection |
| `B04_PAPER_PASSWORD`, `B04_BACKTEST_PASSWORD` | Existing restricted identity role secrets |
| `B12_LINEAR_PAPER_PASSWORD`, `B12_LINEAR_BACKTEST_PASSWORD` | Existing linear financial role secrets |
| `B09_BACKTEST_PASSWORD` | Existing BACKTEST replay role secret |
| `B10_OPERATOR_PASSWORD`, `B10_FORWARD_PASSWORD` | Existing spot PAPER control/forward secrets |

All seven service secrets must be supplied and at least 32 characters. No embedded/default key is used. `MASTER_KEY` is not read by this credential-free normal composition; the legacy credential subsystem still requires its validated key. `B11_OFFLINE_DEMO=1` is rejected by normal runtime.

Each binding has exactly `issuer`, `subject`, `tenantId`, `memberId`, `accounts: {PAPER, BACKTEST}` and `permissions`. IDs must be enrolled UUIDs. `issuer="fixture"` is forbidden. Permissions are explicitly chosen from `picks.read`, `notifications.manageOwn`, `operation.read`, `strategy.read`, `research.run`, `research.read`, `bot.manage`, `audit.read`. Base account/catalog permissions still come from the existing session authority. This is a bounded server-owned admission list, not a claim that full production RBAC migration is complete. Database membership, tenant state and account grants remain authoritative at request/transaction boundaries.

## Exact local commands

Prepare a protected environment file outside the checkout with the names above and an owner-approved binding JSON; do not commit either. Example commands assume those operator-prepared files actually exist.

PowerShell, API terminal:

```powershell
. "$env:USERPROFILE\.tradeastra\normal-env.ps1"
$env:TA_RUNTIME = 'postgres'
$env:PORT = '3000'
$env:TA_ORIGIN = 'http://127.0.0.1:3000'
Remove-Item Env:TA_ISSUER_MODULE -ErrorAction SilentlyContinue
$env:TA_OIDC_ISSUER = 'https://auth.solutioneers.in'
if (!$env:TA_OIDC_CLIENT_ID) { throw 'Load the registered client ID from protected environment configuration' }
$env:TA_BINDINGS = Get-Content "$env:USERPROFILE\.tradeastra\normal-bindings.json" -Raw
npm ci --ignore-scripts --no-audit
npm run build
npm start
# Development alternative: npm run dev:api
```

Second terminal: load the same protected environment, `TA_BINDINGS`, `PORT` and `TA_ORIGIN`, then `npm run start:worker` (development: `npm run dev:worker`). The worker does not load dotenv automatically; export the environment in its terminal. The API entry supports the repository's existing quiet dotenv loader, but explicit protected environment injection is preferred. Ctrl+C/SIGTERM drains the current bounded cut and closes pools. Stopping a worker does not cancel/flatten financial obligations; configured exposure still needs an authorized running supervisor.

The worker discovers persisted jobs under each configured authorized PAPER anchor and processes one bounded cut per job per pass. Start/pause/resume/stop remain explicit authenticated commands. Database leases, idempotency and checkpoints are reused; restart resumes existing cursors without creating new wallets. Revoked authority/database errors stop the worker with a sanitized error; it does not silently bypass failures. An external process supervisor and production heartbeat/SLO/HA qualification remain separate operational work.

## API surface

Existing generated contracts and paths are retained: `/api/v1/session`, OAuth begin/callback, scoped spot/research routes from the existing shared router, `/api/v1/futures/{mode}/...` (**PAPER/BACKTEST are uppercase**), `/api/v1/continuous?profile=broker-selection-v1`, `/api/v1/expert-picks`. Virtual broker/account discovery uses the continuous broker-selection catalogue. Credential-backed fixture `/integrations` connect routes and `/demo/session` are deliberately not mounted in normal runtime. Legacy synthetic dataset/control paths with `/demo/` names remain contract-compatibility endpoints, not fixture authentication endpoints. All retain normal session/CSRF/grant checks.

No active WebSocket financial source is advertised; stream tickets remain unavailable as in the existing foundation. `/health` is startup/liveness information, not proof of ongoing market-data freshness, worker progress or financial reconciliation. Use authenticated bot/protection projections for those facts. Static UI hosting/TLS ingress and production identity activation are not deployed by these commands.

## Compatibility and verification

- Reviewer launcher and `src/demo/server.ts` remain unchanged; demo-only fixture identities remain available there.
- Old MongoDB server is preserved verbatim at `src/legacy.ts`; use `npm run start:legacy` or `TA_RUNTIME=legacy` with the existing legacy prerequisites. B01's invalid-key bootstrap test now targets this relocated entry point and preserves its rejection assertion. Unsupported mode flags do not fall back silently.
- Migration 023 adds a normal issuer+subject membership-lock fence; old fixture fence and historical migrations remain unchanged. No ledger/journal/identity records are rewritten.
- Reproduce isolated verification: `F03_PG_NATIVE=/path/to/native timeout 240 bash integration/run-b15a1.sh` on Linux with native PostgreSQL installed. This creates/stops its own disposable cluster; never substitute an existing cluster. Test-only seed membership changes are restored and never touch operator databases.

### Admission and startup hardening

The full configured issuer/subject/tenant/member tuple is required for issuance, reads, renewal, tenant switching, authorization and locked work. A valid database membership alone cannot obtain an unconfigured normal session or base permissions. Rejected tenant switching rolls back and preserves the prior valid session. Migration 023 is checked and executed through its already-granted PAPER identity role. Existing restricted futures entitlement reads verify anchor registration/ownership in rolled-back startup transactions; current account grants are checked as well. Missing prerequisites reject startup without extra table privileges or automatic repairs.

## B15-A2a provisioning and OIDC lifecycle

Use the **exact issuer and opaque verified `sub`**, not email, from an owner-controlled issuer administration record or independently verified authentication. Choose approved tenant/member/account UUIDs, narrowly scoped permissions, and store `TA_BINDINGS` outside Git. For initial login the built-in adapter requires exactly one binding for a given issuer/subject; ambiguous tenant selection fails closed. Existing runtime tenant switching remains admission-checked, but a multi-tenant initial-login selection policy is not inferred automatically.

Provisioning is explicit administration, never a login side effect. From an operator terminal with `TA_BINDINGS`, `B03_HOST=127.0.0.1`, `B03_PORT` and the existing PostgreSQL admin credential securely loaded:

```powershell
node --import tsx db/scripts/provision-runtime.mjs
# Above is configuration-only dry-run: no DB conflict/qualification claim.
$env:TA_PROVISION_NONFIXTURE = '1'
node --import tsx db/scripts/provision-runtime.mjs --apply
Remove-Item Env:TA_PROVISION_NONFIXTURE
```

No application-role secrets are required by this provisioning tool. Apply creates only missing non-fixture memberships and virtual USD/netted anchor accounts, account grants and anchor ownership records. It refuses conflicting/inactive identities/accounts/owners, never overwrites them, never rewrites journals and never grants SQL role privileges. Mode databases commit separately: a second-mode failure can leave the first provisioned; inspect and rerun idempotently rather than deleting existing data. It does not create money, venue credentials, real-data rights or blanket capability grants. Additional scoped spot/research capability grants require explicit qualification; unavailable capabilities remain unavailable. The internal `provider_id=fixture` identifies the existing synthetic financial account profile and does not permit fixture identity authentication.

Open `/api/v1/auth/login` through the configured same-origin frontend/API ingress. Existing state/cookie controls create code challenge/nonce; callback verifies state, response issuer when advertised, code exchange, PKCE, signature, RS256 algorithm, issuer/audience/azp, nonce and time claims. Unbound subjects are rejected before session issuance. Public `none` and confidential `client_secret_basic` clients are supported; unsupported auth methods fail closed. Scope is `openid` only: no refresh/offline token is requested, access/refresh/ID tokens are not placed in browser storage or persisted as application credentials.

The pinned OIDC library caches JWKS, refreshes stale keys, and refreshes unknown `kid` after its 60-second cooldown; known key cache lifetime is five minutes. Unknown/new keys can be temporarily denied during cooldown. Removed-key or issuer-side session revocation is **not immediate**. Local session renewal/rotation, expiry, membership/grant revocation and `/api/v1/session/revoke` remain enforced in PostgreSQL. The issuer advertises an end-session endpoint, but back-channel logout/introspection and provider logout propagation are not qualified/implemented here. Existing application session maximum/idle lifetimes remain unchanged; ID-token validation at login is not continuous issuer-account validation.

Pending login state is process-local and lost on restart (callback fails closed; retry login). Existing valid application sessions survive restart subject to the same database admission and expiry checks. Multi-replica login requires sticky routing or a separately designed shared login-transaction store. Issuer outage/invalid metadata or token failure never activates a fallback identity or fixture sign-in. HTTPS-only allowlisted outbound endpoints, five-second request budgets, redirect denial and 1 MiB streamed response limits apply. No private responses, tokens or client secrets are logged.

Independent review, real owner-operated browser sign-in with registered credentials, and provider logout/revocation qualification remain activation prerequisites. This increment does not serve the UI, deploy ingress, change the issuer, or activate any broker. Reviewer, explicit legacy, protected staging and their existing authentication entry points remain separate and unchanged.

In environments that require an already-approved HTTPS proxy, Node 24 may need `NODE_USE_ENV_PROXY=1` exported **before starting Node**. The public Solutioneers discovery probe passed with that flag in the audit environment; direct Node egress timed out. Never disable TLS verification or put proxy credentials in Git/logs. This is a transport-environment prerequisite, not a change to the issuer or trading allowlist.

## Independent local HTTPS ingress (B15-A2 consolidation)

With an explicitly trusted local HTTPS frontend proxy, set `PORT=3000`, `TA_ORIGIN=https://127.0.0.1:3443` and `TA_LOCAL_HTTPS_PROXY=1`. The backend still binds only 127.0.0.1:3000. The proxy must preserve browser Host/Origin/cookies, omit forwarded headers, and route `/api` and `/ws` to the loopback listener. No Host/Origin/CSRF validation or TLS cookie property is relaxed. Without the opt-in, the original same-port origin restriction remains. Only HTTPS loopback origins with valid local ports are accepted by the new path. The built-in B15-A2a OIDC adapter and explicit non-fixture provisioning above are retained. Register the exact HTTPS callback `https://127.0.0.1:3443/api/v1/auth/callback`; the public origin, not the HTTP listener, determines redirect and cookie security. Trusted certificate/private-key setup belongs to the frontend ingress, outside Git. HTTP listener access alone is not the normal browser entry point.

## Optional database onboarding

[Database-backed verified OIDC onboarding](ONBOARDING.md) removes per-user `TA_BINDINGS` for new users under an explicit issuer policy. Existing manual admission remains the default; migration 024, restricted enrollment credentials, policy approval and optional preservation-only import are separate operator steps. No LIVE or autonomous Delta activation.
