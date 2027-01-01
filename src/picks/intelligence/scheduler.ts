import {qualifyDeltaLinear,type LinearProof} from "./linear.js";
import {Worker} from "node:worker_threads";
import {deltaPublic,deltaPublicTransport} from "../../marketData/delta/public.js";
import {intervals,type MarketDataProvider,type Candle} from "../../marketData/public/provider.js";
import {retrySeconds} from "../../testnet/quota.js";
import {decimal} from "../../quantitative/decimal.js";
import {futuresValid} from "../../derivatives/api/validation.js";
import {qualify,confidence,window,model,type Job,type Snapshot} from "./model.js";
import {intelligenceStore,type Board} from "./store.js";
type Guard=()=>Promise<void>;
type QualifiedSource=MarketDataProvider&{proveLinear(product:ReturnType<MarketDataProvider["resolve"]>):Promise<LinearProof>};
type SourceFactory=(guard:Guard,budget:(cooldown:number)=>Promise<boolean>)=>QualifiedSource;
export type Registry=ReadonlyMap<string,SourceFactory>;
export const sourceKey=(provider:string,environment:string)=>provider+"/"+environment;
const sourceRegistry:Registry=new Map((["india-testnet","india-production"] as const).map(environment=>[sourceKey("delta-india",environment),(guard,budget)=>{
 const transport=deltaPublicTransport();
 const provider=deltaPublic(environment,{...transport,fetch:async(url,options)=>{
  await guard();if(!await budget(0))throw Error("Intelligence data budget");
  await guard();const response=await transport.fetch(url,options);
  if(response.status===429)await budget(retrySeconds(response.headers.get("retry-after"),transport.clock.now()));
  try{await guard();return response;}catch(error){void response.body?.cancel().catch(()=>{});throw error;}
 }});
 return {...provider,proveLinear:async product=>qualifyDeltaLinear(product,await provider.intelligenceTerms(product))};
}]));
// Pure compute in an isolated worker. No inherited credentials or provider calls.
export async function computeIntelligence(job:Job,bars:readonly Candle[],now:number,signal:AbortSignal,proof:LinearProof):Promise<Snapshot>{
 if(signal.aborted)throw Error("Intelligence stopped");
 const dev=import.meta.url.endsWith(".ts"),url=new URL(dev?"./compute.ts":"./compute.js",import.meta.url);
 const bootstrap='import("tsx/esm/api").then(({register})=>{register();return import('+JSON.stringify(url.href)+')})';
 const worker=new Worker(dev?bootstrap:url,{workerData:{job,bars,now,proof},env:{},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:64},...(dev?{eval:true}:{})});
 let timer:ReturnType<typeof setTimeout>|undefined,stop=()=>{};
 try{return await new Promise((resolve,reject)=>{
  stop=()=>reject(Error("Intelligence stopped"));signal.addEventListener("abort",stop,{once:true});
  timer=setTimeout(()=>reject(Error("Intelligence evaluation timeout")),15000);
  worker.once("message",resolve);worker.once("error",()=>reject(Error("Intelligence evaluation failed")));worker.once("exit",()=>reject(Error("Intelligence evaluation exited")));
  if(signal.aborted)stop();
 });}finally{clearTimeout(timer);signal.removeEventListener("abort",stop);await worker.terminate();}
}
export async function readIntelligence(env:NodeJS.ProcessEnv,store:Pick<ReturnType<typeof intelligenceStore>,"read">):Promise<Board>{
 const raw=await store.read();
 const result:Board={source:"tradeastra",...raw};
 if(env.TA_INTELLIGENCE_PICKS!=="1"&&raw.sourceCount>0){
  Object.assign(result,{status:"unavailable",reason:"scanner_disabled",healthyCount:0,asOf:null,items:[]});
 }
 if(!futuresValid("TradeAstraPickBoard",result)||result.healthyCount>result.sourceCount||result.items.length>result.healthyCount||
    (result.status==="ready"&&(result.sourceCount===0||result.healthyCount!==result.sourceCount||result.reason!==null))||
    (result.status!=="ready"&&result.reason===null)||result.healthyCount===0&&result.asOf!==null)
    throw Error("Invalid intelligence board");
 const now=Date.now();
 if(result.items.some(item=>{
  const c=item.confidence,expected=confidence({sample:c.samples,success:c.successes,missing:c.missing});
  const buy=item.votes.filter(v=>v.direction==="BUY").length,sell=item.votes.filter(v=>v.direction==="SELL").length;
  const low=decimal(item.entryRange.low),high=decimal(item.entryRange.high),stop=decimal(item.stop),t=item.targets.map(decimal);
  return item.provider==="fixture"||item.environment==="simulation"||item.model!==model||
   new Set(item.votes.map(v=>v.strategy)).size!==4||
   !(item.direction==="BUY"?buy>=2&&sell===0:sell>=2&&buy===0)||
   low<=0n||high<low||stop<=0n||t.some(v=>v<=0n)||
   !(item.direction==="BUY"?stop<low&&t[0]!>high&&t[1]!>t[0]!&&t[2]!>t[1]!:stop>high&&t[0]!<low&&t[1]!<t[0]!&&t[2]!<t[1]!)||
   c.kind!==expected.kind||c.ratePct!==expected.ratePct||c.confidencePct!==expected.confidencePct||c.reason!==expected.reason||
   JSON.stringify(c.intervalPct)!==JSON.stringify(expected.intervalPct)||
   item.expiresAt!==item.cut+intervals[item.timeframe]||item.publishedAt<item.cut+2000||item.publishedAt>now||item.cut>now;
 }))throw Error("Invalid intelligence evidence");
 // Do not show a pick which reached the next cut between DB projection and response.
 result.items=result.items.filter(item=>item.expiresAt>now);
 return result;
}
export function intelligenceScheduler(env:NodeJS.ProcessEnv,signal:AbortSignal,budget:(cooldown:number)=>Promise<boolean>,
 registry:Registry=sourceRegistry,compute=computeIntelligence,store:Pick<ReturnType<typeof intelligenceStore>,"claim"|"valid"|"commit"|"fail"|"close">=intelligenceStore(env),now=Date.now){
 let pending:Promise<void>|undefined,guard:Guard|undefined,next=0;
 const sources=new Map<string,QualifiedSource>();
 async function run(){
  const claimed=await store.claim();if(!claimed.id)return;
  const job=claimed as Job,receipt={id:job.id,lease:job.lease};
  guard=async()=>{if(signal.aborted||!await store.valid(receipt))throw Error("Intelligence authorization withdrawn");};
  try{
   const step=qualify(job.terms,job.until,now()),key=sourceKey(job.terms.provider,job.terms.environment),factory=registry.get(key);
   if(!factory)throw Error("Unsupported real provider");
   await guard();
   // Only an operator-licensed fresh claim can construct/use a provider.
   const source=sources.get(key)??factory(async()=>{if(!guard)throw Error("No active intelligence lease");await guard();},budget);
   sources.set(key,source);
   if(source.provider!==job.terms.provider||source.environment!==job.terms.environment)throw Error("Source mismatch");
   await source.discover();await guard();
   const product=source.resolve(job.terms.instrumentKey,job.terms.revision);
   const proof=await source.proveLinear(product);await guard();
   if(proof.evidence!==job.terms.linearTermsHash)throw Error("Unapproved linear terms revision");
   const history=await source.history(product,job.terms.resolution,job.cut-window*step,job.cut);
   await guard();
   if(history.missing.length||history.candles.length!==window)throw Error("Incomplete closed window");
   const result=await compute(job,history.candles,now(),signal,proof);
   if(result.cut!==job.cut||result.health!=="ready"||result.state.cut!==job.cut||
     !futuresValid("TradeAstraPickBoard",{source:"tradeastra",status:"ready",reason:null,sourceCount:1,healthyCount:1,asOf:result.cut,items:result.item?[result.item]:[]}))
       throw Error("Invalid computed intelligence");
   await guard();
   await store.commit(receipt,result);
  }catch{if(!signal.aborted&&await store.valid(receipt))await store.fail(receipt);}
  finally{guard=undefined;}
 }
 return {poll(){if(env.TA_INTELLIGENCE_PICKS!=="1"||signal.aborted||pending||next>now())return pending;
   next=now()+1000;return pending=run().catch(()=>{console.warn("intelligence_pass_unavailable");}).finally(()=>{pending=undefined;});},
  async close(){for(const source of sources.values())source.close();await pending;await store.close();}};
}
