# F05-N04 — Competition capacity benchmark

## Integration and disposition

F05-A was verified documentation-only, merged and pushed to Predator `testing` at `03891c498b9cba79527f4534f8df18c20dd61fe3`. Remote ancestry includes audit `ed426f3806ea3a819e68617c9ccd60240fe5bece`. Capacity work branches from that latest fetched testing revision as `codex/verify-f05-n04-capacity`. Frontend is unchanged from paired audit baseline `78aaf3ea3cd972d421ab8c1e396083f911e99a5c`.

**Combined benchmark FAIL; competition capacity is not qualified.** Two complete executions admitted all 100 users, authenticated 100 idle sockets, enrolled/started/processed 100 PAPER wallets on separate authorized tenant anchors, and completed 3,000 successful REST reads under concurrent research. One of two concurrent research processes failed in each execution. Worker queue delays and multi-second protection/REST latencies expose limits on this host. No assertions, wallet limits, security controls, lease duration or financial logic were weakened. No production changes were made to fix the observed capacity failure.

## Reproduction and measurement

See [harness instructions](../../../integration/capacity/README.md). Actual command for each complete execution:

```sh
F03_PG_NATIVE=/dev/shm/f03ci-pg-native/package/native \
 timeout 300 bash integration/run-capacity.sh
node integration/capacity/summarize.mjs /dev/shm/capacity-result.json
```

Both complete runs returned nonzero and wrote results, intentionally retaining the combined failure. Fresh PostgreSQL provisioning/repeated migration/recovery rehearsal passed in each run; these are setup checks, not historical regression-suite repetitions. Native PostgreSQL 16.11, Node v24.22.3, Linux 6.18.64; shared cloud host AMD EPYC, cgroup **2 CPU cores, 8 GiB memory**. No paid infrastructure, Docker-volume changes, public endpoints or external orders. New temporary clusters were stopped by the runner's trap, not adopted from existing databases.

Actual executed harness files are identified by [SHA256 manifest](F05-N04/harness.sha256). [Run 1](F05-N04/run-1.json) used generic CLI error output; [run 2](F05-N04/run-2.json) uses the committed sanitized research wrapper and adds REST completion-window measurements. Both raw sampled resource/lock records and aggregate quantiles are retained. [Summary 1](F05-N04/run-1-summary.json), [summary 2](F05-N04/run-2-summary.json), and sanitized run logs are adjacent. Quantiles use sorted nearest-rank samples, not fitted distributions. No credentials, cookies, account tokens or response bodies are recorded.

### Exact load and important limitations

- 100 unique synthetic tenants, each with its own authorized member/anchor and **one** isolated PAPER wallet; existing maximum eight wallets per anchor remains untouched. 100 valid user sessions rotate through requests (approximately once per two seconds each), rather than claiming 100 simultaneously executing REST requests.
- Existing authenticated broker-selection GET/POST, CSRF, authorization and scoped projections; all bot orders/fills come from the existing BTCUSD mock tape and Trend Rider, not scripted financial facts. Four in-process worker runtimes with concurrency four. This tests 100 admitted/running bots queuing for workers, not 100 simultaneous strategy CPU executions or independent process scale-out.
- 100 protocol-correct authenticated WebSockets, with ping/pong and passive session checks, remain connected throughout both runs. Benchmark-only composition enables the existing stream permission and provides an **empty synthetic risk source**. There are no subscriptions or financial event fanout. Default demo composition has streams disabled/no producer: the preliminary probe's ticket denial is preserved in [demo-stream-denial.json](F05-N04/demo-stream-denial.json). No application permission or source was enabled to circumvent that default.
- Two separate-process CR-01 durable BACKTEST workloads run on BACKTEST DB concurrently with PAPER, sharing the PostgreSQL cluster and host CPU. No trading CPU reservation or research throttling is introduced. This is a resource-contention probe, not validated resource isolation.
- 50 GET board requests/s scheduled open-loop for 60 seconds, with a 15-second per-request deadline. Successful responses assert the caller sees only its own wallet. Responses are uncached authoritative scoped financial projections, not the P01 cached-read profile.
- Worker start lag is admission-to-worker-slot waiting measured from benchmark phase start. Pause-to-flat is API pause plus processing the next six synthetic cuts through confirmed protective fills. It is not real quote-arrival-to-protection latency, gap recovery SLA or a pure risk-evaluator microbenchmark.

## Measured results

| Metric | Run 1 | Run 2 |
|---|---:|---:|
| Authenticated sessions / bots / retained idle WS | 100 / 100 / 100 | 100 / 100 / 100 |
| Offered REST reads / successful HTTP 200 / HTTP errors | 3000 / 3000 / 0 | 3000 / 3000 / 0 |
| REST latency p50 / p95 / p99 | 3712.44 / 6919.69 / 7095.99 ms | 3530.03 / 4710.58 / 4820.12 ms |
| REST maximum | 7314.91 ms | 5004.44 ms |
| Scheduling lateness p95 / maximum | 32.65 / 106.12 ms | 34.49 / 162.06 ms |
| REST completion window | Not instrumented | 63.198 s |
| REST successful completions / completion-window seconds | Not measured separately | 47.47/s |
| Completed within 60-second offered window | Not instrumented | 2779 (46.32/s over that window) |
| Whole mixed-workload duration | 138.731 s | 133.186 s |
| Whole mixed-workload successful REST average | 21.62/s | 22.52/s |
| WS authentication p95 | 179.28 ms | See raw run 2 quantiles |
| Worker batch attempt p95 / p99 | 2240.35 / 3321.27 ms | 2272.18 / 3133.51 ms |
| Worker start queue lag p95 / maximum | 130844.56 / 135806.28 ms | 125670.40 / 130101.68 ms |
| Pause-to-confirmed-flat p50 / p95 / p99 | 1488.23 / 7575.74 / 8429.40 ms | 1464.60 / 4917.05 / 6149.94 ms |
| Pause-to-confirmed-flat maximum | 8894.43 ms | 6429.61 ms |
| Parent CPU user+system | 27.690 s | 27.063 s |
| Parent average CPU (one core = 100%) | 19.96% | 20.32% |
| Parent peak RSS | 368.04 MiB | 370.99 MiB |
| Observed PostgreSQL CPU tick-delta lower bound | 234.43 CPU-s | 222.82 CPU-s |
| PostgreSQL peak summed process RSS | 720.14 MiB | 773.39 MiB |
| Sampled maximum lock waiters / active DB sessions / connections | 3 / 10 / 16 | 2 / 9 / 17 |
| Sampling-query maximum response time | 41.97 ms | 88.49 ms |
| Parent event-loop p99 | 62.62 ms | 68.55 ms |
| Concurrent research outcomes | 1 success, 1 failure (generic CLI message) | 1 success, 1 failure (SQLSTATE 40001) |
| Non-loopback connection attempts | 0 | 0 |

The whole-workload throughput denominator includes worker/research drain after the offered REST window. It is **not** a measurement of sustained REST serving capacity by itself. Run 2 separately measures REST drain and offered-window completion, avoiding that ambiguity. Fifty requests/s was offered with measured schedule drift; fifty sustained successful completions/s at acceptable steady latency was not established. No P01 latency or availability objective is claimed passed.

Process CPU/RSS limitations: parent includes API, workers, load driver and instrumentation. PostgreSQL sampled `/proc` ticks use verified `CLK_TCK=100`; subtract first from maximum observation per cluster PID. Sampling omits startup/exit intervals and is a lower bound. RSS summed across PostgreSQL processes double-counts shared pages and is not unique physical memory. Research-process CPU/RSS was not separately quantified; other shared-host activity and sampling overhead were not controlled. Lock counts are one-second observations, not an exhaustive wait trace. The CPU demand is consistent with pressure near the two-core quota, but a causal latency bottleneck analysis is not proven by these samples alone.

## Financial and isolation checks

Both complete runs asserted:

- 100 authoritative wallet reports, each tenant seeing only its own wallet.
- 100 confirmed-flat wallets after pause/protection; four confirmed simulated fills per wallet.
- Exact final equity `3199.14936436` and fees `0.24024564` in every wallet; no binary floating-point accounting was introduced (floating point is used for elapsed-time metrics only).
- Zero nonconserving PAPER journals grouped by tenant/journal/currency across postings.
- No non-loopback transport attempts; BACKTEST and PAPER remain separate databases/roles. No LIVE or external adapter was enabled.

These checks do not establish exhaustive financial correctness for all markets, reconciliation corrections, shared venue accounts or the failed research run. Research exit status must not be suppressed just because PAPER journals reconcile.

## Failures, unsupported scenarios and next work

1. **Research failure — P1 capacity blocker.** Instrumented repeat reports SQLSTATE `40001`, with no known fixed failure category matched. The conflicting statement and retry phase were not captured. Do not label it a lease expiry: the existing STALE_REPLAY_FENCE uses a different explicit error category. Distinguish PostgreSQL serialization from application-raised version conflicts in a subsequent bounded diagnostic task; inspect replay initialization/claim/advance boundaries and account contention. Preserve retry bounds, account versions and fencing. No production retry or lease changes are authorized by this benchmark.
2. **Worker service delay — P1.** A four-slot drain delays later bot starts by over two minutes. This is insufficient evidence for timely 100-bot continuous supervision. Next measure separately scalable worker processes, per-account fairness and protection priority with research CPU/DB budgets. First choose a documented deadline rather than moving goalposts after observing results.
3. **REST latency — P1.** All reads succeed but multi-second p95 and backlog/drain mean the 50/s competition target remains unqualified. Profile SQL and auth/stream validation contention with bounded traces; compare a no-research baseline and controlled resource budgets before optimization. Preserve tenant, schema, financial and risk checks.
4. **WS event workload — missing capability/evidence.** This run qualifies only authenticated idle connection retention in a fixture composition. Production/demo bot risk producer, scoped subscriptions, snapshot/reconnect/cursor recovery and realistic event fanout require separate implementation/qualification and load evidence. Do not call the default demo WS-ready.
5. **Unmeasured:** heterogeneous four-family/five-category traffic; dated expiry/roll under load; long/short market PAPER; real provider quotas/data rights; hardware/browser responsiveness; pure risk p95; fully attributed research CPU/memory; long endurance; failover/worker-kill during load; active WS fanout/reconnect storms; independent service replica scaling; 1k/100k P01 targets and availability. Existing functional evidence is not substituted for these measurements.

The preliminary stream denial and a rejected WebSocket upgrade while the harness omitted `tradeastra.v1` were retained/explained as composition/protocol findings. The protocol was corrected in the harness; the server checks were not relaxed. The diagnostic repeat added observability and precise REST completion counters only; it did not retry failed research until success or alter acceptance assertions.

## Verification and release boundaries

`node --check` for the benchmark, research wrapper, fixture and summarizer, `bash -n integration/run-capacity.sh`, relative documentation links, `git diff --check` and the existing secret-safe scanner were used for changed-area verification. The two full load executions are the actual performance checks, not successful historical regression reruns. Harness/results are submitted for review; no independent review is claimed. CI capacity automation is not enabled. Existing application, contracts, SQL migrations, B09 fingerprint mechanism, wallet limits and LIVE containment are unchanged.

R21 is **partial: measured bounded profile, combined gate failed**. Production and competition capacity signoff remain open. This report records failures rather than lowering assertions or hiding unsupported scenarios. Exact served model, reasoning effort and session metadata are unavailable; capabilities used were local Git/shell, Node/HTTP/WebSocket, separate research processes and disposable native PostgreSQL. No subagents were used. Benchmark branch remains unmerged pending review.
