# D02 · Legacy migration and rollback

Scope covers the seven active Mongoose model declarations under Predator `src/models` at the D01-R baseline. The table maps schema declarations. Actual collections, deployment aliases, record counts, mode history and issuer mappings require authorized inventory. No production data was inspected.

| Legacy source | Canonical destination | Reuse, qualification and quarantine |
|---|---|---|
| user.model.ts lines 10–20 | tenant, member, member_role | Use _id for provenance and verified issuer + authId for membership. Email uniqueness is local to current model and cannot establish tenant ownership. Missing or conflicting subject mappings stay in restricted staging. |
| ExchangeCredential.ts lines 67–108 | account, connection, credential_ref | authId + exchange may identify a connection candidate. Its unique index cannot establish a canonical venue account or mode. Resolve aliases using separately verified account identifiers. Do not export ciphertext to evidence, unwrap legacy material during backfill or infer a sandbox identity from a URL. Owner containment and re-enrolment precede eligible new secret references. |
| BotModel.ts lines 27–75 | bot, strategy_config, budget (new approved policy) | Retain name as display metadata, verified owner and supported versioned strategy parameters. Resolve brokerId, symbol, timeframe, quantity and units against explicit registries. Mixed configuration needs schema validation. Preserve legacy status as provenance. Import desired stopped/runtime stopped. Quarantine Custom/implicit RSI and ambiguous quantity. Runtime inPosition/entryPrice and aggregate win counters cannot seed positions or cash. |
| DeltaProduct.ts lines 3–8 | instrument, contract_spec, capability | Product ID/symbol are lookup hints. D04 must verify environment, mappings, ticks, lots, multiplier, expiry, position mode and capability. A symbol alone cannot identify a contract revision. |
| TradeLog.ts lines 37–77 | Restricted legacy activity view and migration_map by default | Keep owner-scoped source ID, side, normalized date and displayable fields. Verify userId against issuer/subject, include manual botId=null. orderId is a reconciliation hint. Amount, price, pnl, closedAt and order type do not prove confirmed executions, fees, precision or mode. Never import rawResponse into general-purpose JSON. Promote only independently documented facts with stable execution keys. |
| SignalResult.ts lines 23–62 | Historical analysis view, optionally manifest/research inputs | Preserve verified analytical snapshots separately from closed-bar decisions. Require independent data entitlement, timezone, availability time and manifest before research qualification. Absent owner/provenance prevents sharing unless explicitly cleared as public content. |
| PlatformMetric.ts lines 3–18 | Legacy non-authoritative aggregate archive | Counts/P&L span unspecified accounts and periods. Rebuild per-scope projections from authoritative new facts. Archive only after privacy review. Do not distribute aggregate P&L across tenants. |

## Inventory and transfer

1. Rehearse with synthetic fixtures first. Future authorized inventory pins Mongo deployment, collection UUID/name, snapshot time and replay resume point. Normalize source key as deployment/collection identity plus original _id, never as free-floating ObjectId. Keep stable legacy-to-UUID mappings across retries, canonical digests and a per-batch manifest. For unresolved tenant ownership keep data in encrypted operator-only quarantine, outside runtime schemas. Never assign a default tenant or PAPER/LIVE mode.
2. Load references first, then membership/authority, eligible accounts/connections, valid bot configs and read projections. Record mapped, archive_only or quarantined for **every** source key. Retries upsert mapping by stable source key under one owner. Input digest changes require explicit superseding batch/version. Compare legacy numeric text/decimal representation, units and locale before converting. A binary number with ambiguous precision fails qualification. Deduplicate aliases only on verified provider/account identity.
3. Financial opening boundary is a signed, dated inventory of settled balances, positions per leg, cost basis, liabilities and open orders from an independently authorized source. Require timestamp and evidence hash. Identified cash becomes an opening journal with offset to external capital. Verified quantities/basis use opening_lot and corresponding confirmed value entries. Funds in one snapshot cannot be reintroduced by pre-boundary fills. Reconcile events exactly at boundary using venue sequence/cutoff. If basis/ownership/fees cannot be verified, preserve history as unknown, block financial onboarding and keep safe reads available. Existing aggregate wins or trade logs never substitute for missing fills.
4. Shadow *read-only* views by verified tenant with old safe endpoints behind a compatibility adapter. Return missing/unsupported state for absent fields. Compare metadata, counts and query output for a representative set including null bot IDs and unsupported strategies. Keep quarantined finances out of ledger/projections. Stage restricted discrepancy reports containing IDs/digests only in the authorized evidence store.
5. Pause legacy writers and bot loops for the migrating boundary, fence old workers, disable legacy submission, acquire a durable cutover generation and capture final snapshot/replay watermark. Apply bounded delta once, compare per-key counts/digests and financial invariants, verify all rows at cutoff accounted for and no pending ambiguity. Shift the sole write owner to PostgreSQL. No dual writes or fallback to legacy order routes. Keep rollback point and archive read access until signoff.
6. Before target writes, revert only verified safe read routing and discard failed staged batches under reviewed procedure. After target commits, stop admission, fence writers, preserve WAL/outbox/financial history and reconcile external facts. Prefer forward repair. Returning *writes* requires a lossless reverse mapping, frozen delta replay, matching checkpoints and independent approval. Where Mongo cannot represent fill allocations, journal or UNKNOWN states, keep PostgreSQL authoritative and restore safe legacy read access only. Resume a blocked account only after signoff on balances, open orders and risk.

## Validation queries and future acceptance

The future migration tool supplies restricted staging tables for the snapshot inventory, expected disposition and verified openings. They are transient reconciliation inputs, outside runtime DDL. The queries below use parameterized samples and must be run under authorized tenant context. Unowned records are reconciled separately by a restricted migration operator.

```sql
-- stage_expected(tenant_id,collection,legacy_id,source_digest), authorized tenant only.
SELECT coalesce(e.legacy_id,m.legacy_id) AS discrepancy
FROM (SELECT * FROM stage_expected WHERE tenant_id=$1) e
FULL JOIN (SELECT * FROM ta.migration_map WHERE tenant_id=$1) m
 USING(tenant_id,collection,legacy_id)
WHERE e.legacy_id IS NULL OR m.legacy_id IS NULL
   OR e.source_digest IS DISTINCT FROM m.source_digest;

SELECT collection,disposition,count(*) FROM ta.migration_map
WHERE tenant_id=$1 GROUP BY 1,2 ORDER BY 1,2;

-- Check typed links for records promoted to bots. Repeat for each mapped target type.
SELECT m.legacy_id FROM ta.migration_map m
LEFT JOIN ta.bot b ON b.tenant_id=m.tenant_id AND b.bot_id=m.target_id
WHERE m.tenant_id=$1 AND m.target_type='bot' AND m.disposition='mapped' AND b.bot_id IS NULL;

-- At the opening cutoff, before admitting new commands.
WITH actual AS (
 SELECT tenant_id,account_id,ccy,book,sum(delta) AS balance
 FROM ta.posting JOIN ta.journal USING(tenant_id,account_id,journal_id)
 WHERE tenant_id=$1 AND kind='opening' AND book IN ('available','reserved','collateral','inventory')
 GROUP BY 1,2,3,4
)
SELECT tenant_id,account_id,ccy,book FROM actual
FULL JOIN (SELECT * FROM stage_verified_openings WHERE tenant_id=$1) expected
 USING(tenant_id,account_id,ccy,book)
WHERE actual.balance IS DISTINCT FROM expected.balance;
```

Acceptance requires zero unexplained discrepancies, reason and owner for each quarantine, independent quantity/leg/basis reconciliation, deterministic results after restart at each batch boundary, and proof that duplicate source replay cannot reopen a bot or duplicate an opening. Inject missing issuer, shared broker aliases, ambiguous mode, malformed mixed config, negative futures price, absent fees, nullable botId, duplicate external ID and failure after the final snapshot. Verify both clean cutover and safe-read rollback without activating any order adapter.
