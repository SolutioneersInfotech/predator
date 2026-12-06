# B09 · Alpha Lab deterministic backtesting

Baseline `5b68722a33b30f8da255fedaa60637db63541e9d`. Implementation `142f82f8379e8aa5301b2dd10bb74c3fef66eef2` on `codex/build-b09-backtesting-engine`. R14 remains partial.

Migration 009 persists immutable dataset bytes, experiment semantics, availability cursor, simulator checkpoint, cut digests and scoped results. Each experiment creates a separate BACKTEST wallet and opening journal. A dedicated loopback BACKTEST role uses a fenced database gateway. The gateway verifies the last checkpoint hash, account version and durable order quantities before a worker proceeds. An event commits liquidity consumption, strategy checkpoint, risk admission, order state, receipt, FIFO accounting and cursor together. Cancellation reconciles remaining simulated holds at the last processed cut. Ending inventory remains in the result.

The CLI pins the dataset, source/migration bytes, instrument revision, strategy parameters, costs, latency, depth participation, slippage and deterministic tie order. The quote simulator matches only at effective times strictly after activation and uses explicit replenishment budgets. It supports bounded partial buys and sells with adverse slippage, exact USD fee rounding and terminal completeness. Closed bars feed B05 and B06. B07 reads scoped projection and ledger data, including confirmed lots, cash, capital and reservations. The ATR stop uses a confirmed entry and available bid, submits a protected reduction through B07/B08 and waits for a subsequent quote. Curves show mark quality and include realized/unrealized P&L, fees, return, maximum drawdown, execution history and ending exposure. Hashes exclude operational UUIDs and wall-clock timestamps from reproducibility comparisons.

Run the [offline demonstration](../../../db/README.md#offline-alpha-lab-demonstration).

## Checks

- `npm test` passed 74 tests. The D05 causal and limited-liquidity traces check activation, duplicate depth, price bounds and partial fills. Additional tests cover fees, zero liquidity, stale observations, immutable hashes, mode binding and depth aliases.
- `npm exec -- tsc --noEmit`, `npm run build`, `node scripts/check-generation.mjs ../BitbotUI/client/src/api/canonical.generated.ts`, secret signature scanning and staged diff checks passed locally.
- Disposable PostgreSQL rehearsal and `node --import tsx --test --test-concurrency=1 integration/*.test.mjs` passed 36 cases covering a full CR-01 run, crash rollback before a real fill commit, restart equivalence, future-data perturbation, cancellation, stale-worker fencing, drift detection, cross-member denial and ledger conservation. A socket recorder and configuration proxy restrict the run to loopback PostgreSQL and record zero external calls.
- Independent simulator review ran the four pure tests and inspected the scheduler, accounting boundary and migration. Findings resolved include exact fractional-lot fees, replenishment aliases, delayed observation chronology, quote freshness, cancellation time, an actual-fill crash boundary and transaction verification controlled by the database. PostgreSQL runtime verification was performed by the primary agent.

Hosted verification is recorded in the [contract workflow](https://github.com/SolutioneersInfotech/predator/actions/runs/47685055901) and [PostgreSQL workflow](https://github.com/SolutioneersInfotech/predator/actions/runs/47685055906) at the implementation SHA.

## Boundaries

The profile supports a private synthetic USD spot wallet, one strategy bot, contiguous daily bars and explicit quote events. Gap repair, revisions, historical licensing, queue-ahead, additional TIF profiles, generalized correction handling, distributed scheduling and continuous forward protection remain deferred. Delayed quotes older than the current effective sequence cannot match in this bounded FIFO profile. Drawdown and returns reflect available marks, with gaps visible in the curve. R14 remains subject to the canonical integration and qualification gates. B01's external execution containment stays in force and LIVE remains disabled.

## Execution metadata

The resumed runtime reports `gpt-6.2-sol`. Medium was requested. Effective primary reasoning effort and unavailable session identifiers are unreported. Work used Git, TypeScript, disposable PostgreSQL, synthetic fixtures, independent review agents and hosted GitHub Actions. The primary agent verified implementation and database behavior. Review agents inspected the simulator and numerical and causal invariants.
