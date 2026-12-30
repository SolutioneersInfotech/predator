import {decimal,format,SCALE} from "../../quantitative/decimal.js";

import {deltaIndiaTradingFeePolicy} from "../../marketData/delta/feePolicy.js";

type Terms=Readonly<{tick:string;lot:string;multiplier:string;taker:string;feePolicy:typeof deltaIndiaTradingFeePolicy}>;
export type WorkingPaperOrder=Readonly<{
    side:"buy"|"sell";remaining:number;activatedAt:number;expiresAt:number;limit:string;lastSequence:number;
}>;
export type ExecutablePaperQuote=Readonly<{
    sequence:number;effectiveAt:number;bookAt:number;receivedAt:number;bid:string;ask:string;bidLots:number;askLots:number;
}>;

export function matchObservedQuote(order:WorkingPaperOrder,quote:ExecutablePaperQuote,terms:Terms,now:number){
    const ints=[now,order.remaining,order.activatedAt,order.expiresAt,order.lastSequence,quote.sequence,
        quote.effectiveAt,quote.bookAt,quote.receivedAt,quote.bidLots,quote.askLots];
    if(!ints.every(Number.isSafeInteger)||order.remaining<=0||quote.bidLots<0||quote.askLots<0||terms.feePolicy!==deltaIndiaTradingFeePolicy||
        (order.side!=="buy"&&order.side!=="sell"))throw Error("Malformed PAPER match");
    if(quote.sequence<=order.lastSequence||quote.effectiveAt<=order.activatedAt||
        quote.bookAt<=order.activatedAt||quote.bookAt>quote.effectiveAt||quote.receivedAt<quote.effectiveAt||now<quote.receivedAt||now>=order.expiresAt||
        now-quote.bookAt>=5000)return null;
    const step=decimal(terms.tick),lot=decimal(terms.lot),multiplier=decimal(terms.multiplier),
        rate=decimal(terms.taker),bid=decimal(quote.bid),ask=decimal(quote.ask),limit=decimal(order.limit);
    if(step<=0n||lot<=0n||multiplier<=0n||bid<=step||ask<bid||limit<=0n||
        rate<0n||[bid,ask,limit].some(price=>price%step!==0n))throw Error("Invalid observed PAPER prices or units");
    const buy=order.side==="buy";
    const price=buy?ask+step:bid-step;
    const lots=Math.min(order.remaining,buy?quote.askLots:quote.bidLots);
    if(lots===0||(buy?price>limit:price<limit))return null;
    const denominator=10_000n*SCALE**3n;
    const fee=(price*lot*multiplier*BigInt(lots)*rate*11_800n+denominator-1n)/denominator;
    return {lots,price:format(price),fee:format(fee),remaining:order.remaining-lots,sequence:quote.sequence};
}
