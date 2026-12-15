# F03-B1-A authenticated multi-market PAPER API

Baseline testing 24c5cdbf959c34aa6dee86b45864917f4011d2c6. Branch codex/build-f03b1a-multimarket-api.

## Contract and compatibility

GET and POST /api/v1/continuous opt in with profile=multimarket-v1. Omitting the query preserves the existing strict BotBoard/BotReport/BotCommand/BotReply schemas. Legacy GET hides dated bots and legacy lifecycle commands cannot address those hidden bots. Unknown query profiles are rejected. The legacy instruments and crypto enrollment behavior are preserved.

The opt-in MultiMarketBotBoard and MultiMarketBotReport are additive schemas. Instruments include category, contract kind, eligible strategies, frames, scenarios, capital limits and supported lifecycle operations. Discovery selects serial-1 catalogue profiles and derives strategy compatibility with requireVariant. Mock BTCUSD retains its independent fixture scenarios. References and successor-only initial profiles are excluded.

Clients must pin this producer's contract digest, regenerate types and validators, then explicitly request the profile for discovery and commands. Existing clients may keep their prior producer and omit the query. Exact legacy schema equality and default-board validation are tested while dated and perpetual bots coexist. The POST command schema remains unchanged. The GET operation documents both response schemas. Server Ajv runtime validators compile the updated specification; reproducible client generation and client.sha256 are updated without modifying BitbotUI.

## Enrollment and projections

API and workers share continuousEnrollment, which resolves manifest, profile terms and conditional perpetual funding start. Unsupported selections return sanitized 422 responses. Current authorization, CSRF, permissions, account grants, transactional idempotency and lifecycle revision/fencing controls remain in place.

Reports derive equity, accounting, maintenance and exposure from authoritative ledger projections. Dated exposure is the existing conservative grossStressExposureUSD, while perpetual exposure is the existing grossUSD. Missing collateral and stressed headroom remain null. Dated funding/liquidation report not_applicable. No estimates are substituted for missing facts.

The opt-in contract projection includes current ledger revision, expiry, settlement model, supported successor, rolled/available/not_applicable state and terminal-flat/reconciliation-required/not-expired status. Expired flat dated wallets report terminal expiry health rather than worker failure. The settlement field identifies the qualified model; it does not assert a cash payment. Gold rollover is reflected only after the wallet revision changes.

Dashboard SQL already supplies the scoped financial projection and current revision. No migration or historical SQL change was necessary.

## Verification

Focused unit tests cover catalogue compatibility, unsupported references/revisions, signed strategy restrictions, capital bounds, strict legacy schema equality, opt-in validation, crypto tapes, dated boundary ordering and B01 containment. Authenticated PostgreSQL API tests cover all eight synthetic profiles plus mock BTCUSD, repeated create commands, lifecycle actions, mixed snapshots, legacy hidden-ID rejection, CSRF, unauthenticated/cross-tenant denial, gold rollover and silver settlement/terminal reporting. Existing continuous/fixture-market regressions and B09 replay invariants are also exercised on separate disposable clusters.

Actual final check results are appended below. No hosted CI results are claimed.

## Limits

Synthetic sessions, current serial-1 initial enrollment, one gold successor, existing long-opening restrictions and eight-wallet-per-anchor cap remain. Nine discovery choices require multiple anchors to test enrollment. No venue calendar or real-data qualification is implied. LIVE remains disabled and operational containment gates remain open.

Actual model gpt-6.1-sol; effective reasoning effort and session reference unavailable. Independent targeted security/financial review found no blocker.

## Final local results

Build passed. Fifteen unit tests passed using node --import tsx --test tests/continuous-api-capabilities.test.mjs tests/continuous-futures.test.mjs tests/containment.test.mjs. The authenticated API integration passed all nine enrollments, invalid eligibility/capital cases, mixed/default snapshots, CSRF/tenant denial, repeated commands, lifecycle, gold rollover and silver settlement/terminal health. Five existing PostgreSQL continuous/fixture/market-boundary tests passed. Fresh migration rehearsal, rollback, checksums and repeated migrations passed on the disposable clusters. Reproducible futures generation, secret scans and diff checks passed. The API harness explicitly enables B132B_OFFLINE_PAPER=1; its first attempt omitted the existing gate and received 404, which was corrected in test setup. Existing databases and volumes were preserved.

Specification digest 8cea6a3c0477391d94fb288ca302b99d17bab82874c367688a88cdecfd0187d1.

Application commit 6ff056bfe4a5df4bce7935813b9fb323c32f7f0a. All three B09 PostgreSQL replay tests passed, including baseline economic equivalence, restart/rollback, causal prefix/cancellation and expired in-cut fencing. Nine PostgreSQL tests passed across the final focused suites. No B09 fingerprint or financial routine was changed. Independent review found no blocker. Feature branch publication only; testing is not merged.

## Final regression correction

The perpetual report now copies the original risk projection's grossUSD, collateralUSD, maintenanceUSD, stressedHeadroomUSD, liquidationState and fundingStatus directly. Null and zero values are retained. Dated stress exposure is used only when the projection is dated. Regression fixtures deliberately give different top-level stress/maintenance values to prove that perpetual values are not substituted.

Expired flat contracts with qualified successors report expiryState=awaiting_successor, rollover=pending and health=awaiting rollover. A completed roll reports the new wallet revision and rollover=rolled. Expired flat contracts without successors retain terminal_flat and terminal expiry. The API test stops gold at durable cursor 1045, after settlement and before the roll event, then checks completed rollover and silver's terminal state.

The strict legacy schemas, opt-in protocol and contract hashes are unchanged by this correction. No database, ledger, execution, authentication or B09 implementation changes were made. Independent targeted review found no blocker.

Correction application commit cf9a5e4ef8ea1f733b2fea5e753ec253c32cf18a. Final correction verification passed: build, 16 focused unit tests, authenticated PostgreSQL API lifecycle test (including pending gold rollover, completed rollover and terminal silver expiry), five existing continuous/fixture/market-boundary PostgreSQL tests, migration rehearsal, reproducible contract generation, secret scan and diff checks. These are six passing PostgreSQL tests for this correction. The prior three B09 replay passes remain the latest full replay results; the replay suite was not rerun for this report-only mapping correction. No financial/replay routines or fingerprints were changed. Independent review found no blocker.
