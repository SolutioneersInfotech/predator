import {intervals,type Resolution} from "../marketData/public/provider.js";
import type {Session} from "../session/authority.js";
import type {intelligenceRouter} from "./intelligence.js";
import type {Question} from "./astra-intent.js";

export type Research=ReturnType<typeof intelligenceRouter>["research"];
const labels:Record<string,string>={ema10vs40:"EMA trend",closeVsEma40:"close vs EMA",momentum20:"momentum",change1:"last candle",channel20:"channel"};
const supported=(f:string):f is Resolution=>Object.hasOwn(intervals,f);

export async function technicalAnswer(q:Question,symbol:string|undefined,s:Session,token:string,read:Research|undefined,now:()=>number){
    const empty=(summary:string)=>({summary,rows:[],destination:"none" as const,observedAt:null});
    if(q.mode!=="testnet"||!read)return empty("Technical research requires the Delta India TESTNET workspace and authorized market data.");
    if(!symbol)return empty("Name one contract, for example “Analyse BTCUSD on 5m and 1h”.");
    if(/\b(weekly|monthly|yearly|quarterly|seconds?)\b/i.test(q.question))
        return empty("That timeframe is unsupported. Choose 1m, 5m, 15m, 30m, 1h or 1d.");
    const requested=q.question.toLowerCase().replace(/\bhourly\b/g,"1h").replace(/\bdaily\b/g,"1d")
        .replace(/(\d+)\s*(minutes?|mins?|hours?|hrs?|days?)\b/g,(_,n,u)=>n+u[0]).match(/\b\d+\s*[mhdw]\b/g);
    const frames=[...new Set(requested?.map(f=>f.replace(/\s/g,""))??q.frames??["5m"])];
    if(!frames.length||frames.length>3||!frames.every(supported))return empty("Select up to three timeframes from 1m, 5m, 15m, 30m, 1h and 1d.");
    let available=0,validUntil=Infinity,revision:string|undefined;
    const rows=[],directions=new Set<number>();
    for(const frame of frames){
        const result=await read(s,token,symbol,frame);
        const label=symbol+" · "+frame;
        if(typeof result==="number"){
            if(result===403)throw Error("forbidden");
            if(result===429)throw Object.assign(Error("rate"),{status:429});
            rows.push({label,value:"Market data unavailable."});continue;
        }
        if(revision&&revision!==result.revision)return empty("Instrument revision changed. Ask again.");
        revision=result.revision;
        validUntil=Math.min(validUntil,result.until);
        const t=result.technical;
        if(!t){
            rows.push({label,value:result.reason==="permission_denied"?"Technical analysis is not permitted.":
                result.reason==="insufficient_candles"?"Insufficient finalized candles.":"No qualified technical evidence."});
            continue;
        }
        available++;directions.add(Math.sign(t.bullish-t.bearish));
        const votes=Object.entries(t.votes).map(([key,v])=>labels[key]+" "+(v===1?"↑":v===-1?"↓":"–")).join(" · ");
        rows.push({label:label+" · "+t.classification,value:t.bullish+" bullish, "+t.neutral+" neutral, "+t.bearish+" bearish · "+
            new Date(t.observedAt).toISOString()+" · "+votes});
    }
    if(!Number.isFinite(validUntil))return empty("Market data unavailable. Retry after the feed recovers.");
    const alignment=directions.size>1?"Indicators disagree across timeframes. ":directions.size===1&&frames.length>1&&
        available===frames.length?"The requested timeframes agree on direction. ":"";
    return {summary:alignment+"Finalized Delta India TESTNET candles. Votes describe past price action, not a forecast.",
        destination:"none" as const,observedAt:null,rows,frames,validUntil};
}
