# F04-A — Synthetic broker selection

Baseline: `d6b13363665457e03e9d711fac5eb180c3ac0f67` (`testing`). Branch: `codex/build-f04a-broker-selection`. Backend only; no merge into testing.

## Implemented

- Extended the existing registry with immutable, environment-keyed capability profiles. Existing Delta India testnet read factories retain their interfaces and denial rules. External/LIVE execution cannot be registered through the new execution-capability path.
- Registered `synthetic-primary` (all nine initial instruments) and independently selectable `synthetic-secondary` (mock BTCUSD, synthetic crypto, gold and silver). Both reuse the existing provider-independent deterministic simulator; their enrolled bots have separate virtual wallets. These are simulated brokers, not venue qualifications.
- Authenticated `GET /api/v1/continuous?profile=broker-selection-v1` returns broker capabilities, instrument eligibility and the caller's authorized virtual anchor account. `POST` on that opt-in profile accepts optional `brokerSelection: {provider, environment: "PAPER", accountId}` when creating a bot. Omission retains the primary default. Existing strategy qualification, scenarios, capital bounds and lifecycle authorization still apply.
- Migration 022 persists immutable provider/account bindings separately from financial facts, backfills existing bots to the existing primary simulator, validates scope/eligibility at enrollment, and preserves idempotency conflicts when broker terms change. Restricted roles cannot update bindings. Workers check the binding and current anchor authorization before processing observations. No ledger, strategy, risk, simulator or B09 economic/hash algorithms changed.
- Strict legacy `BotCommand`, `BotBoard` and `MultiMarketBotBoard` schemas remain unchanged. Old profiles omit broker metadata and preserve defaults, including when secondary-provider wallets coexist. Additive `BrokerBotCommand`, `BrokerBotBoard`, `BrokerBotReport` and selection/profile schemas support new clients. Regenerate/pin clients before opting in; frontend integration is outside this task.

## Executed checks

- `npx tsc --noEmit -p tsconfig.json` — passed.
- `node --import tsx --test tests/paper-broker-selection.test.mjs tests/broker-read.test.mjs tests/continuous-api-capabilities.test.mjs tests/contract-freeze.test.mjs` — 17 passed. Covers registry isolation/immutability, Delta read compatibility with mocks, eligibility, strict legacy equality and opt-in command validation.
- `F03_PG_NATIVE=/dev/shm/f03ci-pg-native/package/native timeout 240 bash integration/run-f04a.sh` — two focused PostgreSQL/API tests passed. Creates and stops a new disposable cluster, provisions roles and rehearses migrations in both modes; preserves existing databases/volumes. Covers authenticated discovery, provider/account rejection, CSRF, cross-tenant denial, grant revocation, idempotent enrollment/conflicts, gold eligibility, independent wallet execution, paused protective exits, exact legacy fixture equity/fees and API restart. Both provider wallets retain final equity `3199.14936436`, four confirmed simulated fills and no remaining lots.
- Generated the futures client twice with `scripts/generate-futures-contract.mjs`; byte equality passed, generated SHA256 matches `contracts/futures-v1/client.sha256`. Frozen canonical contract breaking-change check passed.
- `python3 scripts/scan-secrets.py src/brokers db/derivative-migrations integration/broker-selection.test.mjs tests/paper-broker-selection.test.mjs` and `git diff --check` — passed.

An initial new-test failure came from invoking another worker pass before the existing polling delay; the test now respects that delay. A second test typo used `member_id` instead of the existing grant column `user_id`; corrected. Production lease/financial logic was not changed.

## Limits and review

No full regression run, hosted CI polling, browser tests, frontend changes or external broker calls were performed. B09 was not rerun; its code/hash mechanism and all historical migrations remain untouched. No independent agent review was performed, as delegation was explicitly excluded; independent review remains a merge/release gate. No technical implementation blocker was observed in the executed checks.

Accounts advertised here are explicitly virtual PAPER anchor namespaces, not authenticated venue accounts. Existing Delta read discovery remains on its existing authorized integration route. No new SANDBOX/LIVE authority, credentials, real-data rights or external execution paths were added. LIVE remains disabled; operational owner-containment requirements remain open.

Capability used: local shell/filesystem, TypeScript/Node tests, generated OpenAPI contracts and disposable PostgreSQL. Exact served model, effort and session identifier are unavailable in tool metadata; no values inferred. Implementation commit: `f3e4adb`; evidence commit is recorded by Git history.

## Receipt conflict correction

Migration 022 now checks that an existing receipt has operation `continuous` and a request equal to the enrollment payload with `brokerSelection` removed, before interpreting its result as a bot ID or querying a binding. Provider/account comparison still follows that check. This preserves `P0409` / HTTP 409 for preview IDs, lifecycle IDs, changed financial requests and changed broker selection, while identical enrollment retries remain idempotent.

Added authenticated PostgreSQL/API assertions for preview receipt reuse through both the opt-in and legacy routes, lifecycle receipt reuse, and changed capital with the same broker. Local rerun: 17 focused unit/contract tests and both disposable PostgreSQL/API tests passed, including migration rehearsals and existing exact-equity/paused-protection regression. Typecheck, build, both generation checks and secret scan were executed; hosted verification is recorded below after completion. No schema, financial, mode, isolation or production-limit changes.

### Hosted correction verification and integration

Correction commit `9b8959f808b56fd2670bc85be0251ccbceeefdb2` passed every hosted workflow before merge:

- Contract foundation: https://github.com/SolutioneersInfotech/predator/actions/runs/49805426553
- PostgreSQL foundation (both matrix configurations): https://github.com/SolutioneersInfotech/predator/actions/runs/49805426514
- Windows demo launcher: https://github.com/SolutioneersInfotech/predator/actions/runs/49805426643
- Private staging container rehearsal: https://github.com/SolutioneersInfotech/predator/actions/runs/49805426512

All four conclusions were verified as `success` on the correction SHA. Integration into `testing` follows that verified gate; the merge commit adds this evidence only beyond the tested feature tree. Remote ancestry is checked after push. No public deployment, broker call or LIVE activation occurred. Independent human review remains outstanding; no review claim is inferred from CI. GitHub emitted a non-blocking Node action-runtime deprecation annotation; workflow jobs succeeded.
