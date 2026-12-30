# P02 — Strategy validation protocol

**Purpose:** reproducible qualification of candidate strategies by instrument, dataset, configuration, execution mode and version. This protocol produces evidence, not a guarantee of future performance. Proposed thresholds are preliminary research objectives and require quant/risk review before any promotion.

## 1. Governance and lifecycle

Lifecycle: `candidate → specified → implemented → backtested → independently_validated → paper_tested → approved`, or `rejected/retired`. Each state transition records owner, reviewers, timestamp, artifact hashes and rationale. Strategy approval is distinct from instrument/broker capability and LIVE authorization.

- Candidate: economic hypothesis, family mapping, market/instrument, data dependencies and known failure cases written.
- Specified: causal rules, parameters, warmup, no-trade conditions, sizing/risk interfaces, costs, exits and benchmark fixed before results are examined.
- Implemented: deterministic tests, code/version hash, schema and feature lineage registered.
- Backtested: reproducible in-sample/validation/holdout protocol complete with cost and sensitivity results.
- Independently validated: reviewer not responsible for initial tuning reproduces experiment and confirms data/leakage controls.
- Paper tested: forward, time-stamped, non-live simulation using frozen strategy version and recorded simulated fill model.
- Approved: research/risk/product sign-off for stated scope only. Broker/instrument environment and LIVE eligibility are separately gated.
- Rejected/retired: reason and artifacts preserved to prevent repeated undisclosed selection.

## 2. Experiment manifest and data controls

Every run is immutable and records strategy/family/parameter schema and code hash; feature versions; instrument catalog version; provider/source and entitlements; raw/normalized dataset snapshot or content hash; timestamps/timezone/calendar; correction/revision policy; corporate actions, survivorship universe and contract roll construction; missing/outlier handling; train/validation/holdout dates; warmup; initial capital and currency; benchmark; fee, spread, impact, financing, borrow, funding, dividend/tax/roll assumptions; fill/latency model; simulator version; random seed only if an explicitly stochastic simulation component is injected; and run environment/resources.

- Use point-in-time universe membership, index constituents and delisted instruments. Do not backfill present constituents into historical universes.
- Use vintage macro/event data with actual availability timestamps. Revisions must not appear before publication.
- Futures use dated contracts and explicit roll rules. Never rely solely on a back-adjusted continuous series for executable P&L.
- Normalize timezone and session calendar; handle holidays, early closes, daylight-saving changes, price limits, suspensions and auctions.
- Mark unclosed candles and late corrections. Strategy sees only data available at decision time.
- Validate timestamp monotonicity, duplicates, impossible OHLC, missingness, source switches and stale watermark. Quarantine invalid intervals and report exclusions.
- Keep research and validation datasets isolated from tuning interface to reduce holdout peeking.

## 3. Chronological experiment design

1. **Pre-register hypothesis:** define candidate, baseline, primary metric, direction, parameter ranges, data period, costs, regime slices and stopping rules before inspection of holdout.
2. **Chronological split:** use earliest period for train/development, next period for validation, and latest untouched holdout. Split boundaries reflect market regime and data availability. Purge overlapping labels/holding periods and apply embargo where features/positions cross boundaries.
3. **Warmup and signal timing:** warm indicators using prior data without scoring warmup trades. Make signal timestamp, eligible order time and next executable price explicit. Same-bar close fills are prohibited unless venue mechanism supports it and data includes a realistic auction model.
4. **Walk-forward:** roll training and validation windows forward, freeze each fit before its next test window, aggregate out-of-sample windows chronologically. Report per-window dispersion, not only pooled statistic.
5. **Untouched holdout:** evaluate once after design/parameters/policy fixed. Any change prompted by holdout invalidates it, requiring a new future holdout or documented correction.
6. **Benchmark:** compare against appropriate passive/index, cash or simple baseline with same universe, currency, dates and cost conventions. Include existing RSI/MA baselines where relevant.
7. **Multiple testing:** preserve all tested candidates/configurations; estimate effective number of trials and apply suitable family-wise/FDR or deflated-Sharpe/selection-bias correction. Do not discard failed runs.
8. **Independent reproduction:** a second reviewer reruns manifest and checks code/data hashes and reported metrics.

## 4. Costs, simulation and stress

Base costs must use provider fee schedules and instrument conventions when verified. If not verified, label estimates and run conservative ranges. Include maker/taker fees, bid-ask spread, market impact by order size/liquidity, latency, partial fills, funding/borrow/financing, FX, dividends, taxes/levies, contract rolls, expiry and margin/collateral. Simulated fill engine must model order types and unavailable liquidity conservatively; it must not assume mid-price fills.

Required stresses:

- At least twice modeled transaction costs as proposed threshold scenario, plus spread/impact shocks appropriate to instrument.
- Delayed, partial, missed and adverse fills; exchange outage; order accepted with lost response; rate-limit throttling.
- Gaps through stops, limit-up/down/circuit restrictions, stale data and missing bars.
- Funding/borrow reversal, curve inversion, roll slippage, expiry/assignment, event jumps and correlation breakdown where relevant.
- Parameter perturbation and neighborhood stability rather than best point alone.
- Portfolio concentration, correlated positions, drawdown path and simultaneous signal clustering.

## 5. Metrics and reporting

Report gross and net total return, annualized/CAGR only where sample/calendar makes meaningful, Sharpe, Sortino, maximum drawdown and duration, profit factor, expectancy per trade, win/loss distribution, turnover, exposure, leverage/margin usage, capacity/liquidity participation, realized and unrealized P&L, costs by type, benchmark-relative results, number of trades/effective observations, time in market and uncertainty intervals. For multi-leg strategies report leg execution/hedge error and residual risk.

Every report states sample size, dates, regimes, data limitations, currency, annualization convention, risk-free assumption, return frequency, missing intervals, code/data/config hash and confidence/uncertainty method. Do not report a point estimate without context. Do not imply statistically stable edge from a small number of trades.

## 6. Preliminary qualification objectives

User-proposed preliminary objectives for research review are: positive out-of-sample net profitability; Sharpe above 1; profit factor above 1.3; acceptable maximum drawdown; and viability under at least twice modeled transaction costs. These are **not universal pass criteria, guarantees or profitability claims**. Before use, define instrument-specific sample adequacy, annualization, uncertainty bounds, drawdown budget, benchmark, cost model and economic capacity. A candidate failing any objective may remain research-only with documented rationale; it cannot be promoted by averaging unrelated markets or cherry-picking windows.

Promotion also requires:

- no leakage/survivorship/data quality blocker;
- stable parameter neighborhoods and multiple-testing-adjusted evidence;
- positive/acceptable results across chronological walk-forward windows, not only one holdout;
- predefined risk budget and stress losses within approved limits;
- reproducible independent rerun;
- forward paper run over a pre-registered minimum duration and trade/event count appropriate to strategy cadence;
- no unresolved reconciliation, idempotency, mode isolation or adapter capability blocker.

## 7. Bias and failure controls

| Risk | Required control |
|---|---|
| Look-ahead | Closed-bar watermark, event availability timestamps, next-eligible execution, causal feature tests; future-data perturbation must not change earlier signals. |
| Incomplete candle | Explicit candle-complete flag; reject/ignore partial bar; test provider’s current-bar behavior with fixtures. |
| Survivorship | Point-in-time membership, delistings, mergers and symbol changes. |
| Data leakage | Chronological splits, purge/embargo, fit transforms only on train, immutable holdout, vintage event data. |
| Selection/multiple testing | Register all trials including failures; correct statistical inference for search breadth; independent holdout. |
| Insufficient sample | Report independent trades/events and effective observations; uncertainty intervals; no threshold claim below pre-agreed adequacy. |
| Overfitting | Parameter neighborhood stability, walk-forward, simpler baselines, complexity penalty, stress and independent replication. |
| Execution optimism | Conservative fees/spread/impact, latency and partial/missed fills; no same-close assumption absent auction model. |
| Regime dependence | Predefined regime slices, transition/crisis stress and report conditional failure. Do not infer regime only from future labels. |
| Portfolio interactions | Joint replay of concurrent signals, capital reservation, correlation/exposure and liquidation stress. |
| Revisions/calendar | Versioned calendars, macro vintage, corporate actions and contract-specific rolls with audit. |

## 8. Paper forward testing

Paper environment has separate ledger and no live credential dependency. Freeze version/config before forward period. Capture each decision and market-data watermark, simulated order intent, queue/latency model, fill/partial-fill assumptions, fees, risk result, position/P&L and rejected action. Compare simulated marks with independently sourced reference data; record simulated-vs-realistic limitations. Test restarts, duplicate events, stale providers, rate limits, partial fills, cancellations and reconciliation. A paper pass is operational evidence, not profitability proof or live approval.

## 9. Candidate-specific additions

Use catalogue candidate requirements as mandatory data/features. Add dated spot/futures contracts, financing and expiry data for CR-02; point-in-time funding history and settlement times for CR-03; liquidation/volume event provenance for CR-10; gold/silver and Brent/WTI synchronized legs for MT-05/OI-06; dated curves and rolls for MT-06/OI-01/OI-03; EIA release vintage for OI-04/OI-09; auction/opening session data for SP-04/SP-08/IN-07/IN-10; option chain/Greeks/assignment and defined-risk payoff for SP-10; point-in-time constituents/delistings for IN-01/03/06; aligned global/local calendars for IN-08; macro vintage and release time for MT-07/10. Missing a required dataset means candidate remains blocked or uses a clearly labeled proxy sensitivity study.

## 10. Primary research references — required research deliverable

Verified primary references are outstanding for the 15 reusable families and the 50 market-specific candidates. Assign a research owner per family, capture the full citation/DOI or canonical source URL, verify the cited source and precise claim, record whether the result is theoretical, empirical, replicated, or specific to another market, and document data/transaction-cost limitations. Maintain a candidate-to-reference traceability register. Independent reviewer confirms references before any strategy is called literature-supported. A citation alone is not evidence that TradeAstra implementation is effective.

## 11. Acceptance and sign-off

A validation package is accepted only if another reviewer can recreate the same decision/fill/metric artifact from manifest and permitted datasets; future data does not influence past outputs; all relevant costs and stress tests are reported; candidate-specific limitations and unresolved assumptions are visible; and risk/security gates pass. Quant research, independent validation, risk and integration owners sign separate scopes. Strategy approval never authorizes live mode.
