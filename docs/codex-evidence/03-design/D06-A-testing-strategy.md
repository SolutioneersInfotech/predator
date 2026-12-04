# D06-A · Automated verification and release evidence

The first testable slice is one synthetic crypto instrument, one pinned Trend Rider version, one causal replay and a separately created forward PAPER account. Its acceptance trace ends with confirmed simulated fills, balanced postings, a protective exit and restart. Additional profiles draw on the same D05 oracle. A gate applies to features offered in a given release. A candidate with an unimplemented suite stays unavailable. Preserve its fixture in the mapping and publish its pending status. At the audited baseline Predator's package test command is a failing placeholder and BitbotUI has no package test command. These test paths and jobs are implementation targets. D05 ran offline reference checks. [Qualification and D05 verification](D05-qualification-protocol.md) · [Roadmap gates](../02-plan/P03-dependencies.json)

## Test process and boundaries

Run pure tests first with an injected clock, canonical decimal strings, integer lots, pinned time-zone/calendar data, controlled random draws and immutable synthetic inputs. Supply only fixture inputs to the subject. Compare outputs against a read-only oracle owned by an independent reviewer. Never regenerate expected results from the implementation under test. A change to feature semantics, cost model or expected value requires its own version, rationale and independent review. Include baseline and proposed versions in parity tests.

Start ephemeral local PostgreSQL at the pinned production major with separate BACKTEST, PAPER and test SANDBOX databases, workload roles, independent pools and a private archive fixture. CI has no LIVE database, adapter, worker or provider egress. Use the release's real migrations and actual role grants. PostgreSQL integration jobs issue independent concurrent transactions on distinct physical connections. Barriers at named state transitions provide repeatable schedules. An in-memory repository is suitable for pure decisions; DB jobs establish serialization, privileges and durability. Pin worker and browser versions. Install/download dependencies in a separate preparation stage before running the isolated suite.

### Test hierarchy

| Layer / roadmap ownership | Exercise | Required result and evidence |
|---|---|---|
| Unit and legacy behavior · R03/R07/R13 | Table-driven indicators, validation, decision timing, regime thresholds, warmup and unit boundaries. Inject unknown data, known zero, and negative qualified futures prices. | Named legacy versions reproduce recorded outputs. Standardized versions match their own vectors. Strategy modules import only permitted core ports. |
| Golden and property · R05/R09–R15 | Run the mapped D05 cases. Add seeded generators for input windows, chunking, corrections and cost/lot allocation. Shrink failures, persist seed and minimal sanitized case. Compare incremental vs independently recomputed full window. | Exact declared precision and missing masks. Parent quantity/fees equal children plus unattributed residuals. Every journal balances **per native currency**. Duplicates preserve balances and projection versions as specified. |
| Contract · R03/R06/R17 | Validate D03 examples and counterexamples against pinned schemas, every enabled OpenAPI operation, status, tenant scope and WebSocket event variant. Compile the generated TypeScript consumer. Exercise old and proposed clients on new server and deployment rollback pairing. | Approved additive compatibility or coordinated version change. Reject invalid payloads, unsupported mode/strategy and scope mismatch at runtime. Semantic authorization and error shapes get behavioral tests. [D03 contract fixtures](D03-contract-fixtures.md) |
| PostgreSQL, transactions and financial posting · R05/R09/R10/R12 | Apply each slice migration in sequence. Test constraints, native decimals, FIFO, reservation spend/release, transactional outbox, dedup IDs, late fills, selective RLS and leases with two concurrent writers. Exercise rollback, commit ambiguity and failover. | After each step reconcile balanced journals, available funds, held funds, attributed lots, pending obligations and cursor order. Deduplicated work has one financial effect. Capture SQLSTATE, row counts and scoped invariant totals using synthetic IDs. [Transaction protocols](D02-transactions-and-concurrency.md) |
| Replay, simulator and broker mocks · R07/R08/R11/R13–R15 | Use a D04 immutable manifest, point-in-time revisions, seed and simulated clock. Compare uninterrupted vs resumed runs with batch size and worker-count permutations. Contract-test normalizer, acknowledgement, rejection, partials, cancel, unsupported lookup and scoped rate limit in an in-process venue. | Semantic decision, event and posting digests agree after removing run-specific transport identifiers. Future observations never change earlier decisions. Tested mock grants concern only recorded local behavior. [D04 conformance](D04-adapter-conformance.md) |
| Security and WebSocket isolation · R01–R04/R11 | Matrix of anonymous, owner, same-tenant ungranted account, other tenant, revoked and expired sessions. Test principal on read, mutate, snapshot, subscription, reconnect and replay. Include CSRF/Origin, cache keys, parameter validation and request/queue bounds. | Zero unauthorized private rows, frames, jobs, bookings or external attempts. Blanket rejection must fail a paired authorized fixture. Logs/traces/artifacts contain no synthetic sensitive-data sentinels. [D03 WebSocket protocol](D03-event-contracts.md) |
| Fault injection and end-to-end · R09–R15/R17/R19 | Reset workers at commit/send/ACK/fill checkpoints. Pause entry during a close burst. Drive public app entry points through a synthetic login and discovery, bot creation, preview/confirm/start, risk, PAPER partials, restart, reconciliation and scoped UI update. | Same client request yields one operation. Frontend displays mode, provenance, unknown/partial and final states faithfully. Flight recorder reconstructs cut through posting even if telemetry export stalls. E2E captures sanitized operation IDs and database/transport counters. |
| Frontend regressions · R06/R17/R18 | Browser and component harness with generated client + mock feed. Check responsive keyboard flow, focus, loading/error/stale/known-zero states, disconnect/replay, tenant switch, logout cleanup and accessible chart data. Count subscriptions before/after navigation. | Classic remains usable. Shared frame input, indicator visibility and viewport survive a renderer switch when both implementations exist. Versioned chart input assertion is mapped below. D06-B owns renderer evaluation, screenshot baselines, flags and visual approvals. |
| Load and admission · R19/R21 | Isolated synthetic k6/API/socket and deterministic bot burst harness; simultaneous hot-account risk, protection and capped research workloads. Record cold/warm, steady/burst/drain, samples and failed requests. | Use the phased [capacity protocol](D06-A-scalability-and-capacity.md). Report p95s with raw denominators and workload distribution. A financial or isolation failure fails the run regardless of speed. |
| Migration and restore · R05/R19/R20 | Seed synthetic legacy documents, including absent identity/units, duplicates and partial execution. Migrate twice, compare reconciliation/quarantine; run old/new readers through expand/contract. Restore one disposable backup plus WAL and replay outbox with old worker fenced. | One authoritative writer, zero invented balances or duplicate effects. Missing critical values stay quarantined. Compare ordered journal/manifest digests, counts and measured RPO/RTO; block admission with ANY unresolved external obligation. [Migration](D02-migration-plan.md) · [DR acceptance](D06-A-disaster-recovery.md) |

## D05 fixture routing

The following JSON is the authoritative case-to-suite mapping for fixture pack D05.1. The file paths are proposed implementation entry points relative to the named repository. Publish the exact Predator fixture bytes as a versioned test artifact for BitbotUI. The consuming job verifies the pinned SHA-256 before parsing. A fixture has one primary suite. Concurrency, security and E2E jobs can additionally replay the same fixture without changing ownership. [Source fixture pack](D05-golden-vectors.json)

```json
{
  "source": "D05-golden-vectors.json",
  "version": "D05.1",
  "sha256": "e770246da20a5a381c29138eff4982ce91fa8c67a100e91d143c6f2f83162f8e",
  "suites": [
    {
      "suite": "features",
      "domain": "feature",
      "repository": "Predator",
      "path": "test/quant/features.test.ts",
      "owner": "R13",
      "vectorIds": [
        "feature-ema-legacy-seed",
        "feature-rsi-flat",
        "feature-macd-init",
        "feature-wilder-adx-atr",
        "feature-rolling-parity",
        "feature-donchian-prior",
        "feature-price-returns-vol",
        "feature-negative-futures-domain",
        "feature-volume-and-vwap",
        "feature-relative-regime-drawdown",
        "feature-gap-reset",
        "feature-late-revision"
      ]
    },
    {
      "suite": "strategy",
      "domain": "strategy",
      "repository": "Predator",
      "path": "test/quant/strategies.test.ts",
      "owner": "R13",
      "vectorIds": [
        "candidate-CR-01",
        "candidate-CR-04",
        "candidate-MT-02",
        "candidate-OI-05",
        "candidate-IN-05",
        "candidate-SP-02",
        "candidate-CR-08",
        "candidate-MT-09"
      ]
    },
    {
      "suite": "renderer-input",
      "domain": "chart",
      "repository": "BitbotUI",
      "path": "client/test/chart/frame-contract.test.ts",
      "owner": "R17",
      "vectorIds": [
        "chart-renderer-same-frame"
      ]
    },
    {
      "suite": "replay-paper",
      "domain": "simulation",
      "repository": "Predator",
      "path": "test/simulation/replay-paper.test.ts",
      "owner": "R14/R15",
      "vectorIds": [
        "sim-causal-activation",
        "sim-gap-revision",
        "sim-ambiguous-bar",
        "sim-partial-limit",
        "sim-paper-ledger-recovery",
        "sim-negative-linear-settlement",
        "sim-queue-ahead",
        "sim-tif-atomicity",
        "sim-counter-draw"
      ]
    },
    {
      "suite": "risk-admission",
      "domain": "risk",
      "repository": "Predator",
      "path": "test/risk/admission.test.ts",
      "owner": "R10",
      "vectorIds": [
        "risk-hedged-gross",
        "risk-unit-mismatch",
        "risk-pending-exposure-envelope",
        "risk-trade-loss-size",
        "risk-unavailable-fx",
        "risk-drawdown-flow-adjusted"
      ]
    },
    {
      "suite": "account-allocation",
      "domain": "portfolio",
      "repository": "Predator",
      "path": "test/portfolio/allocations.test.ts",
      "owner": "R10/R12",
      "vectorIds": [
        "risk-same-cut-reservations",
        "risk-distinct-cuts-retain-holds",
        "risk-opposing-netted-flat",
        "risk-fee-attribution-replay",
        "risk-fee-rebate-residual",
        "risk-negative-linear-settlement",
        "risk-open-external-unknown"
      ]
    },
    {
      "suite": "protection",
      "domain": "protection",
      "repository": "Predator",
      "path": "test/risk/protection.test.ts",
      "owner": "R10/R12",
      "vectorIds": [
        "risk-protective-manual-race",
        "risk-partial-booking-pending",
        "risk-trailing-stop-cross"
      ]
    },
    {
      "suite": "order-lifecycle",
      "domain": "execution",
      "repository": "Predator",
      "path": "test/execution/lifecycle.test.ts",
      "owner": "R09",
      "vectorIds": [
        "execution-dedup-decision-and-intent",
        "execution-conflicting-decision",
        "execution-stale-worker",
        "execution-lost-ack-restart",
        "execution-fill-before-ack",
        "execution-cancel-with-late-fill",
        "execution-expired-after-approval",
        "execution-pause-after-dispatch"
      ]
    },
    {
      "suite": "mode-isolation",
      "domain": "environment",
      "repository": "Predator",
      "path": "test/security/mode-isolation.test.ts",
      "owner": "R11",
      "vectorIds": [
        "ENV-MODE",
        "ENV-ENDPOINT",
        "ENV-CREDENTIAL",
        "ENV-CAPABILITY",
        "ENV-LIVE",
        "ENV-SHARED-HOST",
        "ENV-UNAVAILABLE",
        "ENV-DATA-SCOPE",
        "ENV-TENANT",
        "ENV-PAPER",
        "ENV-PROMOTE",
        "ENV-REGISTER",
        "ENV-PROFILE-SIMULATION"
      ]
    }
  ]
}
```

### Implementation runner

For every mapped ID, the suite entry point registers a separately named test. Validate the case-specific input before dispatch, project every key in its expected object from the actual result, then compare recursively. Array order, cardinality, booleans, nulls, reason codes and known zeros are significant. Compare exact decimal values with the D02/D05 rules and the specified display precision where the fixture requests it. Serialize canonical hashes exactly as each fixture specifies. Do not use a global epsilon, local time or nondeterministic ID generator. A missing asserted field fails. Reject unused IDs, unrecognized stages and silent skips.

```ts
for (const id of suite.vectorIds) {
  test(id, async () => {
    const row = approvedPack.singleCase(id)
    const context = await isolatedContext(suite, row.inputs)
    try {
      const result = await drivers[suite.suite](context, structuredClone(row.inputs))
      assertExpectedProjection(result, row.expected, row.id)
      context.transport.assertNoUnauthorizedAttempts()
    } finally {
      await context.dispose()
    }
  })
}
```

The driver receives inputs only. Expected values, digest and mapping belong to the test runner. Start with the selected R-task slice and list unimplemented IDs as pending in the evidence manifest. An enabled feature with a pending, skipped, flaky or failed required case blocks its gate. Count registered, executed, passed, failed, skipped and pending IDs separately. A pending case cannot make a denominator smaller in the coverage report.

| Driver | Subject under test and additional observations |
|---|---|
| features / strategy | Feed ordered points into registered versioned calculations with a fake clock; checkpoint and restore on named events. Pass supplied feature/position snapshots to the selected candidate evaluator. Assert signed target or NO_TRADE reason. Add prefix-perturbation and replay-after-revision properties to prevent look-ahead. |
| renderer-input | Use two instrumented presentation adapters over the same frozen frame. Capture canonical hashes at each switch, state, zero/missing lanes, candle counts and subscription/compute counts. Exercise real renderer parity as D06-B defines the second renderer. |
| replay-paper | Drive the same strategy/simulator ports with strictly increasing availability cuts; inject liquidity, fees, reservation state and stable execution IDs. Compare fills, wallet and restart state. Hold scenario replay and forward observations in distinct accounts. |
| account-allocation / risk-admission / protection | Start from the same scoped snapshot on every run. Inject orders/holds/limits, account cuts and observed trigger basis. Assert admitted lots, reason, fee residuals, FIFO and holds per beneficiary; repeat with real D02 transactions in the integration job. |
| order-lifecycle | Drive event arrays in recorded order through the real command state machine, controlled lease clock and recording venue. Count dispatch tickets, adapter attempts, confirmed execution identities and durable ledger postings separately. Repeat interrupted transitions against PostgreSQL. |
| mode-isolation | Exercise the composition root, server grant and route selector. Mock only the credential and transport edges. Test scoped DB access through real runtime roles. Count credential lookups, adapter constructions, attempted sends and delivered mock receipts. Include discovery and concurrent mock profile registration. |

### Failure injections and exact oracles

| Injection point | Required assertions |
|---|---|
| Two connections read the same free cash, two workers request reservations for aliases of one canonical account | Hold both at the evaluation barrier, release competing commits, retry bounded serialization failures with the same command keys. Combined grant stays within posted available cash and policy. Reversed arrival order respects sealed-cut deterministic priorities. |
| Crash after marking submitting; mock acceptance followed by lost ACK; inconclusive lookup; successor attempts dispatch | At most one mock submission for that ticket, UNKNOWN visible, hold preserved and a reconcile job exists. In the D05 lost-ACK fixture there is one send, 20.00 held, 80.00 free and zero confirmed lots at this cut. Restart cannot treat timeout as rejection. |
| Old owner survives lease loss, or entry deadline/pause changes after approval | A stale fence cannot dispatch or mutate financial state. A committed in-flight send stays subject to reconciliation. Expired unsent work releases exactly its hold once. Protection and reconciliation continue after entry pause. |
| Partial fill duplicated then late cancel/ACK, closure with missing fill, conflicting payload on a reused execution ID | No double posting. Compare cumulative lots against unique executions. Keep unresolved residual hold; conflicting content opens a case. Later definitive facts are applied exactly once with a compensating correction if required. |
| Profit tier, manual reduction and stop arrive on same confirmed remainder | Concurrent allocations cannot sell more than the confirmed free lots. Assert residual coverage after partial fill. Permit shared stop/target capacity only for a qualified atomic group. |
| Stale market feed, revision or missing FX; correction after a decision | New exposure refused on unsafe inputs, historical decision coalesced once; persist degradation, outstanding risk and recovery cursor. Never synthesize a mark/fill. |
| Two tenants reuse visible IDs; pool returns a connection after failure; account role revoked mid-WebSocket replay | Alternate A/B transactions on that connection including an intentional rollback. Unset context yields no private records. Cursor/ticket cannot cross tenant/account/mode or revive revoked grant. Inspect actual delivered frames plus outbox/snapshot content. Preserve authorized read after reauthentication. |
| PAPER with external route descriptor, SANDBOX/LIVE mismatch in command/credential/profile or shared host with missing selector; unsupported fallback; injected clock/config promotion | No broker endpoint contacted, no production adapter registration, no state mutation granting LIVE. Report individual denial reason. Check risk, credential, route and transport boundaries independently. |
| Post-commit wakeup lost; outbox delivered twice; archive partition missing at restore | DB catch-up replays from scoped cursor, deduplicates projections. Missing immutable data keeps affected run blocked. Keep external obligations fenced until reconciled. |

**Recording transport proof.** In tests, route any attempted broker operation to a local collector that records only operation category, synthetic scope, destination classification and granted/denied outcome. Count calls *before* the simulated send. Wire every HTTP, WS and SDK transport through the instrumented boundary, and assert simulator builds cannot import external submit adapters or resolve execution credentials. A test-network policy independently denies external traffic and records denied attempts. Allow only explicitly named local fixtures, browser origin and disposable DB. Each negative case asserts zero unauthorized intents sent to a mock broker, zero broker-transport attempts past the policy boundary and zero unexpected network attempts. The deliberately instrumented denial branch separately counts rejected command proposals; those never reach broker transport. A positive control with a qualified fictitious SANDBOX profile must cause exactly one recorded local operation, proving the collector is attached. LIVE cannot start even with the positive control's mock grants. No CI jobs require broker accounts.

## Runs, ownership and evidence

At PR time run impacted unit, property, schema/contract, DB migration, scoped integration and protected smoke suites. Both consumer/provider contract checks are mandatory for contract changes. Run deterministic fault schedules in PRs touching risk, accounting, lifecycle and isolation. Repeat a larger seeded schedule nightly and during promotion with the same pinned stack. A deliberate broken invariant in a disposable harness self-test must produce a failing result. Scheduled capacity and recovery trials use isolated disposable environments, mock providers, explicit budgets and release-matched images. A flaky critical test remains a failure pending diagnosis. Record all attempts, including the first failed seed.

Publish a sanitized manifest per run with test ID/suite, both Git SHAs where applicable, D03 contract digest, D05 pack digest, image/DB versions, mode, scenario seed, dataset revision, summary assertions, status, duration, first failing invariant, artifacts and independent reviewer. Keep sensitive diagnostics in restricted storage. Reviewers for security/tenant checks and financial/risk/execution checks must be independent of the author. Summarize findings and signed disposition per applicable gate. Go-live, entitlement, commercial approval and empirical performance require separate evidence. [Release gates](D06-A-cicd-and-release.md) · [Research gates](D05-qualification-protocol.md)

### Offline mapping verification

From Predator's root, this check reads only design documents. The source hash pins the exact D05 pack used for D06-A. A future fixture revision requires an explicit mapping diff. No proposed application suite was executed for this design.

```python
import hashlib
import json
import re
from pathlib import Path

design = Path("docs/codex-evidence/03-design")
document = (design / "D06-A-testing-strategy.md").read_text()
mapping = json.loads(re.search(r"^```json\n(.*?)\n```$", document, re.M | re.S)[1])
source = (design / mapping["source"]).read_bytes()
assert hashlib.sha256(source).hexdigest() == mapping["sha256"]
pack = json.loads(source)
assert pack["version"] == mapping["version"]
expected = {case["id"]: case["domain"] for case in pack["vectors"]}
seen = {}
for suite in mapping["suites"]:
    for key in suite["vectorIds"]:
        assert key not in seen and expected[key] == suite["domain"]
        seen[key] = suite["suite"]
assert len(expected) == len(pack["vectors"]) == len(seen) == 67
assert set(expected) == set(seen)
assert len({item["path"] for item in mapping["suites"]}) == 9
print("67 unique D05 cases assigned to nine suites")
```
