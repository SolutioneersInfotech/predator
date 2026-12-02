# D02 · Write protocols, query paths and recovery

The SQL below describes future repository routines with bound parameters. DDL is in [the design specimen](D02-postgresql-schema.sql). All network requests, archive uploads, secret resolution and broker calls occur outside database transactions. A transaction acknowledges only its local commit.

## Common protocol

Authenticate principal, tenant, immutable mode and account permissions. For a financial mutation begin SERIALIZABLE on the primary, set transaction-local tenant, lock the account by full PK FOR UPDATE, and validate its state/version. Every writer including fill ingestion, operator commands, quota changes and settlement uses this boundary. Multiple credentials do not add concurrency within an account. Use one account per transaction. Any later cross-account policy needs its own coordination design before admission. Within an account lock in order: resource fence, policy/budgets by bot and currency, intents/orders by ID, reservations by ID, positions by instrument/leg, lots by effective FIFO order, then outbox cursor. Do not acquire a job-row lock and hold it while waiting on the account. Short job claims commit separately.

On SQLSTATE 40001 or 40P01 roll back the **whole** local command. Retry with the same stable key, fresh account snapshot and bounded jitter, e.g. at most three attempts before a retryable busy response. On a uniqueness conflict, roll back and look up the scoped key. Compare canonical payload hash to distinguish duplicate from conflict. Business denial is a committed decision. Ambiguity at COMMIT requires a keyed primary read before replay. A retry budget for SQL never implies retry authority at a venue.

| Command | Atomic boundary, order and result |
|---|---|
| Strategy decision / controls | Under bot lease, verify epoch/expiry, run, immutable config, watermark and desired state. Insert unique strategy_decision and advance checkpoint with expected old sequence. Write account outbox/work record. Separately consume mark/margin/fill events even when bot is paused. Stops and manual closes enter the same coordinator. |
| Risk / allocation | Under account lock lookup request_key, then freeze eligible child targets, stable tie-break, policy revision, marks and FX. Compute actual free cash plus applicable collateral rules, open obligations, remaining holds and bot budgets. Available book already excludes reserved cash. For exits compute attributed free lots less outstanding exit holds. Decide under net/hedge semantics. On denial insert risk_decision + event only. On approval insert decision, one parent intent, immutable child plan, child reservations, any cash reserve journal, ready order with unique client_id, submit job, audit and outbox. Verify child totals = parent lots, spec/mode/provider eligibility, total hold by currency and policy ceiling before commit. A concurrent pause/version change causes recalculation. |
| Claim and mark submission | Claim work in READ COMMITTED with due index and SKIP LOCKED. Commit. In a fresh account transaction check job and account resource fencing, pause/kill state, capability and reservation. CAS ready → submitting, persist attempt epoch and audit. Commit. Send the persisted terms/client ID once outside SQL. Map acknowledgement in a fresh transaction keyed by that order. Late acknowledgement cannot regress terminal state. Persist unsolicited venue facts even after worker takeover using authenticated reconciliation path. |
| Lost submit response | On timeout/crash treat submitting as potentially accepted. Hold capital/size, transition unknown and enqueue reconciliation. Query external authoritative history/client ID outside SQL. Resolve to observed status or leave unknown with case + alarm. A fence protects SQL, not an already transmitted request. Require proven venue idempotency or definitive non-acceptance before any explicitly permitted resubmission. Otherwise escalate. |
| Confirmed fill | Dedup source execution including product/order scope. Verify units, terms, direction and leg against order. Lock account, use source proof, persist fill + fill_alloc + fee rows, cumulative weighted-fair attribution, FIFO matches and open lot remainder. Book trade/cost/fee/collateral postings, mutate remaining holds, advance position and order version/state, insert audit/outbox and commit together. Repeated receipt with different content opens a case. For known actual but unassignable fills use unattributed bucket, reconcile or block. An unverified price/unit stays in restricted intake for resolution. |
| Reserve adjustment | For each beneficiary recompute hold needed on unfilled remainder using pinned policy and current valid terms. Consume from its held component at fill cost, release excess only when safe. Post reserved/available transfers in the same transaction as remaining changes. For gaps larger than held funds post confirmed actual cost against available, block new risk, expose breach and reconcile. A rejected/canceled order with unknown fill total retains provisional hold. |
| Cancel / terminal | Under lock insert cancel_request once, mark cancel_pending where applicable and enqueue. Send cancel outside transaction. Merge fills independently of cancel response. Confirm final cumulative filled size against individual execution IDs, fetch missing pages and compare broker positions/balances. Release only the reconciled unused amount then close request/case. Canceled-with-partial has state canceled plus nonzero confirmed fill total. Contradictory/late facts reopen case and trigger correction. |
| Correction / projections | Append linked fill_bust, exact inverse journals and replacement facts if verified. For backdated executions or busts recompute FIFO by venue effective sequence then stable execution identity, including affected closes and settlements. Record revised lot_match/opening_match rows in a new complete account match generation, compare against the previous one, switch account.match_generation, supersede materialized state and append journal differences with a correction batch key, preserving previous facts and audit. If work is large, freeze account, compute shadow rebuild from pinned snapshot off-lock then atomically validate version, post deltas and swap. Late arrivals invalidate that snapshot. |
| Inbox / outbox | Lock account and insert (tenant,account,consumer,event_id) ON CONFLICT DO NOTHING RETURNING event_id. Only returned receipts authorize effects. Persist effects and checkpoint in same transaction. Generate seq from locked account.next_event, increase for each event, and commit rows and cursor change together. For each account relay contiguous committed events after consumer.last_seq. External delivery may duplicate after a crash. A downstream receipt deduplicates, then sender CAS-advances cursor after acknowledgement. |
| Job completion | Verify holder, unexpired DB-time lease and epoch **inside the protected mutation transaction**. If expired/stale, abandon local work. Reclaim advances epoch. Conditional completion cannot overwrite a new claim. For account resource (e.g. bot run), lock risk_stream row, renew only same holder/epoch, or take expired row atomically incrementing epoch. Always acquire account before the resource row on financial writes. Reconcile outstanding SUBMITTING before allowing a successor to send. |

Child lots awarded so far exclude reversed facts. Enforce cumulative child fills ≤ authorized size during matching, check child decision/bot identity and parent intent, and use an unattributed exception record for real overfills. A venue change of product, side or client ID is a discrepancy requiring investigation. Allowlisted transition routine owns these checks. A projection with mismatched input sequence is ineligible for risk decisions.

## Representative SQL

Claim one tenant/lane at a time. Reaper uses the leased partial index and expires leases in bounded batches. A stale owner also fails the epoch predicate. Separate consumers and quotas reserve capacity for reconciliation and protective exits.

```sql
WITH due AS (
 SELECT tenant_id,account_id,job_id FROM ta.job
 WHERE tenant_id=$1 AND lane=$2 AND state='ready' AND due_at<=clock_timestamp()
 ORDER BY due_at,account_id,job_id LIMIT $3 FOR UPDATE SKIP LOCKED
)
UPDATE ta.job j SET state='leased',holder=$4,epoch=j.epoch+1,
 expires_at=clock_timestamp()+interval '15 seconds',attempts=j.attempts+1
FROM due WHERE (j.tenant_id,j.account_id,j.job_id)=(due.tenant_id,due.account_id,due.job_id)
RETURNING j.account_id,j.job_id,j.epoch,j.expires_at;
```

The example lease interval needs workload validation. Reaper requeues safe expired jobs or routes ambiguous submission to reconciliation. Repeated failures become dead jobs with an alarm. Final protected write requires matching epoch, holder, leased state and DB time, checked under row lock and bounded statement timeout. Use DB fencing and account sequencing even when queue partitions move.

```sql
-- Next page, with cursor bound to authenticated scope and original filters.
SELECT fill_id,occurred_at,price,lots FROM ta.fill
WHERE tenant_id=$1 AND account_id=$2 AND (occurred_at,fill_id)<($3,$4)
ORDER BY occurred_at DESC,fill_id DESC LIMIT $5;

SELECT seq,event_id,event_type,payload FROM ta.outbox
WHERE tenant_id=$1 AND account_id=$2 AND seq>$3 ORDER BY seq LIMIT $4;

SELECT tenant_id,account_id,order_id,state FROM ta.venue_order
WHERE tenant_id=$1 AND account_id=$2
 AND state IN ('submitting','unknown','open','partial','cancel_pending')
ORDER BY updated_at,order_id LIMIT $3;
```

Use a separate first-page query without cursor predicate. For stable audit exports pin a repeatable snapshot or manifest. A later backdated fill can appear before a previously served page. Live clients consume commit-ordered events in addition to time-based history. Expired replay cursor requires authorized consistent snapshot and resume sequence.

## Resource budgets and retention

Pool ceilings are deployment inputs. Illustrative primary budget of 100 sessions: reserve 20 for admin/replication/recovery, 16 for four API replicas ×4, 8 for two WS/relay processes ×4, 8 for two strategy workers ×4, 16 for two execution/reconciliation workers ×8, 8 for two ingest processes ×4 and 4 for maintenance. Total allocated 80 including reserved, leaving 20 headroom. Set acquisition deadline, transaction/lock/idle-in-transaction timeouts and cap autoscaling at aggregate pool budget. Keep a reserved reconciliation lane even when entries saturate. Separate research DB/roles, job pool, memory, archive throughput and compute budgets. ACK-after-write, risk, reconnect cursors and reconciliations read primary. Lag-aware replicas may serve historical pages with as-of marker. Escalate to primary for read-your-write guarantees.

Track primary lock waits/account, retries, connection queue, job age, oldest UNKNOWN, WAL, vacuum lag, archive and restore duration. Batch compatible account commands in deterministic order within a bounded time budget. Apply admission backpressure to optional work. Scale across independent accounts. Keep account hot path serial. Add indexes only for measured query paths using representative plans and write cost. Consider range partitioning immutable events/fills only when retention deletes/vacuum or restore/query windows miss measured objectives. Preserve global source uniqueness via unpartitioned identity registry or compatible partition keys before repartitioning. Rehearse migration and restore. Sharding requires a later measured constraint.

Keep active/UNKNOWN cases, open risk holds and outstanding receipts indefinitely through resolution. Archive immutable accounting/financial evidence under approved regulatory retention and tenant controls. Compact done jobs only after consumer/reconciliation and replay horizons. Inbox dedup retention must cover every replayable source, or retain permanent business keys even after receipt expiration. Prune outbox only below every required consumer/snapshot/archive watermark, retain proof of archived segments. Cold datasets use immutable manifests. Public documentation contains no private incident artifacts.

Back up database + WAL and versioned manifests with scoped encrypted storage. D06 sets RPO/RTO and restore keys. Restore to isolated network without submit privileges. Reconcile journals/totals, venue executions, reservations, UNKNOWN orders, job epochs, consumer cursors and archive checksums. Fence the former primary, invalidate stale leases and recover missing external facts before resuming. Prove the restore in a mock environment.

## Required failure-injection suite (unexecuted)

| Injection | Observable pass condition |
|---|---|
| Competing 80-unit reservations on 100 funds; hot account uses two connection IDs | Never book 160. Ledger holds equal reservation totals. Repeat under SERIALIZABLE conflicts and protect idempotency key. |
| Crash just before/after submit mark, venue accept then timeout, late ACK after fill | Ready unsent can retry safely. Ambiguous case retains reserve, records one logical order and waits for reconciliation. ACK cannot erase fills. |
| Cancel racing two partial fills, duplicate and out-of-order source events | Correct unique fill set, balances, fee rounding, child totals and remaining size. Terminal release once after source reconciliation. |
| Paused worker crosses lease expiry while replacement takes over / DB restarts | Stale epoch cannot commit checkpoint/order effect. Recovered submitting job reconciles; venue side effects remain bounded by provider capability. |
| Manual close races protective exit on shared hedge account | No cumulative reduce quantity exceeds free lots for that leg. Opposite leg remains independently supervised. |
| Crash after journal lines before header, duplicate message, relay crash after send | Unbalanced/incomplete write rolls back. Consumer applies one local effect and contiguous sequence. Replay can duplicate delivery safely. |
| Wrong tick, fixed BTC conversion on another contract, zero inverse price, negative linear price | Invalid inputs rejected or quarantined with reason. Valid negative-price fixture posts the stated linear payoff. |
| Pool reused tenant A→B after failure; unset/invalid tenant; malicious account ID | No A rows returned/changed for B. FK/RLS/role deny cross-scope inserts, private archives and event replay. Aborted connections rolled back or discarded. |
| PAPER worker attempts sandbox credential read, BACKTEST attempts operational DB, LIVE mode seed | Role, network and mode constraints deny access before adapter invocation. No real credentials required. |
| Late bust/reissued fill, missing FX mark, restore after local commit loss | Rebuild with compensating facts, preserve historical audit and mark incomplete fields unknown. Gate new exposure until external history and account totals agree. |

### Conditional writes inside the account transaction

Use affected-row counts as part of the command result. Zero rows on the first statement stops dispatch. On the second statement a failed attempt to renew or acquire the resource conveys no authority. The worker renews an unexpired lease with a separate compare-and-set requiring the old holder and epoch. Sample placeholders below are local to each statement.

```sql
UPDATE ta.venue_order o SET state='submitting',epoch=$4,updated_at=clock_timestamp()
FROM ta.risk_stream l
WHERE (o.tenant_id,o.account_id,o.order_id)=($1,$2,$3) AND o.state='ready'
 AND (l.tenant_id,l.account_id,l.stream_key)=(o.tenant_id,o.account_id,'execution')
 AND l.holder=$5 AND l.epoch=$4 AND l.expires_at>clock_timestamp()
RETURNING o.client_id,o.intent_id;

INSERT INTO ta.risk_stream AS s(tenant_id,account_id,stream_key,holder,epoch,expires_at)
VALUES ($1,$2,$3,$4,1,clock_timestamp()+interval '15 seconds')
ON CONFLICT (tenant_id,account_id,stream_key) DO UPDATE
 SET holder=excluded.holder,epoch=s.epoch+1,expires_at=clock_timestamp()+interval '15 seconds'
 WHERE s.expires_at<=clock_timestamp()
RETURNING epoch;
```

The dispatch routine first locks the account and the resource row and rechecks both the job and resource leases. It commits the transition, then releases those locks before network I/O. Reusing a lease row requires monotonically increasing its generation. Removing and recreating an active resource row would invalidate fencing and is forbidden.
