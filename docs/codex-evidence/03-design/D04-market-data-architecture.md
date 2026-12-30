# D04 · Distributed ingestion and normalization

Design baseline: D01 PostgreSQL jobs/leases and immutable archive, D02 account and ledger boundaries, D03 typed read/stream ports at `3c809e50d98cb5c87e27d9c718659379d7304ba6`. This is a proposed read-side design. Provider qualifications and rights are inputs to admission. No venue, account or running worker was exercised.

## Shared acquisition and distinct consumers

```mermaid
flowchart LR
  Demand[Authorized subscriptions and schedules] --> Registry[Demand and entitlement registry]
  Registry --> Owner[Fenced feed owner]
  Owner --> Repair[REST overlap and repair jobs]
  Owner --> WS[Stream snapshot and deltas]
  Repair --> Validate[Decode and normalize]
  WS --> Validate
  Validate --> Facts[Committed observations and feed journal]
  Facts --> Protect[Fresh marks and account protection]
  Facts --> Seal[Closed bars and watermarks]
  Seal --> Features[Versioned shared feature cache]
  Features --> Bots[Scoped strategy evaluations]
  Facts --> Relay[Authorized WS replay]
  Facts --> Archive[Immutable Parquet manifests]
  Archive --> Research[Capped asynchronous research]
```

A logical feed key includes provider + environment, venue/product + immutable mapping revision, feed/price basis, interval/depth, schema revision and **entitlement partition**. The partition identifies the licensed population, uses, delay class and credential scope permitted to share acquisition. Default to a single tenant/member when sharing rights have not been proved. Private execution/margin feeds remain account-scoped. A viewer, chart pane or additional bot adds demand to an existing authorized feed. A feature request never opens its own venue connection. Multiplex several keys on one physical connection only within the same permitted quotas, identity and distribution boundary.

Mode and provenance travel with every envelope. Public/reference feeds acquired by a data-only identity can be exported into a simulation only under an explicit entitlement and read-only boundary. A simulator has no connector credentials. Distinct immutable feeds represent venue last trade, bid/ask, index and mark. A delayed index is unsuitable for a venue mark trigger.

## Proposed SQL records and atomic operations

These are logical additions for R05/R07. D02 `job`, `risk_stream` and financial `outbox` are private account tables. Do **not** fabricate a broker account to lock a shared feed. Use the same PostgreSQL claim/epoch pattern in a separate data schema and role; keep tenant-to-feed grants private. Implementation must generate migrations and verify RLS independently.

| Relation and key | State, access and indexes |
|---|---|
| feed_partition(partition_id PK), feed_grant(tenant_id, member_or_service_id, partition_id, use PK) | Policy revision, expiry, embargo, allowed display/storage/derived/export uses. Owners can revoke. Check current grants on subscribe, publish, replay and archive read. An adapter sees only its authorized partition. |
| feed(feed_id PK, UNIQUE(canonical_feed_key)) | Immutable typed key, active mapping revision. feed_demand(tenant_id, consumer_id, feed_id PK) has expiry, requested cadence, priority and last renewal. Subscriber disconnect decrements demand; idle grace avoids reconnect churn. |
| feed_state(feed_id PK/FK) | Holder, monotonically increasing epoch, DB-time expires_at, transport generation, source sequence/session, last accepted provider cursor, replay seq, contiguous event watermark, availability watermark, health, pending gap and last receive/heartbeat. One row per key. |
| feed_job(job_id PK, UNIQUE(feed_id,kind,range_or_generation)) | Repair/backfill/renew/seal/publish lanes, due_at, attempt, expected mapping and desired range. Partial indexes on (lane,due_at,job_id) WHERE ready and (expires_at) WHERE leased. Coalesce overlapping missing ranges before requesting upstream. |
| observation & feed_event | Unique (feed_id, source_identity, source_revision). Distinguish source ID from content digest. Journal PK (feed_id, commit_seq); provenance and normalized facts commit with cursor progress. Durable hot tier contains events required by active recovery, with immutable historical segments for replay. |
| feature_checkpoint | PK over authorized feed partition, spec, basis, session/calendar/adjustment revision, interval, indicator/version/parameters, input revision and engine version. Rebuildable rolling state, warmup, last accepted closed-bar ID and input sequence. |
| quota_bucket & quota_charge | Bucket over actual upstream limiter scope such as provider/account/IP/endpoint class/connection, independent of tenant-facing requests. charge_id unique per attempt and window. Store cost, lane, reset time and configured reserves. Shared egress identities share budget even across multiple adapters. |

1. **Claim.** In a short READ COMMITTED transaction claim due feed jobs using `ORDER BY due_at,job_id LIMIT :n FOR UPDATE SKIP LOCKED`. Separately acquire or renew feed_state with DB time and row lock. Insert first epoch 1; takeover increments epoch only on expiry, planned handoff or explicit fence. Retain row across idle periods. Return holder/epoch. For lease duration L, renew before L/3 elapses; size L from measured scheduling delay and outage budget. Stop writing immediately on failed renewal.
2. **Acquire outside SQL.** Reserve weighted request/connection budget first. Subscribe and buffer within a strict byte/time cap, take an authoritative snapshot with cursor or fetch overlap preceding the last committed interval. Merge buffered deltas strictly after that snapshot. If source cannot establish a comparable sequence, mark continuity unknown; perform documented overlap and content/time reconciliations. Do not claim lossless tick replay from a candle endpoint.
3. **Commit a bounded batch.** Lock feed_state, recheck epoch/holder/expiry, version and active entitlement. Insert facts by stable event identity and revision; identical duplicates do nothing. Same ID/revision with different data opens a discrepancy. Allocate contiguous per-feed commit sequences *under the same lock*, write feed_event rows, advance source cursor and contiguous watermark, and commit. Check lease validity at the protected update after locking. No network call while holding locks. A former owner may briefly retain a physical socket; its stale writes fail. If it exhausted a shared connection ceiling, drain/close and retry subject to quota.
4. **Crash/restart.** Reclaim expired safe jobs with new epoch. Resume from committed cursor, rewind overlap, deduplicate, repair and verify before READY. Failed SQL commit means cursor and facts both roll back. For archive publication see the [manifest protocol](D04-historical-data-design.md). Authenticated execution events route to the D02 fenced account/inbox transaction. Market journal sequences cannot advance an order or free capital.
5. **Delivery.** Poll persisted tails per authorized subscriber group. NOTIFY may wake readers using opaque IDs. A dropped hint cannot skip facts. D03 snapshot captures projection + high-water consistently and replays the same entitled stream. Reauthorize before forwarding; revoke in-flight buffers/tickets and resnapshot on policy change. Display coalescing may skip intermediate quotes within a stated interval; preserve raw inputs required by strategy or protection.

## Time, completeness and causality

Use half-open bars [open, close) from the calendar/timezone and verified source convention. Persist event time, original precision/zone, first received_at, published_at if supplied, normalized available_at, recorded_at, correction/revision and provider sequence/generation. Do not assume provider event time equals availability. Watermark each feed/session at the highest **contiguous covered boundary**. Track event-time completeness separately from what was available as of replay time. A clock or largest timestamp alone cannot close a gap.

A documented final flag can finalize a bar when its inputs are consistent. For trade-built bars require session boundary, contiguous input, configured lateness horizon and a healthy source heartbeat or repair confirmation. Empty intervals become explicit no-trade intervals only with evidence of full feed coverage. Halts, closures and unknown gaps are distinct. A WS disconnect covering a threshold crossing means protection is degraded even if a later candle is complete.

For sequences, detect gaps within the documented sequence scope and reset domain on venue session restart. Where only timestamp IDs exist use provider-specific composite keys (venue/product, trade ID or bar start/resolution); time and price alone cannot deduplicate identical real trades. When identity/order is unresolvable quarantine the affected slice. Preserve original revision and append a superseding fact on later correction. Invalidate derived feature state from the first affected bar, restore the nearest prior checkpoint, replay deterministically and publish a new feature revision. Never reissue a historical entry order because a bar changed. Research may compare as-known and restated runs with distinct manifests.

Staleness thresholds depend on product, feed kind, session, vendor delay and downstream decision deadline. Measure source age, receive lag and local clock offset separately. A future-dated observation beyond configured tolerance is held for review. Out-of-session inactivity is evaluated against the exchange calendar. Outage or excessive skew blocks new exposure, preserves last observation with timestamp/quality and alerts protection/reconciliation. Switching provider, index proxy or price basis requires a new key and explicit eligibility decision.

## Quota, overload and scaling protocol

Maintain the verified window, burst limit, request weight, connection/message limits and current plan per profile. Unknown costs or limits block autonomous admission until bounded policy/verification exists. Lock applicable quota buckets in sorted key order using DB time. Charge the attempt atomically across per-IP, per-account and product/matching-engine limits before sending. Count ambiguous transmission conservatively. A provider 429/reset hint updates shared suspension; honor stated time units, exponential jitter and retry budget. Reserve separate capacity for protection, cancel and reconciliation where these share a venue limiter. Research and chart refresh cannot borrow the emergency reserve. Reserve itself is not a guarantee when an upstream service is unavailable.

Example planning fixture: capacity 100 weight/window, reserve 20, 76 used by ordinary work. Weight-5 archive repair waits. A weight-3 reconciliation is eligible if all other applicable buckets permit it. Never create a new per-tenant limiter to circumvent a venue-wide ceiling. Also enforce per-tenant demand caps and weighted round-robin scheduling within each eligible lane. Token leases/preallocation for high throughput require bounded aggregate issuance, durable accounting and measured need.

Use separate processes, pool limits and queues for live-feed ingestion, repair, indicators/strategy, protection, UI fanout and offline research. Cap outstanding observations/bytes, job age, page size and allocated buffers per partition. Apply backpressure first to historical scans and optional features. On loss-sensitive overflow mark GAP and resnapshot/repair; do not silently drop a tick and continue claiming complete coverage. Prioritize exits and account reconciliation ahead of entry evaluations. At aligned minute closes, compute a shared feature once per compatible key, enqueue idempotent bot tasks, skip expired signals with recorded reason. Protect per-account serialization independently of market-worker scaling.

**Operational acceptance.** Inject a synchronized 1,000-bot close, duplicate demand across two gateways, expired worker racing a successor, throttled REST repair, reconnect storm and one noisy research tenant. Measure distinct physical subscriptions, epoch rejects, source lag, watermark lag, oldest gap, queue age, buffer use, SQL lock time/IOPS, provider weights, protection latency and per-tenant fairness. Add data workers by partition with fixed total quota; compare before/after. D01 capacity objectives remain unmeasured. Keep PostgreSQL until measured queue churn, retained feed replay or fanout breaches a defined latency/cost budget after batching, indexing and retention tuning. A new transport or cache needs an ADR, recovery test and cost comparison.
