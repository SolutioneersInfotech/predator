import {classify,type AssetClass} from "../../marketData/public/classification.js";
import {decimal,format,SCALE} from "../../quantitative/decimal.js";

export const ist="Asia/Kolkata";
export function day(at:number){
    return new Date(at+19800000).toISOString().slice(0,10);
}
export function valid(ok:unknown):asserts ok {if(!ok)throw Error("invalid_broker_data");}
export function text(value:unknown){
    valid(typeof value==="string"&&value.length>0&&value.length<=128&&!/[\x00-\x1f]/.test(value));
    return value;
}
export function amount(value:unknown){
    return format(decimal(text(value)));
}
export function date(value:unknown){
    const d=text(value);
    valid(/^\d{4}-\d\d-\d\d$/.test(d)&&new Date(d).toISOString().startsWith(d));
    return d;
}
export function key(value:unknown){
    const k=text(value);
    valid(/^(?:NSE_(?:EQ|FO|INDEX)|BSE_(?:EQ|FO|INDEX)|NCD_FO|BCD_FO|MCX_FO)\|[\w &.-]+$/.test(k));
    return k;
}
const sessions:Record<string,string>={NSE_FO:"NFO",BSE_FO:"BFO",NCD_FO:"CDS",BCD_FO:"BCD"};
export function timing(segment:string,dateIST:string,rows:any[],holidays:any[],now:number){
    const exchange=sessions[segment]??segment.split("_")[0];
    const holiday=holidays.find(r=>r.date===dateIST&&r.holiday_type==="TRADING_HOLIDAY");
    const closed=holiday?.closed_exchanges?.includes(exchange)===true;
    const special=holiday?.open_exchanges?.filter((r:any)=>r.exchange===exchange);
    const windows=(special?.length?special:rows.filter(r=>r.exchange===exchange)).map((r:any)=>{
        const start=Number(r.start_time),end=Number(r.end_time);
        valid(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&day(start)===dateIST&&start<end&&end-start<=86400000);
        return {start,end};
    });
    valid(!closed||!special?.length);
    return {timezone:ist,date:dateIST,segment,windows:closed?[]:windows,
        state:closed?"closed":!windows.length?"unknown":windows.some((w:{start:number;end:number})=>w.start<=now&&now<w.end)?"open":"closed"};
}

// Only explicit security-master types or maintained underlying references identify a class.
export function instrument(r:any){
    const id=key(r.instrument_key),segment=text(r.segment),exchange=text(r.exchange);
    const currencyExchange=segment==="NCD_FO"?"NSE":segment==="BCD_FO"?"BSE":null;
    valid(id.startsWith(segment+"|")&&(currencyExchange??segment.split("_")[0])===exchange);
    const type=text(r.instrument_type),option=type==="CE"||type==="PE";
    const kind=option?"option":type==="FUT"?"future":type==="INDEX"?"index":
        type==="EQ"||type==="ETF"?"spot":"unknown";
    const derivative=kind==="future"||option;
    valid(kind==="unknown"||(derivative?/_FO$/:kind==="index"?/_INDEX$/:/_EQ$/).test(segment));
    const isin=r.isin?text(r.isin):null;
    if(isin)valid(/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isin));
    const symbol=text(r.trading_symbol);
    const underlying=derivative?r.underlying_symbol?text(r.underlying_symbol):null:symbol;
    let assetClass:AssetClass="unknown";
    if(currencyExchange)assetClass="forex";
    else if(kind==="index"||r.underlying_type==="INDEX")assetClass="index";
    else if(type==="ETF"||r.security_type==="ETF")assetClass="etf";
    else if(type==="EQ"&&isin?.startsWith("INE")||r.underlying_type==="EQUITY")assetClass="equity";
    else if(exchange==="MCX"&&underlying){
        if(["GOLD","SILVER","COPPER","ZINC","ALUMINIUM"].includes(underlying))assetClass="metal";
        if(["CRUDEOIL","NATURALGAS"].includes(underlying))assetClass="energy";
    }
    const lot=r.lot_size==null?null:amount(r.lot_size);
    if(lot)valid(decimal(lot)>0n&&decimal(lot)%SCALE===0n);
    const tickMinor=r.tick_size==null?null:amount(r.tick_size);
    if(tickMinor)valid(decimal(tickMinor)>0n);
    const strike=option?amount(r.strike_price):null;
    if(strike)valid(decimal(strike)>0n);
    const expiryDate=derivative?date(r.expiry):null;
    const classification=classify({provider:"upstox",environment:"upstox-read",kind,market:"unclassified",
        underlying,underlyingAssetId:r.underlying_key?text(r.underlying_key):isin,quoteCurrency:"INR",
        settlementCurrency:null,calendar:"unverified",expiry:null,lotStep:lot},
        {assetClass,exchange,calendar:ist,isin,strike,optionType:option?type==="CE"?"call":"put":null});
    // Search supplies an expiry date, not a settlement instant. Never infer midnight or a universal close.
    return {id,symbol,name:text(r.name??symbol),segment,classification,expiryDate,tickMinor,
        freezeQuantity:r.freeze_quantity==null?null:amount(r.freeze_quantity),executionEligible:false as const};
}

export function quote(data:any,id:string,now:number){
    const matches=Object.values(data).filter((r:any)=>r.instrument_token===id);
    valid(matches.length===1);
    const q:any=matches[0],at=Date.parse(text(q.timestamp));
    valid(/(Z|[+-]\d\d:\d\d)$/.test(q.timestamp)&&Number.isSafeInteger(at)&&at<=now);
    const optional=(v:unknown)=>v==null?null:amount(v);
    return {id,at,price:amount(q.last_price),bid:optional(q.depth?.buy?.[0]?.price),
        ask:optional(q.depth?.sell?.[0]?.price),volume:optional(q.volume),openInterest:optional(q.oi)};
}
export function candles(rows:any[],dateIST:string,minutes:number,now:number){
    valid(Array.isArray(rows)&&rows.length<=1440);
    const seen=new Set<number>();
    return rows.map(row=>{
        valid(Array.isArray(row)&&row.length>=6&&row.length<=7&&/\+05:30$/.test(text(row[0])));
        const at=Date.parse(row[0]);
        valid(Number.isSafeInteger(at)&&day(at)===dateIST&&!seen.has(at)&&at<=now);
        seen.add(at);
        const [open,high,low,close,volume]=row.slice(1,6).map(amount);
        valid(decimal(low)<=decimal(open)&&decimal(low)<=decimal(close)&&decimal(open)<=decimal(high)&&
            decimal(close)<=decimal(high)&&decimal(volume)>=0n);
        return {at,open,high,low,close,volume,openInterest:row[6]==null?null:amount(row[6])};
    }).filter(r=>r.at+minutes*60000<=now).sort((a,b)=>a.at-b.at);
}
