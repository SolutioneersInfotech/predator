# D05 · Strategy contracts, hypotheses and selection

**First implementation target.** R13 implements CR-01 on one labelled synthetic or licensed crypto instrument in replay and internal PAPER. The next milestone demonstrates four foundational families in five market categories. The eight candidate profiles below are reproducible design hypotheses. All 50 candidates still require independent qualification. Use a separate strategy version for a changed input, rule, comparison, decision time or exit policy. [P02 catalogue](../02-plan/P02-strategy-catalogue.md) · [D04 data requirements](D04-strategy-data-matrix.md) · [Qualification gates](D05-qualification-protocol.md)

## Pure runtime and decision identity

The following are internal TypeScript-shaped port signatures. D03 remains the transport contract. Decimal values serialize as canonical decimal strings. Branded lot counts are signed whole counts of the instrument's **lot**, which may contain fractional native units. Unit conversion uses the D04 instrument revision. The caller supplies an immutable snapshot, including the bot's own attributed leg and the account constraints known at the decision cut.

```ts
type Version = string
type ClosedCut = Readonly<{seq:string, barId:string, availableAt:string, revision:string}>
type Clock = Readonly<{asOf:string}>  // frozen value supplied by orchestrator
interface Context {
  clock:Clock; cut:ClosedCut; spec:InstrumentRevision; features:KnownOrMissingFeatures
  regime:RegimeSnapshot; account:ReadOnlyScopedRiskFacts; attribution:BotLegSnapshot
  session:AsOfCalendar; entitlement:AsOfEligibility; costs:CostRevision
}
interface Definition<P,S> {
  familyId:string; strategyVersionId:Version; schemaRevision:string
  parameters:StrictSchema<P>; featurePlan:(p:P)=>TypedAcyclicDAG
  initialize:(p:P)=>S
  evaluate:(p:Readonly<P>, c:Readonly<Context>, s:Readonly<S>)=>
    Readonly<{state:S, result:Decision}>
}
type Decision =
  | {kind:'TARGET', signedLots:string, reason:string, protect:PolicyRef, expiresAt:string}
  | {kind:'NO_TRADE', reason:string}
interface Snapshot<S> {
  runId:string; configHash:string; codeHash:string; featureCheckpointIds:string[]
  cursor:ClosedCut; state:S; lastDecisionId:string; stateSchemaVersion:Version
}
```

R13 registers signed/versioned manifests of family, candidate, calculation IDs, parameters, input units, calendar, holding/short eligibility, feature DAG, state serializer, regime/sizer/exit policy revisions and declared resource bounds. Compile a DAG of pure functions, reject cycles, unknown keys, invalid ranges, scale/unit or clock mismatches, missing dependencies and unsupported market/side. Pin decision TTL as a positive duration ≤ one eligible interval capped by the account's signal-age policy. Reject stale work on dequeue. The composition root resolves definitions by exact version, validates draft parameters under D03 and records versions on a new immutable deployment. No runtime network, broker, storage, process time, mode branch, randomness, credential or browser imports inside definitions.

One decision cut per (tenant, mode, account, bot, run, closed-bar sequence). Store the original revision/observation hash. Compute using the earliest eligible as-of snapshot, commit checkpoint and decision together under the active fence. Duplicate delivery returns the committed outcome. Late revisions create research revisions only for elapsed decisions. Restore snapshots with matching code, schema and DAG or causally replay from the last compatible cut. An account fact changed by a fill is visible at the next snapshot, and protection handles it immediately on its own lane. [Feature semantics](D05-quantitative-engine.md) · [Execution transitions](D05-execution-state-machines.md)

A target expresses the desired signed *total* attributed quantity. The coordinator computes the feasible change after working orders, conflicts, available capital and risk checks. A zero target requests reduction to flat. NO_TRADE preserves prior obligations and protection. A pending/UNKNOWN order blocks new exposure and duplicate discretionary exits; separate protective arbitration continues. Reject stale or missing inputs for risk increases. Enforce the actual protective plan from the confirmed fill. No direct sign reversal in these profiles: request flat first, then await confirmed flat and a later eligible close. All families consume the same implementation across modes.

## Calculation and policy parameters

Every unqualified research run freezes one parameter vector before evaluation. Ranges below bound an experiment, and the numeric examples serve as reproducibility fixtures. The closed interval applies at both endpoints. Lengths, session counts and periods are integers. Fractional parameters are canonical decimals. Fix feature version to TA.std.1; see [feature definitions](D05-quantitative-engine.md).

| Policy | Validation and design-vector setting |
|---|---|
| Core inputs | One D04 executable instrument or an explicit signal-to-execution binding with as-of mapping and price-unit conversion. Fresh same-cut FX and specification. Orderable direction list keyed by product and mode. One configured calendar and bar length, one signal cut per final bar. Research example uses one daily close per eligible session. |
| Direction and channel | Trend lookback k=20–120 (20), EMA f=10–50 (10), s=40–200 (40), f<s. Entry Donchian N=20–100 (20), exit M=10–50 (10), M<N. Entry uses two successive prior-window comparisons. |
| Volatility and range | Annualized realized vol window V=20–60 (20). A eligible intervals/year is positive, pinned by the manifest, e.g. 365 crypto daily or 252 equity daily as disclosed convention. Target volatility v=0.05–0.15 (0.10). Range window N=20–100 (20), entry z-score h=1.5–2.5 (2), convergence threshold j=0–0.5 (0), j<h. |
| Regime | Reference regime policy below uses ADX(14), efficiency(10), percentile lookback 60, regime breakout Donchian(20), two-bar trend/range persistence. Optional training-only thresholds require a new qualified version. |
| Sizing and exit | Cap w_max in (0,1], design example 0.8. Strategy requested loss fraction ρ in (0,0.02], e.g. 0.01, subject to all superior limits. ATR period 2–100 (14). Initial stop a=1–5 ATR (2), trailing b=1–8 ATR (3), maximum holding H=1–250 eligible closes (100). Cost bound and capital facts are measured/declared in each run. No default missing fees, risk budget or FX. |

**Bounded sizing for linear products.** Let E>0 be account equity in policy currency, B≥0 assigned bot gross budget in that currency, G>0 qualified conservative gross exposure per *executable* lot, u>0 native quote currency P&L per one price-point move per lot, FX>0 quote-to-policy rate, A_t>0 raw execution-unit ATR and c_rt≥0 a known adverse round-trip loss allowance per lot in policy currency. For positive-price spot with unit lot and FX=1, G may equal price. For derivatives use independently bounded stress gross per lot, including the D02 instrument policy for zero/negative prices. Never divide by signed price. Convert signal ATR to executable units under an identifiable mapping or block. Represent protective-trigger prices with the instrument tick policy.

```
w = min(w_max, v / RV[t-1]) for TA-001 and TA-003, else w_max
quantity_cap = floor(min(B, E*w) / G)
loss_cap = floor(ρ*E / (a*A_t*u*FX + c_rt))
requested_lots = min(quantity_cap, loss_cap)
```

Here gapped fills may exceed modeled loss. The account guardian applies stricter worst-case stress, costs, collateral, tiered fees, reservation and concentration tests. This equation is approved only for positive denominators and verified additive linear per-lot bounds. An unsupported inverse/option payoff, unbounded size-dependent impact, missing or zero RV where required, invalid equity/FX or unverified units yields NO_TRADE on entry. For nonlinear products require a separately reviewed version. For an existing position, a risk-initiated reduction may still proceed on independently sufficient facts. A sub-lot new target gives NO_TRADE/below_lot. For TA-003 with valid inputs, a zero rounded allocation can intentionally request flat. [Account admission and protective policies](D05-portfolio-risk-and-profit-management.md)

## Regime state machine and eligibility

Compute a tuple (directionalState, volState, breakoutDirection, persistence, reason) at each eligible finalized cut t. ADX and efficiency ER use standard feature seeds. BreakoutDirection is +1 when the close exceeds the prior 20-bar high, −1 when below the prior low, else 0. For positive-price series use the percentile p of current annualized 20-return RV amongst the prior 60 valid RV values using the feature engine's midrank. A configured raw linear-futures difference profile, including valid negative prices, uses the percentile of **ATR(14) in unchanged contract price units** instead. Make that measurement and the contract/roll transform part of the regime version. Disallow undocumented substitution between these measures.

1. Missing, stale or discontinuous required features immediately set directional and volatility state to uncertain, clear both persistence counters and inhibit new exposure. Recovery requires contiguous warmup and reclassification.
2. A trend vote requires ADX≥25 and ER≥0.40. A range vote requires ADX≤20 and ER≤0.30. After two consecutive votes of the same kind set that state. Reset the vote streak on any different or neutral vote. A trend state is retained while ADX≥22 and ER≥0.35; a range state while ADX≤23 and ER≤0.35. When its retention condition fails and a new state has not completed its streak, output uncertain. From cold start state is uncertain. Trend direction is determined independently from the strategy's prices.
3. With known p, high enters at p≥0.80 and stays high while p>0.70. Low enters at p≤0.20 and stays low while p<0.30. Test outer entry bounds first, then retained state, else normal. BreakoutDirection is an immediate observation; never extend its lifetime by hysteresis. Record the tuple even when no family is eligible.
4. Report quality (eligible, warming, missing, transition), supporting features and thresholds plus current streak. A state label measures rule satisfaction. It supplies no forecast probability. TA-001 requires trend. TA-002 requires either trend or an aligned breakout, including a directional transition if inputs are complete. TA-004 requires range, normal/low vol and no active breakout. TA-003 accepts a fully known trend/range with any known vol state. Entries pause on poor-quality inputs for every family. The three directional families can always submit warranted reductions subject to the exit gateway. Thresholds and any future automated eligibility mapping are distinct research versions.

For fixtures the normalized flags `regime`, `volState`, `breakout` and `valid` represent the regime and admission-input snapshot. `breakout=true` denotes aligned breakout; uncertainty due to invalid inputs sets `valid=false`. D05 golden vectors test the policy with inputs held constant independently of data acquisition.

## Foundational evaluators

Decisions use closed indices t,t−1 and only features published by the injected clock. Warmup for each input is the maximum of the listed feature requirements, regime warmup, contract mapping, cost/capability and current position facts. With the default positive-price regime, first RV is at t=20, first percentile at t=80, and two directional votes can confirm at t=81. Scheduling starts at t=0. An ATR-percentile regime requires 14 contiguous bars then 60 prior ATR outputs, plus any other regime inputs. After a break reset or replay according to the D04 continuity policy. Use the prior closed RV for sizing even though the current cut can be used by the regime detector. For SP-02 require at least 60 completed sessions as well as enough history for all lagged features. When adjusting/rebasing a history, only use events and revisions available at the decision time.

**Shared control order.** Active protection runs at price/fill/margin cadence and can preempt strategy work; a paused entry deployment still receives protection. On first close after total age reaches H from the first confirmed opening fill, request flat; count actual eligible subsequent closes. A close-trigger exit emits once while the granted quantity remains nonzero. Keep protection armed to confirmed remaining quantity during cancellation, partial fills and pending exits. After a strategy time exit renew only after an actual new eligible decision. For an open TA-001/002/004 position keep its confirmed size until exit, with no averaging down. TA-003 is explicitly rebalanced. Store side, fill anchor, age, last rearm condition and last closed cursor. All eight profiles use mandatory initial ATR stop from actual entry e at e−d·a·ATR_entry for direction d, pinned ATR before entry; safe native or qualified local fallback, no guaranteed trigger fill. For TA-001 and TA-002 enable ATR trailing as in the account protection document. TA-003 and TA-004 default to initial stop plus their respective exit rules. Profit booking is policy-based: TA-001/002 trail and exit at invalidation, TA-003 reduces on allocation decline, TA-004 takes remaining attributed lots at mean convergence. A fixed/partial profit ladder requires its own registered exit-policy version and qualification.

| Evaluator | Entry and exit pseudocode at t | Per-family preconditions |
|---|---|---|
| TA-001 Trend Rider | Compute r=Q(ln(C_t/C_{t−k})), m=EMA_f(t)−EMA_s(t). Eligible side d=+1 if r>0 and m>0, −1 if r<0 and m<0, else 0. While flat and trend, request d·requested_lots when d is allowed. While held, exit flat when d differs from held direction or trend eligibility is lost on valid inputs. Else hold. | Both closes positive. Evaluate poles/ties on quantized r and frozen EMA values. Warmup includes k+1 closes, s closes, V+1 prior closes for lagged RV and ATR/regime. Persist rearm latch after protective stop or expiry: require one complete subsequent bar with signal absent or different before re-entry on that side. |
| TA-002 Channel Breaker | U_N(i),L_N(i) exclude bar i. Up-cross iff C_t>U_N(t) and C_{t−1}≤U_N(t−1); down-cross iff C_t<L_N(t) and C_{t−1}≥L_N(t−1). Eligible up/down break emits ±requested_lots while flat. While long exit if C_t<L_M(t); while short exit if C_t>U_M(t). Ignore repeated outside closes. Stop/trail/H/expiry may exit earlier. | N+2 bars for two distinct prior channels, M+1 for exit, plus ATR/regime. Equality is no new break. Roll discontinuity or invalid reference instrument disables entry. Negative-linear prices may be compared directly under the raw/affine mapping. |
| TA-003 Volatility Shield | At each valid scheduled close compute t−1 realized vol, w and requested_lots. Target positive lots capped by risk, or zero if valid target rounds to cash. If target equals confirmed lots emit NO_TRADE/unchanged. While disabled or after risk exit, maintain protection and await fresh eligibility. No short or implicit leverage. | Positive-price log returns, V returns ending t−1 (V+2 closes including t), minimum 60 completed sessions, plus ATR/regime. Trade at earliest eligible observation after decision and configured latency. Following a protective or time exit require one complete eligible close after confirmation before rebalancing. |
| TA-004 Range Master | µ and σ are prior N-close mean and population SD. z=Q((C_t−µ)/σ). While flat in eligible range, request +q if z≤−h, −q if z≥h and short eligible. Long exits when z≥−j or range invalidated on valid inputs; short exits at z≤j or regime invalidated. Do not pyramid. | N+1 closes, ATR and regime. σ>0 and certified price basis. For re-entry after a protective exit, require an intervening eligible close with abs(z)<h before another same-side entry. Verify that mean signal and executable product share a qualified transform. |

For synthetic signal-level fixtures, thresholds are applied to the supplied feature outputs. A TARGET's signedLots and a NO_TRADE's reason are the fields asserted at the evaluator boundary. Key tags, cut and expiry are added by the orchestrator. In CR-01 the positive momentum and aligned EMAs yield w=0.5; gross permits 50 lots but cash-loss budget permits floor(100/(4+1))=20. MT-02 changes the quote-value multiplier to 5 and gross to 500, yielding floor(100/21)=4. The IN-05 bot gross budget caps its request at 12 lots. A target can be reduced or rejected by the account coordinator. [Golden vectors](D05-golden-vectors.json)

## Candidate overlays and market-specific rejection rules

The family equations, bounds, directional gates, stop, booking policy, age limit, warmup and shared entry guards above are inherited by every listed profile. The market overlay below completes each configuration. Costs always include both sides of the spread, impact/slippage, fees and applicable financing/taxes using dated, known schedules. Model spread once when executable bid/ask prices already incorporate it. Missing material terms or data quality prevent new exposure. Research variant identity includes the actual instrument and session, bar interval, selected signal source and simulator profile. Spreads, prices, capital and units in fixtures are synthetic. Each listed ID maps to a candidate golden vector.

| Candidate and family | Falsifiable hypothesis and required data | Side, costs, invalidation and dominant failure |
|---|---|---|
| CR-01 · Trend Rider | A crypto instrument's trailing own return and aligned EMAs may identify persistent movement. D04 BAR, positive closes, ATR and lagged volatility, crypto session boundary and fresh executable quotes. | Long-only spot slice. Perpetual short needs a distinct qualified product, PERP timing, funding and margin terms. Apply volatility sizing, ATR trail, reversal and age rules. Gaps, jumps, momentum crashes or misaligned funding schedules can dominate. |
| CR-04 · Channel Breaker | A close beyond the previously observed crypto range may persist. BAR with true H/L and D04 PERP for perpetual profile. | Qualified directions only; initial spot profile long-only. False breaks or thin books can make post-close fills expensive. Missing bid/ask, tick/lot or financing assumptions blocks. |
| MT-02 · Channel Breaker | Directional expansion after a gold or silver range break may continue. BAR, instrument-specific metal and currency units, RAW/D04 DERIV chain if futures, contract session and cutoffs. | One product per run. Short only when explicitly eligible. Include native commission, FX and financing/expiry/roll costs. Reject artificial break on contract switch, unknown multiplier or delivery blackout; overnight gaps and limit locks can prevent timely exit. |
| OI-05 · Channel Breaker | A WTI or Brent range break may persist through a directional transition. BAR + DERIV. Use dated point-in-time continuous prices for signals only, with explicit raw-contract mapping and price-unit transform. | Each contract has its own execution prices, collateral and dates; honor earliest expiry/notice cutoff. Signed linear prices valid on admissible costs/units/stress gross. Use ATR-volatility rank profile when pinned; do not compute log of nonpositive price. Roll artifacts, gaps, limits and no-fill days can destroy breakout inference. |
| IN-05 · Channel Breaker | Breaks of prior trading ranges in an eligible SENSEX-category constituent or mapped product may persist. BAR + ACTION, product identity, as-of session, circuit/halts and membership when selecting a constituent. | Default long-only. Require dated statutory fees, brokerage, spread, impact, lot/band rules and reopen information. No index-value execution. Circuit locks, delisting or corporate action discontinuities delay or invalidate exits. |
| SP-02 · Volatility Shield | An unlevered S&P 500 exposure scaled down as prior realized volatility rises may reduce risk. BAR + ACTION for an eligible ETF, explicit cash yield, dividends, splits, benchmark and session/year. | Long/cash, at most one unlevered allocation target per daily close. Dividend/fee dated, futures require separate DERIV terms. Zero vol, stale mark, absent dividend treatment or no executable mapping blocks. Lagged risk can miss abrupt shocks and high turnover can offset risk reduction. |
| CR-08 · Range Master | In low-trend liquid crypto, a large deviation from the prior center may reverse. BAR, MICRO when using a spread filter, funding history if perpetual, confirmed range and volatility state. | Default spot long-only; eligible short derivative version needs verified mode/terms. Cost sensitivity, regime breaks and funding jumps can dominate small mean-convergence gains. Pause new exposure when protection/quotes degrade. |
| MT-09 · Range Master | A low-trend metal price extreme relative to its own earlier center may converge. BAR + MICRO costs, metal units, FX, financing, and DERIV chain for futures. | Qualified long/short only, capped risk, no averaging down. Stop, mean reversion and timeout as specified. Reject contract discontinuity/unknown financing or macro-driven regime transition; shock gaps can exceed the trigger loss. |

## Staged research inventory

D04's [50-row data matrix](D04-strategy-data-matrix.md) remains authoritative per ID for dependency codes, sampling, information timing, blocking checks and entitlements. The IDs in **bold** have an initial version above. Every other ID requires its own equation and vectors even when the family runtime exists. R16 owns source claims, data, cost and eligibility qualification. R22 owns subsequent specialized families and variants. Missing data keeps a candidate discoverable as unqualified and unavailable for executable selection.

| Family | Stable candidate IDs |
|---|---|
| TA-001 Trend Rider | **CR-01**, MT-01, MT-03, OI-02, OI-08, SP-01, SP-03, IN-02, IN-09 |
| TA-002 Channel Breaker | **CR-04**, **MT-02**, **OI-05**, SP-07, **IN-05** |
| TA-003 Volatility Shield | **SP-02**, IN-04 |
| TA-004 Range Master | **CR-08**, CR-10, **MT-09**, OI-09, SP-05, SP-06, IN-10 |
| TA-005 Funding Hunter | CR-03 |
| TA-006 Basis Hunter | CR-02, OI-03 |
| TA-007 CurveTrend | MT-06, OI-01 |
| TA-008 Relative Strength | CR-05, IN-01, IN-03, IN-06 |
| TA-009 Session Alpha | MT-04, OI-07, SP-04, SP-08, IN-07 |
| TA-010 PairSync | CR-09, MT-05, OI-06 |
| TA-011 Squeeze Hunter | CR-07, MT-08, OI-10 |
| TA-012 LeadLag | CR-06, IN-08 |
| TA-013 Event Pulse | MT-10, OI-04 |
| TA-014 MacroTrend | MT-07, SP-09 |
| TA-015 Volatility Premium | SP-10 |

Preserve CR-02's fixed-maturity futures cash-and-carry and CR-03's distinct perpetual funding hypothesis. Preserve SP-04's opening-period prediction of the final half hour; a late-auction signal requires a different experiment. IN-02/04/09 remain staged alternatives for India. Four families across five categories do not imply every possible market/family pair has been validated. Retain comparators under explicit versions: Predator `src/Bot/tradingBot.ts:436–459,546–560` uses simple recent gain/loss RSI (flat prices give 100), default 14, entry ≤30, configured exit ≥70. `src/services/strategy.service.ts:170–180,205–240` uses SMA50/200 strict crossover with equality permitted on the preceding bar. Extract only pure legacy signal semantics into comparison adapters; pass the same closed sequences and costs to all variants. Do not reproduce direct broker submissions, price fallbacks or identity shortcuts. Unknown strategy IDs are rejected.

## Optional intelligence and independent hypotheses

Manual version selection remains available after capability/data/qualification checks. A future selector consumes only as-of qualified experiment evidence (version, market, regime, sample, trial count, review, cost model), explicit tenant grants, regime quality and bot/portfolio constraints. Its output is a **proposal** carrying selectorVersion, evidence IDs, ranked candidates, abstention reason, budget proposal, expiry and input hash. Each selector/ranking/allocation rule needs its own pre-registration, walk-forward validation, untouched holdout and forward paper gate versus the fixed manual baseline.

One reproducible research comparator ranks eligible reviewed candidates by descending lower confidence bound of **net excess** returns in a matched-cost evaluation window; fix estimand, uncertainty method, multiplicity correction and time span before using it. Ties break by stable candidate ID. Undefined metric, incompatible samples, unresolved drift, inadequate effective sample or nonpositive bound produces NO_TRADE. An optional equal-budget comparator splits the admitted strategy budget across the first K distinct eligible versions, K≥1 pre-registered, then applies the D02 account allocator, issuer/concentration/leg conflict/correlation constraints and per-bot ceilings. Residual capital remains unallocated. Missing mandatory risk data cannot be bypassed by ranking. No model may select ex post peaks or spend other bots' positions.

Each evaluation stores eligibility/reason, expected regime, turnover, realized fill costs/latency, net outcomes, input missingness and paper-vs-backtest drift against versioned reference envelopes. For a proposed research monitoring policy, suspend **new entries** immediately on correctness, leakage, stale data or risk breach; otherwise use pre-registered minimum independent observations, loss/cost bands, consecutive observation count and window length to trigger a recorded review and freeze selection. Protection continues. A reviewed new version or explicit authorized resume records new eligibility. Avoid auto-retraining from the same held-out outcomes or rotating to yesterday's best performer. This monitoring policy and AI assistance are outside the initial slice.

Map an optional provider-independent `AdviceProvider.explain(AdviceRequest): Advice` to D03's candidate IDs, context hash, suggested IDs, reason, expiry, model revision and advisoryOnly. Minimize/redact authorized context, validate schema, candidate allowlist, revision, scope and expiry, disclose provider/revision and allow abstention or timeout. Treat retrieved material and free text as untrusted. The provider has no execution/risk/reservation/deployment port or financial credentials. Approval and enrollment are separate audited operations. [D03 integration ports](D03-integration-ports.md)

## Primary-source claim ledger

Public author/institution and publisher records checked on 2026-12-03. These observations establish the scope of historical questions studied. Candidate-level data rights, implementation fidelity, replication with actual costs and independent quant review remain R16/qualification deliverables.

| Source and evidence level | Precisely supported statement and limits |
|---|---|
| Moskowitz, Ooi & Pedersen (2012), *Time Series Momentum*. Author-affiliated summary, JFE 104, 228–250, DOI 10.1016/j.jfineco.2011.11.003. | Authors report predictive own past excess returns over 58 liquid futures/forwards across equity indices, commodities, currencies and sovereign bonds. Their 12-month horizon and market sample do not establish CR-01 crypto returns, chosen EMA settings, costs or a regime rule. [Author research record](https://www.aqr.com/insights/research/journal-article/time-series-momentum) |
| Brock, Lakonishok & LeBaron (1992), *Simple Technical Trading Rules and the Stochastic Properties of Stock Returns*, DOI 10.1111/j.1540-6261.1992.tb04681.x. Publisher abstract indexed. | Authors examined moving averages and trading range breaks in the Dow Jones Index over 1897–1986. The record supports the historical existence of that experiment. Our causality, parameters, tradeable legs and costs require separate tests for the four channel candidates. [Publisher record](https://onlinelibrary.wiley.com/doi/10.1111/j.1540-6261.1992.tb04681.x) |
| Moreira & Muir (2016 working paper), *Volatility Managed Portfolios*, NBER 22208, DOI 10.3386/w22208. Author working-paper abstract indexed. | Examines taking less factor portfolio risk when volatility is high. SP-02's capped inverse-volatility single-ETF rule, holding period, exit policies and costs constitute a separate hypothesis. [Working paper](https://www.nber.org/papers/w22208) |
| Gao, Han, Li & Zhou (2018), *Market intraday momentum*, JFE 129, 394–414, DOI 10.1016/j.jfineco.2018.05.009. University-hosted author publication record. | On S&P 500 ETF data from 1993–2013 the opening half-hour return **measured from the previous day's close** predicted the final half-hour return in their sample. SP-04 must separately register overnight-inclusive versus open-to-end-of-window variants, holiday sessions, tradability and closing costs. No evidence here for a late auction-imbalance variant. [University record](https://profiles.wustl.edu/en/publications/market-intraday-momentum/) |

No directly verified primary claim for the specific CR-08 or MT-09 range policy is recorded. Funding, carry, pairs, options, event, regime-selection and other candidate-specific references and replication packages remain outstanding. R16 should record the exact claim, source page/table and edition, market/sample, costs and timing, qualifying caveats, and an independent reviewer per candidate before marking it literature-supported.
