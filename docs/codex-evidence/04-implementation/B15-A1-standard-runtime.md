# B15-A1 — Standard PostgreSQL API and worker

Baseline: Predator remote testing `03891c498b9cba79527f4534f8df18c20dd61fe3`. Branch: `codex/build-b15a1-standard-runtime`. Implementation only; no merge or deployment authorized. [Exact prerequisites, local PowerShell commands and environment reference](../../runtime/LOCAL.md).

## Delivered

- Default `src/index.ts` selects the normal PostgreSQL runtime, with explicit legacy selection. Original index implementation is preserved byte-for-byte as `src/legacy.ts`; reviewer demo server/launcher are unchanged. Normal API does not bootstrap MongoDB, resume legacy bots or resolve broker encryption credentials.
- `src/runtime/api.ts` composes existing session/CSRF middleware, scoped spot/research operations, futures catalogue/backtest/PAPER operations, continuous lifecycle/virtual broker discovery and Expert Picks. Shared repositories, strategy/risk/execution/accounting services and frozen contracts are reused. It is loopback-only and synthetic; real-data enrollment, Delta autonomous orders and LIVE are not enabled.
- `TA_BINDINGS` is an explicit server-owned issuer/subject/member-to-authorized-account/permission admission configuration. Startup rejects missing/malformed configuration, fixture issuers, unknown permissions/modes, remote database destinations and demo activation; verifies service connections, current membership/account projections and migration presence. It does not enroll identities or alter balances/grants. Normal authority rejects fixture session projection. Account routing uses a per-session WeakMap binding installed after authentication, preserving the legacy fixture fallback for existing demo callers.
- Migration 023 adds an issuer+subject-aware locked membership fence using existing restricted writer/identity roles. The fixture-only B11 fence is retained unchanged. Normal transactions retain session/member/tenant/account locking and grant authorization, rather than bypassing the old fixture fence. Historical migrations and journal facts are untouched.
- `src/runtime/worker.ts` processes persisted PAPER jobs under configured non-fixture authorized anchors, using existing leases/checkpoints/idempotency. Lifecycle remains explicit. Paused/stopped exposure remains eligible for existing protection supervision. Process restart continues durable state; database/authority failures surface as sanitized errors. Bounded sequential processing is not a capacity/HA claim.
- Normal commands: `npm run dev:api`, `npm start`, `npm run dev:worker`, `npm run start:worker`. Legacy: `npm run start:legacy` or explicit `TA_RUNTIME=legacy`. No contract consumer update is necessary; futures spec bytes/digest remain unchanged.

## Executed verification

- `node --import tsx --test tests/standard-runtime.test.mjs tests/containment.test.mjs tests/paper-broker-selection.test.mjs tests/continuous-api-capabilities.test.mjs`: 14 passed. Includes B01 guard/cipher/logging assertions, exact legacy schema equality and broker eligibility. The invalid-key bootstrap assertion now targets relocated `src/legacy.ts`, retaining the rejection assertion; normal runtime has no credential cipher to initialize.
- `F03_PG_NATIVE=/dev/shm/b15-pg/package/native timeout 240 bash integration/run-b15a1.sh`: five PostgreSQL integration tests across normal runtime, existing broker selection, session ownership/service privileges and legacy reviewer dashboard. Fresh/repeated migration and recovery rehearsal runs on two disposable mode databases. Native PostgreSQL 16.11 was installed in shared memory for this verification, with matching ICU library links. Existing databases/volumes were never adopted or modified.
- Normal test uses offline non-fixture identity membership in disposable databases, trusted internal session issuance and a no-network VerifiedIssuer test object. It exercises anonymous denial, fixture-cookie 401, absent demo sign-in 404, catalogue/discovery, scopes/CSRF/account denial, PAPER lifecycle, durable worker processing, API restart and paused protective closure, plus bad credential startup rejection. It does not claim real issuer code-exchange/browser conformance.
- `npx tsc --noEmit`, `npm run build`, `node scripts/check-generation.mjs`, `node scripts/check-futures-generation.mjs`, `python3 scripts/scan-secrets.py src/runtime dist`, shell syntax and `git diff --check`: all passed. No hosted CI or independent review is claimed.
- Byte comparison confirmed `src/legacy.ts` equals baseline `src/index.ts`. Frozen futures specification SHA256 remains `ac65b52bea8293adbef89f2647c48df0583a28ca41403560c4435c645b0612bf`.

Initial verification identified the fixture-only SQL fence, an obsolete bootstrap-test import, incorrect test catalogue path/case, and disposable fixture identity restoration needed for subsequent legacy tests. These were corrected without removing authorization assertions or rewriting historical migrations. Test-only identity edits are restored in disposable fixtures and are not normal-startup behavior.

## Activation prerequisites and limitations

An approved implementation of the existing VerifiedIssuer port and pre-enrolled non-fixture memberships/accounts/capability grants are still required to operate normal sign-in. No auth issuer was migrated, no real records backfilled, and no new public login bypass was added. Full production RBAC remains open; the bounded permission admission list supplements, and does not replace, database grants. Operator approval/qualification of the issuer module and normal runtime security/SQL changes is required before release.

Virtual broker discovery is the existing `/continuous?profile=broker-selection-v1` surface. Credential-backed fixture `/integrations` connection handlers are not mounted in normal runtime. Legacy `/demo/`-named synthetic dataset/advance contracts remain authenticated compatibility operations; `/demo/session` is absent. Financial WebSocket producers, static UI hosting, remote ingress, process supervision/SLOs and production identity activation are not delivered here. `/health` is startup/liveness, not ongoing financial readiness. The worker handles continuous PAPER, not a new distributed research scheduler. Existing F05 capacity failures are not claimed fixed.

No source financial algorithm or historical journal was changed. New experiments may pin the additive migration in their manifests; old results are not rewritten. B09 full economic replay was not rerun in this increment. No private credentials, external orders, real-market enrollment or deployment were used. LIVE remains disabled; owner containment remains open.

Actual served model/effort/session reference unavailable in tool metadata. Capabilities: local shell/Git, TypeScript, offline fixtures and disposable PostgreSQL. Independent security/SQL review remains pending; branch must not merge until reviewed.

## Exact admission correction

Normal runtime now rejects any issuer/subject/tenant/member tuple absent from the configured binding list. Admission is checked on issuance (transaction rollback on rejection), active/passive reads, renewal, tenant switching, authorization and locked session work. It is not merely an empty application-permission result. Reads reject before extending idle expiry for an unbound session. Reviewer authority without a normal policy retains its behavior.

Startup verifies migration 023's function exists and invokes its existing restricted PAPER identity grant against each bound identity; BACKTEST does not gain execution permission. Existing restricted linear-role `futures_api('entitlement',...)` calls run in rolled-back transactions to verify anchor ownership/registration and current scope grants, without new privileges or mutation of records.

A new disposable test creates independent non-fixture tenants/members/accounts, including a DB-valid but unbound tenant for the same issuer/subject. It tests issuance/read/passive-read denial, authorization=false, renewal and tenant-switch denial, preservation of the prior valid session after rejected switching, binding revocation, each tuple-field mismatch and missing anchor/grant startup rejection. Original reviewer, financial, CSRF and B01 tests remain asserted. Initial test SQL UUID-cast and rejection-vs-false expectation errors were corrected; no application assertion was relaxed.

Local correction verification: 15 focused unit tests; six PostgreSQL integration tests including normal lifecycle/paused protective exit and reviewer compatibility; migration rehearsals, typecheck/build, canonical/futures drift and secret checks. Hosted correction results are recorded in the completion report after verification. Independent review/actual issuer activation remain separate gates. LIVE and autonomous Delta execution remain disabled.

The final standard-runtime integration fixture also creates its own non-fixture tenants, memberships, accounts, anchor rows and copied synthetic capability grants. It no longer changes/reuses the shared reviewer identity or wallet anchor. This prevents cross-suite wallet-limit contamination. Startup probes use only existing restricted role/routine permissions and rolled-back transactions; no grants or historical migrations are changed by this correction.

### CI-gated integration

The owner requested exact-admission correction and hosted verification before integration. Feature head `5b7977b795de4508e9ad0395abd12f5384560432` passed all four workflows before merge:

- PostgreSQL foundation, both matrix jobs: https://github.com/SolutioneersInfotech/predator/actions/runs/49983028535
- Contract foundation: https://github.com/SolutioneersInfotech/predator/actions/runs/49983028481
- Windows demo launcher: https://github.com/SolutioneersInfotech/predator/actions/runs/49983028456
- Private staging container rehearsal: https://github.com/SolutioneersInfotech/predator/actions/runs/49983028387

All conclusions were read as `success` at that exact feature SHA. The testing merge adds this evidence only beyond the tested tree; its SHA is recorded in Git history and remote ancestry is checked after push. CI is not production identity approval or an independent security signoff. No deployment, issuer migration, new DB privileges, financial rewrite or LIVE/Delta activation is included.
