# D05 · Command, order and bot transition specification

Baseline: D04 at `c64e7d5077d960a34d20dcdc96e0ab953cf5f251`. This document specifies transitions for R08–R12/R15. D02 table and D03 wire enum spellings are binding. An uppercase UNKNOWN in narrative means wire state `unknown`. A command, a local intent, a venue order, a confirmed execution, a cancellation request and a reconciliation case have different identities. A status update never creates a fill.

## Command admission and state ownership

Every command carries principal, tenant, immutable mode, canonical account, target scope, operation/key, canonical payload hash and correlation ID. Read role/account and object authority from the verified session or service assignment. A new order-shaped request also binds account version, spec revision, policy, decision timestamp/deadline, leg, signed demand and approved capability. A connection points at the account; two connections never get separate capital budgets. The D03 operation moves accepted → running → succeeded/failed/blocked/unknown. A blocked operation may resume after its named precondition is independently cleared. An unknown operation may resolve only by evidence. A successful confirm-bot operation yields a stopped bot. A successful submit-intent operation establishes the approved local intent; filled lots remain zero until executions arrive.

**Default rule for all tables:** unlisted commands/transitions are denied with reason. Duplicate identical facts/commands reuse the stored result. Same identity with contradictory content opens a discrepancy and blocks conflicting activity. Keep the full transition history (old/new, effective and observed time, key, epoch, decision and evidence). Wall-clock timeout cannot synthesize a terminal economic fact.

| Desired/runtime before | Command or event and guards | Transactional effects and state after |
|---|---|---|
| No deployment | Confirm fresh D03 preview, same actor/scope/version/config/capability | Create immutable mode/account binding, versioned config and stopped/stopped bot. No automatic start. |
| stopped/stopped or paused/paused | Authorized start/resume, no account pause/unknown blocking entries, policy and funding valid | desired running, runtime starting. Create or resume a named run and recovery job. Never change spec/config mid-run. |
| running/starting | Take resource lease; verify durable input cursor, state/config hash, pending fills/orders, holds, coverage, account snapshot | If coherent, runtime running with new fence; on discrepancy blocked with reconcile job. No missed historical entries sent on recovery. |
| running/running | Closed input advances, fresh and in session; same run/config | Commit decision/no-trade, input cursor, next due work and outbox once. Expired opportunity records reason. Protection uses independent clocks. |
| starting/running/blocked with any desired state | Pause authorized, including emergency fence | Set desired paused, suspend new entry claims, invalidate ready entry work by generation. Record paused when workers observe fence. In-flight orders/positions remain supervised. Never imply venue cancellation. |
| running/paused/starting/blocked | Stop request | desired stopped, runtime draining. Quiesce entry sends, inventory all outstanding activity. Stop completing strategy evaluations, transfer supervision of known open exposure to the account protection lane under audit. |
| stopped/draining | No unresolved submissions or unmanaged exposure, old epoch fenced, handoff recorded | runtime stopped. If handoff or reconciliation fails keep blocked/draining and visible. Stopping leaves verified remaining positions on the ledger. |
| Any active runtime | Lease loss, unrecoverable data/capability mismatch or uncertain account state | Fence old worker; successor sets starting or blocked under a new epoch. Reconcile before new exposure. Account-wide protection remains independently scheduled. |
| blocked | Verified resolution, fresh facts and authorized desired state | Recover via starting, paused or draining according to desired state. No direct blocked → submit. |
| stopped/stopped | Edit only with authorized new preview, expected revision, no unsafe outstanding work | New config revision; subsequent start creates a new run. Promotion creates a separate deployment/account in its own environment. |

## PostgreSQL command protocol

```text
evaluate(run, input):
  load pinned checkpoint; compute pure output off-lock
  SERIALIZABLE: lock account then bot resource epoch
    require run, desired state, input version/cut and old cursor still match
    insert decision UNIQUE(scope,bot,run,bar_seq)
    advance checkpoint and enqueue target/no-trade event in the same commit

coordinate(cut):
  SERIALIZABLE: lock account, verify principal, mode, role and expected versions
    resolve idempotency key before optimistic version checks
    collect still-current target revisions, manual and protective demands
    compute deterministic D01-R allocation and effective D05 risk policy
    deny: insert decision + reason + audit/outbox; no intent/hold
    approve: insert decision + parent intent + immutable child plan
             reserve cash/margin/exit lots per child; journal transfers
             insert ready order + stable client ID + one scoped submit job
             advance account version and contiguous outbox sequence; commit

dispatch(job):
  claim due job in a separate short READ COMMITTED SKIP LOCKED transaction
  SERIALIZABLE: lock account, then execution resource, then intent/order
    require current holder/epoch/expiry and job ownership, account mode,
            applicable pause epoch, valid capability and remaining reservation
    for new exposure require dbNow < expiresAt; recheck account blocks, price/FX freshness,
            policy/spec versions, session and sufficiency of authorized hold
    if invalid while still unsent: expire/cancel once, release verified unused
            hold; require a fresh decision before new admission
    for reductions recheck confirmed free quantity and protective authorization
    ready -> submitting (CAS); record submission identity and audit; commit
  send canonical persisted request once through approved adapter outside SQL
  ingest reply as scoped observation in a new transaction

ingest(fact):
  SERIALIZABLE: lock account; dedup source + scope + payload fingerprint
    validate source authority, spec/units, execution identity, leg and time
    apply order transition / book confirmed fill / open reconciliation case
    for fill: persist allocations and fees, update FIFO/position, ledger and holds
    insert inbox receipt, audit, protected jobs and outbox with effect; commit
```

Use the D02 lock order, bounded retry of the whole local transaction for serialization/deadlock and read-after-ambiguous-COMMIT by key. Under contention re-evaluate on fresh facts. The send step has no SQL retry wrapper. Validate the fence on each protected write; an old worker's late response may enter the authorized observation path but it cannot commit commands under an old fence.

## Order transition function

Let Q be requested lots, F the sum of unique confirmed unbusted executions, U the unreconciled outstanding obligation, and H the hold on the current residual. Recompute F from facts on conflict. Pending cancellation and open reconciliation are independent records and may coexist with partial fills. A terminal candidate from the broker is evidence to investigate until cumulative size, executions and finality agree. Keep separate last-observed venue status, receive time and D02 reconciliation case when local state cannot safely advance.

| Current order state | Input / guard | Next state and economic effect |
|---|---|---|
| absent | Durable approved intent, funded hold, eligible product | ready. Denial produces no order. |
| ready | Fenced submit CAS wins | submitting, exactly one local dispatch ticket. |
| ready | Expiry, pause invalidating entry or cancel before any successful submit CAS | expired or canceled locally. Close unsent work, release unused hold and emit reason in same transaction. |
| submitting | Authenticated ACK identifying matching order | open if F=0, partial if 0<F<Q, filled if F=Q. An ACK alone cannot increase F. |
| submitting | Definitive correlated rejection of this attempt and no possible accepted/fill exposure | rejected; release unused H after verification. Contradictory evidence enters reconciliation. |
| submitting | Send timeout, crash, network loss, unknown commit result or takeover | unknown (or retain submitting under active reconciliation until worker death is established). Keep H and client ID, enqueue reconcile only. |
| unknown | Matched external order or fills from authoritative recovery | open, partial, filled, or reconciled terminal state according to source facts. Negative/incomplete lookups keep unknown and H. |
| open/partial/submitting/unknown | Unique confirmed execution | Book its actual size, allocate and recompute H. Become partial/filled when evidence supports it. If remaining order status is ambiguous keep open case and block additional exposure. |
| open/partial | Authorized cancellation, persisted cancel ID, allowed scope | cancel_pending, H retained; send request outside SQL. Pending cancel cannot be interpreted as final. |
| submitting/unknown | Cancel requested without confirmed venue identity | Record cancel_request pending and priority lookup. Defer send until identity and cancel semantics verified. No replacement order. |
| cancel_pending | Cancel ACK only, timeout, late fill or definitive cancel rejection | ACK → await terminal evidence; timeout → cancel_request unknown + case. Book fill; remain cancel_pending on residual, filled if complete. If cancel definitively failed and order still working, return open/partial with failed cancel_request. |
| open/partial/cancel_pending/unknown/submitting | Terminal canceled/expired or rejected observed | Compare source final cumulative to executions, fetch missing pages, fence any unresolved in-flight attempts. If matched, terminal canceled/expired, or definitive rejected only for F=0. If a provider rejects a remaining quantity after a fill, map the residual to canceled/expired only under a qualified terminal mapping, else retain the case and hold; F=Q → filled. Release verified unused H exactly once. Otherwise keep case, hold residual and report discrepancy. |
| filled/canceled/rejected/expired | Duplicate or stale ACK/status | No financial effect. Never reopen solely from an older status. |
| Any, including terminal | Late confirmed execution, overfill, bust or amended history | Record the actual scoped fact once. Freeze conflicting exposure, re-evaluate case, allocate excess/unassignable facts to unattributed, record compensating postings and reconcile broker balances. Canceled/expired can retain nonzero F; upgrade to filled if proved fully filled. Reopen a working residual only after authoritative evidence; take a new risk snapshot. |

For routine modify/replace use confirmed cancellation and a new approved intent. Native atomic modify requires separate product qualification. Never merge identities across venue orders on the basis of ticker, price or timestamp alone.

**No-send proof after ambiguity.** Persisting submitting before I/O creates a window where the process could crash before sending, and a window where acceptance precedes local persistence. They have the same local evidence. Quiesce the former sender and its transport before treating any later lookup as final. Database fencing cannot revoke packets or partner-side requests. If unique-client guarantees, lookup coverage or rejection proof are lacking, escalate and retain the hold. Any authorized subsequent order requires fresh intent/risk; a deliberate replay of the original request requires independently proved provider idempotency across this exact window and release profile.

A pause committed before the dispatch CAS fences the entry. A pause after that commit must treat the entry as possibly transmitted, even if no ACK exists. Stop new admissions, inventory the outstanding order, and route cancellation or supervision through reconciliation. Do not release its hold solely because the pause succeeded.

## Emergency and reconciliation operations

| Operation | Sequence / outcome |
|---|---|
| Account pause | Increment durable entry fence in a serializable account transaction. Invalidate unsent entries. Capture in-flight inventory and stream status. Fills, reduce monitoring, margin and cancel/reconciliation continue in reserved lanes. Resume requires an authorized command, fresh snapshot and coherent coverage. |
| Cancel open orders | Freeze entry admission for account-wide emergency. List working entries at cut, persist child cancel command keys and track every result. Preserve protection unless separately authorized, assessed and replaced. Late orders from a preceding in-flight submit join the inventory. Report partial/unknown until completed. |
| Flatten position | Scoped owner, bot/leg/account authorization; freeze new entries, reconcile pending reductions and coordinate existing protection. Send only verified free reduce quantity via normal risk/intent path. Loop on confirmed fills/updated snapshot. End only when intended exposure is zero and no working or uncertain order can restore it. Session closure or liquidity shortfall is blocked/partial. |
| Disconnect | Fence all aliases of the canonical account affected by disconnection; drain linked bots, resolve submits/cancels, verify balance, legs and protection. Require verified flat inventory with no working orders, or explicit acknowledged external supervision receipt under D01-R. Persist final inventory/cursor before revoking route and notifying UI. Compromised credentials may be revoked immediately by owner; leave unverified exposure on incident ledger and reconcile out of band. |
| Reconcile case | open → investigating on fenced claim. Scan cursor overlap and page through executions/working orders; compare client/venue identity, quantities, fees and positions per leg. Complete → resolved with evidence and updated hold. Inconclusive → remain investigating with backoff/escalation. Quarantine malformed evidence, never synthesize fills. |

## Execution fixture interpretation

In the synthetic execution traces, the starting bot is authorized and running. The two-lot cash buy has a fixed all-in cost of 10.00 per lot, zero modeled fees, and an exclusive entry deadline. Each dispatch counts at most one pass to the mock transport. A timeout models an ambiguous response. An inconclusive lookup supplies no evidence of non-acceptance. The terminal history event is a matched, complete authoritative statement plus the listed execution facts. An ACK alone never adds cash, lots or fees. Assertions describe final projections and cumulative effects. [Machine-readable traces](D05-golden-vectors.json)

## Workload isolation and acceptance

Partition feed work by D04 entitlement/feed key, features by versioned input key, bot evaluation by run, and financial mutations by tenant/mode/account. One scheduled due-time scan enqueues bounded work for many bots. A single hot account still serializes its capital writes. Within a sealed decision cut, sort by risk priority and stable tie-break, bound batch size/transaction duration, and recheck cut validity. Share feature updates across bots before fanout; avoid per-bot timers, independent subscriptions and full-window recomputation. Account/feature hot spots, queue wait and deadlines must be measured independently of CPU throughput.

| Workload and proposed trial | Measurements and acceptance evidence |
|---|---|
| P01 initial profile: 1,000 concurrent users, 1,000 WS, 1,000 bots, 500 REST requests/s, 10 backtests. Add a synchronous one-minute close, cold-cache trial and one hot account. | Measure p50/p95/p99, cached read p95 <100 ms and internal risk p95 <20 ms. Record total reservation+commit latency separately. For each bot report input-to-decision lag, expired signal ratio, watermark and maximum backlog. Every late entry is rejected beyond its declared deadline. |
| Research overload / provider throttling | Separate research CPU/memory/IO/DB pools, per-job and tenant ceilings, fair queue, weighted rate budgets shared per real limiter and reserved exit/reconciliation capacity. Inject queue pressure, 429 and WS gaps. No financial invariant violation or stale entry; alert on every lost protection deadline. Define product-specific maximum protective lag and measured capacity before admission. |
| Horizontal scaling | Independently double strategy workers, then protect/exec/reconcile pools and ingestion partitions on fixed inputs and quota. Compare useful throughput, lag, lock waits, RSS, CPU utilization, spill, WAL, pool saturation and cost. Keep total per-role connection budgets inside D01/D02 ceilings. If budget would be exceeded, throttle admissions. |
| Failover/drain | Stop claims, keep protection covered via supervised handoff, checkpoint before deadline, fence non-drained owner, reconcile before resuming entries. Kill workers at each commit/send boundary. Require zero duplicate local postings, zero cross-tenant/mode effects, zero stale-epoch writes and zero blind resubmissions. Record broker UNKNOWN age and manual escalation. |

For the initial synthetic load trial, propose a 60-minute steady run plus a five-minute 2× entry burst. Reserve a dedicated protection/reconciliation worker slot and DB pool share even at idle. As provisional harness budgets, require steady CPU ≤70% of the assigned quota per pool, peak RSS ≤80% of its memory limit, zero OOM terminations, and return to the pre-burst entry queue depth within two burst durations. Sample pool and queue metrics at one-second intervals, record dropped observations and per-tenant oldest age. Compare 1× and 2× strategy workers with at least two independent input partitions and published caps on CPU, DB and provider throughput. Reject a scaling claim unless useful decisions/s improves at equal correctness and attributed saturation explains the limit. D06 must calibrate budgets, reserve sizes and numeric protective deadlines by product and load test before admission.

For a planned compute budget size replicas from ceiling(arrival rate × measured CPU-seconds per unique work item / target utilization), then check synchronized burst clearance against signal freshness. Each job reserves memory from measured peak working set plus overhead; on budget exhaustion defer or cancel research first. Size queue capacity from maximum admitted burst plus recoverable backlog, with explicit finite bounds and oldest-age alert. D01 models these workloads, including a 100k+ long-term user/socket/bot and 10k+ REST/s scenario. Availability goals of 99.9% initial and 99.99% aspirational require failover evidence. No throughput, SLA or cost has been measured here.

## Delivery map

| Roadmap items | D05 contribution / gate |
|---|---|
| R01–R04 | Owner containment, removal of legacy bypass, scoped access and contract review remain prerequisites to exposure. D05 does not close these implementation tasks. |
| R05–R08 | Pin D02 posting/unit semantics, D03 state and capability discovery, D04 feed/spec and isolated adapter profiles before integration. |
| R09–R12 | Use the transition/UNKNOWN fixtures, atomic reservations, mode-negative cases and cash/quantity conservation checks to implement recovery, risk, isolation and profit policies. |
| R13–R15 | First trace: one synthetic crypto spec → closed feature → Trend Rider target → account risk → simulated partial/final fill → attributed ledger → protective exit → checkpoint/restart. Replay historically, then reuse immutable strategy version in a **new** forward PAPER deployment. |
| R16–R18 | Research evidence and staged variants; competition demonstrates four foundational families over five labelled categories, retains Classic chart and early TradeAstra brand. No new renderer required for slice. |
| R19–R22 | Instrument event lags and protection, exercise reproducible CI/restore and tiered capacity; expand remaining families after qualification. Release dependencies remain in the [canonical graph](../02-plan/P03-dependencies.json). |

D06 owns renderer/feature-flag and design-system decisions requested by the owner alongside D01-R operational ownership (secrets, network, SLO, recovery, release). Existing Classic functionality remains a parity target. Design completion permits D06 work. No production arming follows from these specifications.
