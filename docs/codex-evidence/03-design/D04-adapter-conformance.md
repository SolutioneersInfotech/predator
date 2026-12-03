# D04 · Adapter conformance and chart compatibility

Design targets for R06/R07/R08/R13/R17. Source review uses BitbotUI `25e72248d69781959275aae2b3011d4c3c9619b5` and Predator `3c809e50d98cb5c87e27d9c718659379d7304ba6`. D03 v1 remains the baseline. Everything labelled proposed below is a future implementation or fixture. No provider, runtime or renderer qualification was performed here.

## Existing Technical Analysis behavior to preserve

| Source evidence at these commits | Compatibility consequence |
|---|---|
| BitbotUI `client/src/pages/analysis-page.tsx:422–442` passes controlled symbol/timeframe, enables indicator toggles and displays an insights overlay beside a separate technical summary. `client/src/components/trading/dashboard.tsx:353–370` also uses the chart and summary. | Keep the current page composition and renderer. Keep timeframe selection, independent visibility controls, overlays, separate panes, tooltip and legend behavior through a data adapter. |
| `client/src/components/chart/TimeframeSelector.tsx:8–15` offers 1m, 15m, 1h, 4h, 1d, 1w. `IndicatorToggleBar.tsx:28–49` exposes all seven families. `client/src/types/chart-types.ts:24–85` contains timeframe-specific periods. | Preserve the six choices for existing eligible data. Disable unsupported combinations with a reason. Distinguish one minute from one month in labels. Refetch against the new chart context on a timeframe switch. |
| `client/src/components/chart/stratigy-chart.tsx:170–229` fetches price candles then calls a second endpoint for indicators; its effect depends on symbol, timeframe and toggles at line 804. `client/src/hooks/useIndicatorSeries.ts:34–50,69–97` describes aligned nullable arrays, fetches with a legacy bearer token and discards response metadata. Predator `src/services/cryptoIndicators.ts:71–89` fetches Binance candles for the indicator computation. | Unify candle lineage, reuse an authorized shared observation stream and memoize derived lanes. Switching a lane's visibility cannot change candle source or open another upstream connection. Use D03 sessions and explicitly bind dataset/observation revisions. |
| `IndicatorToggleBar.tsx:16,37` labels SMA using the slow EMA period. `useIndicatorSeries.ts:74–81` sends EMA parameters but no SMA period. Predator `src/controllers/indicatorsSeriesController.ts:45–61,70–99` defaults SMA to 50. Frontend types use `bb` but toggle uses `bbands`; the backend checks `bbands` and returns `bb` at `src/services/cryptoIndicators.ts:97–99`. | Show the effective SMA period acknowledged by the computation. If choosing the existing displayed SMA-21 preset at 1m or SMA-26 at 15m, send that parameter explicitly. Translate legacy BB request and response names in one presentation adapter. |
| `stratigy-chart.tsx:50–51,851–896` uses UTC seconds and separate RSI/MACD/ADX/ATR panes. `client/src/lib/chartHelper.ts:38–64` confirms a swing by examining later bars. `client/src/components/trading/chart.tsx:25–36` supplies example commodity data and a gold fallback. | Convert wire UTC to renderer time once. A confirmed visual swing needs a distinct availability timestamp before use in research. Isolate sample data behind a labelled SIMULATED fixture. Missing production data yields unavailable. |

## Common chart input

Use a single presentation adapter for both current and future renderers. Its inputs are D03 `Bars`, `Analysis`, `ChartAnnotations` and the authorized `market.bar` stream. Join by exact spec, source, bar interval, currency, UTC open and close, adjustment/roll policy and dataset revision. Keep chart time, signal observation/decision time, and fill execution time distinct. Use a shared session-calendar aggregation policy for both renderers. On any provenance or revision mismatch invalidate the joined view and request a consistent snapshot. Discard late responses for an earlier selection.

Proposed internal renderer DTO (no change to D03 v1 payloads):

```ts
type Lane = { outputId: string; indicatorId: string; algorithmVersion: string;
  parameters: Record<string,string>; pane: 'price'|'rsi'|'macd'|'adx'|'atr';
  unit: string; legend: string; style: 'line'|'histogram'; warmupBars: number };
type PlotValue = { state:'known'; decimal:string }
  | { state:'missing'; reason:'warmup'|'gap'|'undefined'|'unsupported' };
type ChartFrame = { context:ChartContext; provenance:Provenance; inputRevision:string;
  policyRevision:string; lanes:Lane[]; rows:Array<{bar:Bar; values:Record<string,PlotValue>}>;
  signals:Signal[]; fills:Annotation[] };
```

Pin the source snapshot/manifest, entitlement, algorithm hash, parameter tuple, input column, units, calendar, warmup seed/history and decision cut. Data-plane cache key includes those fields; one display frame can reuse common rolling features. Cache/delivery authorization must be checked again on entitlement downgrade. Retain precise decimal wire strings until the renderer's display conversion; round hover labels only at formatting time. Derive OHLC and features from the same underlying authorized series. For a renderer comparison pin the identical frame hash and visible range, then compare timestamps, candle count, gap masks, series values, pane assignments and legends independently of colors or pixels. A hidden lane stops drawing; toggling it back can reuse the cached calculation. Price gap at a scheduled open stays visible. No points should bridge gaps as if continuously observed.

### Indicator descriptors

The following numerical defaults reproduce the *requested UI profiles* where specified; each algorithm still requires a version and golden-vector review. SMA/EMA/MACD/Bollinger use closes. ATR/ADX need high/low/close and a previous close. Define finite parameters, warmup observations per output, seed method, smoothing variant, required lookback, missing-bar invalidation and zero-denominator behavior before publication.

| Family | Declared inputs/parameters | Presentation output and warmup |
|---|---|---|
| SMA | `period`, close. Pin actual selected value. | Price overlay, one quote-price line, legend includes period. First value at N valid closes. |
| EMA | Fast/slow 9/21 (1m), 12/26 (15m), 20/50 (other offered intervals). | Two price overlays and legends. SMA-seeded variant first emits each lane at its Nth close. |
| MACD | Fast/slow/signal 8/17/9 (1m), 12/26/9 elsewhere. Pin EMA seed and run signal smoothing on valid MACD outputs. | Separate pane. MACD and signal lines, difference histogram; units are price differences. Signal/hist first eligible after slow+signal−1 valid closes for the SMA-seeded version. |
| Bollinger Bands | `period=20, standardDeviations=2`, population variance version. | Upper, middle and lower price overlays; legend gives period and width. First complete triple at N closes. |
| RSI | Period 7 (1m), 9 (15m), 14 otherwise; record smoothing and behavior for a flat series. | Oscillator pane, 0–100 units, separate optional 30/70 visual guides. Wilder seed requires N consecutive close changes. |
| ADX | Period 10 (1m), 14 otherwise. Name directional movement/smoothing and initial TR policy. | Separate strength pane, 0–100 units. Publish first eligible sample for the version; a classic N-DX seed needs N valid DX after initial smoothing. |
| ATR | Period 10 (1m), 14 otherwise. Name TR, previous-session close and smoother. | Separate pane in price units. Wilder seed needs N valid TR samples; a percentage presentation additionally needs a specified, valid denominator. |

The backend implements population bands (`src/utils/indicatorTechnicalCalculation.ts:45–64`), early EMA seeding (`17–42`), EMA-style ATR (`175–202`) and EMA-style ADX (`237–289`). For closes [10,20,30], a conventional SMA-seeded EMA(3) first yields 20; the existing path seeds on iteration two then smooths the third price again. Keep the legacy calculation as an identified version pending parity review. Never claim the Wilder and legacy outputs match. A feature engine may share computations with research only when its verified version, state, input manifest and as-of cut agree. Strategy evaluation consumes the authoritative closed input, never a renderer's JS numbers, overlays or hover-derived signal.

## Optional port extensions and compatibility gates

D03's Instruments, MarketData, Capabilities, AccountSnapshots, OrderExecution, Reconciliation and ExecutionEvents stay as small base ports. Advertise each optional interface by registry name, schema revision, supported operations, scoped product/spec, mode, entitlement, time coverage and evidence reference. Missing interfaces return `unsupported`. A registration supplies no execution eligibility. Example internal extension signatures use D03's `Read<T>`, `Feed<T>`, `ReadContext`, `BrokerContext`, `ProductKey` and `WriteResult`.

| Proposed interface | Typed contract and review requirements |
|---|---|
| Historical/advanced data | `AdvancedData.page(ctx, product, query) → Read<Page<TimedObservation>>`. Query pins dataset kind, as-of cut, calendar, source revision, entitlement and interval. A discriminated union covers funding/settlement, dated curve legs, OI/liquidations, membership/corporate actions, macro actual/vintage/consensus, option-chain/Greek observations and FX. Each kind has independently validated units, keys and completeness; no substitution between kinds. |
| Rich chart descriptors | Current D03 Indicator/Series supports a single scalar output per series. A local adapter can expand MACD into line/signal/hist lanes with stable output IDs and use a known versioned descriptor registry. For missing-reason, pane, seed, manifest and revision details beyond v1, propose a separately negotiated chart-frame resource/schema with the DTO above. Keep the existing strict v1 objects valid byte-for-byte for v1 clients. Reject a comparison if the old response cannot prove identical inputs. |
| Margin observations | `MarginFeed.snapshot(ctx) → Read<MarginSnapshot>` and optional `listen(ctx,after?) → Feed<MarginSnapshot>`. Include canonical scope, collateral unit, equity, initial/maintenance requirement, observed time, freshness, effective leverage/position mode and complete/partial fields. Missing figures are explicit and cannot relax risk. |
| Conditional protection | `ConditionalExecution.install(ctx, approvedProtection) → Promise<WriteResult>`, plus `inspect(ctx,clientId)` and cancel/replace capabilities separately. Approved protection binds parent intent, scoped risk/fence, trigger basis, direction, leg, reduce-only quantity, precision and time-in-force. Distinguish acknowledged trigger, armed, fired child order, confirmed fill, canceled and unknown. Verify amendment atomicity and linkage before relying on native SL/TP. |
| Execution event recovery | Preserve D03 order/fill/bust union and gap handling; optional adapter evidence records cursor domain/retention, sequence-reset behavior, replay pages, source identity scope and snapshot barrier. Add new payload variants in a negotiated version only. When private streaming is unsupported, qualified scoped polling may reconcile within documented freshness limits. |
| Rights/quotas | Registry policy port evaluates contract reference, requested use, geography, environment and scope; returns allow/deny, effective expiry, quota bucket, cost and outstanding verification. Expiry or unresolved terms remove the operation from discovery. Display and non-display/automation have independent permissions. |

D03 uses strict JSON schemas and discriminated unions. A new enum member, field, frame or request type needs a version negotiation and regenerated client/fixtures before deployment. Compile both versions, prove v1 fixtures continue to decode, and make unknown variants fail closed. Keep D03 v1 market/limit input unchanged. D05 owns trigger logic, risk policy and strategy equations.

## Adapter qualification suite

Normal CI uses synthetic inputs, deterministic clocks, simulated credentials represented by opaque handles, and a test transport with external network disabled. Record adapter/version, environment, fixture hashes, expected calls and committed result. Mock passage qualifies local behavior only. Before production beta, require separate current rights, broker eligibility and controlled evidence for each product/environment. LIVE stays disabled.

| Case | Injection and measurable acceptance |
|---|---|
| Spec and units | Two plausible symbols with different venue/expiry/multiplier; submit off-tick, fractional lots, missing multiplier, valid negative linear price and invalid nonpositive inverse price. Ambiguous/bad terms result in zero submission calls; verified valid terms normalize exactly once with canonical units. |
| Duplicate observations and gaps | Feed sequences 10,10,12 then repair 11 from the same source. Duplicate emits no extra closed bar/intent. Watermark stops at the hole until contiguous replay reconciles. Conflicting payload with equal ID is quarantined. |
| Late revision/replay | Seal a 60s candle, deliver an authorized late correction and then a corrected archive revision. Earlier decision and manifest remain reproducible by as-of time. New revision invalidates affected derived lanes, emitting one revised display and no retrospective trade. |
| Disconnect, flood and lease takeover | Two consumers share one feed, old owner resumes after lease expiry and upstream reconnects repeatedly. Current owner alone may commit ticks. Backoff is jittered, buffer bounded and quota reserves protect exits/reconciliation. UI/network subscriber count cannot multiply provider sessions. |
| 429s, rights withdrawal, stale observations | Simulate weighted-quota exhaustion, clock skew, heartbeat loss and withdrawn entitlement. Honor retry-after, shed optional history and prevent stale/new exposure. Revoke cached/replayed access immediately; another tenant cannot subscribe using the old cursor. |
| Unsupported and second provider | Register a data-only mock, then a simulated execution mock with a new ID. Selectors update without frontend changes. No SDK import in core, no venue-order capability on first mock; unsupported dataset/conditional type returns typed reason. |
| Lost acknowledgement | Venue mock accepts once then times out; lookup returns no_match/inconclusive. One durable logical intent, held reserve and UNKNOWN; no blind second submit. Confirm using reliable fills/history or leave case open. |
| Partial/out-of-order | Inject one fill before ACK, duplicate it, cancel racing another partial fill, then a bust. Source-key dedup, confirmed quantities, allocated fees and adjustments reconcile. A late ACK never regresses a terminal state. |
| Native protection and position modes | Run separate netted/hedged fixtures; reject missing verified leg, unsupported reduce-only/trigger basis, or unverified simultaneous TP/SL. Fire a trigger followed by partial child fills. Report armed/fired/filled distinctly and cap cumulative exits at reconciled free leg lots. |
| Mode and account isolation | PAPER/BACKTEST identities denied venue adapter construction, secret lookup and broker egress. Tenant A cannot read tenant B's retained historical manifest, private events or connection. Invocations and private payload deliveries at these boundaries remain zero. |
| Chart parity | For one labelled fixture with 60+ bars, a period-3 seed vector, gap and revision, toggle all seven families on both renderers across supported timeframes. Assert same chart-frame hash, effective periods, pane units, output timestamps and per-output warmup mask. No extra upstream input subscription on lane changes. Render unsupported/warmup/stale distinctly. A numeric zero remains visible. |

**Promotion.** First slice uses one simulator, one labelled dataset and basic overlays on the existing chart. Competition adds the five-market labelled inputs, four foundational families, seven verified display toggles where entitled and second mock registration. Beta requires product/account-specific entitlement, execution/reconciliation evidence, native protection semantics and measured freshness limits. Subsequent qualification of advanced datasets/strategies is tracked independently per product/candidate and contract version.

**Static checks completed in D04.** Compared each of the 50 candidate IDs and its family assignment with P02; all matched and covered all 15 families. Validated the five synthetic Instrument/Capability pairs against the D03 v1 JSON Schema with UUID format checks, checked identity and spec agreement, one example per market group, and disabled execution on every real discovery example. Relative evidence links resolved. These document checks did not execute adapter fixtures, render charts, import datasets or establish product rights.
