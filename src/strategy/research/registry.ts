import {decimal,format,SCALE,round,abs} from "../../quantitative/decimal.js";
import {strategyDecisionId} from "../runner.js";
import type {Attribution,RunScope} from "../types.js";
import {candidate,parameters,type Evidence,type Params} from "./profiles.js";
import {digest,featureVersion,interval,researchFeatures} from "./features.js";

export type Fixture=Readonly<{
    origin:"synthetic";qualification:"research_fixture.1";executionEligible:false;
    specId:string;revision:number;market:string;kind:string;unit:string;domain:string;
    tick:string;lotStep:string;multiplier:string;quoteCurrency:string;
    payoff:"linear";calendar:"synthetic_utc_daily";shortEligible:boolean;validFrom:number;entryCutoff:number|null;expiresAt:number|null;
    evidence:Readonly<Partial<Record<Evidence,string>>>;
}>;
type Frame=ReturnType<ReturnType<typeof researchFeatures>["project"]>;
export type Cut=Readonly<{opensAt:number;closesAt:number;asOf:number;specId:string;specRevision:number;featureKey:string;
    featureVersion:typeof featureVersion}&({kind:"gap"}|{kind:"closed";availableAt:number;revision:number;output:Frame})>;
export type Capital=Readonly<{availableAt:number;validUntil:number;equity:string;botBudget:string;lotGross:string;
    roundTripLossAllowance:string;fx:string;quoteCurrency:string;policyCurrency:string;bid:string;ask:string}>;
export type Evaluation=Readonly<{cut:Cut;attribution:Attribution|null;capital:Capital|null;entitled:boolean;signalAgeMs:number}>;
type Protection=Readonly<{policy:"atr-fixture.1";specId:string;specRevision:number;atr:string;initialATR:string;
    trailingATR:string|null;tick:string;priceBasis:"synthetic_raw_quote"}>;
type NoTradeReason="invalid"|"stale"|"unsupported"|"unavailable"|"gap"|"working_order"|"warmup"|"no_entry"|
    "hold"|"unchanged"|"below_lot"|"rearm"|"exit_requested"|"expiry";
type TargetReason="entry"|"rebalance"|"age"|"channel_exit"|"convergence"|"regime_exit"|"expiry";
type Outcome=Readonly<{kind:"NO_TRADE";reason:NoTradeReason}|{
    kind:"TARGET";signedLots:string;reason:TargetReason;protect:Protection|null;expiresAt:number
}>;
type State={last:number|null;asOf:number|null;eligibleCloses:number[];opening:Attribution["opening"];
    exitRequested:boolean;ageExit:boolean;lastExit:Attribution["lastExit"];rearm:boolean;heldSide:-1|0|1;rearmSide:-1|0|1;
    segmentStart:number|null;priorFeature:string|null};
type Checkpoint=Readonly<{schema:"research-state.1";runKey:string;state:State;lastDecisionId:string;digest:string}>;
const validTime=(time:number)=>Number.isSafeInteger(time)&&time>=0;
const id=(value:unknown):value is string=>typeof value==="string"&&/^[A-Za-z0-9_.-]{1,128}$/.test(value);
const lots=(value:unknown):value is string=>typeof value==="string"&&/^(0|-?[1-9]\d{0,17})$/.test(value);
const ccy=(value:unknown)=>typeof value==="string"&&/^SIM[A-Z0-9]{2,9}$/.test(value);
const fresh=(value:{availableAt:number;validUntil:number},at:number)=>validTime(value.availableAt)&&validTime(value.validUntil)&&
    value.availableAt<=at&&at<value.validUntil;
const min=(a:bigint,b:bigint)=>a<b?a:b;
const empty=():State=>({last:null,asOf:null,eligibleCloses:[],opening:null,exitRequested:false,ageExit:false,lastExit:null,rearm:false,heldSide:0,rearmSide:0,segmentStart:null,priorFeature:null});

function fixture(raw:Fixture,overlay:ReturnType<typeof candidate>) {
    const f=structuredClone(raw);
    if(f.origin!=="synthetic"||f.qualification!=="research_fixture.1"||f.executionEligible!==false||
        !/^synthetic\.[A-Za-z0-9_.-]{1,90}$/.test(f.specId)||!Number.isSafeInteger(f.revision)||f.revision<1||
        f.market!==overlay.market||f.kind!==overlay.kind||f.unit!==overlay.unit||f.domain!==overlay.domain||f.payoff!=="linear"||
        f.calendar!=="synthetic_utc_daily"||
        !ccy(f.quoteCurrency)||typeof f.shortEligible!=="boolean"||f.shortEligible&&!overlay.allowShort||
        !validTime(f.validFrom)||![f.tick,f.lotStep,f.multiplier].every(v=>decimal(v)>0n)||
        (overlay.unit==="share"&&(decimal(f.lotStep)!==SCALE||decimal(f.multiplier)!==SCALE))||
        (overlay.unit==="base"&&decimal(f.multiplier)!==SCALE)||
        (overlay.unit==="contract"&&(decimal(f.lotStep)!==SCALE||f.entryCutoff===null||f.expiresAt===null||
            !validTime(f.entryCutoff)||!validTime(f.expiresAt)||f.validFrom>=f.entryCutoff||f.entryCutoff>=f.expiresAt))||
        (overlay.unit!=="contract"&&(f.entryCutoff!==null||f.expiresAt!==null))||
        !f.evidence||overlay.requirements.some(k=>!id(f.evidence[k])))
        throw Error("Unqualified synthetic research fixture");
    return Object.freeze({...f,evidence:Object.freeze(Object.fromEntries(overlay.requirements.map(k=>[k,f.evidence[k]])))});
}

function cap(p:Params,f:Fixture,a:bigint,capital:Capital,vol:bigint|null) {
    const [equity,budget,gross,allowance,fx,bid,ask]=[
        capital.equity,capital.botBudget,capital.lotGross,capital.roundTripLossAllowance,capital.fx,capital.bid,capital.ask
    ].map(decimal) as [bigint,bigint,bigint,bigint,bigint,bigint,bigint];
    const tick=decimal(f.tick),lot=decimal(f.lotStep),multiplier=decimal(f.multiplier);
    if(capital.quoteCurrency!==f.quoteCurrency||!ccy(capital.policyCurrency)||
        equity<=0n||budget<0n||gross<=0n||allowance<0n||fx<=0n||ask<bid||bid%tick||ask%tick||
        (f.domain==="positive"&&bid<=0n)||capital.policyCurrency===f.quoteCurrency&&fx!==SCALE||
        (f.kind!=="future"&&gross*SCALE**3n<ask*lot*multiplier*fx))
        throw Error("Invalid research sizing units");
    const perPoint=lot*multiplier;
    const maxWeight=decimal(p.capWeight);
    const target=vol===null?null:decimal(p.targetVol!);
    const [numerator,denominator]=vol!==null&&target!==null&&target*SCALE<maxWeight*vol?[target,vol]:[maxWeight,SCALE];
    const allocation=min(budget*denominator,equity*numerator)/(gross*denominator);
    // aATR*ATR*lot*multiplier*FX is scaled by S^5. Keep the
    // exact rational through integer flooring of the final lot count.
    const modeled=decimal(p.initialATR)*a*perPoint*fx+allowance*SCALE**4n;
    return min(allocation,decimal(p.lossFraction)*equity*SCALE**3n/modeled);
}
function bounds(value:Frame["entry"]) {
    if(!value)return null;
    const high=decimal(value.high),low=decimal(value.low);
    if(high<low)throw Error("Invalid channel");
    return {high,low};
}
function channels(frame:Frame) {
    const current=bounds(frame.entry),previous=bounds(frame.previousEntry);
    if(current===null||previous===null||frame.previousClose===null)return null;
    const close=decimal(frame.close),prior=decimal(frame.previousClose);
    return close>current.high&&prior<=previous.high?1:close<current.low&&prior>=previous.low?-1:0;
}

export function compileResearch(version:string,rawParams:unknown,rawFixture:Fixture,rawScope:RunScope) {
    const strategy=candidate(version),params=parameters(strategy.family,rawParams),spec=fixture(rawFixture,strategy);
    if(rawScope.mode!=="BACKTEST") throw Error("Synthetic BACKTEST research scope required");
    const scope=Object.freeze({tenantId:rawScope.tenantId,accountId:rawScope.accountId,botId:rawScope.botId,runId:rawScope.runId,mode:"BACKTEST" as const});
    const binding={origin:spec.origin,qualification:spec.qualification,executionEligible:spec.executionEligible,specId:spec.specId,
        revision:spec.revision,market:spec.market,kind:spec.kind,unit:spec.unit,domain:spec.domain,tick:spec.tick,lotStep:spec.lotStep,
        multiplier:spec.multiplier,quoteCurrency:spec.quoteCurrency,payoff:spec.payoff,calendar:spec.calendar,shortEligible:spec.shortEligible,
        validFrom:spec.validFrom,entryCutoff:spec.entryCutoff,expiresAt:spec.expiresAt,evidence:spec.evidence};
    const configHash=digest([version,params,binding,featureVersion]);
    const runKey=digest([strategyDecisionId(scope,0),configHash]);
    const features=researchFeatures(runKey,strategy.family,params,strategy.annual,strategy.domain,spec.tick);
    function snapshot(input:Evaluation,prior:Checkpoint|null) {
        const cut=structuredClone(input.cut),at=cut.asOf;
        if(![at,cut.opensAt,cut.closesAt].every(validTime)||cut.opensAt%interval||cut.closesAt-cut.opensAt!==interval||at<cut.closesAt)
            throw Error("Invalid research cut");
        if(prior){
            const {digest:checksum,...body}=prior;
            if(body.schema!=="research-state.1"||body.runKey!==runKey||digest(body)!==checksum)
                throw Error("Invalid research checkpoint");
        }
        const state=prior?structuredClone(prior.state):empty();
        if(state.last!==null&&(cut.opensAt!==state.last||at<state.asOf!)) throw Error("Research cursor is not the next cut");
        state.last=cut.closesAt;state.asOf=at;
        const id= strategyDecisionId(scope,cut.closesAt);
        const outcome=evaluate({...input,cut},state);
        const decision=Object.freeze({id,configHash,inputHash:digest(input),closesAt:cut.closesAt,asOf:at,outcome:Object.freeze(outcome)});
        const body={schema:"research-state.1" as const,runKey,state,lastDecisionId:id};
        return {decision,checkpoint:{...body,digest:digest(body)}};
    }

    function evaluate(input:Evaluation,state:State):Outcome {
        const {cut,attribution:a,capital}=input,at=cut.asOf;
        const no=(reason:NoTradeReason):Outcome=>({kind:"NO_TRADE",reason});
        const resetFeatures=()=>{state.segmentStart=cut.closesAt;state.priorFeature=null;};
        if(cut.specId!==spec.specId||cut.specRevision!==spec.revision||cut.featureKey!==features.key||cut.featureVersion!==featureVersion){
            resetFeatures();return no("unsupported");
        }
        if(cut.kind==="gap"){resetFeatures();return no("gap");}
        if(cut.kind!=="closed"||!Number.isSafeInteger(cut.revision)||cut.revision<1||!validTime(cut.availableAt)||
            cut.availableAt<cut.closesAt||cut.availableAt>at){
            resetFeatures();return no("invalid");
        }
        const frame=cut.output;
        const history=frame?.ancestry;
        const hash=(value:unknown)=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
        if(!history||!validTime(history.start)||history.start%interval||history.start>cut.opensAt||
            frame.completed!==(cut.closesAt-history.start)/interval||frame.completed>2048||!hash(history.current)||
            (frame.completed===1?history.prior!==null:!hash(history.prior))||
            (state.segmentStart!==null&&(history.start!==state.segmentStart||history.prior!==state.priorFeature)))
            throw Error("Unlinked research feature ancestry");
        state.segmentStart=history.start;state.priorFeature=history.current;
        state.eligibleCloses=[...state.eligibleCloses,cut.closesAt].slice(-params.maxAgeBars);
        if(input.entitled!==true||at<spec.validFrom)return no("unsupported");
        if(spec.expiresAt!==null&&at>=spec.expiresAt)return no("expiry");
        if(!Number.isSafeInteger(input.signalAgeMs)||input.signalAgeMs<=0)return no("invalid");
        if(!a||!fresh(a,at)) return no("unavailable");
        const deadline=Math.min(cut.closesAt+Math.min(params.ttlMs,input.signalAgeMs,interval),a.validUntil,spec.expiresAt??Infinity);
        if(at>=deadline)return no("stale");
        if(!lots(a.signedLots)||!["none","pending","unknown"].includes(a.working))return no("invalid");
        const held=BigInt(a.signedLots),opening=a.opening,lastExit=a.lastExit;
        const heldSide=held>0n?1:held<0n?-1:0;
        if(!spec.shortEligible&&held<0n)return no("unsupported");
        if((held===0n)!==(opening===null)||opening&&(!id(opening.id)||!validTime(opening.filledAt)||opening.filledAt>a.availableAt))
            return no("invalid");
        if(lastExit&&(!id(lastExit.id)||!["protective_stop","expiry","strategy"].includes(lastExit.reason)||
            !validTime(lastExit.occurredAt)||!validTime(lastExit.availableAt)||lastExit.occurredAt>lastExit.availableAt||
            lastExit.availableAt>a.availableAt))return no("invalid");
        if(state.lastExit&&(!lastExit||(lastExit.id===state.lastExit.id?
            digest(lastExit)!==digest(state.lastExit):lastExit.availableAt<=state.lastExit.availableAt)))return no("invalid");
        if(state.opening&&(!opening||opening.id!==state.opening.id)&&
            (!lastExit||state.lastExit?.id===lastExit.id||lastExit.occurredAt<state.opening.filledAt))
            return no("invalid");
        if(state.opening&&opening?.id===state.opening.id&&heldSide!==state.heldSide)return no("invalid");
        if(state.opening&&opening&&opening.id!==state.opening.id&&
            (!lastExit||lastExit.occurredAt<state.opening.filledAt||lastExit.occurredAt>opening.filledAt))return no("invalid");
        if(state.opening&&opening&&opening.id===state.opening.id&&opening.filledAt!==state.opening.filledAt)return no("invalid");
        if(lastExit&&state.lastExit?.id!==lastExit.id){
            state.lastExit=structuredClone(lastExit);
            if(lastExit.reason!=="strategy"||strategy.family==="TA-003"&&state.ageExit){
                state.rearm=true;state.rearmSide=state.heldSide||heldSide;
            }
        }
        if(!opening||state.opening?.id!==opening.id){state.exitRequested=false;state.ageExit=false;}
        state.opening=opening?structuredClone(opening):null;
        state.heldSide=heldSide;
        if(a.working!=="none")return no("working_order");
        if(state.exitRequested)return no("exit_requested");
        const closeAt=(reason:TargetReason):Outcome=>{
            state.exitRequested=true;state.ageExit=reason==="age";
            return {kind:"TARGET",signedLots:"0",reason,expiresAt:deadline,protect:null};
        };
        if(opening&&spec.entryCutoff!==null&&at>=spec.entryCutoff)return closeAt("expiry");
        if(opening&&state.eligibleCloses.filter(time=>time>opening.filledAt).length>=params.maxAgeBars)return closeAt("age");
        if(spec.entryCutoff!==null&&at>=spec.entryCutoff)return no("expiry");

        const f=cut.output;
        try {
            if(!f||!f.regime||!Number.isSafeInteger(f.completed)||f.completed<1||f.completed>2048)return no("invalid");
            if(!["warming","missing","transition","eligible"].includes(f.regime.quality)||
                !["trend","range","uncertain"].includes(f.regime.direction)||
                !["low","normal","high","uncertain"].includes(f.regime.volatility)||
                ![-1,0,1,null].includes(f.regime.breakout))return no("invalid");
            const close=decimal(f.close);
            if((spec.domain==="positive"&&close<=0n)||close%decimal(spec.tick))return no("invalid");
            if(strategy.family==="TA-002"&&held!==0n){
                const exit=bounds(f.exit);
                if(exit&&(held>0n?close<exit.low:close>exit.high))return closeAt("channel_exit");
                return no(exit?"hold":"warmup");
            }
            if(f.regime.quality==="warming"||f.regime.quality==="missing"||f.regime.volatility==="uncertain")return no("warmup");
            if(f.regime.quality==="eligible"&&f.regime.direction==="uncertain"||
                f.regime.quality==="transition"&&f.regime.direction!=="uncertain")return no("invalid");
            let side=0,z:bigint|null=null,vol:bigint|null=null;
            if(strategy.family==="TA-002"){
                if(f.completed<params.entryWindow+2)return no("warmup");
                const crossing=channels(f);
                if(crossing===null)return no("warmup");
                side=f.regime.direction==="trend"||f.regime.breakout===crossing?crossing:0;
            }else if(strategy.family==="TA-004"){
                const range=f.regime.direction==="range"&&f.regime.volatility!=="high"&&f.regime.breakout===0;
                if(held!==0n&&!range)return closeAt("regime_exit");
                if(f.completed<=params.entryWindow||f.mean===null||f.sd===null||decimal(f.sd)<=0n)return no("warmup");
                z=round((close-decimal(f.mean))*SCALE,decimal(f.sd));
                const converge=decimal(params.exitZ!);
                if(held!==0n)return (held>0n?z>=-converge:z<=converge)?closeAt("convergence"):no("hold");
                const extreme=decimal(params.entryZ!);
                side=!range?0:z<=-extreme?1:z>=extreme?-1:0;
            }else{
                if(f.completed<Math.max(60,params.entryWindow+2)||f.laggedVol===null||decimal(f.laggedVol)<=0n||
                    f.regime.quality!=="eligible")return no("warmup");
                vol=decimal(f.laggedVol);side=1;
            }
            const atr=f.atr===null?null:decimal(f.atr);
            const canSize=atr!==null&&atr>0n&&capital&&fresh(capital,at);
            const afterExit=state.lastExit!==null&&cut.opensAt>=state.lastExit.availableAt;
            if(held===0n&&state.lastExit&&cut.closesAt<=state.lastExit.availableAt)
                return no(state.rearm?"rearm":"hold");
            if(state.rearm){
                if(strategy.family==="TA-002"){
                    if(!afterExit)return no("rearm");
                    state.rearm=false;
                }else if(strategy.family==="TA-003"){
                    if(held===0n&&afterExit&&canSize){
                        cap(params,spec,atr,capital,vol);
                        state.rearm=false;
                    }
                    return no("rearm");
                }else if(state.rearmSide===0||side===state.rearmSide||side===0){
                    if(afterExit&&f.regime.direction==="range"&&f.regime.volatility!=="high"&&
                        f.regime.breakout===0&&z!==null&&abs(z)<decimal(params.entryZ!))state.rearm=false;
                    return no("rearm");
                }
            }
            if(side===0||side===-1&&!spec.shortEligible)return no("no_entry");
            if(!canSize)return no("unavailable");
            const expiresAt=Math.min(deadline,capital.validUntil,spec.entryCutoff??Infinity);
            if(at>=expiresAt)return no("stale");
            const desired=BigInt(side)*cap(params,spec,atr,capital,vol);
            if(!lots(desired.toString()))return no("invalid");
            if(desired===0n&&held===0n)return no("below_lot");
            if(desired===held)return no("unchanged");
            if(desired===0n)return closeAt("rebalance");
            const increases=abs(desired)>abs(held);
            return {kind:"TARGET",signedLots:desired.toString(),reason:held===0n?"entry":"rebalance",expiresAt,protect:increases?
                Object.freeze({policy:"atr-fixture.1",specId:spec.specId,specRevision:spec.revision,priceBasis:"synthetic_raw_quote",
                    atr:format(decimal(f.atr)),tick:spec.tick,initialATR:params.initialATR,
                    trailingATR:strategy.family==="TA-002"?params.trailingATR:null}):null};
        }catch{return no("invalid");}
    }
    function closedCut(bars:Parameters<typeof features.project>[0],asOf:number,revision:number):Cut {
        const output=features.project(bars,asOf),bar=bars.at(-1)!;
        return Object.freeze({kind:"closed",opensAt:bar.opensAt,closesAt:bar.closesAt,asOf,availableAt:bar.availableAt,revision,
            specId:spec.specId,specRevision:spec.revision,featureKey:features.key,featureVersion,output});
    }
    return Object.freeze({version,strategy,configHash,spec,features,closedCut,executionEligible:false as const,evaluate:snapshot});
}
