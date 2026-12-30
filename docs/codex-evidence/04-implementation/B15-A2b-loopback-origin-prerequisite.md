# B15-A2b — Minimal HTTPS frontend prerequisite

Owner explicitly authorized a minimal separate unmerged backend adjustment after discovery that testing lacks B15-A2a and couples public origin to listener port.

Baseline: `f6888279dcf273a1e58408df6e5873da767c3aca`. Branch: `codex/build-b15a2b-standard-frontend`. Implementation: `15605a85fba2eb4892d595ea4cedbbd9a38c998c`.

## Change

Explicit `TA_LOCAL_HTTPS_PROXY=1` permits a canonical HTTPS 127.0.0.1 origin on a separate nonprivileged public port. HTTP listener remains loopback; default validation and actual request Host/Origin/forwarded-header guards remain unchanged. No auth, grant, migration, financial or execution changes. See `docs/runtime/LOCAL.md` for configuration.

## Executed checks

Nine focused runtime/B01 tests passed; typecheck, build, canonical/futures generation and secret-safe scan passed. New tests cover explicit flag, differing ports and rejected remote/HTTP/privileged origins. No full regressions or hosted CI claimed.

Frontend Chromium acceptance used local-only composition `9d85eac053de2d56d4263f7820792e83a690e437`, combining this change with unmerged B15-A2a `beb3771b6fa16701226c08a5161ec470ed4b3231`. Actual standard API and fresh disposable PostgreSQL verified HTTPS login/callback with mock issuer and real RSA/PKCE verification, secure session cookie, synthetic BACKTEST, PAPER enrollment, restart, different-tenant denial, session expiry, Expert Picks charts and outage handling. Direct wrong Host and foreign Origin returned 403. Financial responses were not mocked. Frontend implementation `5b4d2b7` and its evidence describe exact scripts and screenshots.

## Open gates

Both backend prerequisites and frontend remain unmerged. Independent security review, real Solutioneers registered-client/browser qualification and Windows certificate trust remain open. This prerequisite alone does not supply OIDC. No active financial WebSocket producer or real issuer logout propagation is claimed. No production data, broker credentials, external execution or deployment; LIVE and autonomous Delta remain disabled. Existing databases and Docker volumes preserved.

Model/effort/session metadata unavailable; do not infer from previous tasks. Capabilities used: shell/Git, TypeScript, synthetic TLS/OIDC, Chromium and disposable PostgreSQL. No independent review or hosted CI result claimed.
