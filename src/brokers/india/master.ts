import {scrip} from "./scrip.js";
import {readFileSync,statSync} from "node:fs";
import {classify,type AssetClass} from "../../marketData/public/classification.js";
import {decimal,format,SCALE} from "../../quantitative/decimal.js";
import {readJSON} from "../../marketData/delta/wire.js";
import {amount,date,day,ist,text,timing,valid} from "../upstox/india.js";
import {Unavailable} from "../upstox/read.js";

export type Venue="angel-read"|"fyers-read"|"kite-read"|"dhan-read"|"dhan-sandbox";
const segments:Record<string,string>={NSE_E:"NSE_EQ",BSE_E:"BSE_EQ",NSE_D:"NSE_FNO",BSE_D:"BSE_FNO",
    MCX_M:"MCX_COMM",NSE_C:"NSE_CURRENCY",BSE_C:"BSE_CURRENCY",NSE_I:"IDX_I",BSE_I:"IDX_I"};
// Pinned daily security masters. Token numbers alone are not stable contract identities.
export function listing(environment:Venue,r:Record<string,string>){
    const kite=environment==="kite-read";
    const extended=environment==="angel-read"||environment==="fyers-read";
    const extra=extended?scrip(environment==="angel-read",r):undefined;
    if(extra)r=extra.row;
    const exchange=extra?.exchange??text(kite?r.exchange:r.EXCH_ID);
    const segment=extra?.segment??text(kite?r.segment:segments[exchange+"_"+r.SEGMENT]);
    if(kite)valid(/^(NSE|BSE|NFO|BFO|MCX|CDS|BCD)$/.test(exchange)&&
        (segment.split("-")[0]===exchange||segment==="INDICES"));
    const token=extra?.token??text(kite?r.instrument_token:r.SECURITY_ID);
    if(!extra)valid(/^[1-9]\d{0,9}$/.test(token)&&Number(token)<=4294967295);
    const symbol=extra?.symbol??text(kite?r.tradingsymbol:r.SYMBOL_NAME);
    const type=text(kite?r.instrument_type:r.INSTRUMENT);
    const side=kite?type:r.OPTION_TYPE;
    const option=side==="CE"||side==="PE";
    const kind=(extra&&type==="INDEX")||segment==="INDICES"||segment==="IDX_I"?"index":option?"option":
        type.startsWith("FUT")?"future":/^(EQ|EQUITY|ETF)$/.test(type)?"spot":"unknown";
    valid(kind!=="unknown");
    if(kite){
        valid(kind==="index"?segment==="INDICES":kind==="spot"?["NSE","BSE"].includes(segment):
            segment.endsWith(option?"-OPT":"-FUT"));
    }else if(!extra)valid(kind==="index"?segment==="IDX_I":kind==="spot"?segment.endsWith("_EQ"):
        !segment.endsWith("_EQ")&&segment!=="IDX_I");
    const derivative=kind==="future"||option;
    const expiryDate=derivative?date(kite?r.expiry:r.SM_EXPIRY_DATE):null;
    const strike=option?amount(kite?r.strike:r.STRIKE_PRICE):null;
    if(strike)valid(decimal(strike)>0n);
    const lot=amount(kite?r.lot_size:r.LOT_SIZE),tick=decimal(amount(kite?r.tick_size:r.TICK_SIZE));
    valid((decimal(lot)>0n||extra&&kind==="index"&&decimal(lot)===0n)&&decimal(lot)%SCALE===0n&&tick>=0n);
    const isin=(kite?r.isin:r.ISIN==="NA"?null:r.ISIN)||null;
    if(isin)valid(/^[A-Z]{2}[A-Z0-9]{9}\d$/.test(isin));
    const underlying=derivative?(kite?r.name:r.UNDERLYING_SYMBOL)||null:
        kite?symbol:r.UNDERLYING_SYMBOL||symbol;
    let assetClass:AssetClass="unknown";
    if(kind==="index"||/^(FUTIDX|OPTIDX)$/.test(type))assetClass="index";
    else if(["CDS","BCD"].includes(exchange)||segment.endsWith("_CURRENCY"))assetClass="forex";
    else if(type==="ETF"||r.INSTRUMENT_TYPE==="ETF")assetClass="etf";
    else if(/^(FUTSTK|OPTSTK)$/.test(type)||kind==="spot"&&isin?.startsWith("INE"))assetClass="equity";
    else if(exchange==="MCX"&&underlying){
        if(["GOLD","SILVER","COPPER","ZINC","ALUMINIUM"].includes(underlying))assetClass="metal";
        if(["CRUDEOIL","NATURALGAS"].includes(underlying))assetClass="energy";
    }
    const classification=classify({provider:environment.split("-")[0]!,environment,kind,market:"unclassified",underlying,
        underlyingAssetId:derivative?r.UNDERLYING_SECURITY_ID||null:isin,quoteCurrency:"INR",settlementCurrency:null,
        calendar:"unverified",expiry:null,lotStep:lot==="0"?null:lot},{assetClass,exchange,calendar:ist,isin,strike,
        optionType:option?side==="CE"?"call":"put":null});
    const id=(kite||extra?exchange:segment)+"|"+token;
    const listedFrom=r.listedFrom?date(r.listedFrom):null;
    return {token,type,exchange,listedFrom,item:{id,symbol,name:text((kite?r.name:r.DISPLAY_NAME)||symbol),segment,classification,
        expiryDate,tickMinor:tick?format(kite?tick*100n:tick):null,
        freezeQuantity:!kite&&r.SM_FREEZE_QTY?amount(r.SM_FREEZE_QTY):null,executionEligible:false as const}};
}

export function master(environment:Venue,path:string,now:()=>number){
    const file=statSync(path);
    valid(file.isFile()&&file.size<=8*1024*1024);
    const input=readJSON(readFileSync(path,"utf8")) as any;
    valid(input.environment===environment&&Array.isArray(input.rows)&&input.rows.length>0&&input.rows.length<=10000&&
        Array.isArray(input.sessions)&&input.sessions.length<=1000);
    date(input.date);
    const entries=new Map<string,ReturnType<typeof listing>>();
    for(const row of input.rows){
        const entry=listing(environment,row);
        valid(!entries.has(entry.item.id)&&(!entry.item.expiryDate||entry.item.expiryDate>=input.date));
        entries.set(entry.item.id,entry);
    }
    const available=()=>day(now())===input.date;
    function current(){
        if(!available())throw new Unavailable(503,"security_master_expired");
    }
    function resolve(id:string){
        current();
        const item=entries.get(id);
        if(!item)throw new Unavailable(422,"unknown_instrument");
        return item;
    }
    function history(id:string,d:string){
        const entry=resolve(id);
        if(entry.item.expiryDate&&(d<(entry.listedFrom??input.date)||d>entry.item.expiryDate))
            throw new Unavailable(422,"unverified_contract_date");
        return entry;
    }
    return {available,current,resolve,history,search(query:string,page:number){
        current();
        const items=Array.from(entries.values(),r=>r.item).filter(i=>
            [i.symbol,i.name,i.id,i.classification.isin,i.classification.underlying].some(v=>v?.toUpperCase().includes(query.toUpperCase())));
        return {items:items.slice((page-1)*10,page*10),page,totalPages:Math.ceil(items.length/10)};
    },calendar(id:string,d:string){
        const {item:{segment},exchange}=resolve(id);
        date(d);
        const sessions=input.sessions.filter((s:any)=>s.segment===segment&&s.exchange===exchange&&s.date===d);
        valid(sessions.length<=1);
        const windows=sessions[0]?.windows;
        if(windows!==undefined)valid(Array.isArray(windows)&&windows.length<=8);
        const result=timing("VENUE",d,(windows??[]).map((w:any)=>({exchange:"VENUE",start_time:w.start,end_time:w.end})),[],now());
        return {...result,segment,state:windows?.length===0?"closed":result.state};
    }};
}
