import {decimal,format} from "../../quantitative/decimal.js";
import type {Environment,Listed,Market,Product,ProductKind} from "../public/catalogue.js";
import {symbolPattern} from "../public/catalogue.js";
import {intervals,type Candle,type Quote,type Resolution} from "../public/provider.js";

export const provider="delta-india";
export function readJSON(text:string):unknown {
    return JSON.parse(text,(_key,value:unknown,context?:{source:string})=>{
        if(typeof value!=="number") return value;
        if(!context) throw Error("Lossless JSON numbers require Node 24");
        return context.source;
    });
}
export function object(value:unknown):Record<string,unknown> {
    if(!value||typeof value!=="object"||Array.isArray(value)) throw Error("Invalid Delta object");
    return value as Record<string,unknown>;
}
export function numeric(value:unknown) {
    if(typeof value!=="string"||value.length>80) throw Error("Invalid Delta decimal");
    const scientific=/^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d{1,3})$/.exec(value);
    if(!scientific) return format(decimal(value));
    const [,sign,integer,fraction="",exp]=scientific;
    const point=integer!.length+Number(exp);
    if(point>20||point< -18) throw Error("Delta decimal outside supported precision");
    const digits=integer!+fraction;
    const expanded=point<=0?"0."+"0".repeat(-point)+digits:digits.slice(0,point).padEnd(point,"0")+"."+digits.slice(point);
    return format(decimal(sign!+expanded.replace(/^0+(?=\d)/,"").replace(/\.$/,"")));
}
function terms(value:unknown) {
    if(value===undefined||value===null) return null;
    const x=numeric(value);
    if(decimal(x)<=0n) throw Error("Invalid Delta unit");
    return x;
}
const code=(x:unknown)=>typeof x==="string"&&/^[A-Z0-9]{1,20}$/.test(x)?x:null;
const asset=(x:unknown)=>x?code(object(x).symbol):null;
const id=(x:unknown)=>typeof x==="string"&&/^[1-9]\d{0,14}$/.test(x)?x:null;
export function deltaMarket(underlying:string|null):Market {
    if(!underlying) return "unclassified";
    if(["BTC","ETH","XRP","SOL","DOGE","BNB","ADA","USDT","USDC","LTC","AVAX","BCH","DOT","LINK","TRX"].includes(underlying)) return "crypto";
    if(["GOLD","SILVER","XAU","XAG","XAUT","PAXG"].includes(underlying)) return "metals";
    if(["WTI","BRENT"].includes(underlying)) return "oil";
    if(["SPX","SP500"].includes(underlying)) return "sp500";
    if(underlying==="SENSEX") return "sensex";
    return "unclassified";
}
export function listing(raw:unknown,environment:Environment,segment:"products"|"indices"):Product {
    const r=object(raw),venueId=id(r.id),symbol=r.symbol;
    if(!venueId||typeof symbol!=="string"||!(segment==="indices"?/^[.A-Za-z0-9][.A-Za-z0-9_-]{0,63}$/:symbolPattern).test(symbol)) throw Error("Invalid Delta product identity");
    const reference=segment==="indices";
    const kind:ProductKind=reference?"index":r.contract_type==="spot"?"spot":r.contract_type==="perpetual_futures"?"perpetual":
        r.contract_type==="futures"?"future":r.contract_type==="call_options"||r.contract_type==="put_options"?"option":"unknown";
    const underlying=asset(r.underlying_asset);
    const expiry=typeof r.settlement_time==="string"&&Number.isFinite(Date.parse(r.settlement_time))?new Date(r.settlement_time).toISOString():null;
    const quoteCurrency=asset(r.quoting_asset),settlementCurrency=asset(r.settling_asset);
    const tick=terms(r.tick_size),contractUnit=code(r.contract_unit_currency);
    const derivative=kind==="perpetual"||kind==="future"||kind==="option";
    const supported=(kind==="spot"||kind==="perpetual"||(kind==="future"&&expiry!==null))&&r.state==="live"&&tick!==null&&quoteCurrency!==null;
    const category=deltaMarket(underlying);
    return {provider,environment,segment,venueId,symbol,kind,market:category,underlying,quoteCurrency,settlementCurrency,
        label:"Delta India "+symbol+(reference?" reference index":" "+kind),tick,quantityUnit:derivative?"contract":kind==="spot"?"base":null,
        lotStep:derivative?"1":null,multiplier:derivative?terms(r.contract_value):null,
        contractUnit:reference?null:contractUnit,expiry,calendar:category==="crypto"?"utc-24x7":"unverified",
        priceDomain:category==="oil"?"unverified":"positive",quoteEligible:supported&&category!=="oil",
        historyEligible:supported&&category==="crypto",executionEligible:false,
        ...(id(r.quoting_asset_id)?{quoteAssetId:String(r.quoting_asset_id)}:{}),
        ...(id(r.underlying_asset_id)?{underlyingAssetId:String(r.underlying_asset_id)}:{})};
}
export function candle(raw:unknown,product:Listed,resolution:Resolution,receivedAt:number):Candle {
    const row=object(raw);
    if(typeof row.time!=="string"||!/^\d{1,12}$/.test(row.time)) throw Error("Invalid Delta candle time unit");
    const opensAt=Number(row.time)*1000,interval=intervals[resolution],closesAt=opensAt+interval;
    const [open,high,low,close]=[row.open,row.high,row.low,row.close].map(numeric) as [string,string,string,string];
    const [o,h,l,c]=[open,high,low,close].map(decimal) as [bigint,bigint,bigint,bigint];
    const volume=row.volume==null?null:numeric(row.volume);
    const tick=product.tick===null?null:decimal(product.tick);
    if(!Number.isSafeInteger(opensAt)||opensAt<=0||opensAt%interval||closesAt>receivedAt||
        [o,h,l,c].some(p=>p<=0n||tick===null||p%tick!==0n)||l>o||o>h||l>c||c>h||(volume!==null&&decimal(volume)<0n))
        throw Error("Invalid closed Delta candle");
    return Object.freeze({product,resolution,opensAt,closesAt,receivedAt,availableAt:receivedAt,
        open,high,low,close,volume,volumeUnit:"provider_reported",basis:"traded",finality:"closed_at_retrieval"});
}
const micro=(x:unknown)=>typeof x==="string"&&/^[1-9]\d{12,15}$/.test(x)?x:null;
export function quote(row:Record<string,unknown>,product:Listed,receivedAt:number):Quote {
    const sourceMicros=micro(row.ts),bookMicros=micro(row.lts);
    if(row.type!=="ob_l1"||row.sy!==product.symbol||!sourceMicros||!bookMicros||
        BigInt(bookMicros)>BigInt(sourceMicros)||BigInt(sourceMicros)>BigInt(receivedAt+2000)*1000n)
        throw Error("Invalid Delta quote clock");
    const [bid,ask,bidSize,askSize]=[row.bp,row.ap,row.bs,row.as].map(numeric) as [string,string,string,string];
    const tick=decimal(product.tick??"0");
    if(tick<=0n||decimal(bid)<=0n||decimal(ask)<decimal(bid)||decimal(bid)%tick||decimal(ask)%tick||
        decimal(bidSize)<=0n||decimal(askSize)<=0n) throw Error("Invalid Delta quote");
    return Object.freeze({product,sourceMicros,bookMicros,receivedAt,bid,ask,bidSize,askSize,
        sizeUnit:product.kind==="spot"?"provider_reported":"contracts"});
}
