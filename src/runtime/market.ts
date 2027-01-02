import {Router} from "express";
import {deltaTestnetRest,boundedDeltaResponse} from "../brokers/deltaRead.js";
import {classify} from "../marketData/public/classification.js";
import {object,numeric,deltaMarket,provider} from "../marketData/delta/wire.js";
import {symbolPattern} from "../marketData/public/catalogue.js";
import {intervals,type Resolution} from "../marketData/public/provider.js";
import {decimal} from "../quantitative/decimal.js";

import {tickerMillis} from "../marketData/delta/tickers.js";
import type {Session} from "../session/authority.js";
import type {PublicTickers} from "../marketData/public/provider.js";

// Fixed public GETs only. Shared cache contains no session or broker state.
export function marketRouter(request:typeof fetch=fetch,clock=Date.now,stream?:PublicTickers,authorizeOutput?:(token:string,session:Session)=>Promise<boolean>){
 const router=Router();
 const cache=new Map<string,{until:number;value:Promise<unknown>}>();
 let windowStart=clock(),budget=90;
 async function rows(path:string){
  const response=await request(new URL(path,deltaTestnetRest),{redirect:"error",signal:AbortSignal.timeout(6000)});
  if(!response.ok)throw Error();
  const data=await boundedDeltaResponse(response);
  if(data.success!==true||!Array.isArray(data.result))throw Error();
  return data.result.map(object);
 }
 function cached<T>(key:string,work:()=>Promise<T>):Promise<T>{
  const hit=cache.get(key);
  if(hit&&hit.until>clock())return hit.value as Promise<T>;
  if(clock()-windowStart>=60000){windowStart=clock();budget=90;}
  if(--budget<0)throw Error();
  if(cache.size>=128)cache.delete(cache.keys().next().value!);
  const value=work();
  cache.set(key,{until:clock()+10000,value});
  return value;
 }
 const tickers=()=>cached("ticker",async()=>(await rows("/v2/tickers?contract_types=perpetual_futures"))
  .filter(r=>r.contract_type==="perpetual_futures"&&typeof r.symbol==="string"&&symbolPattern.test(r.symbol)&&r.close!=null&&decimal(numeric(r.close))>0n)
  .flatMap(r=>{
   const at=tickerMillis(r.timestamp,clock());
   if(at===null)return [];
   const underlying=typeof r.underlying_asset_symbol==="string"&&/^[A-Z0-9]{1,20}$/.test(r.underlying_asset_symbol)
    ?r.underlying_asset_symbol:null;
   return [{underlying,symbol:String(r.symbol),at,price:numeric(r.close),
    change:r.ltp_change_24h==null?null:numeric(r.ltp_change_24h),volume:r.volume==null?null:numeric(r.volume)}];
  }));
 // A REST watch is background demand. Explicit selections take the first
 // slots in the same bounded feed, including after a REST cache refresh.
 const demand=new Map<string,number>();
 let background:string[]=[],until=0;
 function watch(){
  const selected=new Set([...demand.keys(),...(clock()<until?background:[])]);
  stream?.watch([...selected].slice(0,32));
 }
 async function select(symbols:readonly string[]){
  if(!stream||!symbols.length||!symbols.every(s=>symbolPattern.test(s)))throw Error("invalid_selection");
  const universe=await tickers();
  if(!symbols.every(s=>universe.some(q=>q.symbol===s)))throw Error("unknown_symbol");
  for(const s of symbols)demand.set(s,(demand.get(s)??0)+1);
  let released=false;
  function release(){
   if(released)return;
   released=true;
   for(const s of symbols){
    const count=demand.get(s)!;
    if(count===1)demand.delete(s);else demand.set(s,count-1);
   }
   watch();
  }
  try{watch();}catch(error){release();throw error;}
  return {release,async read(){
   const rows=await tickers();
   if(released)throw Error("subscription_closed");
   watch();
   const {connection}=stream!.status();
   const quotes=symbols.map(symbol=>{
    const rest=rows.find(q=>q.symbol===symbol);
    if(!rest)throw Error("unknown_symbol");
    const update=stream!.latest(symbol);
    const useStream=update&&update.symbol===symbol&&update.at>rest.at;
    const {at,price}=useStream?update:rest;
    const age=clock()-at;
    return {symbol,price,at,transport:useStream?"websocket" as const:"rest" as const,
      fresh:age>=0&&age<15000&&(!useStream||connection==="connected")};
   });
   return {source:"DELTA_INDIA_TESTNET",displayOnly:true as const,connection,quotes};
  }};
 }
 router.get("/",async(req,res)=>{
  res.set("Cache-Control","private, no-store");
  if(!res.locals.session?.permissions.includes("account.read"))return res.sendStatus(403);
  const respond=async(value:unknown)=>authorizeOutput&&!await authorizeOutput(res.locals.token,res.locals.session)?res.sendStatus(403):res.json(value);
  const {symbol,frame,before}=req.query;
  if(before!==undefined&&(typeof before!=="string"||!/^[1-9]\d{0,9}$/.test(before)||symbol===undefined||frame===undefined))return res.sendStatus(422);
  try{
   const tickerRows=await tickers();
   if(symbol===undefined&&frame===undefined){
    const quotes=tickerRows.map(({underlying,...quote})=>{
     if(req.query.classification!=="v1")return quote;
     // Tickers carry the actual underlying but no verified contract specifications.
     const market=deltaMarket(underlying);
     return {...quote,classification:classify({provider,environment:"india-testnet",kind:"perpetual",market,underlying,
      quoteCurrency:null,settlementCurrency:null,calendar:market==="crypto"?"utc-24x7":"unverified",expiry:null,lotStep:null})};
    });
    if(!stream)return await respond({source:"DELTA_INDIA_TESTNET",quotes});
    // REST authorizes the universe and supplies 24h change/volume. Pin a stable
    // subset within sharedFeed capacity; the remaining symbols stay on REST.
    const symbols=quotes.map(q=>q.symbol).sort();
    const priority=["BTCUSD","ETHUSD","XRPUSD"].filter(s=>symbols.includes(s));
    background=[...new Set([...priority,...symbols])].slice(0,32);until=clock()+60000;watch();
    const merged=quotes.map(q=>{
     const update=stream.latest(q.symbol);
     return update&&update.symbol===q.symbol&&update.at>q.at?
      {...q,price:update.price,at:update.at,transport:"websocket",statisticsAt:q.at}:
      {...q,transport:"rest",statisticsAt:q.at};
    });
    return await respond({source:"DELTA_INDIA_TESTNET",quotes:merged,stream:stream.status()});
   }
   if(typeof symbol!=="string"||!tickerRows.some(q=>q.symbol===symbol)||typeof frame!=="string"||!Object.hasOwn(intervals,frame))return res.sendStatus(422);
   const step=intervals[frame as Resolution]/1000;
   // Exclusive UTC seconds. Keep historical pages separate from the rolling head.
   const cut=Math.floor(clock()/1000/step)*step;
   const end=before===undefined?cut:Number(before);
   if(end>cut||end%step!==0)return res.sendStatus(422);
   const bars=await cached(symbol+":"+frame+":"+end,async()=>{
    const start=Math.max(0,end-160*step);
    const data=await rows("/v2/history/candles?"+new URLSearchParams({symbol,resolution:frame,start:String(start),end:String(end-1)}));
    const seen=new Set<number>();
    return data.map(row=>{
     const time=Number(row.time);
     if(!Number.isSafeInteger(time)||time%step||time<start||time>=end||seen.has(time))throw Error();
     seen.add(time);
     const open=numeric(row.open),close=numeric(row.close),low=numeric(row.low),high=numeric(row.high),volume=row.volume==null?null:numeric(row.volume);
     if(decimal(low)<=0n||[open,close].some(v=>decimal(v)<decimal(low)||decimal(v)>decimal(high))||(volume!==null&&decimal(volume)<0n))throw Error();
     return {time,open,high,low,close,volume};
    }).sort((a,b)=>a.time-b.time);
   });
   return await respond({source:"DELTA_INDIA_TESTNET",symbol,frame,bars});
  }catch{return res.status(503).json({code:"market_unavailable"});}
 });
 return Object.assign(router,{select});
}
