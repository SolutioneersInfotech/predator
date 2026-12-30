import {createTrendFeatures} from "../quantitative/trendFeatures.js";
import {decimal,format,round,SCALE} from "../quantitative/decimal.js";
import {createStrategyRun} from "../strategy/runner.js";
import type {Decision} from "../strategy/runner.js";
import {day,marketDataGateway,syntheticRegistry,syntheticSpot} from "../marketData/gateway.js";
import {prepareRiskCommand} from "../risk/admission.js";
import type {Facts,Policy,Target} from "../risk/types.js";
import type {AccountScope} from "../storage/operationalStore.js";
import type {ExecutionTransaction} from "../execution/types.js";
import {hash,type Event,type Manifest,type Quote} from "./manifest.js";
import {match,type SimOrder,type Liquidity} from "./simulator.js";
import type {CompiledStrategy} from "../strategy/registry.js";
import type {RunScope} from "../strategy/types.js";
import type {Gate,RunRead} from "./store.js";

export type Projection=Awaited<ReturnType<ExecutionTransaction["projection"]>>;
export type Curve=Omit<Projection,"accountVersion"|"mode"> & {event:string};
export type Fill={executionId:string;order:string;reason:SimOrder["reason"];side:SimOrder["side"];event:string;
    at:number;availableAt:number;lots:string;price:string;feeUSD:string;label:"simulated"};
type Protection={triggered?:boolean;strategyExit?:boolean;opening?:{id:string;filledAt:number};atr:string;initialATR:string;trailingATR:string;peak:string|null;stop:string|null};
export type State={lastFlat?:{id:string;occurredAt:number;availableAt:number;reason:"strategy"|"protective_stop"};features:string|null;quote:Quote|null;orders:SimOrder[];liquidity:Liquidity;curve:Curve[];fills:Fill[];
    decisions:{cut:number;inputHash:string;outcome:Decision["outcome"]}[];protection:Protection|null;
    session:number;sessionEquity:string;peakEquity:string;lastExitReason:"protective_stop"|"strategy";
    sequence:number};
const cent=decimal("0.01");
const ceilCent=(n:bigint)=>((n+cent-1n)/cent)*cent;
const tickDown=(n:bigint)=>n/cent*cent;
const ratio=(n:bigint,d:bigint)=>format(round(n*SCALE,d));

export function initial(openingUSD:string):State {
    return {features:null,quote:null,orders:[],liquidity:{},curve:[],fills:[],decisions:[],protection:null,
        session:-1,sessionEquity:openingUSD,peakEquity:openingUSD,lastExitReason:"strategy",sequence:0};
}
export function mark(q:Quote|null,ttl:number) {
    return q&&q.availableAt<q.effectiveAt+ttl?{specId:syntheticSpot.specId,price:q.bid,availableAt:q.availableAt,validUntil:q.effectiveAt+ttl,
        provenance:"synthetic" as const}:null;
}
export async function closeSimOrder(gate:Gate,mode:RunScope["mode"],state:State,order:SimOrder) {
    const status=await gate<string>("observe",{orderId:order.id,fact:{kind:"terminal",mode,
        specId:syntheticSpot.specId,clientId:"sim-"+order.id,eventId:"terminal:"+order.logicalId,
        state:order.filled===order.lots?"filled":"canceled",cumulativeLots:order.filled,
        executionIds:order.executions,feesComplete:true,quiesced:true}});
    if (status!=="filled"&&status!=="canceled") throw Error("Simulator terminal discrepancy");
    state.orders=state.orders.filter(row=>row.id!==order.id);
}

type CutRead=Pick<RunRead,"opening"|"lastExit"|"strategy"|"policy"|"ledger">&{run:{cursor:number}};
export async function processCut(gate:Gate,read:CutRead,scope:RunScope,
    principal:AccountScope, manifest:Pick<Manifest,"profile"|"openingUSD">,
    compiled:CompiledStrategy,state:State,event:Event|null,now:number,
    control:{entries:boolean;cancelEntries:boolean}) {
    const botId=scope.botId,cursor=read.run.cursor;
    const strategy=createStrategyRun(compiled,scope);
    const project=async()=>{
        const value=await gate<Projection>("projection",{mark:mark(state.quote,manifest.profile.quoteTtlMs),cut:now});
        return state.quote&&state.quote.availableAt>=state.quote.effectiveAt+manifest.profile.quoteTtlMs?
            {...value,valuation:"stale" as const,unrealizedUSD:null,equityUSD:null}:value;
    };
    const refresh=async()=>{read=await gate<RunRead>("read");return project();};
    const terminal=(order:SimOrder)=>closeSimOrder(gate,scope.mode,state,order);
    const stopCrossed=scope.mode==="PAPER"&&event?.kind==="quote"&&state.protection?.stop!=null&&
        decimal(event.bid)<=decimal(state.protection.stop);
    for (const order of [...state.orders]) if (now>=order.until||((control.cancelEntries||stopCrossed)&&order.side==="buy")) await terminal(order);
    if (event?.kind==="quote") {
        // Match only orders committed at earlier cuts. Budgets and booking
        // effects are checkpointed with this event in the same SQL commit.
        for (const order of [...state.orders]) {
            const execution=state.quote&&(event.effectiveAt<state.quote.effectiveAt||
                (event.effectiveAt===state.quote.effectiveAt&&event.id<=state.quote.id))?null:match(order,event,manifest.profile,state.liquidity);
            if (!execution) continue;
            const executionId=order.logicalId+":"+event.id;
            const booked=await gate<string>("observe",{orderId:order.id,fact:{kind:"execution",mode:scope.mode,
                clientId:"sim-"+order.id,specId:syntheticSpot.specId,eventId:executionId,executionId,
                lots:execution.lots,price:execution.price,occurredAt:event.effectiveAt,
                feesComplete:true,fees:[{ccy:"USD",charge:execution.fee}]}});
            if (booked!=="accounted") throw Error("Simulator accounting discrepancy");
            state.liquidity=execution.used;
            order.filled=(BigInt(order.filled)+BigInt(execution.lots)).toString();
            order.executions.push(executionId);
            state.fills.push({executionId,order:order.logicalId,reason:order.reason,side:order.side,event:event.id,
                at:event.effectiveAt,availableAt:event.availableAt,lots:execution.lots,price:execution.price,feeUSD:execution.fee,label:"simulated"});
            if (order.side==="buy"&&state.protection?.peak===null) {
                state.protection.peak=execution.price;
                state.protection.stop=format(tickDown(decimal(execution.price)-decimal(state.protection.atr)*decimal(state.protection.initialATR)/SCALE));
            }
            if (scope.mode==="PAPER"&&order.side==="buy"&&state.protection) {
                // Cover all confirmed tranches at the closest of their initial stops.
                const plan=state.protection;
                const level=ceilCent(decimal(execution.price)-decimal(plan.atr)*decimal(plan.initialATR)/SCALE);
                if (plan.stop===null||level>decimal(plan.stop)) plan.stop=format(level);
            }
            if (order.side==="sell") state.lastExitReason=order.reason==="protective_stop"?"protective_stop":"strategy";
            if (order.filled===order.lots) await terminal(order);
        }
        // Delayed observations can match only when causally eligible,
        // but never replace a newer effective quote for risk/protection.
        if (!state.quote||event.effectiveAt>state.quote.effectiveAt||
            (event.effectiveAt===state.quote.effectiveAt&&event.id>state.quote.id)) state.quote=event;
    }
    let projection=await refresh();
    if (scope.mode==="PAPER") {
        if (read.opening&&state.protection&&!state.protection.opening) state.protection.opening=read.opening;
        if (projection.lots==="0"&&read.lastExit&&state.lastFlat?.id!==read.lastExit.id) {
            const last=state.fills.findLast(fill=>fill.side==="sell");
            if (!last) throw Error("Missing confirmed PAPER exit observation");
            state.lastFlat={...read.lastExit,availableAt:last.availableAt,reason:state.lastExitReason};
        }
    }
    const today=Math.floor(now/day);
    if (state.session!==today&&projection.equityUSD!==null) {
        state.session=today;state.sessionEquity=projection.equityUSD;
    }
    if (projection.equityUSD!==null&&decimal(projection.equityUSD)>decimal(state.peakEquity))
        state.peakEquity=projection.equityUSD;

    function facts(atr:string):Facts {
        const q=state.quote;
        const ttl=manifest.profile.quoteTtlMs;
        const stamp={availableAt:now,validUntil:now+ttl};
        const ask=q?decimal(q.ask):0n;
        const ceiling=ask+BigInt(manifest.profile.slippageTicks+manifest.profile.impactTicks+manifest.profile.priceBufferTicks)*cent;
        const buyFee=ceilCent(ceiling/1000n*decimal(manifest.profile.feeRate)/SCALE+decimal(manifest.profile.fixedFeeUSD)+cent);
        const initialATR=decimal(compiled.params.initialATR)*decimal(atr)/SCALE;
        const stress=ceiling>initialATR+cent?tickDown(ceiling-initialATR-cent):0n;
        const equity=projection.equityUSD;
        return {scope,version:read.ledger.version,authorized:true,authorization:stamp,entryPaused:!control.entries||state.orders.length>0,
            reconciled:projection.valuation==="fresh",specId:syntheticSpot.specId,specRevision:1,quantityUnit:"base",currency:"USD",
            position:stamp,quote:{availableAt:q?.effectiveAt??now,validUntil:(q?.effectiveAt??now)+ttl},
            marketEligible:!!q&&now-q.effectiveAt<ttl,reduceBounded:projection.valuation==="fresh",
            confirmedLots:projection.lots,legs:[{botId,lots:projection.lots,grossBudget:read.policy.maxGross}],working:[],
            valuation:equity===null?null:{...stamp,equity,sessionOpeningEquity:state.sessionEquity,sessionNetFlows:"0",
                navUnits:manifest.openingUSD,peakUnitNav:ratio(decimal(state.peakEquity),decimal(manifest.openingUSD)),
                remainingLossBudget:format(decimal("100")>(decimal(manifest.openingUSD)-decimal(equity))?
                    decimal("100")-((decimal(manifest.openingUSD)-decimal(equity))>0n?decimal(manifest.openingUSD)-decimal(equity):0n):0n)},
            terms:q?{...stamp,entryCeiling:format(ceiling),markCeiling:format(ceiling),stressExit:format(stress),
                buyCostPerLot:format(buyFee),roundTripCostPerLot:format(buyFee*2n),gapLossPerLot:"0"}:null};
    }
    async function admit(target:Target,reason:SimOrder["reason"],atr:string) {
        projection=await refresh();
        const snapshot=facts(atr);
        const key=(scope.mode==="PAPER"?"b10-":"b09-")+cursor+"-"+reason;
        const command=prepareRiskCommand(scope.mode,principal,key,snapshot,read.policy,[target],now);
        const risk=await command({ledger:async()=>read.ledger,
            find:(key,requestHash)=>gate("risk.find",{key,hash:requestHash}),
            record:(key,requestHash,result)=>gate("risk.record",{key,hash:requestHash,result})});
        if (risk.status!=="approved"&&risk.status!=="reduced") return;
        const id=await gate<string>("bind",{riskId:risk.riskDecisionId,cut:now});
        const ticket=await gate<{action:string;terms:{lots:string;side:"buy"|"sell";until:number;entryCeiling?:string}}>("submit",{orderId:id,cut:now});
        if (ticket.action!=="send") throw Error("Simulator submission denied");
        const accepted=await gate<string>("observe",{orderId:id,fact:{kind:"ack",mode:scope.mode,specId:syntheticSpot.specId,
            clientId:"sim-"+id,eventId:"accepted:"+cursor+":"+reason}});
        if (accepted!=="open") throw Error("Simulator acceptance discrepancy");
        state.orders.push({id,logicalId:"order-"+state.sequence++,side:ticket.terms.side,lots:ticket.terms.lots,filled:"0",
            acceptedAt:now,until:ticket.terms.until,limit:ticket.terms.entryCeiling??null,executions:[],reason});
    }

    if (event?.kind==="quote"&&state.protection&&state.quote?.id===event.id&&BigInt(projection.lots)>0n&&
        now-event.effectiveAt<manifest.profile.quoteTtlMs) {
        const p=state.protection;
        if (p.peak!==null&&decimal(event.bid)>decimal(p.peak)) p.peak=event.bid;
        if (p.peak!==null&&scope.mode==="BACKTEST") {
            const trailing=tickDown(decimal(p.peak)-decimal(p.atr)*decimal(p.trailingATR)/SCALE);
            if (p.stop===null||trailing>decimal(p.stop)) p.stop=format(trailing);
        }
        const crossed=p.stop!==null&&decimal(event.bid)<=decimal(p.stop);
        if (scope.mode==="PAPER"&&crossed) p.triggered=true;
        if ((crossed||p.triggered||p.strategyExit)&&!state.orders.some(o=>o.side==="sell")) {
            for (const order of [...state.orders]) if (order.side==="buy") await terminal(order);
            await admit({kind:"protective",scope,id:hash(["stop",cursor]),at:now,expiresAt:now+10000,
                maxCloseLots:projection.lots},p.strategyExit&&!p.triggered&&!crossed?"strategy":"protective_stop",p.atr);
        }
    }
    if (event?.kind==="bar") {
        const features=createTrendFeatures("b09.synthetic-spot.1",day,compiled.featurePlan);
        if (state.features) features.restore(state.features);
        const gateway=marketDataGateway(scope.mode,syntheticRegistry,{append:async fact=>{
            await gate("bar",fact);return "inserted";
        },asOf:async()=>[]},async()=>true);
        const iso=(n:number)=>new Date(n).toISOString();
        await gateway.ingest({specId:syntheticSpot.specId,specRevision:1,revision:1,quoteCurrency:"USD",volumeUnit:"base",
            availableAt:iso(now),receivedAt:iso(now),provenance:{origin:"simulated",sourceId:"synthetic-spot.1",
                revision:"1",asOf:iso(event.closesAt),freshness:"fresh"},
            bar:{opensAt:iso(event.opensAt),closesAt:iso(event.closesAt),open:event.open,high:event.high,low:event.low,close:event.close,closed:true}});
        const output=features.advance(event,now);
        state.features=features.snapshot();
        projection=await refresh();
        const atr=output.features.atr.kind==="known"?output.features.atr.value:"0";
        if (scope.mode==="PAPER"&&state.protection?.stop&&BigInt(projection.lots)>0n&&output.features.atr.kind==="known") {
            const proposal=ceilCent(decimal(event.close)-decimal(atr)*decimal(state.protection.trailingATR)/SCALE);
            if (proposal>decimal(state.protection.stop)) state.protection.stop=format(proposal);
        }
        if (control.entries) {
            const riskFacts=facts(atr);
            const evaluation={cut:{opensAt:event.opensAt,closesAt:event.closesAt,asOf:now,kind:"closed" as const,
                revision:1,availableAt:now,specId:syntheticSpot.specId,specRevision:1,featureVersion:"TA.std.1",featureKey:features.key,output},
                attribution:{signedLots:projection.lots,working:state.orders.length?"pending" as const:"none" as const,
                    opening:scope.mode==="PAPER"&&read.opening?state.protection?.opening??null:read.opening,
                    lastExit:scope.mode==="PAPER"?state.lastFlat??null:read.lastExit?{...read.lastExit,availableAt:state.fills.findLast(f=>f.side==="sell")!.availableAt,reason:state.lastExitReason}:null,
                    availableAt:now,validUntil:now+10000},
                capital:riskFacts.terms&&projection.equityUSD!==null?{availableAt:now,validUntil:now+10000,
                    equity:projection.equityUSD,botBudget:read.policy.maxGross,
                    lotGross:format(decimal(riskFacts.terms.entryCeiling)/1000n),
                    roundTripLossAllowance:riskFacts.terms.roundTripCostPerLot,fx:"1",policyCurrency:"USD",
                    executableAsk:riskFacts.terms.entryCeiling}:null,
                entitled:true,signalAgeMs:10000};
            // Advance missed evaluation slots only as explicit NO_TRADE gaps.
            // Bound catch-up per cut; the worker keeps supervising while catching up.
            let prior=read.strategy;
            for (let gaps=0;scope.mode==="PAPER"&&prior?.state.closesAt!=null&&
                prior.state.closesAt<event.opensAt&&gaps<8;gaps++) {
                const opensAt=prior.state.closesAt;
                const missing=strategy.evaluate({...evaluation,cut:{kind:"gap",opensAt,closesAt:opensAt+day,
                    asOf:now,specId:syntheticSpot.specId,specRevision:1,featureVersion:"TA.std.1",featureKey:features.key},
                    attribution:null,capital:null},prior);
                if (missing.decision.outcome.kind!=="NO_TRADE") throw Error("Executable gap decision");
                await gate("strategy",{...missing,expected:prior.digest});
                prior=missing.checkpoint;
            }
            if (scope.mode==="PAPER"&&prior?.state.closesAt!=null&&prior.state.closesAt<event.opensAt) return projection;
            const {decision,checkpoint}=strategy.evaluate(evaluation,prior);
            await gate("strategy",{decision,checkpoint,expected:prior?.digest??null});
            state.decisions.push({cut:now,inputHash:decision.inputHash,outcome:decision.outcome});
            if (decision.outcome.kind==="TARGET") {
                if (decision.outcome.reason==="entry") {
                    await admit({kind:"strategy",scope,decision},"entry",atr);
                    if (state.orders.some(o=>o.reason==="entry")) state.protection={...decision.outcome.protect,peak:null,stop:null};
                } else if (BigInt(projection.lots)>0n&&!state.orders.length) {
                    if (scope.mode==="PAPER"&&state.protection) state.protection.strategyExit=true;
                    await admit({kind:"protective",scope,id:decision.id,at:now,expiresAt:decision.outcome.expiresAt,
                        maxCloseLots:projection.lots},"strategy",atr);
                }
            }
        }
    }
    projection=await refresh();
    const {accountVersion,mode,...values}=projection;
    if (scope.mode==="BACKTEST") state.curve.push({...values,event:event!.id});
    return values;
}
