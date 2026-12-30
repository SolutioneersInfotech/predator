import {futuresValid} from "../../derivatives/api/validation.js";
import type {Resolution} from "../../marketData/public/provider.js";

const day=86_400_000,ttl=300_000;
const periods={"7d":7,"30d":30,"90d":90} as const;
type Period=keyof typeof periods;
type Timeframe=Extract<Resolution,"5m"|"15m"|"30m"|"1h"|"1d">;
type Filter={provider:string;environment:string;instrumentKey:string;productRevision:string;timeframe:Timeframe};
type Count={success:number;failure:number;missing:number};
type Series=Filter&{model:"tradeastra-consensus.1";horizonBars:5;days:{dateUtc:string;partial:boolean;buy:Count;sell:Count}[]};
export type HistoryRequest={period:Period;page:number;asOf:number|null;scopeToken:string|null;filter:Filter|null};
export type HistoryBoard={source:"tradeastra";status:"ready"|"unavailable";reason:"licensed_source_required"|"scanner_disabled"|"history_scope_changed"|"history_capacity_exceeded"|"capacity_configuration_invalid"|null;
 period:Period;page:number;asOf:number;windowStart:number;windowEnd:number;nextPage:number|null;scopeToken:string|null;sourceCount:number;series:Series[]};
const selector=["provider","environment","instrumentKey","productRevision","timeframe"] as const;
const code=/^[a-z0-9-]{1,40}$/,hash=/^[a-f0-9]{64}$/;
const timeframes=["5m","15m","30m","1h","1d"] as const;
export class HistoryBusy extends Error {
 constructor(){super("intelligence_history_busy");}
}
// Do not queue history reads behind ordinary board work or each other.
export function nonQueuedHistory(idle:()=>boolean,run:(r:HistoryRequest)=>Promise<HistoryBoard>){
 let pending=false;
 return async(r:HistoryRequest)=>{
  if(pending||!idle())throw new HistoryBusy();
  pending=true;
  try{return await run(r);}finally{pending=false;}
 };
}
function invalid():never{throw Error("invalid_history_query");}
export function historyRequest(q:Record<string,unknown>,now:number):HistoryRequest{
 if(Object.keys(q).some(k=>!["period","page","asOf","scopeToken",...selector].includes(k))||
    Object.values(q).some(v=>typeof v!=="string"))invalid();
 const period=q.period;
 if(typeof period!=="string"||!Object.hasOwn(periods,period))invalid();
 const days=periods[period as Period],page=q.page??"0";
 if(typeof page!=="string"||!["0","1","2"].includes(page)||Number(page)*30>=days)invalid();
 const pageNo=Number(page),pin=q.asOf,token=q.scopeToken;
 let asOf:number|null=null,scopeToken:string|null=null;
 if(pageNo===0){if(pin!==undefined||token!==undefined)invalid();}
 else{
  if(typeof pin!=="string"||!/^\d{1,15}$/.test(pin)||typeof token!=="string"||!hash.test(token))invalid();
  asOf=Number(pin);scopeToken=token;
  if(asOf<now-ttl||asOf>now)invalid();
 }
 let filter:Filter|null=null;
 if(selector.some(k=>q[k]!==undefined)){
  const {provider,environment,instrumentKey,productRevision,timeframe}=q;
  if(typeof provider!=="string"||!code.test(provider)||typeof environment!=="string"||!code.test(environment)||
    typeof instrumentKey!=="string"||!hash.test(instrumentKey)||typeof productRevision!=="string"||!hash.test(productRevision)||
    typeof timeframe!=="string"||!timeframes.includes(timeframe as Timeframe))invalid();
  filter={provider,environment,instrumentKey,productRevision,timeframe:timeframe as Timeframe};
 }
 return {period:period as Period,page:pageNo,asOf,scopeToken,filter};
}
function bounds(r:HistoryRequest,asOf:number){
 const anchor=Math.floor(asOf/day)*day;
 return {windowStart:anchor-(Math.min(periods[r.period],(r.page+1)*30)-1)*day,
  windowEnd:r.page===0?asOf+1:anchor-(r.page*30-1)*day};
}
export async function readHistory(env:NodeJS.ProcessEnv,request:HistoryRequest,store:{history:(r:HistoryRequest)=>Promise<HistoryBoard>},now=Date.now):Promise<HistoryBoard>{
 const asOf=request.asOf??now();
 const result:HistoryBoard=env.TA_INTELLIGENCE_PICKS!=="1"?
  {source:"tradeastra",period:request.period,page:request.page,asOf,...bounds(request,asOf),status:"unavailable",reason:"scanner_disabled",
   nextPage:null,scopeToken:null,sourceCount:0,series:[]}:
  await store.history(request);
 // Validate both structure and semantics. No raw fields or unexpected
 // series, bins, counts, pagination or timestamp combinations escape.
 if(!futuresValid("TradeAstraIntelligenceHistory",result)||result.period!==request.period||result.page!==request.page||
   (request.asOf!==null&&result.asOf!==request.asOf)||result.asOf>now()+1_000||result.asOf<now()-ttl-1_000||
   result.sourceCount!==result.series.length||result.status==="ready"&&(result.reason!==null||!result.scopeToken||!result.sourceCount)||
   result.status==="unavailable"&&(result.reason===null||result.sourceCount!==0||result.nextPage!==null||result.scopeToken!==null)||
   result.status==="ready"&&request.scopeToken!==null&&result.scopeToken!==request.scopeToken||
   result.status==="ready"&&result.nextPage!==((request.page+1)*30<periods[request.period]?request.page+1:null))
  throw Error("Invalid history projection");
 const b=bounds(request,result.asOf);
 if(result.windowStart!==b.windowStart||result.windowEnd!==b.windowEnd)throw Error("Invalid history window");
 const key=(s:Filter)=>JSON.stringify(selector.map(k=>s[k]));
 if(new Set(result.series.map(key)).size!==result.series.length)throw Error("Duplicate history source");
 for(const s of result.series){
  if(s.provider==="fixture"||s.environment==="simulation"||request.filter&&key(s)!==key(request.filter)||
     s.days.length!==Math.ceil((b.windowEnd-b.windowStart)/day))throw Error("Invalid history series");
  let sum=0;
  for(const [i,d] of s.days.entries()){
   const start=b.windowStart+i*day;
   if(d.dateUtc!==new Date(start).toISOString().slice(0,10)||d.partial!==(start+day>b.windowEnd))
    throw Error("Invalid history bucket");
   sum+=d.buy.success+d.buy.failure+d.buy.missing+d.sell.success+d.sell.failure+d.sell.missing;
  }
  if(sum>2000)throw Error("Invalid history receipt count");
 }
 return result;
}
