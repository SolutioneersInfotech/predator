# D06-A · Deployment roles and isolation

The first deployable unit is the D05 synthetic crypto Trend Rider path with private BACKTEST replay and a distinct forward PAPER wallet. Deploy a versioned static BitbotUI bundle and Predator role-specific entry points from one backend release. One process can host several compatible simulation modules for the demo. Its permissions must equal the approved union for that mode. Research, public transport, broker egress, migration ownership and backup administration remain separate. Public access requires R01–R04 containment and isolation evidence. The existing application cannot be made eligible by changing its host. [D01 topology](D01-system-architecture.md) · [D02 account boundaries](D02-domain-model.md) · [D03 streams](D03-event-contracts.md) · [D05 composition roots](D05-execution-environment-isolation.md)

## Network paths and process boundaries

```mermaid
flowchart LR
  B[Browser] --> EDGE[One TLS origin per environment]
  EDGE --> WEB[Hashed static UI]
  EDGE --> API[Stateless application API]
  EDGE --> WS[Authenticated WS gateway]
  API --> PG[(Mode-specific operational PostgreSQL)]
  WS --> PG
  IN[Scoped ingest and normalization] --> FEED[Entitled observation stream and archive publisher]
  FEED --> ST[Incremental features and closed-bar strategy]
  FEED --> PR[Independent protection monitor]
  ST --> CO[Account coordinator with pure risk policy]
  PR --> CO
  CO --> PG
  PG --> EX[Fenced execution and reconciliation lanes]
  EX --> SIM[Internal simulator]
  EX --> PG
  FEED --> OBJ[(Versioned historical objects)]
  OBJ --> BT[BACKTEST research process]
  BT --> RDB[(Private BACKTEST database)]
  PG --> NO[Optional notification relay]
```

Arrows represent permitted data flow, including pull via durable jobs or authorized read ports. Each financial worker writes its own mode database via the D02 protocol. The simulator returns scoped receipts for that same account. A BACKTEST deployment repeats the simulation roles inside the research boundary. A future SANDBOX deployment replaces only the execution root with an allowlisted venue gateway. UI assets can share a digest across deployments. Cookies, caches, tickets, accounts and capabilities remain environment-scoped. Only the TLS edge accepts public connections. Serve API and socket paths on the same origin as the UI, even when the static bundle has a different upstream host. Cache only public immutable assets. Forward browser auth exclusively to the private backend origin. [D03 HTTP](D03-api-contracts.md) · [D05 order lifecycle](D05-execution-state-machines.md)

| Role and identity (prefix with stage and immutable mode where applicable) | Entrypoint, permissions and dependencies | Readiness condition and scaling unit |
|---|---|---|
| React delivery / edge | Read-only artifact by digest. Serve HTML, assets and D03 same-origin routes. UI discovers modes, brokers and data capabilities. | Asset manifest hash, TLS and route probe pass. Scale edge requests/bytes. D06-B owns renderer behavior. |
| Application API | Private Node HTTP process. Verified sessions, entitlement reads and command procedures on allowed database; no order transport. Per-mode API instances or trusted edge delegation with mode-bound downstream identity. | Compatible schema and auth verifier, database reachable, bounded pool, command admission health. Scale independent replicas by latency and saturation. |
| WS gateway | Private long-lived Node WS process. Validate D03 ticket/audience then scoped snapshot/replay and outbox reads. No financial writes except scoped session/ticket controls. | Can validate/revoke tickets and read committed cursor. Scale by connections, delivery age, buffers. Affinity optional. Reconnect uses cursor on any healthy replica. |
| Market ingestion | Read-only data grant per entitlement partition. Provider egress limited to qualified market-data routes. Normalize, deduplicate, fence feed cursor, publish permitted observations/segments. Synthetic source needs no network. | Check clock, lease, feed age per partition, spec and grant revision. Scale by feed keys within provider quota. |
| Strategy evaluator | Private durable job consumer. Closed-data feature access and checkpoint/decision writer only. | Correct input/version and watermark. Scale partitions across runs, deduplicate shared feature updates upstream. |
| Portfolio coordinator | Short transaction owner per canonical account. Revalidate risk from current locked snapshot, commit decisions/holds/intents/outbox. Use pure risk policy in-process. | Can acquire current account fence and required procedure grants. Scale across accounts; serialize same-account writes. |
| Risk/protective monitor | Independent high-priority subscription and job lane for mark/margin/fills; posts reduction demands to coordinator through the same policy. No venue write port. | Check maximum allowed observation age, queue capacity and fresh coverage for admitted accounts. Isolate slots/pool. Pause entries on uncovered exposure. |
| Execution | Fenced durable-submit worker reads funded intent and retains holds on ambiguity. Internal simulator root or independently qualified SANDBOX root per immutable mode. | Mode identity, approved factory, route tests, policy revision and eligible effect checked. Scale account shards within limiter and DB pool. |
| Reconciliation | Separate priority claim and connection budget. Reconcile scoped execution identities, quantities, balances and fees; write confirmed facts with ledger procedure. External reads only through the qualified profile. | Protected capacity, verified query/replay path and advancing cursor. Scale by account/provider. UNKNOWN never enables a second submit. |
| BACKTEST/research | Private replay process with injected clock, read-only authorized manifests, private wallet/experiment DB, memory/CPU/time quotas. Data analysis may write research outputs by run only. | Verify manifest/digest, rights, simulator profile, research DB mode and cancellation budget. Scale by admitted research jobs. |
| Notifications/optional | Consume authorized, redacted, committed outbox projection. Optional destination-specific delivery proxy with retry/dead letter. No financial grants, tenant payload in metric labels or broker egress. | Disabled unless configured. Relay backlog cannot gate ledger commit. Scale by notification lag. |
| Operational PostgreSQL | One database per mode, one writable primary per database. Non-owner roles per process. Private connection endpoint. Separate owner identity for approved migrations. | Mode row, schema window, primary/fencing, PITR and tested pool limits. Scale only after measuring lock/IO limits. |
| Research PostgreSQL and scratch | BACKTEST private compute/database, role, pool, volume quota and run namespaces. Scratch files expire by job policy. | Check free space, resource caps, owner isolation and recovery watermark. No foreign server link to an operational wallet. |
| Historical archive | Content-addressed Parquet segments, immutable manifests and separately restricted backup namespace. Publisher writes verified manifest last. Run reader has scoped read rights. | Verify versioned object/checksum, rights and retention on admission and restore. Scale bandwidth and batch reads independently. |

Cross-cutting processes include an OTLP collector with bounded buffers and redaction, a separately authorized migration job with no exchange egress, and scoped backup/export jobs allowed to reach only the backup destination. Credentials for control-plane deployment belong to the release authority. Images are digest-pinned and signed. The runtime cannot change the role manifest, network policy, artifacts, peer credentials or release gate.

## Stage topology

| Stage | Placement and boundary | Eligibility and operating profile |
|---|---|---|
| Local | Loopback edge and synthetic identity; private container networks, PostgreSQL and encrypted local fixtures where applicable. Separate PAPER and BACKTEST databases, roles, workers and storage. Internal-only worker networks. | Offline vertical slice. Reproduce from pinned fixtures and digests. |
| CI | Disposable per-job networks/databases and fixture archive; independent recording mock endpoint. Dependency/image retrieval in a separate build step. Test runner gets private networks only. | Destroy stack after report export. Test forged mode, redirects, stale lease and duplicate posting under failure. No external broker or reused operational data. |
| Competition | Prefer a single small host with enforced container/host isolation. Edge serves React, API and WS. Shared PAPER trading process may compose strategy/coordinator/simulator; protection/reconciliation get reserved slots, DB pool and priority. Run a capped BACKTEST process and separate PostgreSQL cluster/container and volume for it on the same host. One synthetic feed and local manifest archive plus independently stored encrypted backups. | Smoke trial of 25 users/sockets/bots, 10 REST/s, one research run. Four families/five labelled market categories only after slice parity. No HA commitment. If host isolation/restore, headroom or public security gates fail, run the same stack on isolated loopback for a supervised demo. |
| Restricted production beta | Managed containers with private role networks, separate research compute/DB, private managed PostgreSQL, object storage, KMS, collector and controlled deployment. Separate protected workers from ordinary entries. Initially PAPER or BACKTEST only. | Restricted users. Trial 250 users/sockets/bots, 100 REST/s, two research jobs. SANDBOX requires independent environment and approval. No LIVE. |
| Initial production | At least two edge/API/WS targets across failure domains as availability requires, independent strategy/coordination/protection/exec/reconciliation pools and bounded research. Multi-zone managed DB storage with single writer/failover, retained WAL/PITR, independently copied backups and tested restore. | P01 1k users/sockets/bots, 500 REST/s and ten research jobs are qualification targets. Verify loss of a zone, DB writer and worker before promotion. |
| Later scale | Independently increase the saturated pool. Shard subscription partitions by rights/product and financial work by account. Separate noisy tenants as measured. Retain one account writer. Consider multi-region reads or regional account ownership only with separately designed fencing/rights/recovery. | Long-term target unmeasured. Admission and measured platform costs govern capacity. [Capacity trials](D06-A-scalability-and-capacity.md) |

```mermaid
flowchart TB
  EDGE[Public TLS load balancer] --> AZ1[Private API and WS zone A]
  EDGE --> AZ2[Private API and WS zone B]
  AZ1 --> DB[(Mode database single writer)]
  AZ2 --> DB
  TP[Trade tasks private subnets no public IP] --> DB
  RP[Research tasks separate quota and identity] --> RD[(BACKTEST private database)]
  RP --> EP[Private archive read endpoint]
  MD[Market data ingress isolated identity] --> DP[Qualified read-only provider route]
  ST[Optional approved SANDBOX gateway] --> GP[Policy-enforcing sandbox egress proxy]
  GP --> SB[Approved testing API only]
```

Deployment stage and execution mode are independent axes. A production-hosted PAPER process still has an internal simulator and no venue egress. Partition public origins, API/WS audiences and deployment authorizations by stage and mode for privileged operations. Preserve D03 `/api/v1` and `/ws/v1`. A user changing mode selects a scoped view/deployment with a fresh grant. Bind leases, queues, audit topics, wallets and backup credentials to that database’s immutable mode. LIVE has no runtime identity, service, queue consumer, route, DB grant, KMS grant or public capability. [Security controls](D06-A-security-architecture.md)

## Runtime policy and rollout

Illustrative manifest for a single role. This is admission input to a future signed release manifest. A user-supplied environment string is never trusted. Inject role identity from the workload platform and validate all release assertions before admitting work.

```json
{
  "stage": "competition",
  "role": "execution",
  "executionMode": "PAPER",
  "workloadIdentity": "competition.paper.execution",
  "databaseAudience": "competition.paper",
  "allowedEntrypoint": "internal-simulator",
  "allowedPrivatePeers": ["paper-postgres", "local-telemetry"],
  "publicEgress": false,
  "externalExecutionAdapterBindings": [],
  "brokerSecretGrants": [],
  "acceptNewExposureDuringRecovery": false
}
```

For the low-cost host, trust only the maintained host OS and separate release administrator. Expose TLS edge alone. Place PAPER workers on an internal-only virtual network with scoped database/collector peers. BACKTEST uses a different network, DB, volumes and users. Deny host gateway, metadata, forwarding to the public interface, IPv4/IPv6, DNS tunneling and inter-mode traffic in host-controlled rules. Remove host networking, privileged mode, container socket mounts and network-admin capabilities. Pin permitted peer addresses/identities. Backup agent uses a restricted destination and no order client. In production use a private task ENI and private DB/object/registry/log endpoints. Block unapproved DNS resolution, omit internet default routes for simulator pools, and scope endpoint policies to resources and task roles. Separately govern image pulls by execution identity. Where a broker shares demo/production origins, an approved sandbox-only proxy enforces method, path, authority and mandatory demo selector before signing/sending. Deny direct shared-host routes and redirects. Exercise controls using synthetic destinations and recording transports before connecting any venue. [ECS task networking](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/security-network.html) · [Interface endpoints](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/vpc-endpoints.html)

1. **Bootstrap.** Verify signed image, contract hash, mode-specific deployment identity, network allowlist and backup recovery key. Provision dependencies only under separate authorization. Verify schema compatibility and immutable mode row. A one-off approved migration owns schema changes. Read-only health probes cannot mutate or acquire leases.
2. **Preflight.** Start storage, archive reader, telemetry, ingestion/fixture loader, recovery/protection and reconciliation before strategy or submit admission. Validate D02 journal, durable job epochs, cursors, model/config digests, outstanding obligations and coverage. Start API/WS with read-only/degraded status where safe. Every financial command still requires a fresh server-side check. Enable eligible simulation entries only when barriers pass. Route static/UI traffic after contract smoke checks.
3. **Health.** Liveness covers process event loop or worker heartbeat with a deadline. Readiness evaluates role dependencies in the table. Publish per-capability health separately from service liveness. A provider outage blocks affected entries and retains a healthy reconciliation lane. Do not restart a whole fleet because a feed is stale. Release acceptance checks include graceful WS reconnect and per-role protection age during rollout.
4. **Drain.** Remove target from listener rotation, stop new claims/entries, preserve protection on a healthy successor, flush leased work and checkpoints, and advance the durable epoch before old owner loses authority. A remaining ambiguous send goes to reconciliation with its full hold. Use bounded graceful deadlines below the platform kill timeout and demonstrate kill-at-each-boundary recovery. Never wait on network I/O while holding the account lock. After migration or failover keep entries paused until accurate inventory is reconciled. [Recovery procedure](D06-A-disaster-recovery.md) · [Release gates](D06-A-cicd-and-release.md)

Railway, Vercel, single-host and private managed-container trade-offs and budget assumptions are recorded in the [infrastructure cost comparison](D06-A-infrastructure-costs.md). Final region, private endpoint access and workload isolation require a provider check and measured tests on the selected plan.
