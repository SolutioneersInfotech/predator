import type {ClosedInput} from "../../quantitative/trendFeatures.js";
import {intervals,type Resolution} from "../../marketData/public/provider.js";
import {decimal} from "../../quantitative/decimal.js";
import {digest} from "../../risk/guardian.js";
import {grantActive,type DataGrant} from "./qualification.js";

type Instrument={key:string;revision:string};
export type PaperBar=Readonly<ClosedInput & Instrument & {finalized:true;warmup:boolean;resolution:Resolution}>;
export type MarketNotice=Readonly<{kind:"market_unavailable";reason:string;lane:"bar"|"quote"|"mark"|"index"|"funding"}>;
export type MarketPaperEvent={kind:"bar";bar:PaperBar}|MarketNotice|{kind:"quote"; key:string; revision:string;
    sourceMicros:string; bookMicros:string; receivedAt:number; bid:string; ask:string; bidSize:string; askSize:string; sizeUnit:"provider_reported"|"contracts"}
    | ({kind:"mark"|"index";price:string}|{kind:"funding_indication";venueRate:string;nextMicros:string;intervalSeconds:number})&
    {key:string;revision:string;sourceMicros:string;receivedAt:number};
export interface MarketPaperEventSource {
    subscribe(receive:(event:MarketPaperEvent)=>void):()=>void;
    start():Promise<void>;
    close():void;
}
export const marketWarmup=192;
type WarmupState=Readonly<{revision:string;resolution:Resolution;bars:readonly PaperBar[]}>;

export function paperWarmup(resolution:Resolution,grant:DataGrant,tick:string,restored?:WarmupState,clock=Date.now){
    if(!Object.hasOwn(intervals,resolution)||grant.resolution!==resolution)throw Error("Unqualified PAPER cadence");
    const step=intervals[resolution];
    const quantum=decimal(tick);
    if(quantum<=0n)throw Error("Invalid PAPER candle tick");
    let bars:PaperBar[]=[];
    function verify(bar:PaperBar,now:number){
        try{
            const low=decimal(bar.low),close=decimal(bar.close),high=decimal(bar.high);
            if(low<=0n||low>close||high<close||[low,close,high].some(p=>p%quantum!==0n))return false;
        }catch{return false;}
        return bar.key===grant.productKey&&bar.revision===grant.productRevision&&bar.resolution===resolution&&bar.finalized===true&&
            [bar.opensAt,bar.closesAt,bar.availableAt].every(Number.isSafeInteger)&&
            bar.opensAt>0&&bar.opensAt%step===0&&bar.closesAt===bar.opensAt+step&&
            bar.availableAt>=bar.closesAt&&bar.availableAt<=now;
    }
    if(restored){
        if(!grantActive(grant,clock())||restored.revision!==grant.productRevision||restored.resolution!==resolution||restored.bars.length>marketWarmup||
            !restored.bars.every((bar,i)=>verify(bar,clock())&&(!i||restored.bars[i-1].closesAt===bar.opensAt)))
            throw Error("Unqualified warmup checkpoint");
        bars=structuredClone([...restored.bars]);
    }
    function ingest(event:MarketPaperEvent,now:number):"expired"|"warming"|"duplicate"|"gap"|"ready"|"unavailable"{
        if(!grantActive(grant,now)){
            bars=[];
            return "expired";
        }
        if(event.kind==="market_unavailable"){
            if(event.lane==="bar")bars=[];
            return "unavailable";
        }
        if(event.kind!=="bar")return "unavailable";
        const bar=event.bar;
        if(!verify(bar,now)){bars=[];return "gap";}
        const prior=bars.find(x=>x.opensAt===bar.opensAt);
        // Replay retains the first availability and warmup provenance.
        const content=(b:PaperBar)=>[b.key,b.revision,b.resolution,b.opensAt,b.closesAt,b.high,b.low,b.close];
        if(prior&&digest(content(prior))===digest(content(bar)))return "duplicate";
        if(prior||bars.length&&bars.at(-1)!.closesAt!==bar.opensAt){bars=[];return "gap";}
        bars.push(Object.freeze({...bar}));
        if(bars.length>marketWarmup)bars.shift();
        return bars.length===marketWarmup&&!bar.warmup?"ready":"warming";
    }
    return {ingest,checkpoint(){
        if(!grantActive(grant,clock())){bars=[];throw Error("PAPER retention authority unavailable");}
        return {resolution,revision:grant.productRevision,bars:structuredClone(bars)};
    }};
}
