# D01-R · Architecture refinement

Approved D01 baseline `1d9323d4a91b576a2d3bcf13f6a8182d88e16206`. The D01 ADRs apply. This supplement defines account-level decisions, independent control clocks, release vocabulary and ownership of open evidence. The numerical examples below are proposed acceptance fixtures.

## Portfolio coordination

Use one coordinator per **tenant, execution mode and canonical broker account**. Credentials, aliases or multiple API keys pointing at the same venue account resolve to the same risk boundary. Multiple bots within the tenant may share it. Reject ambiguous ownership and cross-tenant sharing. Isolate backtest runs and paper accounts even if they model the same venue account.

A bot proposes a versioned target with a validity window, instrument, explicit units, run ID and decision sequence. The account coordinator translates targets to changes using confirmed allocations, outstanding orders and reservations. Serialize accepted commands by committed account sequence. At each declared evaluation cut, discard expired/superseded targets, process emergency controls and verified reductions before entries, and apply a versioned allocation policy. A late target enters the next cut. Safety events preempt an open batch and force re-evaluation against its new account version. Replay uses recorded inputs, cut and policy version.

* **Capital.** Assign strategy budgets under an account ceiling, retain unallocated headroom, and enforce both per-bot and account exposure, shared collateral, margin and FX limits in D01's reservation transaction. Subtract outstanding reservations once. On insufficient funds allocate eligible same-priority requests pro rata within their ceilings, round down to lots and assign affordable residual lots by fractional remainder then stable bot ID. Recheck limits at final quantities. Persist requested/accepted quantities, rejection reasons and allocation version. Budget edits apply prospectively and cannot free reserved cash.
* **Netted account.** One external signed position per instrument. Keep attributed actual lots per bot. Allow reductions against that bot's confirmed free lots. In V1, defer opposing new exposures while the other side has open or reserved exposure. For simultaneous contrary entry requests from flat, defer both with a conflict reason pending a new decision. Compatible same-side changes can share a parent order. Persist its child allocation plan before dispatch. A bot cannot close another bot's position. Sign reversal requires reconciled reduction to zero followed by a new risk decision.
* **Hedged account.** Carry venue position ID/side on every lot, order and close. Aggregate gross long, gross short, margin and net exposure independently. Apply margin offsets only with verified account-mode rules. Unknown hedge, reduce-only or close semantics block that combination. An account-wide flatten addresses each leg.
* **Attribution.** Allocate each confirmed fill against the immutable parent plan by cumulative filled lots, with deterministic remainder assignment capped by the child's unfilled entitlement. Maintain a persistent awarded-lot sequence using weighted fair allocation (award each next lot to the eligible child furthest below its proportional cumulative entitlement, then stable bot ID). This makes one three-lot fill equivalent to three single-lot fills. Split fees in native currency by attributed executed notional, assigning rounding dust deterministically and preserving totals. Book the fill, its allocations, fee postings and reserve adjustment atomically. Link busts/corrections to the original allocations. The broker account ledger owns external truth. Unmatched manual/imported fills go to an explicit unattributed bucket and trigger reconciliation. Freeze affected exposure until resolved.
* **Acceptance fixtures.** A and B request two and one lots respectively. Fills of one then two must end at A=2, B=1. Replay the second fill and totals stay three. Sum of allocations plus unattributed equals broker quantity per position leg, and fees sum exactly to broker fees. Race a protective exit against a manual close while a partial exit is outstanding. Combined submitted reductions must stay within remaining reconciled size. Exercise both netted and hedged fixtures.

## Two independent clocks

| Input | Consumer and authoritative effect | Gap, restart and test |
|---|---|---|
| Finalized eligible candle / scheduled research cut | Strategy runtime advances the closed-bar cursor and emits a target once per decision key using its pinned as-of view. | Incomplete or duplicate bars cannot produce new entry intents. Store decision revisions for audit. |
| Quotes/trades and mark/index price | Protection monitor evaluates configured stop, trailing and profit thresholds using the specified trigger source, event time, side and freshness. Emit an idempotent reduce intent through portfolio, risk and execution. | A crossing between two closes can trigger an exit before the next strategy evaluation. Gaps mark protection degraded. Local triggers have latency and gap risk. |
| Margin/equity, venue risk and operator events | Account supervisor updates exposure, holds new entries and invokes authorized risk-reduction policy. Give protection and reconciliation reserved work/provider capacity. | Out-of-order or stale snapshots cannot relax a limit. Restart with independent account reconciliation before reopening entries. |
| Fills, cancels, position snapshots and connection health | Execution/reconciliation updates reservations, position and native protection immediately after confirmed facts. Re-arm/resize protection only after verifying existing coverage. | Persist venue event IDs/cursors and account sequence. Gap, stale heartbeat or UNKNOWN triggers resync and visibly degraded status. |

In historical replay, merge these streams by available time with documented tie-breaks. OHLC alone cannot determine intrabar event order. Use a conservative, disclosed ambiguity policy or reject a run needing finer data. PAPER uses the forward monitor even when the entry strategy runs hourly. Emergency pause never suspends fill processing.

## Operator commands and broker disconnection

Commands require scoped authority, mode, expected account version, unique command ID and an audit record. Display affected bots, orders, protection and positions. An HTTP acceptance acknowledges scheduling. Report confirmed venue/ledger outcome separately.

| Command | Effect | Completion and failure behavior |
|---|---|---|
| Emergency pause | Fence new exposure for the named bot/account and suppress queued entries. Continue supervision, protective exits and reconciliation. Existing venue orders may still fill. | Persist pause epoch, invalidate undispatched stale work and display outstanding/in-flight orders. Explicit authorized resume requires fresh account state. |
| Cancel open orders | With scope and order IDs, request cancellation. By default preserve protective orders. Removing protection requires explicit authority and a replacement/protection assessment. | Wait for terminal reconciliation including late fills. Retain reserve for uncertain remainder. Pause entries first for an account-wide emergency cancellation. |
| Flatten position | Separately authorized target of zero for specified attributed lots or entire account/leg. Pause entries, reconcile outstanding orders, coordinate native protection and issue capped reduce-only exits where verified. | Recompute size after partial fills. Market closure, slippage, unsupported reduce semantics or ambiguity can leave residual exposure. Report partial/blocked until verified flat and no order can reopen the position. |

**Disconnect** enters DRAINING under an account-wide fence. Resolve every linked bot, reject new entries, reconcile all pending submissions/cancels and determine whether open positions rely on local protection. Require either verified flat with no working orders, or explicit owner handoff of known positions, working orders and protection to a verified external supervisor with acknowledged responsibility. Unknown state blocks routine disconnect. Persist final inventory, owner receipt and last reconciliation cursor before detaching access and invalidating subscriptions. If credentials are compromised, the owner can revoke immediately even when handoff is impossible. Mark the account disconnected with unverified exposure, alert via independent operations channels and require out-of-band inventory reconciliation before re-enrolment. Disconnection never implicitly authorizes liquidation.

## Optional extension ports

| Future capability | Inputs and outputs | Boundary when absent or failed |
|---|---|---|
| Strategy selection and regime allocation | Read eligible qualified strategies, historical as-of features and portfolio snapshots. Return ranked proposals or bounded weights with version, expiry and rationale. Validate and approve policy changes before activation. | Manual selection and deterministic configured weights continue. Qualification, capital limits and risk checks still apply. |
| Provider-independent AI | Model adapter accepts sanitized, entitled context and returns schema-validated advisory output. Store model/prompt/version provenance and consent scope. Replay pinned outputs for research. | No broker credentials, ledger writes or synchronous dependency on inference in execution/protection. Expired or invalid advice is ignored. |
| Notifications | Consume tenant-scoped committed events, apply delivery preferences, deduplicate per recipient/channel/event and retry asynchronously. | Delivery status cannot change order status. Critical operational alarms have a separate path. |
| Administration | Scoped authenticated application commands for role grants, limits, pause and review. Audit actor, approval and effective version. | No direct table edits or global tenant bypass. Existing operator controls work independently of an admin dashboard. |
| Usage metering | Aggregate deduplicated usage events per tenant, resource, interval and mode into a separate projection with correction records. | Metering outage can delay reporting. It cannot delay exits, reconciliation or ledger commits. Admission quotas remain operational controls. |

## Release scope

| Boundary | Evidence of completion |
|---|---|
| First working vertical slice | One verified or labelled synthetic crypto instrument, Trend Rider on closed bars, one feed and a mock simulator. Demonstrate replay, isolated paper run, risk reservation, confirmed simulated fill, attribution, P&L and a correlated trace. Existing RSI/MA remain comparison baselines. |
| Competition demonstration | Trend Rider, Channel Breaker, Volatility Shield and Range Master. Represent crypto, metals, oil, S&P 500 and SENSEX with verified data or explicit simulation. Publish coverage by family, market, instrument and mode. Exercise discovery with a second mock adapter. Show backtest and forward paper under risk/protection controls. LIVE disabled. Organizer eligibility and submission are separate checks. |
| Production beta | Restricted cohort and admitted workload, verified entitled products, reviewed controls, restore/incident drills and reconciled account state. BACKTEST/PAPER by default. SANDBOX requires separate provider and isolation evidence. LIVE stays disabled. |
| Subsequent full platform | Grow the registry to the fifteen families and fifty research candidates via per-instrument qualification, measured capacity and verified brokers. Approval to research, deploy or trade remains scoped per mode. Any future LIVE release requires separate authorization. |

Use the [canonical graph](../02-plan/P03-dependencies.json) for scheduling. R03 supplies contracts for bounded parallel implementation. A mock implementation can start before the modules it needs for integration merge. Competition needs the competition increments of R19–R21. Production beta requires integrated operational evidence. R22 does not gate competition. P01's initial 1,000 simultaneous users/sockets/bots each and 500 REST requests/s progress toward 100,000+ of each and 10,000+ requests/s long term. Competition smoke targets and initial production objectives are distinct. All capacity figures remain unmeasured.

## Immediate owner containment · OPEN

The project owner reports both repositories are public. Treat previously exposed material as potentially copied. The owner should immediately disable reachable legacy order paths, revoke affected credentials and invalidate exposed key material through the respective issuers. Identify ciphertext protected by exposed keys, rotate/re-enrol affected credentials and re-encrypt as authorized. Record incident dates, responsible roles, affected categories and redacted evidence references privately. Public visibility changes alone cannot invalidate copied secrets.

| Work item | Evidence for closure |
|---|---|
| Revocation and rotation | Owner confirms issuer-side invalidation, replacement scope, affected-account review and emergency supervision. Record no values. |
| Current-tree and build cleanliness | Secret-safe scan of both current trees and relevant build artifacts. Verify logging redaction with synthetic sentinels. Record refs, scanner policy and dispositions. |
| Historical exposure assessment | Authorized owner reviews reachable history, logs, artifacts and likely copies, records coverage, exposure windows, limitations, ongoing risks and actions. Historical findings can remain present after effective revocation. |
| Optional historical remediation | Separate explicit owner authorization, scoped procedure, coordination and post-action evidence. Forks and caches may persist. This activity cannot replace revocation and is not required to complete design. |

D01-R's R01 acceptance supersedes the historical-cleanliness wording in U06 E01. Preserve the audit snapshot as historical evidence. R01 remains pending. Design completion supplies no evidence of revocation, clean scans or containment. Current status and outstanding deliverables are in the [tracker](../TASK-TRACKER.md).

## Design ownership

Each row owns the final specification for its listed decisions. Other tasks consume versioned outputs and may review them. Research verification, owner containment and organizer verification remain separately assigned deliverables.

| Accountable task | Exclusive decisions and exit artifact | Handoff |
|---|---|---|
| D02 · Domain and accounting | Identity keys and aggregate ownership, isolated ledgers, decimal/lot/fee rounding, SQL constraints, reservation/posting transaction boundaries, attribution schema and conservation fixtures, migrations/cutover. | Supplies canonical values, persistence invariants and postings to D03/D05. |
| D03 · Interface contracts | Wire schemas, auth/session and tenant subscription protocol, UI capability discovery, command authorization and progress/status contracts, identity migration, extension API contracts for advice/admin/notifications/metering. | Consumes D02 semantics. Publishes versioned contract fixtures for UI, adapters and command handlers. |
| D04 · Market data and adapters | Instrument units and venue mappings, entitlement, verified broker/account capabilities, provider idempotency and quotas, calendars, point-in-time bars/marks, FX/roll/vintage, data manifest and connector conformance. | Supplies verified inputs and supported operations to D05. D03 owns their wire representation. |
| D05 · Decision and execution behavior | Strategy equations, regime and allocation policies, golden decision vectors, clock/trigger semantics, portfolio conflict resolution, order/protection state machines, fencing/reconciliation behavior, disconnect transitions, simulation and replay parity, qualification criteria. | Consumes D02 ledger, D03 commands and D04 capabilities. R16 delivers verified primary references and candidate research packages. |
| D06 · Operations and release | Workload identities and KMS, deployment/network isolation, operational enforcement of role grants, backups, RPO/RTO, capacity admission and cost, drills, incident escalation and release/arming procedure. | Supplies operational evidence requirements. Owner retains authority over containment and any future LIVE release. |

The [lifecycle index](../README.md#competition-lifecycle) maps the eight project evidence stages. Official event eligibility, labels and deadline require organizer evidence.

## Documentation verification

A local Python check parsed P03-dependencies.json, required exactly R01–R22, resolved every task/gate reference and topologically sorted the combined start/merge edges and the release graph. The competition closure includes containment, risk, accounting and mode controls and excludes full R16, R21 and R22 completion. All eight evidence directories and changed Markdown relative file destinations resolved. Staged scope was limited to Markdown and the JSON graph under the evidence pack. The staged whitespace check passed. The operational and financial examples in this report remain acceptance criteria for future implementation.
