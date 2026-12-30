# Standard TradeAstra PostgreSQL runtime (B15-A1)

The default `npm start` / `npm run dev` now selects the normal PostgreSQL API. It does not import MongoDB, construct credential ciphers or resume legacy bots. Normal runtime is **loopback-only synthetic BACKTEST/PAPER**; LIVE, real-market enrollment and autonomous Delta execution are not enabled. No normal-startup command provisions identities, creates tables, migrates legacy balances or changes existing records/volumes.

## Prerequisites

Use Node 24 and the lockfile dependencies. First setup needs either Docker Desktop with Compose v2 or a compatible PostgreSQL 16 instance bound to loopback. An existing local instance must be a dedicated Predator cluster containing only the normal PostgreSQL databases and the two Predator databases; setup refuses a shared cluster before changing roles or databases. It never drops databases or volumes.

You also need an owner-registered OIDC client and an explicit owner-approved issuer onboarding policy. Setup asks for the issuer and registered client ID/type. It does not infer identity from email, create a fixture identity, or register an OIDC client for you. The callback URI for the default local profile is `https://127.0.0.1:3443/api/v1/auth/callback`; register it with the issuer owner.

`npm run setup:local` creates a protected environment file outside the checkout, generates distinct restricted-role passwords, applies versioned migrations, and provisions restricted onboarding roles; first verified login creates only the policy-approved synthetic USD PAPER/BACKTEST accounts. On Windows it applies a current-user-only ACL. Existing databases, rows, account ledgers, volumes, `.env`, and `.env.example` are not overwritten. Re-running setup reads the same protected values and safely reapplies the provisioning checks.

`npm run doctor` is read-only. It reports configuration, database connectivity, restricted-role credentials, migration readiness, exact identity/account binding, and OIDC discovery/client metadata separately. `npm run dev` loads the protected configuration and supervises both the loopback API and PAPER worker; it does not pass the PostgreSQL administrator password to either process. If either process exits, the other is stopped.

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
| `B03_ADMIN_PASSWORD` | PostgreSQL administrator credential used by setup/doctor only; the dev supervisor removes it from API and worker environments |
| `B03_PAPER_PASSWORD`, `B03_BACKTEST_PASSWORD` | Restricted legacy application roles; generated during setup, not passed to the normal API or worker |
| `B04_PAPER_PASSWORD`, `B04_BACKTEST_PASSWORD` | Existing restricted identity role secrets |
| `B07_*_PASSWORD`, `B08_*_PASSWORD` | Restricted risk/execution role credentials generated for the installed local schema; not passed to the normal API or worker |
| `B12_LINEAR_PAPER_PASSWORD`, `B12_LINEAR_BACKTEST_PASSWORD` | Existing linear financial role secrets |
| `B09_BACKTEST_PASSWORD` | Existing BACKTEST replay role secret |
| `B10_OPERATOR_PASSWORD`, `B10_FORWARD_PASSWORD` | Existing spot PAPER control/forward secrets |

All seven service secrets must be supplied and at least 32 characters. No embedded/default key is used. `MASTER_KEY` is not read by this credential-free normal composition; the legacy credential subsystem still requires its validated key. `B11_OFFLINE_DEMO=1` is rejected by normal runtime.

Each binding has exactly `issuer`, `subject`, `tenantId`, `memberId`, `accounts: {PAPER, BACKTEST}` and `permissions`. IDs must be enrolled UUIDs. `issuer="fixture"` is forbidden. Permissions are explicitly chosen from `picks.read`, `notifications.manageOwn`, `operation.read`, `strategy.read`, `research.run`, `research.read`, `bot.manage`, `audit.read`. Base account/catalog permissions still come from the existing session authority. This is a bounded server-owned admission list, not a claim that full production RBAC migration is complete. Database membership, tenant state and account grants remain authoritative at request/transaction boundaries.

## Exact local commands

From the repository root, in PowerShell or another interactive terminal:

```powershell
npm ci --ignore-scripts --no-audit
npm run setup:local
npm run doctor
npm run dev
```

On first setup, choose the dedicated Docker PostgreSQL option or enter the port and administrator password for a compatible existing local cluster. Enter the registered OIDC client details. Approve an exact issuer policy separately with `db/scripts/configure-onboarding.mjs` before new-user login; setup does not enable a policy automatically. If a dedicated Docker volume already exists but its protected configuration is missing, setup stops without changing the volume; recover the prior protected config or enter that instance through the existing-local option.

The protected configuration is `%LOCALAPPDATA%\TradeAstra\Predator\developer.env` on Windows and `$XDG_CONFIG_HOME/tradeastra/predator/developer.env` (or `~/.config/tradeastra/predator/developer.env`) on Linux/macOS. `TRADEASTRA_LOCAL_ENV_FILE` can select a different protected path. Do not place credentials or bindings in `.env`, shell history, or commits. `.env.example` is documentation only; setup never reads from or writes to the checkout `.env`.

`npm run dev` binds the API to `127.0.0.1` and starts its worker in the same terminal. Use Ctrl+C to stop both. Stopping the worker does not cancel or flatten financial obligations; configured exposure still needs an authorized running supervisor.

The worker discovers persisted jobs under each active database-authorized PAPER anchor and processes one bounded cut per job per pass. Start/pause/resume/stop remain explicit authenticated commands. Database leases, idempotency and checkpoints are reused; restart resumes existing cursors without creating new wallets. Revoked authority/database errors stop the worker with a sanitized error; it does not silently bypass failures. An external process supervisor and production heartbeat/SLO/HA qualification remain separate operational work.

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

Pending login state is process-local, single-use, expires after fifteen minutes, and is lost on restart (callback fails closed). Browser navigations receive an explicit fresh sign-in link; API callers retain the JSON error contract. Existing valid application sessions survive restart subject to the same database admission and expiry checks. Multi-replica login requires sticky routing or a separately designed shared login-transaction store. Issuer outage/invalid metadata or token failure never activates a fallback identity or fixture sign-in. HTTPS-only allowlisted outbound endpoints, five-second request budgets, redirect denial and 1 MiB streamed response limits apply. No private responses, tokens or client secrets are logged.

Independent review, real owner-operated browser sign-in with registered credentials, and provider logout/revocation qualification remain activation prerequisites. This increment does not serve the UI, deploy ingress, change the issuer, or activate any broker. Reviewer, explicit legacy, protected staging and their existing authentication entry points remain separate and unchanged.

In environments that require an already-approved HTTPS proxy, Node 24 may need `NODE_USE_ENV_PROXY=1` exported **before starting Node**. The public Solutioneers discovery probe passed with that flag in the audit environment; direct Node egress timed out. Never disable TLS verification or put proxy credentials in Git/logs. This is a transport-environment prerequisite, not a change to the issuer or trading allowlist.

## Independent local HTTPS ingress (B15-A2 consolidation)

With an explicitly trusted local HTTPS frontend proxy, set `PORT=3000`, `TA_ORIGIN=https://127.0.0.1:3443` and `TA_LOCAL_HTTPS_PROXY=1`. The backend still binds only 127.0.0.1:3000. The proxy must preserve browser Host/Origin/cookies, omit forwarded headers, and route `/api` and `/ws` to the loopback listener. No Host/Origin/CSRF validation or TLS cookie property is relaxed. Without the opt-in, the original same-port origin restriction remains. Only HTTPS loopback origins with valid local ports are accepted by the new path. The built-in B15-A2a OIDC adapter and explicit non-fixture provisioning above are retained. Register the exact HTTPS callback `https://127.0.0.1:3443/api/v1/auth/callback`; the public origin, not the HTTP listener, determines redirect and cookie security. Trusted certificate/private-key setup belongs to the frontend ingress, outside Git. HTTP listener access alone is not the normal browser entry point.

## Optional database onboarding

[Database-backed verified OIDC onboarding](ONBOARDING.md) removes per-user `TA_BINDINGS` for new users under an explicit issuer policy. Existing manual admission remains the default; migration 024, restricted enrollment credentials, policy approval and optional preservation-only import are separate operator steps. No LIVE or autonomous Delta activation.

## Standard Windows development

In Predator PowerShell, run `npm ci`, `npm run setup:local`, then approve an exact, time-bounded issuer policy using `TA_ONBOARDING_POLICY_FILE` and `TA_ONBOARDING_APPROVAL=synthetic-paper-v1` with `npm run approve:local-policy`. This wrapper reads the protected database credentials without displaying them. Run `npm run doctor` before `npm run dev`. In BitbotUI, run `npm ci`, `npm run tls:setup`, then `npm run dev`. The frontend serves `https://127.0.0.1:3443` and proxies API/WebSocket requests to the local Predator listener. The protected Predator environment uses `TA_ORIGIN=https://127.0.0.1:3443`, `TA_LOCAL_HTTPS_PROXY=1`, and `PORT=3000`. Register that exact callback with the approved OIDC client.
