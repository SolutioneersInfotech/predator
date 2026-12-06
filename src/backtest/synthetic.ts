import {day,syntheticSpot} from "../marketData/syntheticSpot.js";
import {dataset,hash,type Event,type Manifest,type Profile} from "./manifest.js";
import {replayCodeHash} from "./codeHash.js";

export const profile:Profile={version:"b09.quote.1",latencyMs:10,slippageTicks:1,impactTicks:0,participation:"1",
    feeRate:"0.001",fixedFeeUSD:"0",quoteTtlMs:10000,priceBufferTicks:50};
export function syntheticObservations() {
    const events:Event[]=[];
    for (let i=0;i<105;i++) {
        const opensAt=(100+i)*day,closesAt=opensAt+day;
        const close=10000+i*100+(i%7)*20;
        const bid=String(close),ask=(close+1).toFixed(2);
        events.push({kind:"quote",id:"q"+i,replenishment:"r"+i,effectiveAt:closesAt,availableAt:closesAt,
            bid,ask,bidLots:"1",askLots:"1"});
        events.push({kind:"bar",id:"bar"+i,effectiveAt:closesAt,availableAt:closesAt,opensAt,closesAt,
            open:String(close-50),high:String(close+100),low:String(close-100),close:String(close)});
        for (const n of [1,2,3,4,5]) {
            // At this predeclared scenario event an adverse price shock tests
            // protection. It does not predetermine a signal, position or fill.
            const price=i===95?close-2000:close;
            events.push({kind:"quote",id:"q"+i+"."+n,replenishment:"r"+i+"."+n,
                effectiveAt:closesAt+n*100,availableAt:closesAt+n*100,
                bid:String(price),ask:String(price+1),bidLots:"1",askLots:"1"});
        }
    }
    return dataset(events);
}
export async function syntheticExperiment() {
    const ordered=syntheticObservations();
    const manifest:Manifest={version:"b09.1",origin:"synthetic",clock:"historical-replay",mode:"BACKTEST",
        datasetHash:hash(ordered),codeHash:await replayCodeHash(),strategy:"CR-01@1",openingUSD:"1000",
        params:{fast:10,slow:40,momentum:20,volatility:20,targetVol:"0.1",capWeight:"0.1",lossFraction:"0.02",
            initialATR:"2",trailingATR:"3",maxAgeBars:250,ttlMs:10000},
        profile,spec:syntheticSpot,tiePolicy:"quote-before-bar-id.1",seed:"b09-adverse-scenario.1"};
    return {manifest,events:ordered};
}
