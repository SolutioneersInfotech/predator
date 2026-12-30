# F05-A — Competition readiness audit

## Baseline and conclusion

Evidence-only audit on `codex/audit-f05a-competition-readiness`. Remote testing snapshots fetched for this audit:

| Repository | Immutable baseline |
|---|---|
| Predator | `0e72b4104f3d8b63dbdd73114fbcfec40975e6a9` |
| BitbotUI | `78aaf3ea3cd972d421ab8c1e396083f911e99a5c` |

**Working synthetic demonstration: supported by recorded implementation and acceptance evidence. Competition submission readiness: conditional, not approved. Production readiness: not established.** The four-family/five-category competition scope is substantially implemented. Fifteen families, fifty candidates, real-market qualification and production scale remain broader platform objectives, not delivered competition features. No strategy profitability is established.

Method: read both AGENTS.md files, requirements/plans P01–P04, D01–D06 design and refinement evidence, B01–B14 implementation records, F01–F04 records, F03-B3 verification, current tracker and lifecycle index. Checked remote Git objects, frontend contract lock and existing GitHub run conclusions. No application edits, tests, benchmarks, browser journeys, secret-history scans, broker connections or deployments were executed. Historical test claims are attributed to their recorded revisions; CI is corroboration, not proof of production suitability. Missing evidence means unverified, not necessarily absent code. This is not a fresh source-code/security audit.

The frontend lock pins the exact backend baseline and digest `ac65b52bea8293adbef89f2647c48df0583a28ca41403560c4435c645b0612bf`. No new contract incompatibility is evidenced. Preserve the opt-in profiles and strict legacy schemas.

## Requirements coverage

Status: **implemented** means the bounded demonstration exists with recorded verification; **partial** means material scope/qualification remains; **missing evidence** does not assert that no implementation exists.

| Requirement / original scope | Status and delivered boundary | Remaining gap / evidence |
|---|---|---|
| Broker-independent architecture | Implemented for bounded PAPER; modular TS cores, ports, SQL transactions, separate worker roles, generated React client | Full provider conformance and production scaling partial. [D01](../03-design/D01-system-architecture.md), [F04-A](../04-implementation/F04-A-broker-selection.md) |
| Identity, REST, CSRF, tenant/account/mode isolation | Implemented in gated fixture/session paths; signed protected-reviewer foundation | Real issuer rollout, access review and deployed security qualification remain. [B04-A](../04-implementation/B04-A-session-api-foundation.md), [B14-B](../04-implementation/B14-B-deployment.md) |
| Scoped authenticated WebSockets | Foundation implemented | A 100-socket competition load run, reconnect storm and broad screen migration evidence are missing; do not equate polling dashboards with proven WS scale. B04-A, P03 §7 |
| Five market categories | Implemented synthetic crypto, metals, oil, S&P 500, SENSEX plus stock profile; eight synthetic initial profiles and mock BTCUSD | Reference indices not executable. USD settlement and synthetic sessions do not qualify real Indian instruments. [F03-B1](../04-implementation/F03-B1-multimarket-paper.md) |
| Four foundational families / regime features | Implemented versioned Trend Rider, Channel Breaker, Volatility Shield, Range Master; causal features and eligibility | Not every family is eligible on every profile: signed oil is Channel Breaker only. Continuous variants have separately versioned finite-window semantics. No unconditional all-markets/all-strategies claim. [B12.2](../04-implementation/B12.2-foundational-strategies.md), [B12.3-C](../04-implementation/B12.3-C-futures-strategies.md), [B13.2-B](../04-implementation/B13.2-B-continuous-futures.md) |
| Fifteen families / fifty candidates | Partial specifications/research overlays; four families implemented | Remaining eleven families/candidate qualification, verified reference applicability and research reports pending. [P02 catalogue](../02-plan/P02-strategy-catalogue.md), [D05 specs](../03-design/D05-strategy-specifications.md). Not a competition blocker by itself |
| Historical backtesting / Alpha Lab | Implemented deterministic synthetic replay, causal matching, results/fills, isolated wallets, restart/fencing | Licensed historical datasets, broad OOS/walk-forward and statistical qualification are incomplete. [B09](../04-implementation/B09-backtesting-engine.md), B12.3-C, [B12.4-B](../04-implementation/B12.4-B-futures-terminal.md) |
| Autonomous PAPER / multiple bots | Implemented durable browser-independent workers, four families/six frames, lifecycle and comparison | Finite synthetic/mock tapes, not indefinite real-market operation. Eight wallets per anchor, one instrument/netted wallet. [B13.2-C](../04-implementation/B13.2-C-bot-dashboard.md), F03-B1/API and frontend evidence |
| Financial accounting / derivatives | Implemented bounded spot/FIFO and linear futures/perpetual accounting, exact USD-18 policy, fees, funding fixtures, margin, liquidation, dated cash settlement and limited roll | Cross-margin, inverse/quanto, general delivery/settlement, broader successors/venue tax qualification are unsupported. [B08-B](../04-implementation/B08-B-financial-ledger.md), B12.3-A/B/C, [B13.2-B2-R](../04-implementation/B13.2-B2-R-high-precision-ledger.md) |
| Risk Guardian / portfolio coordination | Implemented deterministic bounded admission, reservations, account serialization, ownership, pause/fencing, margin and scoped projections | Shared live broker portfolios, broad multi-bot allocation and production margin policies partial. [B07](../04-implementation/B07-risk-guardian.md), B08, B12.3 |
| Profit Manager / automated profit booking | Partial: confirmed-fill ATR stops, ratcheting trailing protection, protected reductions, paused/stopped exposure supervision | Multi-tier targets, generalized scale-out/break-even policies and continuous real-market coverage not established. [B10](../04-implementation/B10-paper-profit-manager.md), B12.3, B13.2-B2-F. Do not advertise full target-profit automation |
| Public data / Delta | Read-only public gateway and normalization implemented; metadata/terms qualification scaffolding | Rights, retention, final funding fixings, production terms and enrollment remain blocked. [B12.1](../04-implementation/B12.1-market-data-gateway.md), [B13.2-B2-F](../04-implementation/B13.2-B2-F-market-paper-lifecycle.md). FUNDING candles are not confirmed settlements |
| Broker/account discovery and selection | Implemented two synthetic brokers, authorized virtual anchors, persisted bindings and restricted eligibility | Same deterministic simulator reused; not two independent venue executions. [F04-A](../04-implementation/F04-A-broker-selection.md), BitbotUI F04-B at paired SHA |
| Delta private read / manual SANDBOX | Implemented bounded testnet harness; owner supplied entry/reconcile/reduce-only closure and zero-position evidence | Owner evidence is not agent execution proof; cancellation conformance not verified. No autonomous SANDBOX authority. [B13.2-B-R](../04-implementation/B13.2-B-R-broker-regression.md) |
| Upstox / other real brokers | Missing qualified implementation evidence | Documentary capability verification is not an adapter or venue approval. [D04 feasibility](../03-design/D04-provider-feasibility-matrix.md) |
| Expert Picks / confidence / historical outcomes | Implemented durable synthetic strategy-derived feed, ranking, immutable revisions, expiry/invalidation, hypothetical outcomes and parameter previews | Scores heuristic, not calibrated probabilities; expected ROE/leverage unavailable rather than invented. Real feed publishing and advisory AI beyond bounded scope partial. [F01](../04-implementation/F01-expert-picks-notifications.md) |
| Notifications | Implemented scoped durable inbox, subscription preferences, outbox/dedup and mock channel ports | Web push/Telegram/email/Discord/mobile delivery disabled; no external channel qualification. F01. In-app is the competition delivery scope |
| Charts / markets / strategies UI | Implemented catalogue routes, authorized synthetic HLC pick frame, Classic default and gated lazy Astra comparison | No invented open/volume/indicators. Full candlestick/indicator parity and hardware touch matrix not reverified. F03-B3 supersedes F01's old unavailable chart-frame statement; frontend history contains F02 changes |
| Branding / responsive UX | Implemented TradeAstra shell, themes, current routes, dark/light and narrow/wide acceptance | Final owner visual approval, comprehensive accessibility and usability sign-off pending; auth issuer identity change separate. B04-B, B12.4-B, F03-B3, F04-B |
| Flight Recorder / operations | Implemented scoped audit/projections, health/heartbeat, sanitized diagnostics and durable worker state | Full operational metrics/alerts, retention, SLOs and incident exercises partial. B11/B14 |
| Deployment / automation | Implemented local PowerShell launcher, non-root container roles, migration and protected synthetic rehearsal, CI | Staging inactive; no public deployment. Railway ingress/issuer/egress, restore and cross-version rollback qualification pending. B14-A/B; [deployment guide](../../../deploy/README.md) |
| LIVE | Intentionally unavailable | Separate security/venue/release approval required; never a competition completion task |

## Security and release posture

B01 verifies code containment, fail-closed injectable encryption configuration, redaction and blocked unsafe execution. It does **not** verify issuer-side credential revocation, deployed old-worker shutdown, historical exposure scope, artifact copies or existing venue obligations. Owner SEC-OWNER/R01/R02 actions remain release blockers. Do not repeat or publish suspected secrets in submission evidence. Preserve historical records; remediation of history requires separate explicit authorization.

F04-A/B isolation and denial tests are recorded, but independent review of those final increments is explicitly pending. CI and owner-authorized merge are not independent security sign-offs. A competition offline simulation can remain usable while operational containment is open, but must not be described as production-secure, publicly released or broker-armed. Verify organizer security requirements before submission. Emergency pause, cancel and flatten are different operations; no UI “stop” guarantees flattening or a fill.

## UX, performance and qualification assessment

UX readiness is supported for recorded reviewer journeys (first slice, multi-market lifecycle, pick chart comparison, broker/account selection), including exact decimal/null values, tenant switch and unauthorized session eviction. Preserve simulated provenance, disabled capabilities and stale/unavailable states. Remaining review should cover keyboard/screen-reader forms and chart alternatives, focus after errors, theme contrasts, actual-device touch, setup discovery and a fresh reviewer with no project knowledge. This audit did not repeat those journeys or claim usability results.

No competition-capacity report was located. P03 §7 requires provisional **100 concurrent users, 100 WS, 100 PAPER bots, 50 REST requests/s**, plus research/trading resource isolation. Eight wallets per anchor is an intentional safety limit, so a valid capacity fixture needs enough authorized isolated anchors; never raise limits to make a benchmark pass. Record CPU/RAM/database pools, arrival mix, queue age, p50/p95/p99, errors, account distribution, correctness and cost. Functional multi-worker tests are not capacity measurements.

P01 initial objectives remain unverified: 1,000 users/sockets/bots, 500 REST/s, cached-read p95 <100 ms, risk p95 <20 ms, ten concurrent backtests and 99.9% monthly availability. Long-term 100k+ users/sockets/bots, 10k+ REST/s and 99.99% are aspirational. Do not enlarge infrastructure merely to claim these numbers.

Strategy correctness fixtures/golden vectors and deterministic ledger tests do not prove profitability. Separate synthetic execution qualification from market-data rights, venue eligibility and quantitative validation. Use pinned equations/features/costs, verified primary references, leakage controls, OOS/walk-forward, uncertainty and adverse-cost tests before any profitability claim. Real-data PAPER remains gated; its blocked state is correct, not a competition defect when simulation is permitted.

## Evidence strength and reconciliation

- Predator baseline hosted runs all report success: Contract foundation `49807135465`, PostgreSQL foundation `49807135410`, Windows launcher `49807135362`, private synthetic container rehearsal `49807135267`. These are existing results, not newly executed tests.
- BitbotUI baseline post-merge Contract foundation `49853900097` and reviewer image `49853900115` both succeeded (F04-B integration verification). CI conclusion inspection is read-only.
- F03-B3 records fresh all-unit and both PostgreSQL matrix passes including B09 recovery/economic invariants. B14-A's historical lease failure remains historical; B14-B/F03-B3 provide later corrections, not a rewrite of the old result. B09 fingerprint remains the recorded `a49c542a4e35ae1e2cd149f67f312647297810c7843faf26aac13759cec2d784`; not recomputed here.
- Tracker's “all R pending” prose contradicted partial implementations; corrected in this audit. Historical “feature not merged” and “browser deferred” paragraphs are task-time statements; remote ancestry and later F03-B3/F04-B evidence supersede them for current integration status.
- F02 evidence is distributed in frontend commit history and F03-B3, rather than one central F02 report. F03-B2/F04-B reports/screenshots live in BitbotUI. Pin cross-repository links to the paired SHA; avoid treating older blocker documents as current blockers.
- Stage directories map all eight provisional stages: Understand, Plan, Design, Build/Implement, Test/Verify, Review, Deploy, Automate. `06-review`, `07-deploy`, `08-automate` currently contain README placeholders at the backend baseline. Review/deploy/automation facts exist elsewhere, but standalone stage completeness is not proven by directories. Official stage labels, eligibility, deadline/timezone and submission rules remain unverified.

## Prioritized remaining plan

Dependencies below refer to the existing R graph; this audit does not add implementation prerequisites or relax release gates. “Blocker” is a readiness gate, not proof of a code defect. Owners/effort are proposed, not commitments.

| ID / priority | Competition disposition | Deliverable, dependency and acceptance | Owner / existing R mapping |
|---|---|---|---|
| F05-N01 / P0 | Submission decision blocker | Obtain dated organizer rules, deadline/timezone, eligible entry/team/project and required links/video/stages; explicitly confirm simulation and private/local demo are accepted. Map requirements to evidence and record submission checklist. No inferred official approval | Submission owner; COMP-RULES/TIME |
| F05-N02 / P0 | Security/public release blocker | Separate issuer revocation attestation, current-tree scan coverage, historical/artifact exposure assessment and old deployment/worker containment. Resolve by authorized owner procedures; no credential values in evidence. History rewrite only separately authorized | Owner/security; R01/R02 |
| F05-N03 / P1 | Competition review gate | Independent targeted review of F04 broker/account discovery, persisted binding, idempotency conflicts, UI scope/stale/error boundaries. Attach findings and resolution/signoff to 06-review; do not rerun successful suites unless findings change code | Independent reviewer; R08/R17/R20 |
| F05-N04 / P1 | Competition capacity evidence blocker | After integrated R17, benchmark P03 competition workload using isolated synthetic identities/anchors and independent worker scaling. Include noisy research load, ledger conservation/duplicate checks and protection latency; publish measured limits, not assumed passes | Performance owner; R19/R20/R21; no dependency on R22 |
| F05-N05 / P1 | Submission/evidence blocker | Curate exact paired SHAs, safe commands, input manifests, CI links, screenshots/video, limitation matrix and all eight stage records. Link real prior reviews/CI as Review/Automate evidence; do not manufacture Deploy proof. Record protected-container rehearsal distinctly from actual hosting | Submission/QA; R17/R20 |
| F05-N06 / P1 | Final UX review gate | Owner approve demo visuals and limitations; targeted accessibility/keyboard/theme/device review, clear setup/broker/account selection, disabled modes and discoverable error recovery. Only fix confirmed issues and verify affected paths | Frontend/QA; R17/R18 |
| F05-N07 / P1 conditional | Required only if organizer demands hosted access | Qualify protected reviewer ingress, real issuer exchange, secret injection/egress and restore/rollback in an explicitly approved environment. No public/paid deployment is authorized by this audit. If local demo accepted, document rehearsal and defer activation | Operations/security; R04/R19/R20 |
| F05-N08 / P2 | Competition claim hygiene | Produce four-family equation/vector/reference coverage and exact market/strategy/frame matrix; label finite simulations and hypothetical pick outcomes. No expected-return/probability claims. Full 50-candidate research is deferred | Quant/QA; R13/R16 |

Recommended order: N01 and N02 owner work in parallel with N03/N05 evidence preparation; N03 review informs only necessary fixes; N04 capacity and N06 UX proceed on the stable integrated demo; N07 only if N01 requires it and authorization is obtained; N05 final package pins accepted artifacts and N08 claim review. Submission requires organizer-specific gates plus no unresolved critical security/correctness issue. Capacity failures should narrow truthful claims or be remediated under the approved plan, never be hidden.

### Subsequent production enhancements (not competition scope expansion)

1. R04/R07/R08/R11: approved identity rollout, qualified data rights/retention/funding, venue conformance including cancellation, provider quotas and independent security review before real-data or external execution activation.
2. R09/R10/R12: general reconciliation, shared broker-account allocation, broader settlement/FX/tax models, multi-tier profit booking and qualified margin models. Preserve exact historical journals and bounded risk semantics.
3. R13/R14/R16/R22: remaining families/candidates, licensed historical datasets, broad research validation and provider-independent intelligence extensions; never claim profitability from implementations or synthetic metrics.
4. R19/R20/R21: restore/PITR, failover, durable alerting/retention, controlled deployment/rollback, image digest governance, resource isolation, sustained load/cost and SLO evidence. No premature Kubernetes/microservices.
5. Product extensions: actual qualified broker integrations, opt-in external notifications, broader calendars/rollovers/instruments and accessibility hardening. Keep disabled profiles disabled until tested and authorized.
6. LIVE is a separate release decision after all relevant gates and explicit approval, not a follow-on switch from passing this audit.

## Audit provenance

Only documentation/tracker changed. No successful tests were repeated. Evidence consistency checks (links, Git scope and diff whitespace) are documentation verification only. Available capabilities: shell, Git and read-only GitHub CI inspection; no agents or new independent review. Exact served model, effective reasoning effort and session identifier are unavailable in tool metadata. New test/performance/security sign-offs are deliberately not claimed. Audit commit SHA is recorded in Git history.
