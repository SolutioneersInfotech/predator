# B06 · Deterministic strategy engine and Trend Rider

Baseline `35bf0350bf6a99414dc956d98b07fc26e511322f`. Implementation `c201f5ed64d562040210df406672a1c0e6db60e1` on `codex/build-b06-strategy-engine`.

## First-slice boundary

- The internal registry accepts only `CR-01@1` with explicit bounded parameters. It pins B05 `TA.std.1`, the daily synthetic crypto spot specification and the reference ATR/regime periods. The evaluator accepts an immutable closed cut and caller-supplied attribution, capital, quote, cost and entitlement facts. It yields `TARGET` or `NO_TRADE`. New exposure requires aligned positive momentum and EMAs, trend eligibility and a fresh, complete cut.
- Sizing keeps the volatility weight and loss bound rational until flooring the whole-lot caps. It validates the ask grid and the gross-per-lot lower bound in policy currency. The synthetic .001 base lot is reflected in the per-point P&L. A target carries the observed ATR and initial/trailing policy parameters. Protection levels require confirmed fills and a later risk-approved execution path.
- A confirmed leg holds its size until reversal, valid trend loss or holding limit. Holding age counts eligible closes strictly after the first fill, with bounded history for delayed attribution within the run. A partial remainder preserves the flat-target latch. Stop/expiry rearm requires a complete subsequent bar without the same eligible signal. Decision expiry is bounded by the close, the configured signal age and the validity of facts used.
- The runner version-checks and hashes checkpoints, fences backward clocks and uses a stable tenant/mode/account/bot/run/close decision identity. The `DecisionStore` port requires an atomic compare-and-set and immutable decisions. Exact retries return the original decision. Corrections return a conflict and keep the committed checkpoint. The scheduler owns selection of the initial slot. The evaluator has no database, network, broker or wall-clock access.

## Verification

- **Local** 61 offline tests, 14 disposable PostgreSQL tests, typecheck, build, frozen contract and client drift checks, and build-output secret scan passed. The PostgreSQL suite ran the B03 migration rehearsal and evaluated CR-01 on 82 stored B05 bars before and after a correction. Decision-store tests used a scoped recording fake.
- **Golden projections** The CR-01 candidate produced the expected 20 lots after adapting the synthetic lot units. D05 duplicate and conflicting decision fixtures exercised the decision portion only. Tests cover entry, hold, reversal, trend loss, partial exit, age, rearm, blocked shorts, gaps, warmup, stale facts, exact lot boundaries, and deterministic restart.
- **Independent review** 519 exact-rational sizing cases, 12 additional quote/FX/freshness boundaries and 18 lifecycle scenarios passed. Review found delayed-fill age, attribution-outage age, a decision-clock rewind and an invalid-attribution latch hazard. The final implementation and regression tests cover the corrected paths.
- **Hosted** Both workflows passed at the implementation SHA. [Contract foundation](https://github.com/SolutioneersInfotech/predator/actions/runs/47540195297) · [PostgreSQL foundation](https://github.com/SolutioneersInfotech/predator/actions/runs/47540195284)

Run `npm test`, `npm exec -- tsc --noEmit` and `npm run build`. The [disposable PostgreSQL workflow](../../../.github/workflows/postgres-foundation.yml) runs the integration suite.

## Deferred

R13 remains partial and gated by R07 and R10. Durable decision/checkpoint storage adapter and worker fencing, later strategy families, actual risk admission, reservations, protective execution and backtest qualification remain open. B01 containment remains in effect and LIVE remains disabled.
