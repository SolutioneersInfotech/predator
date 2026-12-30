# B05 · Market data and quantitative feature foundation

Baseline `e6eae4909bcaa20f221b5e5704da7bbf1950d904`. Implementation `7fcadde82698eb60c867b8415437baddcf12adbf` on `codex/build-b05-market-data-features`.

## First-slice boundary

- The versioned registry and gateway support one labelled synthetic crypto spot instrument in BACKTEST and PAPER. They validate D03 v1.0.0 Instrument, ChartContext, Bar and Provenance, then check revision, source, entitlement, UTC daily boundaries, OHLC and decimal tick/lot grids. The synthetic feed accepts canonical UTC millisecond stamps and rejects higher precision. Validated provisional observations return a separate status and leave the closed ledger untouched.
- Migration 005 adds append-only, account-scoped bar revisions in both B03 databases. The backend supplies the authorized principal and entitlement policy. Existing serializable account transactions and restrictive RLS cover reads and writes. Duplicate deliveries preserve the earliest stored timestamps. Corrections require the next revision and a later availability time. Replay selects the latest revision available at its explicit cut and emits a gap for each missing elapsed slot. A new cut regenerates feature outputs and never issues a strategy decision. Replay is capped at 2,000 daily slots and 32 revisions per slot.
- The pure `TA.std.1` subset provides seeded EMAs, Wilder TR/ATR/ADX, trailing log momentum, realized and one-bar-lagged volatility, efficiency ratio, prior Donchian levels and regime classification. It uses exact integer and rational arithmetic, half-even quantization, bounded log intervals and deterministic square roots. Warmup and gaps remain distinct from valid zero. A typed replay computes one output sequence per scoped cut. Checkpoints carry a compatibility key and integrity digest for trusted callers.
- Legacy indicators and chart contracts retain their existing versions. There is no new route, worker, broker or outbound provider connection. B01 remains in effect and LIVE stays disabled.

## Verification

- **Local** Typecheck, build, contract and generated-client drift check, and build-output secret scan passed. All 51 offline tests and 13 disposable PostgreSQL integration tests passed. The PostgreSQL rehearsal verified fresh install, upgrade, interrupted migration rollback, digest checking and repeat installation.
- **Golden inputs** Validated the D04 crypto instrument/capability example against frozen v1. Ran the applicable D05 projections for EMA seed separation, Wilder ADX/ATR, prior Donchian, log returns and realized volatility, efficiency and rank, gap reset and late revision. Compared rolling variance with a batch pairwise calculation and compared uninterrupted output with checkpoint restore. The actual CR-01 decision, sizing and execution vectors are deferred.
- **Independent numerical review** A Python Decimal oracle matched 884 log ratios, 1,600 square roots and all 14 features plus regime outputs across 580 bars, with periodic restores and near-boundary precision cases. Review identified missing Donchian warmup gating under a longer channel configuration. The implementation and regression check cover the corrected behavior.
- **Hosted** Both workflows passed at the implementation SHA. [Contract foundation](https://github.com/SolutioneersInfotech/predator/actions/runs/47537851236) · [PostgreSQL foundation](https://github.com/SolutioneersInfotech/predator/actions/runs/47537851232)

Reproduce the offline suite with `npm test`, `npm exec -- tsc --noEmit` and `npm run build`. Follow the [disposable PostgreSQL workflow](../../../.github/workflows/postgres-foundation.yml) for migration rehearsal, synthetic role enrollment and integration tests.

## Deferred

R07 and R13 are partial. Shared acquisition, licensed providers, broader calendars and precision, real entitlements, remaining instruments, durable feature checkpoints and cross-run feature caching remain later work. The bounded slice scans price and rank windows per bar. It does not establish the D05 throughput profile. Strategy evaluation, decisions, simulator execution and proposed performance remain unverified.
