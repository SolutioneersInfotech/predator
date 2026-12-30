import type {Environment,Listed} from "./catalogue.js";

export const intervals={ "1m":60_000,"5m":300_000,"15m":900_000,"30m":1_800_000,"1h":3_600_000,"1d":86_400_000 } as const;
export type Resolution=keyof typeof intervals;
export type Candle=Readonly<{
    product:Listed;resolution:Resolution;opensAt:number;closesAt:number;receivedAt:number;availableAt:number;
    open:string;high:string;low:string;close:string;volume:string|null;volumeUnit:"provider_reported"|"contracts"|"base";
    basis:"traded";finality:"closed_at_retrieval";
}>;
export type Quote=Readonly<{
    product:Listed;sourceMicros:string;bookMicros:string;receivedAt:number;bid:string;ask:string;bidSize:string;askSize:string;
    sizeUnit:"provider_reported"|"contracts";
}>;
export type Notice=Readonly<{kind:"gap"|"stale";reason:string;at:number}>;
export type Observation<T>=Readonly<{kind:"data";value:T}>|Notice;
export type History=Readonly<{candles:readonly Candle[];missing:readonly number[]}>;

export interface MarketDataProvider {
    readonly provider:string;
    readonly environment:Environment;
    resolve(instrumentKey:string,revision:string):Listed;
    discover():Promise<readonly Listed[]>;
    history(product:Listed,resolution:Resolution,from:number,to:number):Promise<History>;
    quotes(product:Listed,receive:(event:Observation<Quote>)=>void):()=>void;
    closedBars(product:Listed,resolution:Resolution,receive:(event:Observation<Candle>)=>void):()=>void;
    close():void;
}

// Public last-trade updates for display only. Never a bid/ask or execution quote.
export type TickerUpdate=Readonly<{symbol:string;price:string;at:number;sourceMicros:string}>;
export interface PublicTickers {
    watch(symbols:readonly string[]):void;
    latest(symbol:string):TickerUpdate|undefined;
    status():{connection:"idle"|"connecting"|"connected"|"backoff";subscriptions:number;fresh:number};
    close():void;
}
