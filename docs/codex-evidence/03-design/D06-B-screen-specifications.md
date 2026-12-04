# D06-B · Screen specifications

**Decision status.** Proposed UX01 interaction contracts and UX02 layouts for owner review. The first working journey uses one synthetic crypto instrument, Trend Rider, an isolated replay and a separately created PAPER bot. The competition adds four foundational families across five labelled market categories. Beta adds only independently qualified provider testing profiles. LIVE remains disabled. These stages describe intended scope; each deployed affordance requires effective permissions, implemented operation and verified capability.

Read the [v1 HTTP operations](D03-api-contracts.md), [schemas](D03-contracts-v1.schema.json), [stream protocol](D03-event-contracts.md), [execution transitions](D05-execution-state-machines.md) and [operational release gates](D06-A-cicd-and-release.md) with this specification. Inspect the isolated prototypes alongside the [visual concepts](D06-B-ux02-visual-concepts.md). Screen examples use synthetic data. The prototype gives no authority to connect an account, allocate funds or trade.

## Rules across screens

- **Scope.** Show mode, granted account, observation origin and freshness independently. A BACKTEST run owns a private wallet. PAPER uses internal forward simulation even when its observations come from an entitled feed. SANDBOX names an external testing environment and specific qualified operation. An environment label never makes an instrument executable.
- **Switch.** Cancel requests, invalidate the old scope generation, stop subscriptions and detach sensitive projections before showing the next tenant/account/mode. Ignore late responses tagged with the old generation. Clear previews, cursors, forms containing private IDs and pending confirmations. Keep only harmless preferences such as density. A lost grant removes the private view immediately; even a previously cached value is no longer displayable.
- **Finance.** Use measured amounts, currency, sign, timestamp and quality supplied by the server. Format decimal strings with an exact formatter at the instrument tick/currency precision. Offer the exact original value in an accessible detail view when display rounds. Distinguish known zero, undefined denominator, unavailable measurement, stale observation, partial cost inputs and unsupported product. Never reconstruct account P&L, risk headroom or coverage from visible table rows. A successful empty authorized list can display “No fills in this range”; permission failure cannot.
- **Commands.** Use each declared operation's CSRF, idempotency and expected-version preconditions. Disable duplicate submits while pending. Follow the operation and then the affected resource. Surface accepted/running, blocked, failed and unknown explicitly. Reconcile an ambiguous submission before issuing another command. A venue ACK or HTTP 202 establishes no fill. Safety confirmations name the account, mode, effect, residual risk and actor scope. Return focus to the initiating control or resulting status.
- **Stream.** On screens with a named topic, use the one session-level manager, authorized ticket, paged pinned snapshot and scoped cursor barrier. A gap, conflict, expiry or revocation requires appropriate resync/re-authentication. Never invent a socket topic for a REST-only view. For sparse field updates, invalidate or reread the authoritative projection. The shell shares one resource subscription across interested panes.
- **Layout and states.** The persistent shell owns landmarks, scope and one page heading. Keep the primary task first at narrow widths and at 200% zoom. Collapse inspectors to labelled drawers; retain a keyboard-accessible alternative to every plotted value. Every surface below has six explicit outcomes: loading, empty, populated, stale, unavailable and error. Test each outcome with a deterministic fixture and a current-scope assertion. An unsafe action stays fenced while recovery is in progress.

## 1 · Authentication and onboarding

**Journey and layout.** Enter via a same-origin sign-in action. Resolve membership, then choose an authorized workspace/account and discover its eligible modes. On desktop use a narrow action panel with a short account-scope explanation. On mobile follow the same order in one column. Reuse the existing auth page shell and accessible inputs where appropriate. Eliminate unsupported security assurances and performance claims; visible rebranding leaves the identity-provider registration intact. Existing anchor: BitbotUI `client/src/pages/auth-page.tsx:11` and `:293`.

**Contracts.** `beginLogin` and `finishLogin` use server redirects. `getSession`, `renewSession`, `endSession`, `listTenants`, `switchTenant` and `listAccounts` drive onboarding. Establish private streams only after scope selection. Keep the session cookie and ticket handling inside the D03 boundary.

**States.** Loading shows a neutral session check; empty membership explains how to request access; populated lists only granted choices. Expired/stale session hides private content and requests sign-in. An unavailable identity provider offers retry without a credential form. An error shows a sanitized cause and safe return action.

**Acceptance.** Slice. One keyboard-operable sign-in path, labelled workspace and account groups, focus on the first actionable error. An interrupted redirect restores only an allowed same-origin destination. Switching tenants never briefly renders the former tenant's account names.

## 2 · Command Center

**Journey and layout.** Answer “Which account is active, is protection healthy, and what needs attention?” Place scope and as-of above a compact equity/P&L summary. Put unknown orders and degraded protection ahead of routine activity. Use a focused instrument chart plus recent activity or bot links. Mobile keeps urgent status above the chart. Move broker management to Integrations. Existing metrics/fallbacks and broker placement are visible in `client/src/components/trading/dashboard.tsx:77`, `:347` and `:400`.

**Contracts.** `getOverview` supplies one consistent opening cut. `listBots` or `listOrders` loads expanded rows on demand; `readBars` loads entitled chart data. Share `portfolio.changed`, `risk.protection`, `order.changed`, `bot.lifecycle` and, only while displaying the instrument, `market.bar`. Refresh overview fields without matching deltas.

**States.** Loading reserves summary dimensions; an empty wallet links to Markets or an isolated replay. Populated shows scope, measured values, as-of and activity. Stale retains timestamp and warning; unavailable values show a reason and no amount. An error preserves only authorized same-scope history, offers retry and suppresses unsafe controls.

**Acceptance.** Slice summary, competition richer chart. Alert includes severity text, timestamp and a drill-down target. Known equity zero formats in its currency; unknown P&L never becomes a zero or NaN tile. No duplicated overview request on sidebar collapse.

## 3 · Markets and watchlists

**Journey and layout.** Search or filter an instrument, inspect product terms, then open analysis. Desktop pairs a compact instrument table with details/watchlist; mobile uses a scoped search and rows opening a detail sheet. Each row identifies market, kind, source, spec, quote/settlement context where available and eligibility. Show analytical index observations separately from executable instruments.

**Contracts.** `findInstruments`, `listProviders`, `listCapabilities` and optional `readBars` for the selected spec. `listWatchlists`, `getWatchlist`, `createWatchlist`, `replaceWatchlist` implement versioned personal lists. Use `market.bar` for a focused subscribed instrument. The catalogue has no private watchlist-change topic; refresh on version conflict.

**States.** Loading retains filter controls; no matches offers clearing filters; empty watchlist offers adding an eligible item. Populated rows distinguish discovery from execution eligibility. Stale price includes age; unavailable terms disable dependent commands. On an error retain the query and restore the last authorized page on retry.

**Acceptance.** Slice searchable synthetic spec; competition watchlists and five categories. Keyboard selection opens the same detail as pointer selection. A synthetic SENSEX index cannot acquire an order affordance because a similarly named tradable product exists. An outdated watchlist edit refreshes instead of overwriting concurrent changes.

## 4 · Market Intelligence and Technical Analysis

**Journey and layout.** Follow one identified source/spec/timeframe through candle, indicator, signal and confirmed annotation. Large chart sits under a compact instrument/timeframe bar, with a collapsible indicator selector and accessible observation table. Mobile stacks panes and moves settings into a sheet. Keep the existing Classic rendering and timeframe/toggle actions. Existing anchors: `client/src/pages/analysis-page.tsx:97`, `:422`; `client/src/components/chart/stratigy-chart.tsx:170`.

**Contracts.** `findInstruments`, `readBars`, `listIndicators`, `readAnalysis`, `getAnnotations` plus `market.bar` for the entitled stream. `fill.confirmed`/`fill.corrected` may invalidate a separately account-authorized annotations query. D03 Annotation supports entry/exit attached to a confirmed fill. Stop/target overlays require explicitly sourced policy levels and revision data; gate them if unavailable. Expert Picks can become an evidence-linked intelligence view when a source exists. D03's optional `getAdvice` is scoped advisory output only.

**States.** Loading retains known instrument context; empty interval offers a valid alternate range; populated legend gives calculation/version, pane and source. Distinguish warmup from gaps. Stale mark keeps observation time, unavailable indicators explain missing inputs, error permits retry and a table view. Never fill an OHLC gap with simulated candles.

**Acceptance.** Slice Classic and bars, competition entitled overlays; optional Astra requires owner parity gate. Timeframe switch must discard late previous-frame results. Each visible chart series has keyboard-readable values and units. Chart comparison criteria are owned by the [renderer specification](D06-B-chart-preservation-and-ab-testing.md).

## 5 · Strategy Marketplace and detail

**Journey and layout.** Filter approved catalogue metadata by family, market, eligibility and research status; expand one version to read mechanics, parameters, required inputs, applicable regime, invalidation, costs and failure conditions. Display evidence separately from eligibility. Desktop combines catalogue rows and a detail panel; mobile uses a focusable filter sheet and a dedicated detail view. Existing comparison point: `client/src/pages/strategies-page.tsx:22`, `:74`.

**Contracts.** `listStrategies`, `getStrategy`, `getEligibility` for exact account/spec/timeframe, and `listCapabilities`. REST only. D03 lists strategies by cursor/limit; local filtering must name its loaded scope or consume a complete bounded catalogue before claiming exhaustive results. Family/candidate IDs and richer D05 research narrative require a versioned registered metadata join; fields outside the v1 Strategy response need a reviewed read model. Do not substitute UI constants for provider eligibility or fill gaps in research.

**States.** Loading shows stable rows; empty filters offer reset; populated shows evidence period, cost model, version and review scope where present. Stale eligibility must refresh before deploy. Unavailable/empty studies display “No qualified study”; errors separate catalogue failures from eligibility failures.

**Acceptance.** Slice CR-01; competition four demonstrated families; full inventory 15 families/50 research hypotheses discoverable as metadata when registered. All 50 currently lack empirical qualification. Keyboard focus follows detail and back. Missing Sharpe/returns remain unavailable, never a ranking signal; no deploy button before eligible scope and authorization.

## 6 · Alpha Lab and backtest results

**Journey and layout.** Choose an eligible catalogue version and trusted manifest/spec, timeframe, date interval, cost model, simulator version, seed, benchmark, initial capital and strategy parameters. Review source and cost assumptions, submit, follow progress and inspect results. Desktop puts inputs beside job status; results lead with equity/benchmark and drawdown, then costs, fills and limitations. Mobile transposes inputs into steps; curves have aligned accessible tables.

**Contracts.** `listStrategies`, `getStrategy`, `findInstruments`, `submitBacktest` → `getOperation` → `getRun`; `cancelRun`, `getRunResult`, `getRunFills`; `backtest.progress` belongs to the run's private BACKTEST scope. No v1 general dataset browser, experiment listing, sensitivity, or OOS endpoint. Start with an authorized manifest choice supplied by the slice fixture/orchestrator; broader discovery and richer diagnostics require a versioned read contract. Explicitly select two granted run IDs to compare already available series only when cost/currency/period/valuation basis are compatible. Show differing manifest/configuration assumptions and avoid implied relative profitability.

**States.** Loading preserves submitted run identity. No runs invites a new experiment. Populated shows progress state, immutable hashes, origin, limitations and confirmed simulated fills. Stale job state rereads status; absent percent shows indeterminate progress. Unavailable benchmark/sensitivity stays labelled; failed/canceled run shows terminal reason and which results were sealed.

**Acceptance.** Slice replay and one report; competition relevant comparisons; broader OOS/sensitivity later. Cancel stays pending until the server confirms a checkpoint outcome. Synthetic result remains labelled across report, drill-down and export. On progress updates reading focus does not move.

## 7 · Automation Studio and bot detail

**Journey and layout.** Find a bot, inspect its target state versus actual runtime, then follow decisions, attributed fills, P&L, protection and unresolved orders. Desktop uses a compact table with a selected detail region; mobile opens one bot's detail below a summary. Each row gives mode/account, version, spec, last update and reason. Existing state, rendering and P&L assumptions are visible in `client/src/pages/Automation-page.tsx:28`, `:123` and `:220`.

**Contracts.** `listBots`, `getBot`, `getAttributedPnl`, `listFills` filtered by bot, `getProtection`, `getFlightRecorder` when permitted. Use `setBotState` + `getOperation` for start/pause/stop; `replaceBotConfig` needs a stopped bot and valid scoped preview. Subscribe to `bot.lifecycle`, `risk.protection`, `order.changed`, `fill.confirmed`, `fill.corrected`. Scope account-level protection/orders explicitly. Do not assign unrelated account orders or decisions to a bot from time or symbol similarity.

**States.** Loading retains table shape; no bots offers Create bot only for capable accounts; populated distinguishes “Running requested / Starting” from fully running. Stale runtime stops fresh claims of health. Unavailable P&L carries reason. An error or unknown operation retains its request ID and “Check status” action.

**Acceptance.** Slice lifecycle and confirmed fills; competition richer detail. Start is a separate authorized action on a stopped/paused bot. Pausing entries keeps protection; stopping drains/hands off supervision. Neither action promises a flat account. Buttons announce target and resulting state with text; updates use polite status announcements.

## 8 · Create Bot

**Journey and layout.** Retain the existing multistep form concept (`client/src/components/trading/CreateBotModal.tsx:19`, `:98`, `:188`). Use an ordered six-step flow, explicit Back/Next, persistent draft summary on desktop, single-page steps and summary drawer on mobile. Advancing between steps has no economic side effect.

| Step | Inputs, prerequisites and output |
|---|---|
| 1 · Environment and account | Select authorized PAPER virtual account for slice. Explain isolated BACKTEST replay through Alpha Lab. Show a qualified SANDBOX deployment only in separately approved beta. LIVE stays disabled. Offer no mode conversion of an existing bot. |
| 2 · Market, instrument, timeframe | Query authorized capability/spec revision and permitted timeframes for that account. Show lot size/unit, tick and source. Changing scope clears downstream eligibility and preview. |
| 3 · Strategy and parameters | Select version and descriptor schema, bind validated values and target whole lots. Show eligibility issues and qualification status. Changing strategy revalidates the entire draft. |
| 4 · Risk and exits | Present effective policy revision, permitted maximum allocation and loss. Describe the chosen strategy version's approved profit/exit behavior. V1 RiskSettings has no general editable stop/trailing/partial-ladder model. Gate extra controls until policy and preview contracts support them. |
| 5 · Validation preview | Submit normalized draft. Render server issues, indicative estimate, expiry and revisions. An ineligible preview prevents confirmation. Preview creates no hold and issues no order. |
| 6 · Review and create | Show exact account, mode, spec, strategy/version, bounded amounts and risk policy. Confirm preview with ID, draft hash, expected account version and idempotency key. Wait for scoped operation/resource. Created bot is stopped. |

**Contracts.** `listAccounts`, `getAccount`, `findInstruments`, `listCapabilities`, `getStrategy`, `getEligibility`, `getRiskPolicy`, `previewBot`, `confirmBot` and `getOperation`. No socket needed for the wizard. A scoped `bot.lifecycle` subscription can begin on navigation to detail.

**States.** Loading disables dependent fields, no eligible accounts links to permitted onboarding. Populated summary names each selected revision. Stale or edited preview returns to validation. Unavailable capability explains the product/operation; errors move focus to actionable field or summary and preserve only safe same-scope draft inputs.

**Acceptance.** Slice six-step PAPER journey. Step semantics available to a screen reader, focus lands on next heading, revisit preserves validation feedback, and dismissal restores focus. A repeated confirm creates at most one operation. Expired preview or 412 requires re-preview; page refresh cannot create or start a bot.

## 9 · Integrations Marketplace and connection

**Journey and layout.** Discover data and execution services by mode, product, region and capability. View connection health, grants, signal age and limitations separately for each registered account. Replace the dashboard's account-management placement with a dedicated route. Desktop uses provider rows with an account/profile detail drawer; mobile separates provider list, selected account and action review. Existing form: `client/src/components/trading/BrokerAccount.tsx:354`, `:373`.

**Contracts.** `listProviders`, `listCapabilities`, `listAccounts`, `listConnections`, `getAccount`; beta `linkConnection`, `listHandoffs`, `disconnect` and `getOperation`. REST only. Use server-curated discovery; D05's profiles inform qualification privately, and the external execution allowlist is empty. D03 linking accepts an opaque, short-lived enrollment handle obtained through a separately authorized provider-specific secure flow. No free-text secrets or arbitrary endpoint fields. A provider without a qualified testing API can still appear as documentary or mock-only metadata.

**States.** Loading shows profile headers; no eligible profile explains internal PAPER; populated lists each connection and checked-at time. Stale verification removes dependent actions. Unavailable operation shows the server reason. Error or unknown disconnect shows unresolved obligations; do not delete the row or route to LIVE on failure.

**Acceptance.** Slice server-registered simulator; competition discover a second mock without frontend edits; beta external conformance is pending. Link/drain/disconnect actions require scoped confirmation. Resolve all aliases on the canonical account; disconnect completion requires verified flat inventory or verified external supervision receipt. Revocation for an incident does not prove exposure disappeared. Focused unresolved state stays reachable after closing the drawer.

## 10 · Portfolio and trade history

**Journey and layout.** Inspect comparable wallet equity, available/reserved capital and P&L, then drill down through net/hedged legs, orders, fills, attribution and costs. Desktop uses a currency-aware balance strip and tabbed, paginated tables; mobile puts a summary above searchable rows with full detail on expansion. Existing numeric fallbacks and zero-denominator risk: `client/src/pages/portfolio-page.tsx:28`, `:35`, `:91`.

**Contracts.** `getPortfolio`, `listPositions`, `listReservations`, `listOrders`, `listFills`, `getAttributedPnl`. Read `portfolio.changed`, `order.changed`, `fill.confirmed`, `fill.corrected`; a correction invalidates affected projections and pages. Do not increment P&L from the socket in the browser. Gross/net exposure and drawdown require a reviewed server projection for the relevant basis/time. An account limit is not measured exposure. Cross-account read-only displays require consistent valuations, dated FX and completeness evidence; otherwise show separate native currencies/accounts.

**States.** Loading uses table skeletons. No fills/positions shows their respective count in context; an empty results page cannot imply an empty account. Populated shows confirmed lots, booked fees and unattributed bucket where supplied. Stale valuation reports date/source. Missing fee/FX fields yield an incomplete result. Error shows safe retry and sanitized reason.

**Acceptance.** Slice one account/currency; broaden views after valuation/FX parity. Zero-valued known funds display as money. A nonpositive or missing percentage divisor displays undefined/unavailable per server semantics. A zero fee is displayed only when confirmed. Unknown orders are visually distinct from rejected orders and retain the reconciliation reference. Headers announce currency, units and sort order; next-page focus stays in the table.

## 11 · Risk Guardian and Profit Manager

**Journey and layout.** Identify uncovered exposure or an ambiguous order; inspect the effective policy, decisions and holds before choosing a scoped control. Desktop places urgent coverage/reconciliation first, policy and reservations second, consequential actions in their own panel. Mobile keeps urgent evidence at top and opens one confirmation per command. Stateful banners distinguish last, mark or index basis only when verified.

**Contracts.** `getRiskPolicy`, `listRiskDecisions`, `listReservations`, `getProtection`, `listOrders`, `listPositions`, `pauseAccount`, `cancelOrder`, `cancelOpenOrders`, `flattenPosition`, `getOperation`. Use `risk.decision`, `risk.protection`, `order.changed`, `fill.confirmed`, `fill.corrected` and authoritative projection refresh. V1 Protection supplies status/as-of/freshness/reason. Exact uncovered lot counts, native-versus-local tranches, mark triggers, protection history, actual leverage/exposure, account drawdown and editable Profit Manager policies depend on richer scoped read/write models. Show supported observations only. A partial profit target never indicates booked profit without a confirmed fill.

| Consequential action | Required review and observed completion |
|---|---|
| Emergency pause | Show canonical account and entry fence, disclose continuing protection and existing working orders. Confirmation requests pause. Completion requires server state and leaves holdings visible. |
| Cancel open orders | Show the scoped working-entry inventory and which protection must remain. An ACK alone does not release holds. Re-read terminal states, partial fills and remaining obligations. |
| Flatten position | Select exact account, spec and leg, optionally bot attribution under the authorized command. Confirm reduce-only effect and risk of partial/late fills. Observe verified remaining lots and working obligations until closure or explicit blocked/unknown status. |

**States.** Loading avoids inferred green status. Empty decisions/holds explain the scoped cut. Populated coverage includes approved status, time and reason. Stale supervision shows degraded coverage; unavailable scope or denied permission hides action. Error/unknown operation keeps pending reconciliation visible and prevents a duplicate demand.

**Acceptance.** Slice read-only protection, pause and single cancel as authorized; competition cancel-open/flatten as qualified. Separate labels, permissions and confirm dialogs for the three operations. A keyboard user can cancel a dialog safely, review residual quantity and see authoritative updates. A stale coverage indicator cannot appear healthy merely because protection was configured.

## 12 · Trading Flight Recorder

**Journey and layout.** Start from a risk/operation/order context, follow sanitized lineage and inspect the facts behind an action. Desktop shows chronological entries beside selected-record detail; mobile presents an ordered list with disclosure. Show committed order and economic/source time separately when available. Missing ancestry appears as unavailable.

**Contracts.** `getFlightRecorder` (requires audit.read, cursor, optional correlationId), `getOperation` or authorized domain reads for linked records. REST-paged; no v1 audit socket topic. D03 TraceLink kinds are strategy_decision, risk_decision, reservation, intent, order, fill, journal and operation. Show observation/feature versions only when an authorized published projection provides lineage; fuller operator traces remain restricted. A correlation ID is a lookup filter and confers no permission. Expose neither OTel payloads nor provider request/response bodies.

**States.** Loading anchors the selected filter; empty scoped results offer date/context reset where supported locally. Populated shows timestamp, sanitized actor/action/reason and validated links. Stale cut offers reload; unavailable ancestry explains missing or restricted detail. Error offers retry with safe correlation reference, never a link to the underlying private telemetry.

**Acceptance.** Slice recorder evidence on the synthetic decision-to-fill trace. The timeline is readable as a list without color or animation. A second tenant reusing a learned correlation ID obtains zero private records. A duplicate fill has one economic effect and any correction links to its original source.

## 13 · Settings and preferences

**Journey and layout.** Manage presentation, session and scope without changing financial authority. Desktop groups appearance/density, accessibility and account/session; mobile stacks labelled sections. Only non-sensitive appearance preferences may persist across sessions. Version or discard layout configurations after renderer capability changes.

**Contracts.** `getSession`, `listTenants`, `switchTenant`, `endSession`; extension-only `listMembers`, `listRoles`, `changeRole` with tenant-admin permission, and read-only `listNotifications` with notification permission. No preference-sync or notification-subscription mutation exists in D03. Use device-local harmless settings or defer a reviewed account-preferences API. No dedicated settings/notification event topic; re-evaluate current grant before delivering private content.

**States.** Loading selects safe system appearance. Empty optional configuration uses OS defaults. Populated shows effective theme, density, motion and session scope. Expired/stale session hides private panes; unavailable controls explain missing grant or capability. Errors permit retry and preserve only non-sensitive presentation settings.

**Acceptance.** Slice theme/keyboard basics; competition approved appearance; scoped in-app pick notifications after the slice; optional administration later. Theme respects contrast in both modes and supports system/reduced motion. After sign-out separate users cannot recover watchlists, private account names or broker state from preferences. Renderer selection never changes algorithm version, risk policy or execution mode.

## Design review disposition

The independent financial-display and controls review matched screen operations against the proposed D03 v1 schema and checked legacy fallback behavior against the pinned UI source. Ship the thin slice with its supported fields first. Track five additional projections explicitly: candidate research metadata, authorized experiment/manifest discovery and comparison diagnostics, priced protective annotations and per-leg coverage, comparable exposure/FX/drawdown reads, and entitled observation-to-feature audit lineage. Each requires R03 contract review, fixture ownership and R06 consumer/provider compatibility before the corresponding control or value is enabled. D06-B introduces none of these wire fields. Runtime behavior, visual parity and owner approval remain separate Build evidence.

## Workspace opportunity feed and inbox

[Expert Picks design](D06-B-R-expert-picks-design.md) governs the card, responsive layout, historical states, Classic chart handoff and paper preview. Notifications opens the member’s scoped pick inbox with a revision-aware deep link and read state. The D06-B-R contract supersedes the earlier read-only notification scope for this competition increment.
