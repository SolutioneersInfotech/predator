# B14-A unified reviewer runtime

Baselines Predator a67e56bb4ad796fdedebae72633f6965662fca0f and BitbotUI 7314bdc2faa8868cb8e0967e30f8021abd6b1013. Both use `codex/build-b14a-operational-readiness`.

[Reviewer quick-start, environment reference, troubleshooting and topology](../../../scripts/DEMO.md). The Windows launcher persists random fixture passwords with DPAPI and an owner/SYSTEM directory ACL outside Git. It locks the project, validates persisted paths/ports, rejects adopting pre-existing volumes without matching state and uses process ID plus creation time for owned processes. Repeated startup checks readiness. Startup failure requests cleanup. Shutdown uses local sentinels and drains workers/API without deleting any database or volume. Timeout reports pending shutdown for inspection.

The API probes both identity databases and a recent worker heartbeat. It exposes only sanitized status codes through loopback routes. Heartbeat indicates worker loop activity. Financial reconciliation and feed/protection freshness remain scoped dashboard facts. It does not prove all financial-role grants or production readiness. Shutdown is idempotent.

Optional identical-tape comparison pins the same mock BTCUSD events, timeframe, capital and existing cost policy for all four variants. Separate wallet results may differ or produce no trades. New comparison enrollment intentionally creates new wallets. The dashboard can select identical scenarios without exporting protected launcher credentials. The old mixed-scenario demonstration is preserved.

## Scope and gates

| Workstream | Evidence-backed state | Remaining gate |
| --- | --- | --- |
| R01/R02 | Code containment and sanitized startup | Owner revocation, historical exposure assessment and operational proof remain open |
| R06/R17/R18 | Authenticated synthetic/PAPER UI and preserved routes | Owner UX approval and broader qualified integration |
| R07/R13/R14/R15 | Four synthetic families, deterministic replay and forward wallets | Real data rights, venue/funding qualification, remaining families and research validation |
| R08/R09/R10/R11/R12 | Durable synthetic accounting, execution and protection; owner-reported manual testnet evidence | Autonomous venue qualification, cancellation conformance and general financial models |
| R19/R20 | Scoped CI, regressions and local process diagnostics | Capacity benchmarks, production telemetry, incident/backup exercises |
| Competition submission | Reviewer launch and simulated comparison | Official eligibility/deadline/stage-label verification, final submission artifacts and organizer review |

No full R task or production release gate is closed by this increment. Public deployment, production accounts, autonomous SANDBOX and LIVE remain disabled. Real data rights and strategy profitability are unverified.

## Review and verification

Independent review identified startup ordering, repeat-start readiness, startup cleanup and duplicate shutdown issues. These were resolved. Windows CI exercises syntax, DPAPI reuse, repeated PID/secret stability, graceful sentinel stop and restart with mocked Docker/npm/node setup and real child PowerShell processes. Full Windows Docker integration remains unverified. Local filesystem exhaustion prevented a new Docker container. Existing databases and volumes were preserved. Native disposable PostgreSQL verification uses temporary memory-backed storage instead.

The first hosted PostgreSQL run exposed optional-environment lookup through the containment proxy. A presence check corrected it without expanding allowed credential access. The initial Windows workflow referenced a not-yet-committed test file. A subsequent commit supplied the test and Windows CI passed.

Model gpt-6.1-sol. Medium effort requested, effective effort/session identifier unavailable. Capabilities used include shell, TypeScript, PowerShell, Chromium, PostgreSQL, GitHub Actions, one bounded implementation agent and independent review.

Executed checks passed 138 backend unit tests (including two supervisor/comparison assertions), 15 frontend tests, backend typecheck/build, session demo frontend build, both pinned contract generators and tree/build secret scan. Existing Vite chunk/browser-data warnings remain. B09 fingerprint is unchanged at `a49c542a4e35ae1e2cd149f67f312647297810c7843faf26aac13759cec2d784`.

Hosted application verification passed [Windows launcher](https://github.com/SolutioneersInfotech/predator/actions/runs/49066711083), [contracts](https://github.com/SolutioneersInfotech/predator/actions/runs/49066711097) and [67 PostgreSQL regressions with migration/recovery rehearsal](https://github.com/SolutioneersInfotech/predator/actions/runs/49066711100) at 060211c. [BitbotUI CI](https://github.com/SolutioneersInfotech/BitbotUI/actions/runs/49066212484) passed at ce03b84edf25364b3180f93b103a02abf8cbb125. CI proves the tested application commits, separately from the subsequent evidence commit.

Actual Chromium walkthrough passed on a fresh disposable PostgreSQL 16.11 cluster. Four bots reached entry, paused, recovered across API/worker restart and closed via protection. Tenant switching, exact decimals and mobile layouts passed. Managed readiness returned 200. Stop files terminated both API and worker with exit code zero, and the disposable database stopped. [Desktop](B14-A/comparison.jpg), [details](B14-A/details.jpg), [mobile](B14-A/mobile.jpg).

Local verification limitations are explicit. The full local suite hit STALE_REPLAY_FENCE in the B09 future-perturbation case on the slower native database. The redundant local run was terminated after this failure; the complete hosted suite passed 67/67. An initial browser attempt reused wallets seeded by the API test, violating its fresh-workspace prerequisite. A separate freshly provisioned database passed the complete browser walkthrough. Windows Docker integration remains owner-dependent. No local failure was treated as a pass.

B14-B follow-up reproduced the idle replay expiry and fixed test ownership recovery. The original B14-A local result remains 66/67 for the recorded lease-failure run, with the hosted suite passing for the cited commit. See the B14-B replay evidence for separate verification.
