# F03-B3 integrated acceptance

Predator baseline 718cbbbf6059e214ac12f2cdffd1b62c4b95423a. BitbotUI baseline 636edced3ac0aeca2f9209a44b452f6852212b52. Both feature branches are codex/build-f03b3-integrated-acceptance. Frontend correction commit 76806ddb6f0ee3f6b2bcc7daa0ded065f7fbf67b. Neither feature branch is merged into testing.

Acceptance passed for the executed bounded synthetic journeys. Backend application code and contracts are unchanged. UI corrections address a reproduced renderer-switch regression and mobile provenance clipping.

## Environment and exact commands

Node v24.22.3, Chromium 156.0.8078.79, Python Playwright 1.62.0 and existing disposable PostgreSQL native package embedded-postgres-linux-x64-16.11.0-beta.16 were used. API, workers and PostgreSQL ran on loopback. Chromium aborted requests outside the application origin. Database credentials were generated inside the harness and never printed or committed. Each run creates a new disposable cluster and shuts it down on exit. Existing databases and Docker volumes were preserved.

From the paired BitbotUI checkout:

    npm exec -- tsc --noEmit
    VITE_B04_SESSION_API=1 VITE_B11_DEMO=1 VITE_F02_CHART_COMPARISON=1 npm run build -- --outDir /dev/shm/f03b3-ui
    node --test tests/multimarket-bots.test.mjs tests/pick-chart.test.mjs tests/expert-picks.test.mjs
    node /workspace/predator/scripts/generate-futures-contract.mjs /dev/shm/f03b3-types.ts client/src/api/futures.generated.ts

From Predator:

    F03_PG_NATIVE=/dev/shm/f01-pg/package/native B11_UI_DIST=/dev/shm/f03b3-ui bash integration/run-f03b3.sh

After the scoped wrapping fix, the final build and focused browser rerun used these commands from the respective repositories:

    VITE_B04_SESSION_API=1 VITE_B11_DEMO=1 VITE_F02_CHART_COMPARISON=1 npm run build -- --outDir /dev/shm/f03b3-wrap-ui
    F03_CHART_ONLY=1 F03_PG_NATIVE=/dev/shm/f01-pg/package/native B11_UI_DIST=/dev/shm/f03b3-wrap-ui bash integration/run-f03b3.sh

The harness reuses existing provision, migration rehearsal, seed and offline runtime tooling. Native PostgreSQL and UI build paths are explicit inputs. It runs integration/browser-continuous.py and integration/browser-f03b3.py. Chart-only mode skips bot setup and exercises the same Expert Picks/chart/restart/isolation checks on a fresh cluster.

## Executed results

| Area | Actual result |
|---|---|
| Contract/connectivity | Pinned 718cbbb producer/digest matched generated client. Real fixture cookie/CSRF sign-in connected Chromium to authenticated PostgreSQL-backed APIs. Financial responses were served by the actual runtime. |
| Discovery | All nine instrument options were selectable. Oil filtered to two contracts. Instrument changes supplied compatible strategy/timeframe choices. WTI offered only its qualified family. |
| Capital/enrollment | Leading zeros disabled creation. WTI and gold stopped bots were created through the UI, producing six mixed-market wallets alongside four fixture bots. |
| Lifecycle/accounting | Four mock-market families were created/started through UI controls. Durable workers generated actual simulated partial fills and funding. Pause preserved protective exits. Assertions required flat positions, four fills per bot, protection reasons and exact 0.24024564 commission displays where applicable. |
| Recovery/isolation | API restart preserved sessions, wallets, paused controls and ledger facts. Restarted workers resumed cursors and completed reductions. Fixture-2 switching cleared prior bot and pick views. |
| Stale data | Holding continuous requests for 12.5 seconds produced the stale warning. Aborting held requests and reloading recovered six wallets. |
| Expert Picks | Consent, publication, duplicate publication, read state, copy, PAPER preview, chart handoff and restart persistence passed. A second tenant saw zero picks/notifications. |
| Charts | Classic default, authorized HLC data, emulated touch drag, renderer round trips, retained selection/range, no extra chart request, light/dark themes and 390px resizing passed. |
| Layout | Actual desktop/mobile screenshots captured. Horizontal overflow checks passed. Representative mobile bot/chart and desktop chart/comparison screenshots were visually inspected. |
| Checks | Frontend typecheck, builds, 15 focused tests, generated-client compatibility, source/build secret scans and diff checks passed. Fresh migration rollback/checksum/repeat rehearsals passed in both databases. |

HTTP delivery was deliberately stalled only for the stale-data check. Market observations and financial facts came from the actual synthetic PostgreSQL runtime.

## Confirmed regressions and corrections

Switching renderers changed visible start from 86918400 to 89337600, retaining end/selection while moving the view by 28 days. The first correction removed a temporary Classic loading mount. A subsequent run reproduced the issue on return to Classic, exposing layout-generated callbacks overwriting shared state.

The final fix uses explicit initial width, ResizeObserver range restoration and gesture-origin tracking. Loading Astra shows a status rather than mounting another Classic. Listener/observer/timer cleanup remains. Review identified that touch kinetic motion can outlast two animation frames. Tracking now continues while real range changes arrive and ends after a quiet interval. The final focused run executed an emulated touch drag and verified subsequent renderer switches.

Mobile screenshot inspection found clipped provenance hashes. Scoped wrapping on the pick chart page now displays the complete hash, verified in the final focused build/browser run.

The existing continuous browser test used the old Mock scenario label, updated to Scenario. A chart-only attempt navigated before sign-in completed; the harness now waits for Sign out before navigation. These were test orchestration corrections. Earlier failures were fixed and rerun without suppressing assertions. Final successful complete and focused logs are attached.

## Reused baseline evidence

Full historical suites were not repeated. The baseline F03-B1-A record documents all nine authenticated API enrollments, invalid combinations/capital limits, mixed snapshots, repeated command receipts, lifecycle/grant/CSRF checks, pending/completed gold rollover, silver cash settlement/terminal expiry and strict legacy compatibility. It also records five continuous/fixture regressions and three B09 PostgreSQL replay passes covering baseline economic equivalence, cancellation, restart and expired-cut rollback. [F03-B1-A evidence](../04-implementation/F03-B1-A-multimarket-api.md)

No backend trading, ledger, migration or B09 dependency changes were introduced here. Comparison against application commit 6ff056bfe4a5df4bce7935813b9fb323c32f7f0a showed no changes in src/backtest, src/strategy, src/quantitative, db/migrations or db/derivative-migrations. B09 replay and the full backend matrix were reused rather than rerun.

Signed-price precision and null handling passed focused frontend tests. Browser accounting included negative P&L/funding and null states. The browser tape has positive instrument prices, so negative-price execution was not invented. Gold/silver expiry and rollover financial lifecycles use the baseline PostgreSQL API evidence and executed UI state-label tests, rather than a fresh complete dated browser replay.

## Artifacts and limits

Logs are browser-full.txt, browser-chart-final.txt and focused-tests.txt. Screenshots cover comparison/details/mobile, mixed-market desktop/mobile, picks desktop/mobile and chart light/mobile. [Artifacts](F03-B3/)

Public providers, real-market enrollment, SANDBOX/LIVE orders, public deployment and real notifications were outside acceptance. LIVE remains disabled. Hosted CI, hardware-device touch tests, capacity benchmarks, exhaustive accessibility checks and full legacy candlestick/indicator parity were not executed. Comparison used the authorized pick HLC frame; existing candlestick/indicator source was preserved.

Branches are ready for review. No merge into testing was performed. Actual model gpt-6.1-sol was supplied in the session. Effective reasoning effort and session identifier are unavailable.

Acceptance-driver commit b00bf149e82c98d4e8a3ef4be575698653bcda9e contains the executable journeys and reusable disposable setup. The corrected paired frontend source is 76806ddb6f0ee3f6b2bcc7daa0ded065f7fbf67b. Final screenshot review confirmed the complete mobile provenance hash wraps visibly.

## Final CI corrections

Original hosted runs 49632812647 (Contract foundation) and 49632812565 (PostgreSQL foundation) failed at acceptance commit f9f60ac51311ddda49ec245fce20b5a3aab88825. Run/job log archives were retrieved through the GitHub API and inspected.

The contract failure came from tests/continuous-api-capabilities.test.mjs calling git show against historical producer 24c5cdbf959c34aa6dee86b45864917f4011d2c6 in a shallow checkout. The approved complete BotBoard, BotReport, BotCommand and BotReply schemas are now pinned in tests/fixtures/legacy-bot-contract.json, with producer and original specification digest metadata. The original deep schema equality assertions remain. No current contract schema or production checkout permissions changed. Hosted Contract foundation passed this correction using its normal shallow checkout.

Both original PostgreSQL matrix jobs reported 72 tests, 68 passes and four failures. The new multi-market API test filled the seeded demo anchor's eight-wallet allowance, contaminating continuous worker and Expert Picks tests and making the later legacy dashboard API test return 429. The first correction gave direct-store tests their own anchors, reducing hosted failures to the single legacy dashboard test (71/72 in run 49733251158). The complete correction also gives the new HTTP test unique tenant/member bindings and anchors, composing the real session authority, session router and bot router on an ephemeral loopback port. The legacy dashboard continues to exercise the production offline-demo entrypoint and fixed demo identities.

Test-owned accounts and tenants retain all normal grants, ownership, lease and financial enforcement. Append-only financial records are retained; no reset or deletion of another test's journals is performed. The eight-wallet production limit is unchanged, and the multi-market test now explicitly asserts rejection of a ninth valid enrollment.

Corrections are test-only commits 64fdc32736c2d7cd3711cc1e5a405b6cd2e5ae0c and 4c4812939d73169e2dddcdf0a9c76ec8aef9f19b. No application, financial, security, contract or lease-duration logic changed. A local parallel matrix attempt encountered EADDRINUSE on the old fixed HTTP test port; clean local matrix verification was restarted sequentially. Hosted matrix jobs use separate runners.

Local setup uses the existing disposable harness provisioning sequence and node --import tsx --test --test-concurrency=1 integration/*.test.mjs. B09_TEST_IDLE_PROBE is explicitly set to 0 and 1 on separate fresh clusters. Full backend units use npm test. No successful browser journey was repeated for these test-only corrections. Final results and hosted run links follow.

### Verified hosted results for the complete correction

Tested code commit 4c4812939d73169e2dddcdf0a9c76ec8aef9f19b passed all relevant hosted workflows:

| Workflow/run | Result |
|---|---|
| Contract foundation 49734372930 | Passed typecheck, build, all 151 unit tests, canonical/futures generation and secret checks; zero failed or skipped tests |
| PostgreSQL foundation 49734373093, idle probe 0 | 72/72 passed; zero failed or skipped |
| PostgreSQL foundation 49734373093, idle probe 1 | 72/72 passed; zero failed or skipped |
| Private staging container rehearsal 49734373065 | Passed |
| Windows demo launcher 49734373114 | Passed |
| BitbotUI Contract foundation 49632319437 at 76806ddb6f0ee3f6b2bcc7daa0ded065f7fbf67b | Passed |
| BitbotUI reviewer web image 49632319381 at the same frontend commit | Passed |

Both fresh hosted PostgreSQL configurations passed all three B09 economic replay/restart/causality/cancellation/fencing tests. The normal diagnostic recorded 14.889 seconds idle, maximum atomic cut 109 ms, and zero lock waiters. The deliberate idle probe recorded 69.339 seconds idle, maximum cut 86 ms and zero lock waiters; the expired lease was recovered through the authorized claim path. Lease duration, assertions, financial behavior and replay fingerprint logic were unchanged.

The complete matrix also passed the legacy dashboard test that previously returned 429, all multi-market/fixture enrollment tests, the ninth-wallet denial, ownership/RLS/mode checks, exact ledger conservation and LIVE-disabled containment. New test fixtures and their source specification digest were independently compared locally against the approved Git object before publication; all four complete schema objects matched.

Local npm test passed 151/151. Local disposable full-suite attempts were also run, with sequential re-verification following the shared-host HTTP port clash. Hosted jobs above are the accepted isolated full-matrix results. Filtered hosted summaries are attached as ci-unit.txt, ci-postgres-idle0.txt and ci-postgres-idle1.txt. No successful browser journey was repeated for these fixture-only changes.

Hosted run links:
- https://github.com/SolutioneersInfotech/predator/actions/runs/49734372930
- https://github.com/SolutioneersInfotech/predator/actions/runs/49734373093
- https://github.com/SolutioneersInfotech/predator/actions/runs/49734373065
- https://github.com/SolutioneersInfotech/predator/actions/runs/49734373114

This evidence-only update follows the tested code commit. Both acceptance branches are authorized for integration only after their final hosted checks pass; no production deployment or LIVE activation is included.
