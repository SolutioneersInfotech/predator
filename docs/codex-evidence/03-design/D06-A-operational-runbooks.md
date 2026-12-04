# D06-A · Operational runbooks

**Operating envelope.** These are proposed R09/R10/R11/R12/R19/R20 procedures. Exercise them first in an isolated synthetic account with a recording mock transport. BACKTEST recovery uses its experiment manifest. PAPER recovery uses the internal simulator journal and forward observations. A future qualified SANDBOX uses only its approved profile, subject to an independently granted operating mandate. LIVE has no deployment or command authority. No external account action, failover or drill was executed to write this document.

## Incident control

1. The on-call responder opens a restricted case, records the UTC detection time, alert, environment, mode, affected tenant/account scope, release digests and last trusted observation/commit cursor. Identify the affected canonical account across all its connection aliases. Assign an incident commander (IC), service owner and a scribe. Preserve scrubbed evidence under access control. Use aggregate counts and opaque incident references in public reports.
2. Use the [alert policy](D06-A-observability-and-flight-recorder.md) for paging and acknowledgement. Escalate immediately to security for suspected credential disclosure or boundary crossing, to risk/accounting for unclear positions, holds or protection, and to database operations for loss of a financial writer. If the primary responder misses the acknowledgement window, page their backup and the IC. Record UTC timestamps for every handoff. Notify affected users through an approved channel using scoped impact, as-of time and next update. Do not copy financial records into general incident channels.
3. Derive scope and authority from verified identity. Apply incident fences at the narrowest demonstrably sufficient scope. Widen them if impact is unknown. A committed admission fence stops new exposure, while previously dispatched orders can still fill. Cancelling orders and closing positions each require a distinct authorized command, state reconciliation and confirmation. Revocation can remove supervision before it removes any external risk. Keep dedicated resources for protection and reconciliation.
4. Record the authorized command, key, scope, reason, actor, prior epoch, resulting state and cursor. Mutations use normal command handlers and D02 transactions. An operator viewing a dashboard gains no order authority. Missing facts produce a visible blocked state. Telemetry cannot establish fill finality. Preserve prior facts and link compensating corrections.
5. At handoff record open cases, responsible actor, pending fills/cancels, held capital/quantity, uncovered lots, next check time and permitted operations. The IC records a scoped resume decision only after the owner checks its exit criteria and security/risk signs where required. Re-enable a bounded cohort, verify safety metrics and retain the incident fence if any verification fails. [Order transitions and emergency operations](D05-execution-state-machines.md) · [Disaster recovery](D06-A-disaster-recovery.md)

The signed runbook index uses stable identifiers. Each procedure defines a trigger, responsible actor, ordered response and evidence for closure. An alert changing to green does not close the incident.

<a id="rb-01"></a>
### RB-01 · API or WebSocket outage

**Trigger and owner.** API readiness fails, handshake or replay errors rise, or clients lose current financial/control state. Edge owner leads with identity and stream owners.

**Response.** Separate DNS/TLS/edge failure from app, identity and database dependency failure. Compare a read-only synthetic health transaction with an authorized snapshot and ticketed WS reconnect. Remove an unhealthy instance from rotation and preserve internal protection. If identity or grant validation is unavailable, fail closed on private requests and streams. Mark stale views with the last valid cursor. Never repeat an ambiguous HTTP command with a new key. Use existing scoped operation IDs to recover outcomes. Reconnect with jitter and fresh tickets, replay from the last applied cursor, and bootstrap a new snapshot on a generation or retention gap. Throttle reconnect storms and preserve journaled fills and controls.

**Close.** Two synthetic tenants recover their own views, a revoked subscriber gets no delivery, ambiguous commands retain one economic effect and the measured delivery backlog drains. Record failed component, affected cohorts, cursor tests and recovery timing. [D03 stream contract](D03-event-contracts.md)

<a id="rb-02"></a>
### RB-02 · Financial database unavailable

**Trigger and owner.** The primary, WAL archive or required transaction boundary is unavailable or writer identity is uncertain. DB operator leads; IC and risk supervise exposure.

**Response.** Stop entry ingress and new submit claims. When the DB cannot commit a fence, isolate the affected submitters out of band and record any possibly transmitted requests. Keep read-only external supervision under separate authorized authority if protection degrades. Determine whether the cause is connectivity, pool exhaustion, loss of quorum/writer or storage failure. For a process or connection fault restore the original single writer and verify timeline; otherwise follow the full isolated restore/failover procedure. Fence old workers and former primary before admitting a successor. Reconcile held orders, late fills and balances across the outage before re-admission.

**Close.** One authorized writer exists, no old generation can write or send, journals and holds reconcile per account, and protection coverage is verified. Record actual RPO, RTO and time to reconciled resumption separately. [Recovery procedure](D06-A-disaster-recovery.md)

<a id="rb-03"></a>
### RB-03 · Stale, missing or corrupt market data

**Trigger and owner.** Source heartbeat, sequence continuity, freshness policy or archive checksum fails. Data owner identifies affected entitlement, instrument/spec, source, timeframe and watermark.

**Response.** Compare source-effective, received and available timestamps with the session calendar. Fence affected new exposures and flag dependent valuations, signals and local protective triggers as stale. Preserve last known values with age. Prioritize reconnection or entitled backfill under the verified quota. Validate continuity, units, revisions and checksums before advancing the watermark. A correction cannot create a second decision for an old bar. Where there is open exposure, call RB-10. Do not manufacture a candle, infer a stop fill or silently substitute a feed.

**Close.** A representative affected feed meets its declared window, expected warmup is rebuilt and a replay produces no late/double entry. Record missing intervals, revisions, any still-unavailable valuation and actual protection coverage.

<a id="rb-04"></a>
### RB-04 · Provider rate limiting

**Trigger and owner.** A documented quota, bounded queue or provider backoff response is reached. Provider owner and protection on-call coordinate.

**Response.** Identify the real limiter shared by region, profile, account/credential or address. Honor retry-after/backoff for safe reads and coalesce compatible requests. Reserve verified request weight for existing protection, recovery and cancellation. Shed optional history, chart refreshes, research pulls and new exposure first. For an order write whose acceptance is ambiguous, use RB-06/RB-07. Keep all work in the original authorized environment. Escalate if the reserve cannot cover outstanding risk.

**Close.** Quota consumption and oldest protected-job age return within the predeclared limits; every timed-out mutation has a case or verified result. Record measured weight/limit, response family, affected accounts and any revised admission cap.

<a id="rb-05"></a>
### RB-05 · Strategy worker failure

**Trigger and owner.** Heartbeat expires, repeated process crashes occur or the decision cursor stops. Scheduler owner leads.

**Response.** Check process health, leases, DB-time expiries and last committed input. Leave protection/reconciliation active. Let an authorized successor claim a new epoch after expiry or verified drain. Reject old-epoch updates in the protected transaction. Restore pinned strategy, features, data revisions and cursor; replay into state without sending missed historical entries. Check all prior decisions, intents and unknowns before the next eligible live-clock evaluation. Quarantine a repeatedly failing partition with its reason.

**Close.** For the affected run one worker owns the fence, each committed bar has one decision, duplicate deliveries have no financial effect and expired signals produce no entries. Record epochs, cut, expiry behavior and backlog age.

<a id="rb-06"></a>
### RB-06 · Lost submission acknowledgement

**Trigger and owner.** The submitter timed out, crashed after the submit CAS, or lost a response. Execution on-call acts immediately.

**Response.** Record original intent, persisted client order ID, account/profile/connection revision, send epoch and receive window. Treat the submission as potentially accepted. Retain the full unresolved hold, freeze conflicting demands, fence duplicate dispatch and enqueue a scoped reconciliation case. A late response may enter as a verified observation. A successor must not resend simply because the previous worker stopped. Use simulator receipts or authorized read-only order/fill history; do not route through a different profile.

**Close or hand off.** Match an authoritative order/receipt to the source identity and book only actual fills. Otherwise leave the case active under RB-07 with its next check, age, escalation owner and protected capacity. Record logical send count and any late observation.

<a id="rb-07"></a>
### RB-07 · Persistent UNKNOWN execution outcome

**Trigger and owner.** A submission/cancellation remains uncertain after preliminary lookup, or the provider's effective history is incomplete. Reconciliation owner leads, with risk approval for any release of holds.

**Response.** Collect overlapping paginated order, execution and position evidence for every connection alias of the original canonical account. Retain source order IDs, cut, cumulative quantity and completeness under restricted access. Distinguish delayed and negative results from definitive non-acceptance. Preserve or adjust the remaining hold only against matched facts. If an ID is ambiguous, the provider has reset history, or a sender could still act, maintain fencing, escalate at the approved UNKNOWN age bound and request authorized provider/account-owner investigation. Keep unrelated scopes available where isolation is proven.

**Close.** Match confirmed fills and terminal cumulative quantity or establish authoritative no-send/non-acceptance under the D05 recovery rule. Record verification, terminal scoped state, remaining obligation and balanced release. A novel replacement requires fresh authority and risk. If the proof is unavailable leave the account blocked.

<a id="rb-08"></a>
### RB-08 · Missing, duplicate or out-of-order fills

**Trigger and owner.** Source cumulative size diverges from the fill ledger, a duplicate key carries contradictory content, or a fill arrives after a terminal status. Execution and accounting owners investigate together.

**Response.** Reconcile by source namespace, execution ID, order, account, leg, instrument revision and immutable mode. Preserve receive and effective times. Redelivery with identical content has zero further effect. Fetch missing pages using authorized read-only receipts. Quarantine contradictory identity or units; keep the obligation held. For a verified new late fact book it once, allocate fees/lots and update balances under one account transaction. Represent busts and corrections through linked compensating records. Place genuinely unassignable external fills into the unattributed bucket.

**Close.** Unique facts reproduce source cumulative fills, child lots/fees conserve the parent, cancellation residuals reconcile and rerunning the same receipts changes zero postings. Record outstanding discrepancies under RB-09.

<a id="rb-09"></a>
### RB-09 · Financial reconciliation discrepancy

**Trigger and owner.** Native-currency journals disagree, available capital/positions diverge from source, or the sum of attributed child fills differs from parent. Risk/accounting owner leads; page IC immediately on a breached invariant.

**Response.** Fence new exposure for the account and impacted aliases. Establish an as-of cut and compare source receipts, open orders and holds, settlements, funding/fees, FX, FIFO lots and both position legs. Separate missing valuations from booked cash. Rebuild projections in a read-only shadow from confirmed facts and compare by currency and beneficiary. Restore missing receipts through RB-08. Require reviewed compensating postings for proved defects. Never net unexplained differences across users, currencies or modes.

**Close.** Balanced journals, position/hold comparisons and per-bot attribution agree at the same cut. Any external/unattributed facts retain explicit ownership status and blocked risk if unresolved. Record reviewer, supported cause and replay result.

<a id="rb-10"></a>
### RB-10 · Protective monitoring degraded

**Trigger and owner.** Monitoring misses its product deadline, trigger feed or margin mark is stale, or uncovered confirmed lots exceed the admitted policy. Protection on-call and risk lead.

**Response.** Fence new risk, reserve CPU/DB/queue/provider slots and determine coverage per account, leg and owner. Distinguish confirmed active native protection from conditionally monitored local protection. Check pending reductions/holds, partial fills, feed continuity and the latest trigger snapshot. Preserve qualified native cover during uncertainty. A replacement/fallback requires verified free close quantity, supported semantics and a fresh approved command. Escalate uncovered holdings immediately for authorized supervision, especially during session gaps. A missed price crossing cannot be reported as an execution.

**Close.** Record confirmed lot coverage, held reductions, verified trigger basis, latency and re-arm state after each partial fill. Obtain explicit risk acceptance for any residual or keep admission fenced.

<a id="rb-11"></a>
### RB-11 · Broker disconnection or requested unlink

**Trigger and owner.** Provider transport/session is lost, or an authorized owner requests disconnection. Connection owner coordinates with reconciliation and risk.

**Response.** Distinguish transient transport loss from permanent unlink. Fence new entries on affected account aliases. Inventory working/unknown orders, fills, balances, both legs and native/local cover. For reconnect use only the original environment and independently verified identity; read authoritative state from a fresh scoped snapshot before any write. For planned unlink drain linked bots, resolve submits/cancels and verify either flat with no residual orders or a documented, acknowledged handoff of supervision to someone with the mandate and means to manage residual exposure. A compromise goes to RB-15 immediately. Never wait for a clean inventory before an urgent security revocation.

**Close.** For unlink, persist final inventory, cursor, identified supervisor and acknowledgment before revoking the route/grant and updating the UI. For reconnect, require valid credentials/rights, matching current account facts and explicit re-admission. Unresolved inventory remains blocked and visible after disconnection.

<a id="rb-12"></a>
### RB-12 · Emergency pause

**Trigger and owner.** An authorized risk controller, owner or safety latch requests cessation of new exposure. Record requested scope and reason.

**Response.** Persist an idempotent pause command, increment the durable entry fence and invalidate qualifying unsent entry jobs under account serialization. Notify owners of workers and require fence acknowledgement. Inventory commands already past the submit CAS as potentially transmitted. Continue fill capture, margin/protection, cancellation supervision and reconciliation in reserved lanes. If a durable pause cannot be committed use RB-02's out-of-band control and report it as an unconfirmed pause.

**Close.** Show which scopes have acknowledged the fence and what working orders, UNKNOWNs and open positions remain. An explicit resume needs current data, valid rights/risk inputs, known coverage and a new authorized admission decision. A separate request and authority are required for RB-13 or RB-14.

<a id="rb-13"></a>
### RB-13 · Cancel open orders

**Trigger and owner.** An authorized operator requests cancellation in a defined account/leg/order scope. Execution owner coordinates.

**Response.** In an emergency fence new entries first and take a scoped working-order inventory. Preserve native/local protection unless separately assessed and explicitly authorized. Persist idempotent child cancellations for each verified eligible working order. For unknown submissions with no authoritative order ID, record the cancellation request and reconcile identity first. Dispatch only through the approved mode-scoped gateway, retain holds, and book intervening partial/late fills. Include late discoveries from the pre-fence send window in the tracked inventory.

**Close.** Match terminal history and cumulative fills by order, release only the verified unused hold and report residual positions/protection separately. A cancel acknowledgement, elapsed timeout or zero visible orders on a partial page is insufficient. Expose partial/unknown status where needed.

<a id="rb-14"></a>
### RB-14 · Flatten request

**Trigger and owner.** An authorized actor requests reduction to flat for an explicit bot allocation, position leg or account. Risk owner verifies authority, including any unattributed inventory covered by an account-wide mandate.

**Response.** Fence entries, inventory positions and reconcile all working/unknown reductions, then coordinate independent native/local protection. Under the account lock compute free reduce quantity from confirmed scoped lots less outstanding exit holds. Reserve only eligible residual, admit reduce intent through the normal gateway and re-evaluate after each confirmed fill. Retain conflicting holds across a timeout. Market closure, gap, invalid price/units, limited liquidity or an incapable route may leave the request partially complete. Record owner and supervision for the residual.

**Close.** Require confirmed zero in each authorized target leg, no working or uncertain order that can restore that exposure and a reconciled final inventory. A UI request or venue ACK is not a flat position. Surface blocked or partial status until verified.

<a id="rb-15"></a>
### RB-15 · Suspected credential compromise

**Trigger and owner.** Secret scanner, issuer, user or operator reports a disclosure or unauthorized key use. Security incident owner leads with issuer/account owner; notify IC and risk.

**Response.** Isolate the affected identity/profile and dependent sessions; deny new credential resolution and order egress. Request immediate issuer-side revocation via the authorized account owner. Canceling grants locally cannot establish revocation at the issuer. If the affected material is an encryption key, inventory affected key versions and dependent credentials, replace/revoke affected credentials and rotate/rewrap or re-enroll under clean identities as applicable. Preserve restricted evidence, access history, exposure windows and independently timestamped revocation status. Assign supervision for open/unknown exposure by a separately verified channel. Keep incident communications free of material values. Track current-tree/build remediation, history/log assessment and issuer revocation independently. History remediation needs separate explicit authority.

**Close.** Security and issuer/account owners attest to revoked scope, observed verification, current clean release and residual exposure. Record each outstanding unknown with an owner. Re-enroll with fresh least-privilege grants and confirm scope before re-admission. Owner-side containment of historic exposure remains open until attested. [Security architecture](D06-A-security-architecture.md)

<a id="rb-16"></a>
### RB-16 · Unauthorized execution attempt

**Trigger and owner.** An auth, mode or endpoint control detects an unauthorized submit attempt, or recorder/provider facts point to a write without an approved intent. Security and execution on-call page IC immediately.

**Response.** Block the affected issuer/role/route, admission and credential grant. Preserve the restricted command, mode, policy revisions, timestamps, decision/transport evidence and audit trail. Determine whether the request was rejected before any send. If transport was reachable or its outcome cannot be established, open RB-07 plus RB-09 for every affected account and verify protection. Assess session revocations, credentials and potential cross-tenant scope; invoke RB-15 where relevant. Preserve the isolated mode boundary; an unavailable sandbox grants no alternative destination.

**Close.** Independently reconcile suspected effects, identify compromised boundaries, review contained scope and require a fix plus two-tenant/mode denial tests against a recording mock showing zero unauthorized sends. Security and risk sign before even a scoped reopen.

<a id="rb-17"></a>
### RB-17 · Failed migration

**Trigger and owner.** Schema/data migration fails, diverges from the expected checksum or breaks grants, reader compatibility, invariants or journal continuity. Migration owner and DB operator lead.

**Response.** Stop the rollout and migrator. Fence writers to the affected objects/mode and prevent old or new workers from writing against an unknown schema. Record release, database timeline, migration batch ID, last committed checkpoint and checksums. Determine the transaction's actual committed state and which readers/writers remain compatible. Prefer a reviewed forward fix preserving accepted writes. For an unapplied additive migration, keep the previously compatible path; for partial backfill resume only idempotently from validated keys after rehearsal. A destructive rewind requires the complete fenced restore and reconciliation procedure. Keep archived/quarantined legacy records owner-scoped.

**Close.** Rehearse on a synthetic snapshot of the applicable schema shape, compare invariant/receipt counts, prove scoped reads/writes and negative grants across old/new supported clients and verify no lost post-checkpoint facts. Obtain DB, security and release-owner signoff. [CI/CD and release](D06-A-cicd-and-release.md)

<a id="rb-18"></a>
### RB-18 · Failed or partial deployment

**Trigger and owner.** Readiness, paired client/API smoke, lease-generation check or safety canary fails at any rollout stage. Release engineer leads with on-call for affected roles.

**Response.** Stop the rollout and do not enable new features. Inventory image digests, API/WS/client contracts, migration revision, environment policy and old/new worker generations. Remove unhealthy targets and fence replaced submitters; verify a healthy supervisor for existing risk before drain. If artifacts and schema are backward-compatible, restore the verified compatible pair by digest. Otherwise serve a compatible scoped read path, fence affected writes and roll forward after rehearsal. Reconcile mixed-version in-flight commands and late fills. No release may implicitly enable an external profile or LIVE.

**Close.** Run paired synthetic API/WS, tenant/mode and migration smoke plus restart and recorder probes. Require one authority per fenced resource, known order/hold inventory and stable canary telemetry. Record rollout timeline, actual digests, affected cohorts and decision authority.

<a id="rb-19"></a>
### RB-19 · Capacity exhaustion

**Trigger and owner.** CPU/memory/DB pool or provider budget is exhausted, or queue age threatens a protection, reconciliation or signal deadline. Platform on-call and risk controller own response.

**Response.** Identify saturation by process, pool, quota group, partition and account contention. Stop/defer new research admissions and expensive optional reads; shed expired signals and coalesce entitled market-data subscriptions. Preserve dedicated protection/reconciliation slots, pool capacity and quota. Apply per-tenant admission and cap new entries while overload persists. Scale only the bottleneck after checking database/process budgets and provider quotas. A hot account still requires serialized capital updates. If protection age breaches policy invoke RB-10; if the writer is unavailable invoke RB-02. Preserve a record of refused work and reason.

**Close.** Confirm backlog returns within the approved recovery bound, no dropped financial facts, overdue protection, duplicate sends, unreconciled deltas or tenant starvation. Record actual resource peaks, oldest ages, achieved throughput, cost and revised admission limit. [Capacity thresholds and tests](D06-A-scalability-and-capacity.md)

## Rehearsal and evidence

For simulation acceptance, replay at least one trigger for each runbook using two tenants and labelled fixtures at the declared stage cap. Capture a UTC incident timeline with alert, acknowledgment and containment timestamps, initial and final generation/watermark, mode and scope, command keys, recorded unauthorized send count, remaining holds/unknowns and any unresolved supervision. Sensitive details remain in restricted records. Require zero cross-tenant/mode effects, zero unauthorized transport calls, zero blind retries and conserved postings across every routine. In a tabletop record decisions as tabletop evidence; record observed numerical recovery and transport results only after an actual drill. The IC, service owner and an independent risk/security reviewer approve the applicable rehearsal and record failed criteria for retest.
