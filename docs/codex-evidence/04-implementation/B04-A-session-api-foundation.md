# B04-A · Identity, session and API foundation

## Reviewed revisions

Both repositories use `codex/build-b04a-session-api-foundation`.

| Repository | Parent baseline | Verified implementation |
|---|---|---|
| Predator | `1be52808e18c53221678dd1946e92b805940e8b8` | `7470c3dfd99d7ea54c3c47a6420641596132cff0` |
| BitbotUI | `761c8cf922172e07c90f5289427f434b6f1d59f1` | `91d78c68b321a981b8c1c071b5eb350477592503` |

## Implemented boundaries

- **Identity and storage.** Migration `db/migrations/004-session-authority.sql` and `src/session/authority.ts` bind the issuer subject to a tenant membership and account grants. PAPER stores the session directory. Financial authorization checks the requested simulator database. Restricted identity roles have no financial write authority. Sessions persist hashed opaque tokens, expire on idle or absolute timeout and rotate on tenant switch. Passive subscription checks do not extend idle expiry.
- **HTTP.** `src/session/{login,cookies,router,quarantine}.ts` and `src/index.ts` compose the opt-in HTTPS same-origin profile. The injectable issuer boundary uses state, nonce and PKCE. Session cookies, origin and CSRF checks protect browser mutations. Wallet and capability discovery recheck scope. Unsupported legacy private entrypoints and catalogue sync are quarantined in both profiles.
- **Browser.** `client/src/session/{provider.tsx,workspace.ts,risk-stream.ts}` use the pinned generated client, generated runtime validators, scoped React Query keys, cancellation and generation checks. Scope transitions evict old data and fence late results. The migrated client uses cookies without exposing a bearer credential to browser storage. The default frontend retains the existing routes, Classic charts and Expert Picks. The gated build exposes a minimal PAPER account workspace. Private legacy screens require individual migration.
- **Stream.** `src/session/streams.ts` and the browser stream manager share a connection across consumers. A single-use ticket is bound to the session and origin. Authorized risk subscriptions support snapshot, resume, duplicate suppression, resynchronization and revocation. Closing the last subscription releases the browser socket. Only an explicitly supplied authorized source can provide risk facts.
- **Compatibility.** D03 v1.0.0 and the generated client remain unchanged. B01 external execution containment still applies.

## Verification and review

| Check | Result |
|---|---|
| Predator `npm test`, TypeScript check and build | 45 tests passed including B01/B02 regressions. Build and typecheck passed. |
| Disposable PostgreSQL, migration rehearsal and `node --import tsx --test integration/*.test.mjs` | 11 passed, including membership, account/mode denial, expiry, CSRF rotation and restricted role isolation. See the PostgreSQL workflow for the exact setup. |
| BitbotUI `node --test tests/*.test.mjs`, `npm exec -- tsc --noEmit`, default build and gated build | Five tests passed. Both builds and the typecheck passed. Delayed responses, stale scope, shared connection and delayed ticket cleanup use synthetic fixtures. |
| Contract and security checks | Hosted jobs validated generated-client and validator drift and passed the secret-safe scans. HTTP and WebSocket tests used synthetic identities and loopback transport. |
| Independent security review | Findings covered account-filter propagation, idle expiry during socket activity, ticket-to-cookie binding, immediate frontend eviction and legacy catalogue mutation. Each received an implementation change and regression coverage. |

Hosted runs at the implementation revisions passed. [Predator contracts](https://github.com/SolutioneersInfotech/predator/actions/runs/47533316774) · [Predator PostgreSQL](https://github.com/SolutioneersInfotech/predator/actions/runs/47533316839) · [BitbotUI foundation](https://github.com/SolutioneersInfotech/BitbotUI/actions/runs/47533298414)

## Operating limits and handoff

The server gate is `B04_SESSION_API=1` with an explicit HTTPS `B04_ORIGIN`. The frontend build gate is `VITE_B04_SESSION_API=1`. Leave both off in deployed environments. Credential provisioning and issuer verification were exercised only with disposable fixtures. The issuer port still needs an approved integration with the existing external issuer and end-to-end verification before users can sign in through this profile. Existing identities have not been migrated.

Socket tickets, cursors and replay state are process-local. Replica-independent recovery, a durable authorized risk producer, per-screen migration and browser end-to-end qualification remain open. R04 and R06 are partial. R01/R02 owner-side operational containment remains open. LIVE stays disabled.
