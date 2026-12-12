import {baseCut,type Profile,type Variant} from "../futuresProfiles.js";
import {cadence} from "../continuous/config.js";
import {policy} from "../futuresSignals.js";
import {digest} from "../../risk/guardian.js";
import type {Resolution} from "../../marketData/public/provider.js";
import {deltaIndiaTradingFeePolicy} from "../../marketData/delta/feePolicy.js";
import type {DataGrant} from "./qualification.js";
import type {MarketPaperEvent,MarketPaperEventSource} from "./source.js";
import {normalizePacket,subscribeFrames,type Frame,type Packet} from "./frames.js";

export const btc:Profile={version:"linear-contract.1",revision:"fixture.btc.paper.1",product:"BTCUSD",market:"crypto",
    kind:"perpetual",priceDomain:"positive",payoff:"linear",positionEligibility:"synthetic-netted",usdPolicy:"usd-18.1",
    tick:"0.5",lot:"1",multiplier:"0.001",settlementCurrency:"USD",annual:365,minPrice:"10000",maxPrice:"100000",
    margin:{model:"synthetic-stress.1",initialBps:500,maintenanceBps:250,maxLeverage:1,feeCeilingPerLot:"0.059",maxLots:4},
    funding:{model:"synthetic-perpetual.1",intervalMs:28800000,maxRate:"0.25"},entryCutoff:null,successor:null,
    qualification:"synthetic-futures-catalogue.1",settlement:"synthetic-usd-cash.1"};
export const costs=Object.freeze({...btc,taker:"0.0005",feePolicy:deltaIndiaTradingFeePolicy});
export type Scenario="up"|"down"|"rangeHigh"|"rangeLow"|"liquidation"|"missing";
export function fixtureGrant(resolution:Resolution):DataGrant{
    return {resolution,environment:"india-testnet",productKey:digest("mock BTCUSD"),productRevision:digest(btc),
        indexKey:digest("mock index"),indexRevision:digest("mock index.1"),strategyUse:true,
        reference:"synthetic fixtures only",validFrom:baseCut-60000,validUntil:baseCut+1200000000,retainUntil:baseCut+1200000000};
}
export function fixtureManifest(variant:Variant,resolution:Resolution,scenario:Scenario){
    if(!["up","down","rangeLow","rangeHigh","liquidation","missing"].includes(scenario))throw Error("Unknown mock scenario");
    const grant=fixtureGrant(resolution);
    return {version:"fixture-market.1",mode:"PAPER",initialRevision:btc.revision,variant,cadence:cadence(variant,resolution),
        scenario,policyHash:digest([costs,policy,grant]),datasetHash:digest(packets(resolution,scenario))} as const;
}

// Mock gateway with normalized observations. No Delta requests or
// account data. Only the pinned fixture tape is admitted by the worker.
function packets(resolution:Resolution,scenario:Scenario):Packet[]{
    const grant=fixtureGrant(resolution),step=cadence("TA-001.futures@1",resolution).step;
    const product={key:grant.productKey,revision:grant.productRevision};
    const sign=scenario==="down"||scenario==="rangeHigh"?-1n:1n;
    const wave=[0n,10n,0n,-10n,0n,10n,0n,-10n,10n,0n];
    const price=(i:number)=>50000n+sign*(scenario.startsWith("range")?
        (i===191?-13n:(i<156?3n:1n)*wave[(i+10)%10]!):BigInt(i)*5n+(i%4===0?2n:0n)+(i===191?20n:0n));
    const out:Packet[]=[];
    const send=(at:number,...observations:Packet["observations"])=>out.push({at,observations});
    const bar=(i:number,availableAt:number):MarketPaperEvent=>{
        const closesAt=baseCut+(i-191)*step,c=price(i);
        return {kind:"bar",bar:{...product,opensAt:closesAt-step,closesAt,availableAt,finalized:true,warmup:i<191,
            close:String(c),low:String(c-6n),high:String(c+6n),resolution}};
    };
    send(baseCut-30,{kind:"market_unavailable",reason:"mock_reconnect",lane:"bar"});
    for(let n=0;n<12;n++){
        const at=baseCut-20+n;
        send(at,...Array.from({length:16},(_,k)=>bar(n*16+k-1,at)));
    }
    const px=price(191);
    function quote(at:number,p:bigint,size="2"){
        const stamp={sourceMicros:String(BigInt(at)*1000n),receivedAt:at};
        send(at,{kind:"quote",...product,...stamp,bookMicros:stamp.sourceMicros,bid:String(p),ask:String(p),
            bidSize:size,askSize:size,sizeUnit:"contracts"},
            {kind:"mark",...product,...stamp,price:String(p)},
            {kind:"index",...stamp,key:grant.indexKey,revision:grant.indexRevision,price:String(p)});
    }
    quote(baseCut-1,px);
    send(baseCut,bar(191,baseCut));
    quote(baseCut+1,px);
    const move=scenario==="down"||scenario==="rangeHigh"?1n:-1n;
    quote(baseCut+2,px+move);
    quote(baseCut+3,px+move);
    send(baseCut+20,{kind:"market_unavailable",reason:"mock_disconnect",lane:"quote"});
    let cutoff=baseCut+100;
    for(let n=0;n<(scenario==="liquidation"?33:1);n++){
        cutoff=baseCut+100+n*28800000;
        if(scenario!=="missing")send(cutoff,{kind:"confirmed_fixing",...product,indexKey:grant.indexKey,
            indexRevision:grant.indexRevision,receivedAt:cutoff,proof:"mock-final.1",cutoff,
            rate:scenario==="liquidation"?"0.25":"0.0001",index:scenario==="liquidation"?"100000":String(px)});
    }
    const shock=px+move*150n;
    for(let i=1;i<=4;i++)quote(cutoff+i,shock);
    return out;
}

function toEvent(frame:Frame,cursor:number){
    const base={revision:btc.revision,source:"fixture-market.1" as const,id:"continuous:"+cursor};
    if(frame.kind==="bar")return {...frame.bars.at(-1),...frame,...base};
    return {...frame,...base};
}

export function fixtureTape(resolution:Resolution,scenario:Scenario){
    const grant=fixtureGrant(resolution);
    return packets(resolution,scenario).map((packet,cursor)=>toEvent(normalizePacket(packet,grant),cursor));
}

// Use the same subscription port as the normalized gateway. Confirmed fixing
// receipts arrive on a separate lane, never through indicative public quotes.
export function fixtureBatch(resolution:Resolution,scenario:Scenario,cursor:number,count:number){
    const plan=packets(resolution,scenario).slice(cursor,cursor+count);
    const grant=fixtureGrant(resolution);
    let receive:((event:MarketPaperEvent)=>void)|undefined;
    let index=0;
    function emit(){
        for(const event of plan[index]!.observations)if(event.kind!=="confirmed_fixing")receive!(event);
    }
    const source:MarketPaperEventSource={
        subscribe(fn){receive=fn;return ()=>{receive=undefined;};},
        async start(){emit();},
        close(){receive=undefined;}
    };
    const frames=subscribeFrames(source,grant,()=>plan[index]!.at);
    return {async next(){
        const packet=plan[index];
        if(!packet)return null;
        if(index===0)await frames.start();
        else emit();
        const first=packet.observations[0];
        const frame=frames.seal(packet.at,first?.kind==="confirmed_fixing"?first:undefined);
        return toEvent(frame,cursor+index++);
    },close:frames.close};
}
