import {decimal} from "../../quantitative/decimal.js";
import {symbolPattern} from "../public/catalogue.js";
import type {PublicTickers,TickerUpdate} from "../public/provider.js";
import {sharedFeed,type Scheduled} from "./feed.js";
import {deltaPublicTransport,endpoints} from "./public.js";
import {numeric,object} from "./wire.js";

export function tickerMillis(raw:unknown,now:number){
    // Lossless readJSON retains numeric tokens as strings.
    if(typeof raw!=="string"||!/^[1-9]\d{15}$/.test(raw))return null;
    const at=Number(raw.slice(0,-3));
    return at<=now?at:null;
}

// Delta publishes every five seconds. Heartbeats alone cannot renew prices.
const maxAge=15_000;
export function testnetTickers({connect,clock}:Pick<ReturnType<typeof deltaPublicTransport>,"connect"|"clock">=deltaPublicTransport()):PublicTickers {
    const feed=sharedFeed(endpoints["india-testnet"].ws,connect,clock);
    const active=new Map<string,()=>void>();
    const last=new Map<string,TickerUpdate>();
    const invalidated=new Set<string>();
    let cancel:Scheduled|undefined,closed=false;

    function release(symbol:string){
        active.get(symbol)?.();
        active.delete(symbol);
        last.delete(symbol);
        invalidated.delete(symbol);
    }
    function idle(){
        for(const symbol of active.keys())release(symbol);
    }
    function latest(symbol:string){
        const item=last.get(symbol);
        if(!item||feed.state()!=="connected"||invalidated.has(symbol))return;
        const age=clock.now()-item.at;
        if(age>=0&&age<maxAge)return item;
    }
    function watch(symbols:readonly string[]){
        if(closed)return;
        const next=new Set<string>();
        for(const s of symbols){
            if(symbolPattern.test(s))next.add(s);
            if(next.size===32)break;
        }
        cancel?.();
        for(const s of active.keys())if(!next.has(s))release(s);
        for(const symbol of next){
            if(active.has(symbol))continue;
            active.set(symbol,feed.subscribe("ticker",symbol,row=>{
                if(!row){invalidated.add(symbol);return;}
                const sourceMicros=row.ts,now=clock.now();
                const at=tickerMillis(sourceMicros,now);
                if(typeof sourceMicros!=="string"||at===null||now-at>=maxAge||
                    sourceMicros<=(last.get(symbol)?.sourceMicros??""))return;
                if(!Array.isArray(row.d)||row.d.length!==1)return;
                const data=object(row.d[0]);
                if(data.s!==symbol||!Array.isArray(data.ohlc)||data.ohlc.length!==4)return;
                const price=numeric(data.ohlc[3]);
                if(decimal(price)<=0n)return;
                last.set(symbol,Object.freeze({symbol,price,at,sourceMicros}));
                invalidated.delete(symbol);
            }));
        }
        if(active.size)cancel=clock.later(60_000,idle);
    }
    return {watch,latest,status:()=>({connection:feed.state(),subscriptions:active.size,
        fresh:[...active.keys()].filter(s=>latest(s)).length}),
        close(){closed=true;cancel?.();idle();feed.close();}};
}
