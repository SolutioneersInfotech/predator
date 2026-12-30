# B15-A3 local startup integration

Base: Predator `origin/testing` at `3bb6a23`; source branch `origin/codex/local-dev-startup` at `f143892`. Integration branch `codex/integrate-local-dev-startup`.

The integration restores `setup:local`, `doctor`, and supervised `dev`, preserving migration 024/025 database identity mapping and revocation fences. New protected configuration uses `TA_IDENTITY_STORE=database` and contains no mandatory per-user `TA_BINDINGS`. Setup provisions restricted B15 onboarding roles and leaves issuer policy disabled until separately approved with `db/scripts/configure-onboarding.mjs`. API children receive restricted B15 credentials; workers do not. Existing local databases require their prior protected configuration, so setup does not guess or rotate existing role passwords. Protected JSON values use reversible single-quoted encoding.

Local checks: TypeScript build passed, full unit suite 170/170 passed before final small test assertion, targeted local startup suite 6/6 passed after it, and source secret scan passed. Windows protected-environment test is included in hosted Windows CI. Disposable PostgreSQL integration, actual Windows PostgreSQL startup, authenticated OIDC/HTTPS browser acceptance and hosted workflow results require verification; none are claimed complete here. The existing backend testing branch's onboarding and financial invariants were not rewritten.

LIVE and autonomous Delta execution remain disabled. No existing database or Docker volume was modified during local development. Actual model/effort/session metadata unavailable.
