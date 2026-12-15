import {btc,costs,fixtureGrant,fixtureManifest,fixtureTape} from "./marketPaper/fixture.js";
import {advanceWindow} from "./marketPaper/frames.js";
import {matchObservedQuote} from "./marketPaper/matcher.js";
import type {PaperBar} from "./marketPaper/source.js";
import { createHash } from "node:crypto";
import { decimal, format, SCALE } from "../quantitative/decimal.js";
import type { ClosedInput } from "../quantitative/trendFeatures.js";
import type { AccountScope } from "../storage/operationalStore.js";
import { canonical } from "../backtest/manifest.js";
import { syntheticEvent } from "./continuous/tape.js";
import { cadence,cadenceRevision,type Cadence } from "./continuous/config.js";
import { interval } from "../strategy/research/features.js";
import { catalogueVersion, requireVariant, resolveProfile, type Profile, type Variant } from "./futuresProfiles.js";
import { evaluateFutures, futureFeatures, policy, type Target } from "./futuresSignals.js";
import { createFuturesStore, type FuturesMode, type Projection, type Receipt, type RunGate, type RunOp } from "./store.js";

type Base = { id: string; at: number; revision: string; source: "synthetic-raw.1" | "fixture-market.1" };
export type Quote = Base & { kind: "quote"; bookAt?:number; effectiveAt: number; bid: string; ask: string; mark: string;
    index?: string; bidLots: number; askLots: number };
export type FuturesEvent = Quote
    | (Base & { kind: "bar"; bars?:PaperBar[];reset?:boolean; opensAt: number; closesAt: number; high: string; low: string; close: string })
    | (Base & { kind: "pause" | "resume" | "gap" | "halt" })
    | (Base & { kind: "funding"; cutoff: number; index: string; rate: string })
    | (Base & { kind: "expiry"; settle: string })
    | (Base & { kind: "roll"; successor: string });

export type Manifest = {
    version: "futures-run.1"; catalogue: typeof catalogueVersion; policyHash: string; mode: FuturesMode;
    variant: Variant; feePerLot: string; initialRevision: string; successors: Record<string, string>; datasetHash: string | null; cadence?:Cadence;
};
export const digest = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
const uuid = (value: unknown) => {
    const x = digest(value);
    return `${x.slice(0,8)}-${x.slice(8,12)}-5${x.slice(13,16)}-8${x.slice(17,20)}-${x.slice(20,32)}`;
};
export function manifest(mode: FuturesMode, variant: Variant, initialRevision: string, events?: readonly FuturesEvent[]): Manifest {
    const spec = resolveProfile(initialRevision);
    requireVariant(variant, spec);
    if ((mode === "BACKTEST" && (!events?.length || events.length > 4096)) || (mode === "PAPER" && events !== undefined))
        throw Error("Expected a finite replay dataset or a forward wallet");
    return { version: "futures-run.1", catalogue: catalogueVersion, mode, variant, initialRevision,
        policyHash: digest(policy), feePerLot:policy.feePerLot, successors: spec.successor ? { [spec.revision]: spec.successor } : {},
        datasetHash: events ? digest(events) : null };
}

export function continuousManifest(variant:Variant,revision:string,resolution:Cadence["resolution"]):Manifest {
    const spec=resolveProfile(revision);
    requireVariant(variant,spec);
    const baseCadence=cadence(variant,resolution);
    const runCadence={...baseCadence,annual:spec.annual*(interval/baseCadence.step)};
    return {...manifest("PAPER",variant,revision),cadence:runCadence,
        policyHash:digest([policy,cadenceRevision,runCadence])};
}

type Desired = { reason: string; decisionId: string; at: number; expires: number; lots: number; atr: string | null; equity: string | null };
type Active = { orderId: string; epoch: string; side: number; total: number; filled: number; fills: string[];
    limit: string; sent: number; expires: number; reduce: boolean; reason: string; atr: string | null };
type Stop = { side: number; extreme: string; stop: string; atr: string; triggered: boolean };
type State = { version: "futures-state.1"; revision: string; bars: ClosedInput[]; quote: Quote | null;
    quoteWatermark: number; paused: boolean; desired: Desired | null; active: Active | null;
    stop: Stop | null; opened: number | null; positionAge: number; lastFlat: number | null; rearm: number };
type Decision = Target & { id: string; variant: Variant; revision: string; cut: number; expires: number; featureHash: string | null };
type Outcome = { cursor: number; decision: Decision | null; actions: string[]; projection: Projection };
const initial = (revision: string): State => ({ version: "futures-state.1", revision, bars: [], quote: null,
    quoteWatermark: 0, paused: false, desired: null, active: null, stop: null, opened: null, positionAge: 0, lastFlat: null, rearm: 0 });

function price(spec: Profile, raw: string) {
    const p = decimal(raw);
    if (p < decimal(spec.minPrice) || p > decimal(spec.maxPrice) || p % decimal(spec.tick)) throw Error("Price outside raw contract grid");
    return p;
}

function validate(event: FuturesEvent, spec: Profile, s: State,step:number) {
    if (event.source !== (spec.revision===btc.revision?"fixture-market.1":"synthetic-raw.1") || event.revision !== spec.revision ||
        !/^[A-Za-z0-9._:-]{1,96}$/.test(event.id) || !Number.isSafeInteger(event.at) || event.at <= 0)
        throw Error("Unqualified or invalid source event");
    switch (event.kind) {
        case "quote": {
            const bid = price(spec, event.bid), ask = price(spec, event.ask);
            price(spec, event.mark);
            if (spec.kind === "perpetual") price(spec, event.index);
            else if (event.index !== undefined) throw Error("Dated quote does not carry an index fixing");
            if (ask < bid || ask - bid > decimal(spec.tick) || !Number.isSafeInteger(event.effectiveAt) ||
                event.effectiveAt <= s.quoteWatermark || event.effectiveAt > event.at || event.at - event.effectiveAt >= policy.quoteTTL ||
                [event.bidLots, event.askLots].some(x => !Number.isSafeInteger(x) || x < 0 || x > 10000))
                throw Error("Invalid or repeated executable quote");
            return;
        }
        case "bar": {
            const low = price(spec, event.low), high = price(spec, event.high), close = price(spec, event.close);
            if (!Number.isSafeInteger(event.opensAt) || event.opensAt % step || event.closesAt !== event.opensAt + step ||
                event.at < event.closesAt || event.at - event.closesAt >= policy.signalTTL || low > close || close > high ||
                (s.bars.length > 0 && s.bars.at(-1).closesAt !== event.opensAt))
                throw Error("Invalid closed-bar sequence or stale cut");
            return;
        }
        case "funding":
            if (spec.kind !== "perpetual" || !Number.isSafeInteger(event.cutoff) || event.cutoff > event.at)
                throw Error("Funding requires an effective aligned perpetual cutoff");
            price(spec, event.index);
            return;
        case "expiry":
            if (spec.kind !== "future" || event.at < spec.expiry) throw Error("Expiry requires a dated cash settlement");
            price(spec, event.settle);
            return;
        case "roll":
            if (spec.kind !== "future" || event.successor !== spec.successor) throw Error("Unsupported contract roll");
            return;
        case "pause": case "resume": case "gap": case "halt":
            return;
        default: throw Error("Unknown futures event");
    }
}

const position = (p: Projection, owner: string) => {
    const held = p.attributedLots[owner] ?? 0;
    if (held !== p.signedLots) throw Error("Unexpected unattributed futures inventory");
    return held;
};
const priceFor = (quote: Quote, side: number) => side > 0 ? quote.ask : quote.bid;
const rawLimit = (spec: Profile, side: number) => side > 0 ? spec.maxPrice : spec.minPrice;
const confirmed = (p: Projection) => p.perpetualRisk && p.perpetualRisk.liquidationState !== "clear";
const fresh = (q: Quote | null, at: number) => q && at - q.effectiveAt < policy.quoteTTL;

// Round protective thresholds toward earlier risk reduction, including below zero.
function threshold(anchor: string, atr: string, multiple: string, tick: string, side: number) {
    const step = decimal(tick) * SCALE;
    const scaled = decimal(anchor) * SCALE - BigInt(side) * decimal(atr) * decimal(multiple);
    const q = scaled / step, r = scaled % step;
    return format((q + (side > 0 && r > 0n ? 1n : side < 0 && r < 0n ? -1n : 0n)) * decimal(tick));
}
function boundStop(spec: Profile, value: string) {
    return decimal(value)<decimal(spec.minPrice)?spec.minPrice:decimal(value)>decimal(spec.maxPrice)?spec.maxPrice:value;
}
function tighten(side: number, a: string, b: string) {
    return side > 0 === (decimal(a) > decimal(b)) ? a : b;
}

export function createFuturesRunner(mode: FuturesMode, env: NodeJS.ProcessEnv, replay?: readonly FuturesEvent[], sharedStore?:ReturnType<typeof createFuturesStore>) {
    if (mode === "PAPER" && replay !== undefined) throw Error("PAPER cannot consume a replay plan");
    const events = replay && structuredClone(replay);
    const replayHash = events ? digest(events) : null;
    const store = sharedStore??createFuturesStore(mode, env);

    type Fixture = ReturnType<typeof fixtureManifest>;
    async function consume(scope: AccountScope, input: FuturesEvent, cursor: number,lease?:{worker:string;epoch:string}) {
        const event = structuredClone(input);
        if (mode === "BACKTEST" && event.kind!=="halt" && (!events?.[cursor] || digest(events[cursor]) !== digest(event)))
            throw Error("Replay event differs from pinned dataset");
        const eid = uuid(["futures-event.1",event.id]);
        return store.step<Partial<State>, Manifest | Fixture, Decision, Outcome>(scope,eid,event,cursor,async (start, gate) => {
            const {manifest: m, attribution, runId} = start;
            const market=m.version==="fixture-market.1";
            const expected = market ? fixtureManifest(m.variant,m.cadence.resolution,m.scenario) : m.cadence&&mode==="PAPER"&&lease
                ?continuousManifest(m.variant,m.initialRevision,m.cadence.resolution)
                :manifest(mode,m.variant,m.initialRevision,events);
            if (digest(expected) !== digest(m) || (market ? mode!=="PAPER" || !lease : m.datasetHash !== replayHash)) throw Error("Unpinned futures run");
            if(market){
                const pinned=fixtureTape(m.cadence.resolution,m.scenario)[cursor];
                if(!pinned||digest(pinned)!==digest(event))throw Error("Unpinned market observation");
            }else if(event.source!=="synthetic-raw.1"||m.cadence&&digest(syntheticEvent(m,cursor))!==digest(event))throw Error("Unpinned continuous observation");
            const s = (start.checkpoint.version ? structuredClone(start.checkpoint) : initial(m.initialRevision)) as State;
            if (s.version !== "futures-state.1" || s.revision !== start.projection.revision) throw Error("Checkpoint revision mismatch");
            const bound=market?btc:resolveProfile(s.revision);
            const spec=m.cadence?{...bound,annual:m.cadence.annual}:bound;
            const step=m.cadence?.step??interval;
            const window=market&&event.kind==="bar"?advanceWindow({kind:"bar",at:event.at,bars:event.bars!,reset:event.reset},
                s.bars as PaperBar[],fixtureGrant(m.cadence.resolution),spec.tick):null;
            if(!window||window.ready)validate(event,spec,s,step);
            if(market && start.projection.activeOrder && (start.projection.activeOrder.filled!==s.active?.filled ||
                start.projection.activeOrder.lots!==s.active?.total || start.projection.activeOrder.epoch!==s.active?.epoch ||
                start.projection.activeOrder.state!=="submitting" || start.projection.activeOrder.reduceOnly!==s.active?.reduce))
                throw Error("Market reconciliation required");
            let projection = start.projection, decision: Decision | null = null, ordinal = 0;
            const actions: string[] = [];
            const stable = (label: string) => uuid([runId,eid,label,ordinal++]);
            const act = async <T>(op: RunOp, payload: object = {}, id = stable(op)) => {
                const out = await gate<T>(op,id,payload);
                if (op !== "read") actions.push(op);
                return out;
            };
            const refresh = async () => { projection = await act<Projection>("read"); };
            const held = () => position(projection,attribution);
            const terminal = async (complete: boolean) => {
                const o = s.active!;
                await act<Receipt>("terminal",{ orderId:o.orderId,epoch:o.epoch,state:complete?"complete":"canceled",
                    filled:o.filled,quiesced:true,fills:o.fills });
                s.active=null;
                await refresh();
            };
            const adopt = async (order: Receipt, side: number, total: number, limit: string, expires: number,
                reduce: boolean, reason: string, atr: string | null) => {
                const prepared=await act<Receipt>("prepare",{orderId:order.orderId,epoch:order.epoch});
                s.active={orderId:prepared.orderId,epoch:prepared.epoch,side,total,filled:0,fills:[],
                    limit,sent:event.at,expires,reduce,reason,atr};
                await refresh();
            };
            if ((s.active?.orderId ?? null) !== (projection.activeOrder?.orderId ?? null))
                throw Error("Unresolved execution conflicts with checkpoint");

            if(start.entriesEnabled!==undefined) {
                s.paused=!start.entriesEnabled;
                if(s.paused||start.cancelOpening) {
                    if(s.active&&!s.active.reduce) await terminal(false);
                    s.desired=null;
                }
            }
            const terminalDatedHalt=event.kind==="halt"&&!market&&Boolean(m.cadence)&&Boolean(lease)&&
                spec.kind==="future"&&!spec.successor&&event.at>spec.expiry&&held()===0&&!s.active;
            if(event.kind==="halt"&&start.cancelAuthorized!==true&&!terminalDatedHalt) throw Error("Unapproved synthetic halt");
            switch (event.kind) {
                case "halt":
                    if (s.active) await terminal(false);
                    s.desired=null;
                    break;
                case "pause":
                case "resume":
                case "gap":
                    if (event.kind!=="gap") s.paused=event.kind==="pause";
                    else { s.bars=[]; s.quote=null; }
                    s.desired=null;
                    if (s.active && !s.active.reduce) await terminal(false);
                    break;

                case "funding":
                    await act("perpFixing",{source:"synthetic-perpetual.1",cutoff:event.cutoff,index:event.index,rate:event.rate});
                    if (s.active && s.active.sent<event.cutoff) await terminal(false);
                    await act("perpFund",{cutoff:event.cutoff});
                    s.desired=null;
                    await refresh();
                    break;

                case "expiry":
                    if (s.active) await terminal(false);
                    if (held()) {
                        if (spec.kind!=="future") throw Error("Expiry requires cash settlement");
                        await act("expire",{price:event.settle,effectiveCut:spec.expiry,confirmed:true});
                        await refresh();
                        s.lastFlat=event.at;
                    }
                    s.opened=null;
                    s.positionAge=0;
                    s.stop=null;
                    s.desired=null;
                    break;

                case "roll":
                    await act("roll",{successor:event.successor});
                    Object.assign(s,initial(event.successor),{paused:s.paused,lastFlat:event.at});
                    await refresh();
                    break;

                case "bar": {
                    if(window){
                        s.bars=window.bars;
                        if(!window.ready){
                            s.desired=null;
                            if(window.gap)s.quote=null;
                            if(s.active&&!s.active.reduce)await terminal(false);
                            break;
                        }
                    }
                    const bar: ClosedInput={opensAt:event.opensAt,closesAt:event.closesAt,availableAt:event.at,
                        high:event.high,low:event.low,close:event.close};
                    if(!window&&s.bars.length>=(m.cadence?.window??192)){
                        if(!m.cadence)throw Error("Legacy futures bar limit");
                        s.bars.shift();
                    }
                    if(!window)s.bars.push(bar);
                    if (s.opened!==null && bar.closesAt>s.opened) s.positionAge++;
                    const canEvaluate=Boolean(held()||fresh(s.quote,event.at));
                    const frame=canEvaluate?futureFeatures(m.variant,spec,s.bars,event.at,step):null;
                    const expires=event.closesAt+policy.signalTTL;
                    let target: Target={kind:"hold",reason:"execution_pending"};
                    if (frame && !s.active && !confirmed(projection)) {
                        if (s.rearm && s.lastFlat!==null && event.opensAt<s.lastFlat) target={kind:"hold",reason:"full_bar_rearm"};
                        else {
                            const equity=fresh(s.quote,event.at)?projection.equityUSD:null;
                            const next=evaluateFutures(m.variant,spec,frame,{
                                held:held(),age:s.positionAge,rearm:s.rearm
                            },equity);
                            s.rearm=next.rearm;
                            target=next.target;
                        }
                    }
                    const id=uuid([runId,s.revision,m.variant,event.closesAt]);
                    decision={...target,id,variant:m.variant,revision:s.revision,cut:event.closesAt,expires,featureHash:frame?digest(frame):null};
                    const permitTarget=target.kind==="target"&&(!s.paused||(held()!==0&&Math.abs(target.lots)<Math.abs(held())));
                    s.desired=permitTarget&&target.kind==="target"?{decisionId:id,reason:target.reason,at:event.at,expires,lots:target.lots,
                        atr:target.atr,equity:projection.equityUSD}:null;
                    break;
                }

                case "quote": {
                    s.quote=event;
                    s.quoteWatermark=event.effectiveAt;
                    const hadActive=Boolean(s.active);
                    if(market){
                        await act("perpObserve",{source:"synthetic-perpetual.1",effectiveCut:event.effectiveAt,mark:event.mark,index:event.index});
                        await refresh();
                        if(projection.perpetualRisk.fundingStatus!=="scheduled" || confirmed(projection)){
                            s.desired=null;
                            if(s.active&&!s.active.reduce)await terminal(false);
                        }
                    }
                    if (s.active && event.at>=s.active.expires) await terminal(false);
                    // Confirm orders already active on the observation, then
                    // apply the mark and decide what should happen next.
                    if (s.active) {
                        const active=s.active;
                        const matched=market?matchObservedQuote({side:active.side>0?"buy":"sell",remaining:active.total-active.filled,
                            activatedAt:active.sent,expiresAt:active.expires,limit:active.limit,lastSequence:cursor-1},
                            {...event,bookAt:event.bookAt!,sequence:cursor,receivedAt:event.at},costs,event.at):null;
                        const px=matched?.price??priceFor(event,active.side);
                        const liquidity=active.side>0?event.askLots:event.bidLots;
                        const fill=market?(matched?.lots??0):Math.min(active.total-active.filled,liquidity);
                        if (event.effectiveAt>active.sent && event.at-active.sent>=policy.latency && fill>0 &&
                            (active.side>0?decimal(px)<=decimal(active.limit):decimal(px)>=decimal(active.limit))) {
                            const before=held();
                            const fillId=stable("fill");
                            const fee=matched?.fee??format(decimal(policy.feePerLot)*BigInt(fill));
                            await act("fill",{orderId:active.orderId,epoch:active.epoch,effectiveCut:event.effectiveAt,lots:fill,price:px,fee},fillId);
                            active.fills.push(fillId);
                            active.filled+=fill;
                            await refresh();
                            if (!active.reduce) {
                                s.opened ??=event.effectiveAt;
                                const atr=s.stop?.atr??active.atr;
                                if (!atr) throw Error("Missing protection data from opening decision");
                                const stop=boundStop(spec,threshold(px,atr,policy.initialATR,spec.tick,active.side));
                                s.stop={side:active.side,atr,extreme:s.stop?tighten(active.side,s.stop.extreme,px):px,
                                    stop:s.stop?tighten(active.side,s.stop.stop,stop):stop,triggered:false};
                            } else if (!held()) {
                                if (active.reason==="protection" || active.reason==="expiry" ||
                                    (active.reason==="holding_limit" && m.variant==="TA-003.futures@1")) s.rearm=Math.sign(before);
                                s.opened=null;
                                s.positionAge=0;
                                s.stop=null;
                                s.lastFlat=event.at;
                                s.desired=null;
                            }
                            if (active.filled===active.total) await terminal(true);
                        }
                    }
                    if (!market && spec.kind==="perpetual") await act("perpObserve",{source:"synthetic-perpetual.1",
                        effectiveCut:event.effectiveAt,mark:event.mark,index:event.index});
                    else if(!market) await act("mark",{price:event.mark});
                    await refresh();
                    if (s.stop && held()) {
                        const exitPrice=priceFor(event,-s.stop.side);
                        s.stop.extreme=tighten(s.stop.side,s.stop.extreme,exitPrice);
                        const trail=boundStop(spec,threshold(s.stop.extreme,s.stop.atr,policy.trailingATR,spec.tick,s.stop.side));
                        s.stop.stop=tighten(s.stop.side,s.stop.stop,trail);
                        s.stop.triggered ||= s.stop.side>0?decimal(exitPrice)<=decimal(s.stop.stop):decimal(exitPrice)>=decimal(s.stop.stop);
                    }
                    const forced=spec.kind==="future"&&event.at>=spec.entryCutoff;
                    const hit=Boolean(s.stop?.triggered);
                    if (s.active && ((!s.active.reduce && (s.paused || forced || hit || confirmed(projection) || projection.perpetualRisk?.cancelOpeningOrderId)) ||
                        (s.active.reduce && !["liquidation","protection","expiry"].includes(s.active.reason) &&
                            (forced || hit || confirmed(projection)))))
                        await terminal(false);
                    if (hadActive) break; // A quote cannot fill and open another order.
                    if (projection.perpetualRisk?.liquidationState==="reduce") {
                        const lots=Math.abs(held()), side=-Math.sign(held());
                        const order=await act<Receipt>("perpLiquidate");
                        await adopt(order,side,lots,rawLimit(spec,side),event.at+5000,true,"liquidation",null);
                        break;
                    }
                    if (confirmed(projection)) break;
                    const wanted=s.desired && event.effectiveAt>s.desired.at && event.at<s.desired.expires ? s.desired : null;
                    const reducing=Boolean((hit||forced)&&held());
                    if (!wanted&&!reducing) break;
                    const current=held();
                    const desired=reducing?0:wanted.lots;
                    const delta=current && desired && Math.sign(current)!==Math.sign(desired)?-current:desired-current;
                    if (!delta) break;
                    const side=Math.sign(delta), lots=Math.abs(delta);
                    const reduce=Boolean(current&&Math.sign(current)!==side);
                    if (!reduce && (m.cadence&&!market&&side<0 || s.paused || forced || s.lastFlat!==null&&wanted.at<=s.lastFlat ||
                        projection.equityUSD===null || wanted.equity===null || decimal(projection.equityUSD)<decimal(wanted.equity))) break;
                    const expiry=Math.min(event.at+policy.signalTTL,spec.kind==="future"?spec.expiry-1:Infinity,
                        reducing?Infinity:wanted.expires);
                    if (expiry<=event.at) break;
                    const limit=reducing?rawLimit(spec,side):priceFor(event,side);
                    const order=await act<Receipt>("reserve",{attribution,side:side>0?"long":"short",lots,reduceOnly:reduce,
                        reason:reducing?(hit?"protection":"expiry"):wanted?.reason,leverage:1,expires:expiry,limit,decisionId:reducing?null:wanted.decisionId});
                    if (order.state==="denied") { s.desired=null; break; }
                    const reason=reducing?(hit?"protection":"expiry"):wanted?.reason;
                    await adopt(order,side,lots,limit,expiry,reduce,reason??"strategy",wanted?.atr??null);
                    break;
                }
            }
            if (spec.kind==="perpetual" && (event.kind==="bar"||event.kind==="pause"||event.kind==="resume"||event.kind==="gap")) {
                await act("perpMonitor");
                await refresh();
                if (s.active && !s.active.reduce && projection.perpetualRisk?.cancelOpeningOrderId) await terminal(false);
            }
            if(start.syntheticFinal&&s.active) await terminal(false);
            return { next:s,decision,result:{cursor:cursor+1,decision,actions,projection:{...projection,cut:event.at}} };
        },lease);
    }
    return { consume, read: store.read, close: store.close };
}
