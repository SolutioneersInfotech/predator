# D01 · Capacity model and measurement plan

P01 §Scalability supplies the objectives. All rates, sizes, service times and mixes below are **unmeasured planning inputs**. They size a load generator and expose bottlenecks. No benchmark, provider quota verification or availability trial has been run for D01.

| Dimension | Initial objective | Long-term scenario |
|---|---:|---:|
| Concurrent authenticated users / sockets / active bots | 1,000 each | 100,000+ each |
| REST requests per second | 500 | 10,000+ |
| Cached read latency | p95 <100 ms | Reset by workload/region |
| Internal deterministic risk evaluation | p95 <20 ms | Reset under contention |
| Parallel backtests | 10 | Scale research independently |
| Monthly availability | 99.9% | 99.99% aspiration |

## Workload arithmetic

| Driver | Initial synthetic scenario and derived load | Scaling constraint to measure |
|---|---|---|
| REST | 80% reads, 15% bot/config commands, 5% historical run/status requests at 500/s gives 400/75/25 per second. With 75% of reads served from a valid cache, 100 read misses/s precede query fanout. At 10k/s same mix gives 2,000 read misses/s. | Test cold and warm cases separately. Measure auth, SQL pool wait and tail latency. Split authoritative account reads from cacheable public data. |
| Bot decisions | Assume one instrument/bot, one minute bars. 1,000/60 = 16.7 evaluations/s on average. A synchronized close can deliver 1,000 at once. At an assumed 2 ms CPU/evaluation this is 2 CPU-seconds per burst. Processing in one second at 60% utilization requires at least 4 effective cores before overhead. | At 100k bots the same burst needs 200 CPU-seconds. Measure feature reuse and queue age by instrument and strategy. Deadlines follow the strategy clock. Expired signals fail closed. |
| Risk and fills | Assume 5% of evaluations emit an intent. A 1,000-bot close gives 50 intents. Two fills per intent yields 100 fill transactions plus 50 reservation transactions, apart from submission, scheduler, audit and reconciliation work. | Compare 50 separate accounts with all intents contending on one account. Measure evaluator p95 separately from lock wait, total reservation latency and commit retries. Verify no overspend after every run. |
| Shared data | 100 eligible instrument feeds at 1 event/s yield 100 input events/s regardless of bot count sharing those entitlements. Polling 100 instruments once/min would need 1.67 calls/s before retry, pagination and backfill. | Separate quota groups for entitlements, venues and accounts. One noisy instrument or a market-open burst can dominate. Gap repair competes for upstream capacity. |
| WebSocket fanout | Assume five subscriptions/socket, one coalesced update/s, 300 bytes/update. At 1k sockets this is 5k deliveries/s and 1.5 MB/s of payload. At 100k sockets it is 500k/s and 150 MB/s before framing, TLS and replay. | Measure per-replica connections, buffers, event loop delay, egress and private-event backlog. Reconnect 1k clients over 10 s adds 100 authenticated snapshots/s. Test synchronized reconnect as well as jitter. |
| Historical footprint | 100 always-open series at minute frequency produce 144,000 bars/day. At an assumed compressed 100 bytes/bar this is 14.4 MB/day before manifests, revisions and backup. Session calendars reduce bar counts. Ticks can materially exceed this estimate. | Measure actual Parquet size, revisions, data rights, partition pruning and retention. Price storage plus retrieval and egress. |
| Research | Ten jobs each scanning 1M bars of 100 compressed bytes imply ~1 GB input per wave. At an assumed 512 MiB/job reserve 5 GiB just for jobs, plus process/OS/decode overhead. | Measure peak RSS, decoded bytes, CPU-seconds and scan bandwidth per job. Per-tenant scheduling, admission limits and dedicated compute cap contention. |
| Availability | In a 30-day month a time-based 99.9% target allows 43.2 minutes unavailable. 99.99% allows 4.32 minutes. | Define SLIs for successful eligible reads and timely durable control actions. Track deliberate safe rejection separately from infrastructure failure. Measure dependencies, failover and restore before committing to an SLO. |

**Provider limits.** Maintain a verified budget per venue, endpoint weight, account/IP, entitlement, window, stream and connection. Record source/version, burst, renewal cost and observed throttle behavior. A synthetic cap of 100 weighted units/min with 20 reserved for protection and reconciliation leaves 80 for routine work. A 100-call/min polling scenario already exceeds that budget at unit weight. Batch/stream where supported, coalesce demand or restrict eligible feeds. A distributed quota owner accounts across replicas, honors retry-after and pauses on uncertain limits. Unknown provider capabilities or costs block admission. No Delta or Upstox quota is inferred here.

## Scaling and validation

Size workers from measured arrival rate × CPU time / target utilization, then check P99 queue age against burst deadlines. Bound total database connections as the sum of replica count × per-role pool limit plus administration/replication headroom. Autoscaling cannot increase account-level write concurrency safely. Set separate budgets for trade/reconciliation and research at CPU, memory, database, I/O and provider boundaries. Reject or defer optional work before protected capacity is consumed.

| Phase | Experiment and evidence required | Decision after measurements |
|---|---|---|
| M0 local/CI | Synthetic seeded fixtures, isolated timing of auth, cached reads, risk and closed-bar replay. Capture correctness, machine class and baseline distributions. | Identify expensive steps and set comparable regression baselines. |
| First slice then competition | Ramp one instrument/one bot to five categories/four families, test synchronized closes, duplicate fills, tenant-denied subscriptions and one worker crash with 1 then 2 replicas. Add bounded research jobs while paper positions are open. | Demonstrate stable ledger/reservations, fenced restart, no tenant/mode crossover and documented queue age. Competition load evidence can precede R22. Record any missed target. |
| Initial production qualification | Step to 1k users/sockets/bots, 500 REST/s and 10 backtests simultaneously. Include warm/cold cache, 2× spike, noisy tenant, provider throttling, gateway restart, DB failover, lost venue response and an endurance run spanning a session. | Check P01 p95s, backlog recovery, graceful drain, per-account fairness, paired clean/overloaded invariant results and backup restore. Establish measured per-role replica/pool limits and accepted RPO/RTO. |
| High-scale exploration | Independently sweep sockets, ingest rate, bots, research and API toward the long-term targets before combining. Double only the bottleneck role with other resources held fixed. Report throughput gain, saturation and cost. | Repartition or evaluate a new infrastructure ADR only if profiling identifies a hard limit. Regional, provider and capital constraints can cap admitted workload below a CPU benchmark. |

For each run retain task/commit IDs, dataset and workload hashes, seeds, environment class, replicas/quotas, duration, traffic distribution, p50/p95/p99, error and stale responses, lock waits, queue/UNKNOWN ages, retries, CPU/RSS, IOPS, egress, estimated unit cost and invariant failures. Define latency from request acceptance to response for cached reads and from validated snapshot to decision for internal risk. Track full command-to-reservation and fill-to-visibility independently. Stop admission upon a tenant leak, duplicate financial effect, negative available reserve from double allocation, stale worker write or simulator access to a real adapter. A faster run with a violated invariant fails.
