# P02 — Quantitative Strategy Research Specification

**Status:** Research and implementation specification, not a profitability claim. **Baseline:** U01–U06 and P01. **Markets:** crypto; gold/silver; WTI/Brent; S&P 500; SENSEX and eligible constituents. **Modes:** BACKTEST, PAPER, SANDBOX and approved LIVE share strategy logic but have isolated execution dependencies (P01 §7).

## 1. Research scope and evidence

The 50 candidates in `P02-strategy-catalogue.md` are hypotheses. No candidate is independently profitability-validated. Family names are abstractions, not complete trading rules. Each candidate row gives a testable baseline formulation and assumptions to resolve. Parameters below are initial research ranges, not optimized settings. Strategies must be specified, implemented, tested and qualified per instrument/timeframe/venue combination.

Existing RSI and moving-average crossover algorithms are comparison baselines only. U02/U06 found the present bot mapper always selects RSI; existing implementations are not presumed correct, executable across markets, or profitable.

## 2. Strategy engine contract

A strategy is a deterministic, side-effect-free evaluator. Conceptual input is `StrategyContext` containing canonical instrument metadata; versioned configuration; normalized closed-bar/features with source timestamps and completeness; portfolio/position snapshot; prior strategy state/checkpoint; regime/event context; deterministic evaluation timestamp from injected clock; and risk/capability facts. Output is a set of target positions or idempotent trade intents with reason codes, desired exposure, validity window, protective policy request and strategy/version/data cursor. Strategy code cannot access brokers, HTTP, database, credentials, system time, randomness, or order APIs.

- Evaluation over identical input, version and state must produce identical output.
- Signal key is stable across retries, for example strategy instance + instrument + bar/event version + decision sequence. Reprocessing a key cannot produce a second intent.
- Only closed bars/event facts are admissible. Data watermark, bar completeness, timezone/calendar and corporate-action/roll adjustment are explicit.
- Strategies express desired exposure, not quantity derived from unsafe hardcoded contract multipliers. Sizing policy and deterministic Risk Guardian convert target into a permitted quantity using instrument/account metadata.
- Multi-leg strategies declare legs, hedge ratios, synchronization and unwind policy. Partial leg execution is an exception requiring risk-controlled recovery.
- Strategies can compose reusable feature nodes, regime filters, signal evaluators, sizing policies and exit policies through a typed DAG. Detect cycles, validate compatible inputs and share cached features only when data version, instrument, timeframe and entitlement match.
- Checkpoint versioned state; replay from checkpoint + event log must reproduce decisions. Distributed workers use idempotency and leases/fencing outside strategy implementation.
- Backtest, paper, sandbox and approved live call the same strategy package. The mode-specific broker/simulator, risk evaluation and market data are injected at boundaries.

## 3. Shared feature and policy library

Build reusable components once, with tests and versioning:

- **Price/trend:** log returns, simple/EMA trend, multi-horizon momentum, Donchian channels, opening range, VWAP and gap features.
- **Volatility/risk:** ATR, realized volatility, volatility percentile, drawdown, volatility scaling, squeeze/compression and Chandelier levels.
- **Relative/statistical:** cross-sectional ranks, rolling beta/correlation, spread z-score, cointegration diagnostics, market breadth and lead-lag estimators.
- **Carry/curve:** funding history, spot-futures basis, term-structure slope/roll yield, calendar spreads, inventory/seasonality data with timestamped revisions.
- **Regime/event:** deterministic trend/range/volatility state, session calendar, macro/event facts with release timestamp, consensus and actual data provenance.
- **Policies:** fixed R-multiple, ATR trailing, Chandelier, partial exits, break-even, time exit, mean convergence, opposing signal, funding deterioration, expiry/roll, daily loss/drawdown and portfolio de-risking.

Feature functions must declare lookback/warmup, units, null behavior and computational complexity. Shared caches key on immutable data/version parameters, not just symbol/timeframe. Policy changes are versioned and decisions audited.

## 4. Common risk, execution and cost rules

Every candidate inherits these mandatory rules. No candidate can override them.

1. No trade if instrument, account, mode, data watermark, session, corporate action/roll state, capability or risk inputs are unknown/stale/unreconciled.
2. A server-side risk service evaluates both new exposure and incremental exposure under atomic account/portfolio reservation. It enforces max notional, per-trade loss, leverage/margin, concentration/correlation, drawdown/daily loss, order rate and kill switch.
3. Protective stop/exit policy is mandatory before entry where product permits; if native protection is unavailable, define and test operational fallback and residual risk. Stop triggers and fills are not guaranteed at trigger price.
4. Orders are intents with stable idempotency keys; ambiguous submissions are reconciled before retry. Partial fills update remaining quantity; all exits are capped by reconciled position.
5. Net returns include broker fees, exchange fees, bid-ask spread, market impact/slippage, funding/borrow/financing, FX, expiry/roll, taxes or levies where applicable, and data/license costs where relevant. Assumptions and source/version are recorded.
6. Sizing uses verified tick/lot/minimum/contract multiplier and account equity/margin. No fixed BTC contract conversion may be reused for metals, oil, index futures or equities.
7. Portfolio limits apply across bots and correlated instruments. Backtest/paper cannot access live credentials or construct live adapters.

## 5. Family-level implementation priorities

| Priority | Families | Initial implementation interpretation | Principal unknowns |
|---|---|---|---|
| P0 | TA-001 Trend Rider; TA-002 Channel Breaker; TA-003 Volatility Shield; TA-004 Range Master | Single instrument, long/short-capable only where venue permits; closed bars; shared trend/channel/volatility/range features; paper/backtest first. | Product calendars, shorting/borrow, volatility scaling and parameter stability per market. |
| P1 | TA-005 Funding Hunter; TA-006 Basis Hunter; TA-007 CurveTrend; TA-008 Relative Strength; TA-009 Session Alpha | Require funding/basis/curve/constituent/session datasets and multi-instrument risk. Use simulation until provider data and execution contracts verified. | Funding history, synchronized legs, contract rolls, constituents, timezone and market access. |
| P2 | TA-010 PairSync; TA-011 Squeeze Hunter; TA-012 LeadLag; TA-013 Event Pulse; TA-014 MacroTrend | Multi-leg synchronization, event provenance, lead-lag timestamps and regime filters; substantial leakage controls. | Revised historical macro facts, latency, hedge execution and event calendars. |
| P3 | TA-015 Volatility Premium | Defined-risk option/volatility implementation only after option chain, Greeks, liquidity, margin and tail-risk simulation exist. | Options availability, implied-vol data, assignment, margin and gap risk. |

## 6. Candidate mapping and acceptance

The complete candidate-by-market map, baseline equations, parameter hypotheses, warmup, risk/exits, failure modes, feature reuse and candidate-specific test criteria are in `P02-strategy-catalogue.md`. The research qualification lifecycle and statistical protocol are in `P02-validation-protocol.md`.

Common implementation acceptance for each candidate:

- Versioned schema rejects unknown parameters, invalid units, out-of-range values and unsupported instrument/mode combinations.
- Unit tests cover feature math, warmup/null data, boundary crossings, session/expiry transitions and deterministic replay.
- Causality test proves future observations and unclosed bars do not affect earlier output.
- Property tests establish output exposure is finite, bounded and cannot bypass risk policy.
- Mock execution test covers duplicate event, partial multi-leg fill, timeout, cancellation, restart and stale data. It asserts no direct broker call from strategy package.
- Backtest reproducibility test compares decision/intention ledger hashes under deterministic fixture inputs.
- Qualification thresholds are gates for investigation, not guarantees. See P02 Validation Protocol.

## 7. Verified primary research references (outstanding)

Verified primary references for each reusable family and market-specific candidate remain a required quantitative research deliverable. P02 Validation Protocol §10 and catalogue research-reference status define the verification process. Do not imply literature support until source, exact claim, market scope and limitations are independently checked.

## 8. Lifecycle and evidence

Lifecycle states: `candidate → specified → implemented → backtested → independently_validated → paper_tested → approved` or `rejected/retired`. Transitions require versioned artifacts and reviewers. LIVE eligibility is separate, requires integration capability and risk/security approval, and cannot be inferred from strategy approval.

Required evidence per candidate/instrument/version: hypothesis and rationale; exact formula/config; source and entitlement for each dataset; data cleaning/revisions/corporate actions; benchmark; experiment manifest/code/data hashes; train/validation/holdout dates; costs and stress; sensitivity/multiple-testing records; metrics with uncertainty; independent review; paper forward run; unresolved limitations. References are recorded only when verified. Catalogue references identify hypotheses/standard definitions, not research proof or profitability evidence.
