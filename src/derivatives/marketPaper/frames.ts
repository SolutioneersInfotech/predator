import {grantActive,type DataGrant} from "./qualification.js";
import {marketWarmup,paperWarmup,type MarketPaperEventSource,type MarketPaperEvent,type PaperBar} from "./source.js";

export type FinalFixing={kind:"confirmed_fixing";proof:"mock-final.1";cutoff:number;index:string;rate:string;
    key:string;revision:string;indexKey:string;indexRevision:string;receivedAt:number};
export type Packet={at:number;observations:readonly (MarketPaperEvent|FinalFixing)[]};
export type Frame={at:number} & (
    {kind:"bar";bars:PaperBar[];reset?:boolean} |
    {kind:"quote";bid:string;ask:string;bidLots:number;askLots:number;mark:string;index:string;effectiveAt:number;bookAt:number} |
    {kind:"funding";cutoff:number;index:string;rate:string;proof:"mock-final.1"}
);
const millis=(raw:string)=>{
    if(!/^[1-9]\d{0,15}$/.test(raw)||BigInt(raw)%1000n)throw Error("Unsupported fixture timestamp");
    return Number(BigInt(raw)/1000n);
};
const size=(raw:string)=>{
    if(!/^(0|[1-9]\d{0,3})$/.test(raw))throw Error("Unsupported liquidity");
    return Number(raw);
};

// One sealed observation packet per commit. Require contemporaneous independent
// mark and index observations. A stale or disconnected lane invalidates entry.
export function normalizePacket(packet:Packet,grant:DataGrant):Frame {
    const {at,observations}=packet;
    const gap:Frame={kind:"bar",at,bars:[],reset:true};
    if(!grantActive(grant,at))throw Error("PAPER data authority expired");
    if(!observations.length||observations.length>16)throw Error("Invalid packet size");
    const first=observations[0]!;
    if(first.kind==="market_unavailable")return gap;
    if(first.kind==="bar"){
        const bars:PaperBar[]=[];
        for(const item of observations){
            if(item.kind!=="bar"||item.bar.availableAt>at||item.bar.key!==grant.productKey||
                item.bar.revision!==grant.productRevision||item.bar.resolution!==grant.resolution||
                item.bar.finalized!==true||(!item.bar.warmup&&observations.length!==1))return gap;
            bars.push(item.bar);
        }
        return {kind:"bar",at,bars};
    }
    if(first.key!==grant.productKey||first.revision!==grant.productRevision)return gap;
    if(first.kind==="confirmed_fixing"){
        if(![first.receivedAt,first.cutoff].every(Number.isSafeInteger)||observations.length!==1||first.proof!=="mock-final.1"||first.indexKey!==grant.indexKey||
            first.indexRevision!==grant.indexRevision||first.cutoff>first.receivedAt||first.receivedAt>at)return gap;
        return {kind:"funding",at,cutoff:first.cutoff,index:first.index,rate:first.rate,proof:first.proof};
    }
    const [,mark,index]=observations;
    if(first.kind!=="quote"||first.sizeUnit!=="contracts"||observations.length!==3||
        mark?.kind!=="mark"||index?.kind!=="index"||mark.key!==grant.productKey||mark.revision!==grant.productRevision||
        index.key!==grant.indexKey||index.revision!==grant.indexRevision)return gap;
    const effectiveAt=millis(first.sourceMicros),bookAt=millis(first.bookMicros);
    if(bookAt>effectiveAt||at-bookAt>=5000||[first,mark,index].some(x=>x.sourceMicros!==first.sourceMicros||
        !Number.isSafeInteger(x.receivedAt)||x.receivedAt<effectiveAt||x.receivedAt>at))return gap;
    return {at,kind:"quote",effectiveAt,bookAt,mark:mark.price,index:index.price,bid:first.bid,ask:first.ask,
        bidLots:size(first.bidSize),askLots:size(first.askSize)};
}

export function advanceWindow(frame:Extract<Frame,{kind:"bar"}>,prior:readonly PaperBar[],grant:DataGrant,tick:string){
    const state=paperWarmup(grant.resolution,grant,tick,{revision:grant.productRevision,
        resolution:grant.resolution,bars:prior},()=>frame.at);
    if(frame.reset)return {bars:[],ready:false,gap:true};
    let ready=false;
    for(const bar of frame.bars){
        const phase=state.ingest({kind:"bar",bar},frame.at);
        if(phase==="gap"||phase==="expired")return {bars:[],ready:false,gap:true};
        ready=phase==="ready"&&prior.length===marketWarmup;
    }
    return {bars:[...state.checkpoint().bars],ready,gap:false};
}

// A bounded source subscription for a leased batch. Seal only after the
// source watermark, and keep confirmed fixings out of the public callback.
export function subscribeFrames(source:MarketPaperEventSource,grant:DataGrant,clock:()=>number){
    const pending:MarketPaperEvent[]=[];
    let invalid=false;
    const unsubscribe=source.subscribe(event=>{
        if(!grantActive(grant,clock())||pending.length>=16){
            pending.length=0;
            invalid=true;
        }else if(!invalid)pending.push(structuredClone(event));
    });
    return {
        start:()=>source.start(),
        seal(at:number,fixing?:FinalFixing){
            const events=pending.splice(0);
            const gap=invalid||Boolean(fixing&&events.length);
            invalid=false;
            return normalizePacket({at,observations:gap?[]:fixing?[fixing]:events},grant);
        },
        close(){pending.length=0;unsubscribe();source.close();}
    };
}
