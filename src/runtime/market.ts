import {Router} from "express";
import {deltaTestnetRest,boundedDeltaResponse} from "../brokers/deltaRead.js";
import {object,numeric} from "../marketData/delta/wire.js";
import {symbolPattern} from "../marketData/public/catalogue.js";
import {intervals,type Resolution} from "../marketData/public/provider.js";
import {decimal} from "../quantitative/decimal.js";

// Delta ticker update time is epoch microseconds. readJSON preserves numeric tokens as strings.
function tickerMillis(raw:unknown,now:number){
 if(typeof raw!=="string"||!/^[1-9]\d{15}$/.test(raw))return null;
 const at=Math.floor(Number(raw)/1000);
 return at<=now?at:null;
}

// Fixed public GETs only. Shared cache contains no session or broker state.
export function marketRouter(request:typeof fetch=fetch,clock=Date.now){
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
   return [{symbol:String(r.symbol),at,price:numeric(r.close),
    change:r.ltp_change_24h==null?null:numeric(r.ltp_change_24h),volume:r.volume==null?null:numeric(r.volume)}];
  }));
 router.get("/",async(req,res)=>{
  res.set("Cache-Control","private, no-store");
  if(!res.locals.session?.permissions.includes("account.read"))return res.sendStatus(403);
  const {symbol,frame}=req.query;
  try{
   const quotes=await tickers();
   if(symbol===undefined&&frame===undefined)return res.json({source:"DELTA_INDIA_TESTNET",quotes});
   if(typeof symbol!=="string"||!quotes.some(q=>q.symbol===symbol)||typeof frame!=="string"||!Object.hasOwn(intervals,frame))return res.sendStatus(422);
   const step=intervals[frame as Resolution]/1000;
   const bars=await cached(symbol+":"+frame,async()=>{
    const end=Math.floor(clock()/1000/step)*step;
    const start=end-160*step;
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
   return res.json({source:"DELTA_INDIA_TESTNET",symbol,frame,bars});
  }catch{return res.status(503).json({code:"market_unavailable"});}
 });
 return router;
}
