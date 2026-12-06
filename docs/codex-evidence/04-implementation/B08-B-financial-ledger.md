# B08-B confirmed fill accounting

Baseline `14a0c4087227ec779c0a6da19438bf3cbe62f2cf`. Branch `codex/build-b08b-financial-ledger`. Implementation commit `b06ecfa4efa51f5e07ad91fb03ed244250ee36b2`. R09/R10/R12 remain partial.

## Delivered

Migration 008 adds immutable accounting receipts, raw/settled allocation basis, completeness evidence, quarantine and audited stage recovery. It reuses B03 fills, native fees, allocations, FIFO lots/matches, positions, journals, postings and scoped account locks. TypeScript exposes the internal observation/projection ports and B07 protective admission profile. Frozen canonical contracts and their digest are unchanged.

- A correlated execution needs identity, lots, tick price, effective time and explicit complete USD fee evidence, including an explicit zero charge. Compatible B08-A economic facts can acquire fees later. Canonical execution identity deduplicates booking and fee enrichment. Conflicts retain observations and freeze affected activity. Chronologically earlier effective facts, unsupported currencies/corrections, limit violations and reserve shortfalls stay quarantined for supervised reconciliation.
- Fill, child allocation, fee allocation, opening/closing FIFO, position, reservation consumption, balanced journals, receipt, audit and outbox share one serializable account transaction. ACK/status observations cannot create fills or regress confirmed quantity. Full execution quantity alone leaves terminal reconciliation work active.
- Cumulative weighted-fair whole-lot awards use exact integer comparisons and stable bot identity. Native fee cents use exact quotient/remainder and preserve charge/rebate totals. Parent cumulative gross settles half-even to cents. Each deterministic lot award carries its incremental settlement cents to its child. Raw notional and settled basis remain separately recorded. This defines the bounded synthetic USD immediate-settlement profile.
- FIFO uses owned, same-spec, ledger-proven opening lots. Partial closes derive the remaining rounded basis from the original settled basis and original lot count, so splitting closes preserves the residual. Exact rational half-even helpers avoid a division approximation at ties. Matches record consumed basis and gross realized P&L.
- Current projection returns settled cash, reserved cash, lots, basis, gross realized and fees. Marked equity counts inventory exit value once. Valuation explicitly reports fresh/stale/missing/incomplete and uses null for unavailable unrealized P&L/equity. It rejects unsupported mark provenance and gates cuts preceding booked execution facts. It is a current account snapshot with a valuation cut, not historical ledger reconstruction.
- Protective reductions reuse B07 evaluation and bind to durable exit-lot reservations. Independent SQL checks enforce free attributed inventory, effective policy, owner, scope and expiry. Real paused accounts allow policy-authorized protection. Rejection, verified unsent expiry and complete terminal evidence release only the appropriate unused obligation. Another bot's attributed lots cannot support a close.
- Legacy recovery is risk-role-only and audited. Under the account lock it requires an existing staged decision with no bound intent and no account discrepancy. B01's external default-deny boundary and the original B07 non-dispatchable design provide the local no-send proof. It reverses only unrecovered immutable local holds once. Any bound or ambiguous obligation requires its own order reconciliation. Recovered stages cannot bind later.

## Internal observation examples

The fields below extend the internal execution port. They do not advertise an external provider capability.

```json
{
  "kind": "execution",
  "mode": "PAPER",
  "clientId": "persisted-synthetic-client-id",
  "specId": "pinned-synthetic-spec-id",
  "eventId": "observation-1",
  "executionId": "execution-1",
  "lots": "2",
  "price": "10000",
  "occurredAt": 8726400001,
  "feesComplete": true,
  "fees": [{"ccy": "USD", "charge": "0.20"}]
}
```

A terminal observation additionally carries state filled/canceled, cumulativeLots, the complete executionIds set, feesComplete=true and quiesced=true. These assertions come only from the trusted recording-fixture boundary. Finality must match all canonical raw executions and booked receipts. An early incomplete terminal candidate retains holds and permits later matching fee completion. An accepted terminal followed by new contradictory facts freezes activity for reconciliation.

## Actual local verification

| Command/check | Result |
|---|---|
| npm test | 70 passed, including B01–B08-A regressions |
| npm exec -- tsc --noEmit | Passed |
| npm run build | Passed |
| node scripts/check-generation.mjs ../BitbotUI/client/src/api/canonical.generated.ts | Passed canonical and frontend digest/drift checks |
| python3 scripts/scan-secrets.py dist | Passed tracked-tree/build signature scan |
| git diff --cached --check | Passed |
| Disposable PostgreSQL migration rehearsal plus node --import tsx --test --test-concurrency=1 integration/*.test.mjs | 34 passed, zero skipped |

The database suite uses the pinned loopback Docker image and independent BACKTEST/PAPER databases with synthetic fixtures. It verifies interrupted migration rollback, checksum enforcement, repeated upgrade, role/mode isolation and existing storage regressions. New cases cover atomic rollback, duplicate/concurrent booking, partial fills, native fee conservation, FIFO, same-price fill/close batching, sub-cent rounding, entry limit rejection, missing/foreign fees, raw enrichment, early terminal candidates, event identity conflicts, late/post-rejection executions, paused protection, concurrent exit reservations, forged cross-bot attribution and audited legacy recovery replay.

The D05 sim-paper-ledger-recovery projection matches cash 92.45, remaining basis 11, gross realized 4, fees .55, unrealized 1 and equity 104.45. Prices are translated to the pinned .001 lot step. D02 per-journal/per-currency conservation, fill-lot conservation and fee-allocation conservation are asserted. A compatible duplicate leaves account version and balances unchanged.

D05 risk-fee-attribution-replay and risk-fee-rebate-residual exercise downstream fill/fee rows against seeded immutable A:B=2:1 plans. They verify awards A,B,A, native charges .03/0 and rebates -.03/-.02, plus purchase cash 697.97 and basis 302. Grouped public admission and B07 grouped remainder semantics remain gated. The full two-bot sale/attributed-P&L vector remains unverified end-to-end. Public B07 admission remains single-child.

Run the setup and suite using the existing [database instructions](../../../db/README.md). Migration 008 requires no new runtime dependencies or role passwords. The risk role handles admission/recovery. The execution role processes observations/projections and retains no admission privilege. Existing CI automatically runs the added PostgreSQL cases. No external account or adapter was used.

Hosted run 47654361550 passed the contract checks. PostgreSQL run 47654361545 exposed SQLSTATE 40001 predicate-lock conflicts between independent fixture files. CI now runs fixture files sequentially while preserving explicit concurrent transactions within reservation, duplicate-fill and exit tests. This isolates test setup and keeps all 34 cases enabled. Final hosted results are reported with the delivery commit.

## Independent accounting review

Agent /root/b08_execution_review reviewed D02/D05 invariants, migration 008, B07 integration, observations, recovery and tests. Review findings resolved before commit included FIFO batching, exact ratio rounding, parent/child cent conservation, raw pending obligations, post-rejection fills, replay/fee enrichment, policy changes, terminal work, paused accounts, event identity and historical-cut leakage. Final source review identified no remaining blocker for this bounded offline increment. The review ran git diff --check and inspected test sources. PostgreSQL execution was performed by the primary agent.

## Deferred scope and release gates

Full simulator matching, continuous Profit Manager monitoring, derivatives, general settlement/FX, non-USD/base-asset fees, busts/corrections and historical projection reconstruction remain unsupported. Quarantined financial shortfalls/overfills/unsupported corrections require supervised resolution before release. There is no automated discrepancy reset or compensating correction processor.

The internal allocation routine bounds each event to 100000 lots. Production performance/capacity remains unmeasured. Public admission remains a single-child, synthetic long-only spot profile. No new HTTP route, external execution adapter or runtime worker activation was added. B01 containment and canonical release gates remain in force. LIVE remains disabled. R01/R02 issuer-side operational containment remains open.

## Execution metadata

Primary runtime reports gpt-6.1-sol. Medium effort was requested. Effective primary reasoning effort and session identifiers are unavailable. The independent review continued under its configured Medium effort. Capabilities used were Git, TypeScript/Node, PostgreSQL/Docker, synthetic recording fixtures, an independent review agent and hosted GitHub Actions. Source and evidence commits are separately scoped. Hosted results are recorded separately from local checks.
