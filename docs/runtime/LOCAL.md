# Standard TradeAstra PostgreSQL runtime (B15-A1)

The default `npm start` / `npm run dev` now selects the normal PostgreSQL API. It does not import MongoDB, construct credential ciphers or resume legacy bots. Normal runtime is **loopback-only synthetic BACKTEST/PAPER**; LIVE, real-market enrollment and autonomous Delta execution are not enabled. No normal-startup command provisions identities, creates tables, migrates legacy balances or changes existing records/volumes.

## Prerequisites

1. Node 24, locked npm dependencies, PostgreSQL 16 with existing versioned migrations through `db/derivative-migrations/023-standard-runtime-identity.sql`. Use the existing `db/README.md` and migration tooling under separately authorized database administration. Do not run disposable provisioning scripts against an existing cluster. Normal startup checks migrations and service connections, but never runs migrations itself.
2. Separate `ta_paper` and `ta_backtest` databases and restricted role credentials from B03 onward. Local connection is explicitly `B03_HOST=127.0.0.1`, `B03_PORT=<existing port>`; remote databases/ingress are outside this increment.
3. Previously enrolled **non-fixture** issuer/subject memberships, active account and applicable capability grants, and B11 anchor records in each applicable database. Accounts must be authorized for those members. Normal startup validates these against existing `identity_memberships` / `identity_accounts` SQL functions. It does not remap real subjects or seed fixture users.
4. An owner-approved module implementing the existing `VerifiedIssuer` port (`src/session/login.ts`), default exported from an absolute `.mjs` file configured by `TA_ISSUER_MODULE`. It must perform the existing issuer's verified code exchange (signature/issuer/audience/expiry/nonce/PKCE and enrolled tenant resolution). No built-in fake exchange or fixture sign-in exists in normal runtime. This step does not migrate/change the external issuer. Actual provider integration/credentials are operator prerequisites, not claimed verified by synthetic tests.
5. Owner-controlled environment configuration outside Git. Never paste keys into prompts, log environment contents or store broker credentials in browser state. Standard runtime has no credential-backed broker adapter composition.

## Environment reference

| Name | Meaning |
|---|---|
| `TA_RUNTIME` | `postgres` (default); only explicit `legacy` selects the old server |
| `PORT`, `TA_ORIGIN` | Explicit canonical `http://127.0.0.1:PORT` (or HTTPS through separately qualified local ingress); port 1024–65535; API binds 127.0.0.1 |
| `TA_ISSUER_MODULE` | Absolute path to approved default-exported VerifiedIssuer module, API CLI only |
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
$env:TA_ISSUER_MODULE = (Resolve-Path "$env:USERPROFILE\.tradeastra\approved-issuer.mjs").Path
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

### B15-A2b local HTTPS ingress prerequisite (unmerged)

With an explicitly trusted local HTTPS frontend proxy, set `PORT=3000`, `TA_ORIGIN=https://127.0.0.1:3443` and `TA_LOCAL_HTTPS_PROXY=1`. The backend still binds only 127.0.0.1:3000. The proxy must preserve browser Host/Origin/cookies, omit forwarded headers, and route `/api` and `/ws` to the loopback listener. No Host/Origin/CSRF validation or TLS cookie property is relaxed. Without the opt-in, the original same-port origin restriction remains. Only HTTPS loopback origins with valid local ports are accepted by the new path. This prerequisite does not include or merge B15-A2a OIDC activation.
