# F01 Expert Picks and in-app notifications

Baseline Predator 2b8b3851c328d73a7414ce3ffa16230e6f9b799c and BitbotUI a71cb4f97305957d01bd4cfa4e1595f8753eb60d. Both use branch `codex/build-f01-expert-picks-notifications`. The paired application commits are recorded with the verification links below.

## Implemented competition profile

The finite synthetic analysis calls the existing futures feature and strategy evaluators at nine causal research checkpoints. It observes intervening finalized synthetic closes for hypothetical entry, targets, stops and expiry. Trend Rider, Channel Breaker, Volatility Shield and Range Master contribute actual decisions. The catalogue includes crypto perpetual, gold/silver, WTI/Brent, S&P 500 and SENSEX futures plus the existing synthetic stock profile. Signed-price instruments retain their existing directional eligibility restrictions.

Plans carry UUID episode identity, ISO simulation times, exact tick-aligned decimal levels, multiple targets, reason codes, source hashes, feature version and immutable revisions. EP1.synthetic.1 pins two optional corroborators, complete synthetic observation quality and five-bar freshness. Scores are heuristic. Uncalibrated probabilities, expected ROE and suggested leverage are unavailable. Levels describe hypothetical observation plans. Accounting remains in the separate PAPER fill and ledger system.

The source fixtures use an explicit historical simulation clock. Published history includes terminal plans and active opportunities at the final admitted cut. Nine checkpoints form this bounded demonstration profile. General provider enrollment, continuous public-market publishing and research profitability remain separate work.

## Durability and authority

Migration 020 installs immutable revision facts, transactional outbox events, member preferences, inbox state and command receipts. Repeated publication checks snapshot equality and suppresses duplicate events. Governing revision identifiers keep later target touches out of earlier revisions even at the same timestamp. Archived revisions remain queryable. Account locks serialize publication and preference commands.

Session-derived tenant/member/PAPER scope, current grants and CSRF proof govern every operation. The internal recipient helper returns an authorization boolean under a restricted execution grant. Stored inbox rows survive grant changes while hydration checks current authority. Bot transitions and worker-pass failures create committed lifecycle and degraded-processing notices. A worker-pass failure carries no assertion about a fill or loss.

The typed optional contract provides /api/v1/expert-picks GET/POST with ranked snapshot pagination, category/strategy/direction/instrument/timeframe/status filters, archived detail selection, inbox pagination, read acknowledgements, preferences and read-only parameter previews. Mutation receipts reject reused keys with conflicting requests. Previews report eligible=false while current wallet/market risk qualification is unavailable, issue no executable token and reserve no capital.

The frontend preserves /expert-picks in the authenticated demo and reviewer workspace. Cards provide provenance, revision history, hypothetical outcomes, copy parameters, explicit consent, parameter previews and chart handoff. A card alert can replace the saved preference with a single-pick filter. Global preferences support workspace-wide alerts. The consent dialog explicitly describes replacement. The current profile stores one saved preference per member/account. Backend event/category/strategy/direction/timeframe filters are available through the typed API.

The chart handoff preserves pick/revision context and displays an unavailable-frame state because this profile supplies no entitled OHLC chart frame. Existing Classic chart controls and routes remain available. External notification ports have recording fakes and disabled capabilities for web push, Telegram, email, Discord and mobile. No external channel is activated.

## Reviewer startup

Use the existing B14 reviewer launcher on paired branch checkouts. From Predator in Windows PowerShell, stop the prior runtime using its original project/ports, then run the updated launcher with the same configuration. It applies migration 020 while retaining the existing volume and fixture secrets.

```powershell
pwsh -File scripts/demo.ps1 -Frontend C:\workspace\BitbotUI -Action stop
pwsh -File scripts/demo.ps1 -Frontend C:\workspace\BitbotUI -Install
```

Open /expert-picks, choose fixture 1, explicitly enable in-app consent, then Run synthetic analysis. Repeat analysis to inspect deduplication. Open history and a PAPER preview, mark a notification read, refresh or restart the API, then switch to fixture 2. The local launcher sets F01_PICKS=1. A legacy loopback runtime without that flag avoids loading the optional picks database client. The private staging composition keeps its existing signed ingress gate.

The automated walkthrough is BitbotUI tests/browser-expert-picks.py, run from Predator with a fresh disposable fixture database, paired demo build, B11_OFFLINE_DEMO=1, B11_PORT, B11_UI_DIST and B11_BROWSER_OUT. It manages the loopback server. [Desktop](F01/picks-desktop.jpg) · [Mobile](F01/picks-mobile.jpg)

## Review and verification

Independent review identified missing lifecycle handling, constant scoring, snapshot leakage for simultaneous targets, unstable inbox offsets and missing mutation receipts. Those findings led to causal plans, governing revision checks, snapshot-checked cursors and scoped receipts. A private-recipient helper corrected initial PostgreSQL table-permission failures. Regression tests verify conflicting revisions, duplicate events, archived TP1 isolation, preference command replay, stale preview revision, unchanged journals, child-grant revocation and committed lifecycle/risk deduplication.

Actual disposable PostgreSQL passed both focused API and engine suites. Chromium passed real cookie authentication, consent, publication, deduplication, read state, parameter copy, preview, chart handoff, restart, narrow layout and tenant isolation. Local checks passed 144 backend unit tests and 20 frontend tests. All frontend profiles were built, and backend typecheck/build, contract generation and secret scans were executed. The full hosted suite initially exposed optional picks construction during legacy startup. Explicit F01 admission corrected the credential-boundary failure without changing the guard test.

B09 code and fingerprint remain unchanged. No application source used to generate the replay hash was modified. The fingerprint is a49c542a4e35ae1e2cd149f67f312647297810c7843faf26aac13759cec2d784.

Model gpt-6.1-sol. Medium effort requested. Effective effort and session reference unavailable. Capabilities used include shell, TypeScript, PostgreSQL, Chromium, generated contracts, bounded engine/frontend agents and independent security/numerical review. Owner containment, official competition eligibility/deadline verification and staging activation remain open.

Final application verification used Predator 10b54fe7ca7ce4eb351347e125e915b91c66c4a9 and BitbotUI 33189e7aa95670866db4772ed5010bc6a2ffd2c9. Both isolated full PostgreSQL jobs passed. Backend contract/build/unit/secret checks, Windows launcher checks, protected container rehearsal and the frontend image/contract workflow passed. The frontend workflow checkout was corrected to match its recorded producer lock. [Full PostgreSQL matrix](https://github.com/SolutioneersInfotech/predator/actions/runs/49458810009) · [Backend checks](https://github.com/SolutioneersInfotech/predator/actions/runs/49458810021) · [Container rehearsal](https://github.com/SolutioneersInfotech/predator/actions/runs/49458810002) · [Frontend CI](https://github.com/SolutioneersInfotech/BitbotUI/actions/runs/49459385516) · [Frontend image](https://github.com/SolutioneersInfotech/BitbotUI/actions/runs/49459385499)

The latest card-consent browser run passed after applying pick-specific subscription support. The same run captured the two screenshots above and shut down the loopback server and disposable database. Final review accepted the admission gate, pick filter authorization, current-member preference hydration and preview receipts. The evidence-only commit records application verification at the SHAs cited here.
