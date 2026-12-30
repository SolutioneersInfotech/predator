import type {History,MarketDataProvider,Resolution} from "../marketData/public/provider.js";
import type {Listed} from "../marketData/public/catalogue.js";

// A chart may contain holes. Sentiment must use exactly the requested closed
// window. Recover one contiguous gap without touching the shared adapter.
export async function sentimentHistory(source:Pick<MarketDataProvider,"history">,product:Listed,
    frame:Resolution,cut:number,step:number,count:number,deadline:number,now:()=>number):Promise<History>{
    const from=cut-count*step;
    const first=await source.history(product,frame,from,cut);
    const gaps=first.missing;
    const start=gaps[0];
    if(start===undefined||!first.candles.length||first.candles.length+gaps.length!==count||
        start<from||start%step!==0||start+gaps.length*step>cut||
        gaps.some((t,i)=>t!==start+i*step)||now()>=deadline)return first;
    // Allow a newly closed candle a moment to appear at the venue.
    if(gaps.at(-1)===cut-step&&now()-cut<10000){
        await new Promise(resolve=>setTimeout(resolve,500));
        if(now()>=deadline)return first;
    }
    const patch=await source.history(product,frame,start,start+gaps.length*step);
    if(patch.missing.length||patch.candles.length!==gaps.length||
        patch.candles.some((c,i)=>c.opensAt!==gaps[i]))return first;
    // technical() still verifies product identity, finality and every slot.
    return {candles:[...first.candles,...patch.candles].sort((a,b)=>a.opensAt-b.opensAt),missing:[]};
}
