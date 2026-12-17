# B15-A2 — Backend consolidation

## Source lineage and review

Started from clean Predator testing `f6888279dcf273a1e58408df6e5873da767c3aca`. Verified all four hosted workflows at owner-specified OIDC commit `beb3771b6fa16701226c08a5161ec470ed4b3231` succeeded (50006444312, 50006444344, 50006444337, 50006444134). Merged OIDC into testing as `995d31c4a0f67b33c17d4933caf13bbfa4b129a5` and pushed as authorized.

Reviewable integration branch `codex/integrate-b15a2-backend`, PR #21, merges the original HTTPS prerequisite `d6f848d6161e11c68faea375937c88f96175f6dc` with both histories intact. Integration merge `4455d9b7de13df0387b903771debe938cd583d00`; test-transport correction `0664d760a1be3068b93832d32158fa93378483c2`.

Only conflict was the final LOCAL.md section: retained the complete OIDC provisioning/lifecycle guide and added the independent public-origin/listener configuration, exact HTTPS callback, explicit flag and ingress restrictions. OIDC adapter, provisioning, session router and runtime API remain byte-identical to the approved OIDC implementation. Historical task reports retain their original unmerged/qualification statements; this report records the later consolidation.

Independent read-only security/concurrency review (including test-transport correction `0664d760`) found no merge-introduced blocker and independently passed five runtime/session tests. Review scope: exact tuple admission, provisioning, OIDC preservation, origin/Host/CSRF guards and proxy opt-in. Existing provider logout/multi-replica limitations remain open, not covered by a general production approval.

## Executed verification

- `npm test`: 158 passed, zero failed/skipped.
- `npx tsc --noEmit`, `npm run build`, `node scripts/check-generation.mjs`, `node scripts/check-futures-generation.mjs`, `python3 scripts/scan-secrets.py dist`: passed.
- `F03_PG_NATIVE=/dev/shm/b15-pg/package/native timeout 300 bash integration/run-b15a2a.sh`: eight passed, zero failed/skipped, fresh disposable PostgreSQL with repeated provisioning and migration upgrade/rollback/digest/re-run rehearsal.
- Expanded OIDC journey exercises direct origin and independent HTTPS origin over the actual HTTP listener. Verifies exact public callback, Secure cookie, PKCE with synthetic RSA token validation, repeated explicit non-fixture provisioning, rejection of wrong Host/forwarded headers/foreign Origin, issuer outage/bad nonce/state/callback replay, restart, durable session and local revocation. No financial or authentication checks relaxed.
- First expanded test run failed because fetch replaced the supplied Host header; corrected test transport to bounded `node:http` requests preserving actual wire headers. Rerun passed both variants. No production request logic changed.

### Full regression and hosted merge gates

The additional local full run uses the same fresh native PostgreSQL provisioning prefix, port 55594, then `B09_TEST_IDLE_PROBE=1 node --import tsx --test --test-concurrency=1 integration/*.test.mjs`, bounded by 900 seconds. B09 economic/restart, future-perturbation/cancellation and within-cut stale-fence tests passed. Diagnostic evidence observed 76.8 seconds idle between replay ownership periods, max cut 153 ms and zero lock waiters; authorized claim recovery preserved assertions. No fingerprint, financial logic, lease duration or migration change.

Hosted checks for implementation `0664d760`:

- [Contract foundation 50013237131](https://github.com/SolutioneersInfotech/predator/actions/runs/50013237131): passed.
- [Windows launcher 50013237389](https://github.com/SolutioneersInfotech/predator/actions/runs/50013237389): passed.
- [Private container rehearsal 50013236952](https://github.com/SolutioneersInfotech/predator/actions/runs/50013236952): passed; rehearsal is not deployment.
- [PostgreSQL foundation 50013237096](https://github.com/SolutioneersInfotech/predator/actions/runs/50013237096): passed, including both idle-probe configurations. PR-triggered equivalent run is 50013315504.

Full local run completed: **77 passed, zero failed/skipped**, 566.2 seconds; shell exited 0 and stopped its disposable cluster. Source logs were retained in task scratch under `work/b15-consolidation/`, not committed (generated secrets were never printed). All four implementation workflows at `0664d760` passed. Final documentation-head workflows remain a merge gate; final task response records their completion and remote ancestry. Reviewable PR: https://github.com/SolutioneersInfotech/predator/pull/21.


## Startup prerequisites

See [LOCAL.md](../../runtime/LOCAL.md). Install locked Node 24 dependencies; separately administer PostgreSQL 16 with migrations through 023, isolated PAPER/BACKTEST databases and existing restricted-role secrets. Explicitly provision approved non-fixture exact issuer/sub/tenant/member/account bindings with operator tooling; normal startup neither provisions nor repairs identities. Keep protected binding files and all secrets outside Git.

Register an approved code+S256 client at the configured HTTPS issuer, inject `TA_OIDC_CLIENT_ID` and confidential Basic secret only when required; no custom issuer module is needed. For same-origin HTTPS frontend ingress set `PORT=3000`, `TA_ORIGIN=https://127.0.0.1:3443`, `TA_LOCAL_HTTPS_PROXY=1`; register callback `https://127.0.0.1:3443/api/v1/auth/callback`. Use trusted external certificate/key files, preserve Host/Origin/cookies and omit forwarded headers. API remains loopback HTTP; flag unset retains original same-port restriction. Start API and worker separately using documented commands with the same protected bindings/service configuration.

## Unchanged activation limits

No real Solutioneers owner login or registered-client qualification was performed. OS certificate trust, issuer-side logout propagation, shared pending-login state/multi-replica qualification and owner security containment remain outstanding. Mock issuer transports use real cryptographic validation and disposable non-fixture identities, not actual issuer credentials. No broker calls, public deployment, paid infrastructure or existing database/volume deletion. LIVE and autonomous Delta execution remain disabled.

Actual served model, reasoning effort and session reference unavailable. Capabilities: shell/Git/GitHub CLI, TypeScript, mock OIDC, actual disposable PostgreSQL, hosted Actions and independent review agent. No profitability or capacity claim.
