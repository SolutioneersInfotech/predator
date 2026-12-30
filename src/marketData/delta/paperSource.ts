import {continuousDelta} from "./continuous.js";
import type {deltaPublic} from "./public.js";
import {grantActive,type DataGrant} from "../../derivatives/marketPaper/qualification.js";
import {marketWarmup,type MarketPaperEventSource,type MarketPaperEvent} from "../../derivatives/marketPaper/source.js";

export function deltaMarketPaperSource(provider:ReturnType<typeof deltaPublic>,grant:DataGrant,now=Date.now):MarketPaperEventSource {
    if(!grantActive(grant,now())||grant.environment!==provider.environment)
        throw Error("Delta strategy data rights unavailable");
    const source=continuousDelta(provider,{...grant,validUntil:Math.min(grant.validUntil,grant.retainUntil),
        rights:"local-observation-only"},now,marketWarmup);
    return {start:source.start,close:source.close,subscribe(receive){
        return source.subscribe(fact=>{
            let event:MarketPaperEvent;
            if(fact.kind==="bar"){
                const {product,...bar}=fact.value;
                event={kind:"bar",bar:{...bar,key:product.instrumentKey,revision:product.revision,finalized:true,warmup:fact.warmup}};
            }else if(fact.kind==="gap"||fact.kind==="stale"){
                const lane=fact.reason.startsWith("funding_")?"funding":fact.reason.startsWith("mark_")?"mark":
                    fact.reason.startsWith("index_")?"index":fact.reason.includes("quote")?"quote":"bar";
                event={kind:"market_unavailable",reason:fact.reason,lane};
            }else if(fact.kind==="quote"){
                const quote=fact.value;
                event={kind:"quote",key:quote.product.instrumentKey,revision:quote.product.revision,sourceMicros:quote.sourceMicros,
                    receivedAt:quote.receivedAt,bookMicros:quote.bookMicros,bid:quote.bid,ask:quote.ask,bidSize:quote.bidSize,askSize:quote.askSize,sizeUnit:quote.sizeUnit};
            }else if("product" in fact){
                const {product,...value}=fact;
                event={...value,key:fact.kind==="index"?grant.indexKey:product.instrumentKey,
                    revision:fact.kind==="index"?grant.indexRevision:product.revision};
            }else return;
            receive(event);
        });
    }};
}
