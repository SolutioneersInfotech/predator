# D05 · Shared quantitative feature engine

This is the proposed `TA.std.1` calculation contract for R03/R07/R13–R15. D04 supplies normalized, entitled inputs; D02 owns financial precision and ledger state. [Strategy specifications](D05-strategy-specifications.md) compose the features, and [golden vectors](D05-golden-vectors.json) supply synthetic acceptance cases. A feature value describes an observation. Order authority stays at the account gateway.

## Deterministic update contract

```ts
type D = string;                     // serialized decimal
type Result = {kind:'known', value:D} | {kind:'missing', reason:
  'warmup'|'gap'|'stale'|'unknown_unit'|'domain'|'unavailable'};
type Spec = {algorithmId:string, version:string, paramsHash:string, outputs:string[]};
type Cut = {inputKey:string, generation:string, commitSeq:string, eventAt:string,
  availableAt:string, final:boolean, revision:string};
interface Feature<State,Input> {
  spec: Spec;
  initial(): State;
  advance(prev: Readonly<State>, value: Readonly<Input>, cut: Cut):
    {next:State, outputs:Readonly<Record<string,Result>>};
  snapshot(s:State): Uint8Array;
  restore(encoded:Uint8Array): State;
}
```

The evaluator accepts only validated scope, one input per stream key/sequence and deterministic order from the replay clock. It receives no wall clock, adapter, credential, network or DB client. All price-series definitions below use contiguous eligible **closed** bars in exchange session order. A finalized closing price becomes eligible after its availability time. Terms, basis, timezone, session mask, holiday calendar, vintage, roll/action policy and observation origin are pinned. An overnight price change across a scheduled closure is valid when both adjacent eligible bars are valid. A missing expected bar breaks continuity. An open bar may update a display-only provisional lane with separate identity and cannot mutate finalized state.

Use exact scaled integer accumulators for sums, sums of products and square sums (input scale at most 18), typed units, no finite-width wrap. Define Q(x) as rounding to 18 places half-even. Apply Q once per completed recurrence or named feature value; children take that stored value. Ratios and linear recurrences use exact rationals until Q. `sqrt` and `ln` use a version-pinned correctly rounded decimal algorithm or interval refinement until the Q result is uniquely determined. Reject overflow and invalid logs or divisions explicitly. Normalize negative zero. Values in D03 decimal strings must also fit D02 magnitude. Renderer-only rounding has no effect on strategy comparisons. Fixtures requesting 12-decimal comparison round only the reported result half-even. Q is a feature convention; posting quantum, risk ceiling and executable lot rounding remain D02 rules.

### Rolling arithmetic

Bars start at index 0. N is an integer >=2 unless a feature explicitly allows 1. For a last-N window ending at t, S=Σx and U=Σx². First result at t=N−1. Store a ring, then advance S and U by subtracting the outgoing term and adding the incoming term. Never sum rounded squared deviations. Population variance = (N·U−S²)/N², sample variance = (N·U−S²)/(N(N−1)). A negative numerator indicates corrupt state. Lagged windows explicitly exclude t. Seed Wilder smoothing W_N(x) with Q(S/N) on the first N valid inputs; then W'=Q(((N−1)W+x)/N). Seed EMA_N similarly; then E'=Q(((N−1)E+2x)/(N+1)). Both keep O(1) state and update time after seed.

| Feature and valid parameters | Output rule | First known / incremental state |
|---|---|---|
| SMA(N), EMA(N) | SMA=Q(S/N); EMA as above. Both retain input price units. | t=N−1. SMA ring O(N) space/O(1) time. EMA O(1)/O(1). |
| RSI(N) | d=C_t−C_prev; g=max(d,0), l=max(−d,0). Smooth g,l separately with W. RSI=Q(100G/(G+L)); flat G=L=0 emits neutral 50, only gains 100, only losses 0. | t=N, N changes, previous close and two smoothers. O(1)/O(1). |
| MACD(f,s,h) | 2≤f<s, h≥2; line=Q(EMA_f−EMA_s); signal=EMA_h(line); hist=Q(line−signal). All three have price units. | Line at t=s−1; signal/hist t=s+h−2. Seed signal from first h known line values. O(1)/O(1). |
| Bollinger(N,k), price z-score | k>0. Middle=Q(S/N), sd=Q(sqrt(pop variance)); upper/lower=Q(middle ± k·sd). z=Q((C−middle)/sd) undefined for sd=0. Lagged z evaluates current close against prior-only window when requested. | Bands/current z at N−1, prior-window z at N. One ring and two sums. O(N)/O(1). |
| ATR(N) | TR0=H0−L0; TR=max(H−L, abs(H−Cprev), abs(L−Cprev)). ATR=W_N(TR). Price units. Percent ATR requires separately declared positive denominator. | t=N−1. Prior bar + W. O(1)/O(1). |
| ADX(N) | At 0 both DM=0. u=H−Hprev, v=Lprev−L; DM+=u if u>v and u>0 else 0; DM−=v if v>u and v>0 else 0. Ties zero both. P=W_N(DM+), M=W_N(DM−), A=W_N(TR). DI±=Q(100·P/A), Q(100·M/A) or both zero for A=0. DX=Q(100·abs(P−M)/(P+M)) or 0 for P=M=0. ADX=W_N(DX). | DX t=N−1; ADX t=2N−2, with first valid TR and DMs at 0. O(1)/O(1). Preserve published seed convention in version. |
| Donchian(N) | Before admitting t, Uprior=max(H_{t−N…t−1}), Lprior=min(L_{t−N…t−1}). Break only on strict close outside. Then push t and evict stale indices. | t=N. Monotone deques O(N) space, O(1) amortized per bar. Tied extrema can evict older equal values. |
| Price momentum / returns | Δ_K=C_t−C_{t−K} (K≥1). Ratio return r=Q(C_t/C_{t−K}−1), percent=100r, log=Q(ln(C_t/C_{t−K})); research price-return convention requires both prices strictly positive. Otherwise use a declared price-difference or multiplier-aware P&L feature. | t=K. Ring length K; O(1) time. Index returns and tradeable position P&L have different units. |
| Realized volatility(N,A) | N≥2 nonoverlapping one-bar log returns, sample variance above. vol=Q(sqrt(A·sample variance)); A>0 is fixed eligible intervals/year under the pinned calendar. Specify trading/elapsed-time basis. A feed with irregular unmatched intervals must be resampled using an explicit eligible calendar or rejected. | t=N. N returns ring + sums; O(1) update. Constant returns yield 0; inverse-vol sizing is then undefined. |
| Drawdown | For positive opening equity and external-flow-neutralized NAV, peak=max(prevPeak,NAV); DD=Q(1−NAV/peak), MDD=max(priorMDD,DD). At initial NAV DD=0. Missing marks make DD unavailable; a zero or negative NAV freezes entries and reports loss from last positive peak (DD may exceed 1). | One eligible NAV initializes; O(1)/O(1). Rebase or split the measurement series on unsupported capital flows. |
| Volume / OBV | Native volume must be nonnegative and in one declared unit. Mean=Q(Sv/N), relative volume=Q(V_t/priorMean_N), undefined when priorMean=0. OBV0=0; OBV'=OBV+sign(C−Cprev)·V, no change for flat price. For quote turnover prefer actual traded notional observations; close×volume is a separately labelled approximation. | Mean at N−1, relative at N, OBV change at 1. O(N) or O(1) space/O(1) update. Missing volume invalidates dependent lanes only. |
| Session VWAP | Sum trade price·base quantity / sum base quantity over eligible trades, Q at output. Zero cumulative size yields undefined. Reset at the pinned session open. Bar proxy uses typical price (H+L+C)/3 and matching base volume, with distinct algorithm ID; quote volume and open interest cannot replace base quantity. | After first positive volume. Two exact sums O(1)/O(1); missing trade range invalidates session value until repaired. |
| Efficiency and regime inputs | ER_K=Q(abs(C_t−C_{t−K})/Σ abs(ΔC)) over K changes, 0 for flat path. Vol percentile = Q((count(prior v < v_t)+0.5·count(prior v=v_t))/R) for R prior known vol samples. Breakout flag from prior Donchian. Combine with ADX and trend sign under the versioned strategy regime policy. | ER first at K, O(K) ring/O(1). Rank first R samples after vol warmup, O(R) state/O(log R) using ordered multiset with counts. Missing one required input makes regime uncertain. |
| Relative strength | Benchmark excess momentum=Q(r_K(asset)−r_K(benchmark)) on the same as-of cut and currency/adjustment basis. Universe rank of lagged-return scores uses average rank on ties (ascending; 1=lowest), percentile=(rank−1)/(M−1), undefined for M<2. Membership, FX and liquidity filters use versions already published at cut. | Aligned K-lag closes for both legs. O(1) per pair plus input rings; full cross-sectional sort O(M log M) per rebalance, stable instrument ID for deterministic tie iteration. |

### DAG, recovery and scaling

Canonical feature key = digest of schema major, algorithm/version/parameters, upstream feature IDs and revisions, instrument/spec, provider/feed/basis, timeframe/calendar/timezone, origin/simulator, entitlement partition and allowed use, snapshot/manifest/correction generation, precision and seed/missing policies. Include ordered leg identities, information-availability cut and benchmark/universe revision for cross-market features. Equal symbols or periods do not establish equivalence. Tenant-private financial inputs always use account/mode-specific namespaces. Reject cycles, incompatible units/clocks and unbounded dependency fanout at DAG compile time.

1. Obtain the entitled feed lease from D04. Compile normalized specs to a topologically sorted DAG; reuse identical nodes for all eligible consumers. Node state is owned by one fenced partition writer. Evaluate each node once per unique accepted cursor. Queue only dependent bots registered to that node. Toggle visibility without opening another upstream or rerunning already-cached computations.
2. Validate bar IDs, timestamps, monotonic source generation, as-of cut and quality. Never read an unavailable revision. Duplicate ID/revision produces no new output. On a missing expected bar, block dependent entries and report GAP; start an explicitly identified new contiguous segment if policy permits, resetting rolling windows, smoothers, channels and previous close. Retain old checkpoints. Preserve independent healthy protection inputs. Gap-dependent session VWAP remains unavailable until whole-session reconstruction or next reset.
3. Commit versioned checkpoint + output revision + dependent work keys with the same account-independent feed epoch/cursor compare-and-set. State includes exact accumulator values, ring/deque contents and order, smoothing seeds, previous bar, last cursor, cut and output hash. Resume only from matching spec, revision, entitlement, code and calendar. Group commits in bounded batches; losing a batch replays from last complete checkpoint. Applying the same sequence from checkpoint must match cold replay (including missing reasons).
4. On a confirmed correction, persist the original and revised facts with their availability times, fork calculation from the nearest earlier checkpoint, recompute downstream features and emit revised display/research data. Original strategy decisions retain their original input hashes. A correction cannot resubmit an intent keyed to an already settled decision cut. A fresh decision uses the current allowable revision.
5. Partition ingestion by D04 feed, feature workers by DAG/input, strategy evaluation by run, risk/execution/attribution by canonical account and research by experiment. Persist durable due work, bound concurrency by measured CPU/pool budgets, prioritize protection/reconciliation and shed expired signals. Share base feature state across modes only through read-only, entitlement-verified immutable outputs.

## Legacy versions and renderer contract

At the Predator D04 baseline (`c64e7d5077d960a34d20dcdc96e0ab953cf5f251`) and BitbotUI governance HEAD (`25e72248d69781959275aae2b3011d4c3c9619b5`), preserve these separate IDs in replay provenance. A validated standard reference implementation and an independent reviewer must pass the same vectors before production promotion.

| Source | Behavior to pin in a compatibility lane |
|---|---|
| Predator src/utils/indicatorTechnicalCalculation.ts:2,17,45,68 | SMA slices each window; bands use population variance. EMA seeds from first N closes while processing index N−2 and smooths the Nth value again, so closes [10,20,30] yield EMA(3)=25 vs standard seed 20. MACD inherits these EMA seeds. `legacy.chart.batch.1` is display/comparison only. |
| Same file:120,155,205 | Chart RSI Wilder updates produce 50 on flat seed but later 100 when loss stays zero. ATR uses early seed with α=2/(N+1); ADX uses EMA-style smoothing and initializes from first DX. Differences in first valid index and values must appear in algorithm comparison. |
| src/utils/rsiHelper.ts:7; src/Bot/tradingBot.ts:432–455,546; src/services/strategy.service.ts:170,182 | Rolling simple gain/loss bot/helper and analytical SMA50/200 cross are comparison baselines. Retain their own thresholds, warmup, price source and legacy arithmetic. The bot and helper return 100 for zero mean loss, including all-flat windows. The bot returns NaN on insufficient history, the helper returns null. Translate both to an explicit warmup in the presentation adapter while retaining raw legacy behavior in compatibility tests. No strategy fallback on unknown ID. |

| `src/services/cryptoIndicators.ts:9–12,137–151,293–303` | The crypto summary computes a trailing SMA and a scalar MACD on at least 50 closes using EMA12/26 seeded from the first close. That MACD is a third definition, distinct from both chart-line variants. Pin `legacy.crypto.summary.1` for comparison. |
| `src/services/rsiService.ts:31–53,65–75`, `src/services/yahooIndicators.ts:13–32` | The RSI overlay joins external date-keyed RSI to another candle source. Yahoo summary supplies provider-calculated averages and other statistics. Record provider, series basis, timestamp and provenance; these values lack the local standard feature seed contract. |
| `src/services/signalEngine.ts:59–65,101–110,125–134,161–205` | Legacy signal aggregation requests hourly Yahoo bars for 4h, replaces missing OHLC with zeros, uses legacy chart indicator series and looks backward for finite values. Its heuristic score/strength belongs to a named legacy display lane. Block those substitutions in quantitative decision inputs and do not interpret scores as probabilities. |

Classic remains the existing Technical Analysis view (`BitbotUI/client/src/pages/analysis-page.tsx:422`, `client/src/components/chart/stratigy-chart.tsx:170`). Keep candlesticks, timeframe selector (1m/15m/1h/4h/1d/1w), hover, zoom/pan, visible-range controls, overlays and independent visibility toggles. Classic and Astra are renderer adapters over **one** immutable D04 ChartFrame and one state owner. The frame carries context, input manifest/cut and lane descriptors, warmup masks and chart series. Signals carry observed and decision times; confirmed fills carry independent execution time. State = instrument/spec/source, timeframe, chosen feature IDs/versions/params, visible output IDs, viewport UTC start/end and follow-latest flag, selected cursor time and pane settings. Preserve state on switch; if viewport falls outside the new renderer extent, clamp to shared extent and report it. Unsupported pane/interaction disables that comparison, retaining Classic.

SMA, EMA and Bollinger bands overlay price. MACD includes MACD/signal lines and histogram, RSI and ADX have oscillator panes, ATR has a price-unit pane. Show effective parameters and units in legends, explicit gaps for unavailable/warmup and preserved numeric zero. Keep the legacy BB name translation and SMA-period discrepancy visible until separately corrected. Renderer A/B freezes frame, range, visible outputs, dataset cut, device profile and animation policy. Compare frame/series hashes, candle count, warmup masks and interaction behavior first, then measure frame time p50/p95, memory and input-to-paint during toggles and pan. Algorithm A/B freezes renderer, input and cut, varies only a named algorithm version, reports per-timestamp deltas and seed differences. Never feed chart-only calculations back into risk, strategy or execution. D06 owns renderer selection, UX, feature flags and any comparison UI. Retirement of Classic requires explicit approval following correctness, feature parity, performance and UX review.


### Typed presentation boundary and fixture interpretation

```ts
type ChartState = Readonly<{
  instrumentSpec: string, source: string, timeframe: string,
  lanes: ReadonlyArray<{id:string, version:string, paramsHash:string, visible:boolean}>,
  viewport: {fromUTC:string, toUTC:string, followLatest:boolean},
  cursorUTC: string|null, paneHeights: Readonly<Record<string,number>>
}>;
interface Renderer {
  mount(frame: Readonly<ChartFrame>, state:ChartState,
        onGesture:(change:Partial<ChartState>)=>void):void;
  present(frame: Readonly<ChartFrame>, state:ChartState): void;
  dispose():void;
}
```

The owner holds the D04 frame subscription and state outside either renderer. On switch, capture the current viewport, dispose chart-only listeners/resources, and mount the new renderer against the same references. An older async response cannot overwrite a more recent selection. A renderer has no fetch, subscription or calculation port. Preserve the existing 1m transition default disabling BB in Classic (`client/src/components/chart/stratigy-chart.tsx:105–112`); switching renderers on the same timeframe must not reset a user override. Display-only swing annotations require the later confirmation timestamp from the D04 chart contract.

The `feature-*` fixtures use decimal strings and zero-based sample indexes. A null before the first valid value is warmup, unless an explicit missing-reason series says otherwise. The restored path in `feature-rolling-parity` compares its prefix checkpoint outputs plus its resumed suffix with the full output. In `chart-renderer-same-frame`, the compact frame projection uses Unix seconds and omits frame fields held fixed by the test. Hash the UTF-8 projection JSON with keys sorted recursively, array order preserved and no whitespace. The digest covers the zero histogram and missing reason. This checks the adapter input contract. Runtime render, frame-rate, viewport, accessibility and cleanup parity require a future D06 browser harness. Proposed `TA.std.1` variants remain versioned candidates pending independent implementation parity and promotion.
