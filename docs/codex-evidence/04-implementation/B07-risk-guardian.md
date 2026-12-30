# B07 · Risk Guardian and portfolio coordination

Baseline `79ab798baf81dc26f2b211ff17bb0b7b6e5eddbf`. Implementation `daf9937040a0bb02bd2543285aa7832a2dc379c4` on `codex/build-b07-risk-guardian`.

## First-slice boundary

- The pure guardian consumes immutable, scoped B06 targets, effective policy, account facts, the posted ledger position and an injected clock. It validates decision identity, authorization, age, units, valuation, stress costs and position attribution. It enforces settled capital, gross/size/concentration, per-trade and remaining stress-loss budgets, cash-flow-adjusted daily loss, and unit-NAV drawdown.
- The coordinator subtracts confirmed attribution and signed committed remainders from requested total targets. Only confirmed free attributed lots support a reduction. UNKNOWN, unresolved attribution and stale safety facts defer the batch or affected action. An entry pause leaves independently verified, policy-permitted protection eligible. The bound applies to a ready synthetic account with a risk latch. B03 account state `paused` still fences the entire storage path.
- Same-cut competing buys share exact cash, size, gross and loss ratios. Whole lots use descending fractional remainder and immutable bot ID. A conservative cent ceiling per lot can leave residual cash unused. Expected sale proceeds never finance another candidate. The first slice binds one netted USD synthetic spot product and one homogeneous cost profile.
- Migration 006 uses B03 account locks and a separate local role for each mode. A scoped transaction checks request identity, account version, owned bot, posted cash, and confirmed exit inventory. It stores staged decisions and immutable holds with balanced cash postings, audit and outbox. Existing holds persist through retries and uncertainty. The routine trusts risk facts from the dedicated admission process while checking the ledger and ownership independently. No new route or automatic account-fact source is enabled.
- The internal result carries status, reason, allocations, policy revision and snapshot hash. The v1 `RiskDecision` projection maps approved/reduced to `allowed=true` and denied/deferred to `allowed=false`, retaining reason and evidence. A missing policy has no valid v1 projection. Staging creates no intent, order, submission job or dispatchable reservation. B01 containment remains in effect. LIVE remains disabled.

## Verification

- **Local** 70 offline tests, 15 disposable PostgreSQL tests, typecheck, build, frozen contract and client drift checks, and build-output secret scans passed. PostgreSQL verified migration rehearsal, concurrent winners, idempotent replay, account-version rejection, rollback, posted conservation, cross-scope denial, and a persisted loss latch.
- **Golden projections** D05 same-cut/different-cut cash, opposing demands, loss cap, unit and FX rejection, cash-flow-adjusted daily loss, pending exposure and unreconciled attribution. Additional boundary checks cover stale facts, paused entries, protective reductions, cent ceiling and fractional allocation.
- **Independent review** 508 exact-rational allocation cases, demand-order and concentration boundary checks, and 13 lifecycle/scope checks passed. Review identified premature rounding of resource ratios and a transferable strategy decision ID. Regressions cover both fixes. The ordinary operational login cannot call the staged routines.
- **Hosted** Both workflows passed at the implementation SHA. [Contract foundation](https://github.com/SolutioneersInfotech/predator/actions/runs/47617192685) · [PostgreSQL foundation](https://github.com/SolutioneersInfotech/predator/actions/runs/47617192596)

The [database setup](../../../db/README.md) and [PostgreSQL CI workflow](../../../.github/workflows/postgres-foundation.yml) describe disposable role enrollment and the integration suite.

## Deferred

R10 remains partial behind R09. Durable attribution and a positive persisted exit reservation against confirmed fills remain unverified. The database test verifies refusal without supporting inventory. Reliable policy and fact sourcing, release/consumption of staged holds, authorized pause reset, actual protective execution and the B08 dispatch boundary remain open.
