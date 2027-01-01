import {Worker} from "node:worker_threads";
import {setTimeout as delay} from "node:timers/promises";
import {strategyDailyStore} from "./store.js";
import {source,validSnapshot,type Board,type Snapshot} from "./model.js";
import {futuresValid} from "../derivatives/api/validation.js";
export async function computeStrategyDaily(cut:string,signal:AbortSignal):Promise<Snapshot>{
 return runResearch(cut,signal) as Promise<Snapshot>;
}
export async function runResearch(input:unknown,signal:AbortSignal):Promise<unknown>{
 if(signal.aborted)throw Error("Strategy LAB stopped");
 const dev=import.meta.url.endsWith(".ts"),moduleUrl=new URL(dev?"./compute.ts":"./compute.js",import.meta.url);
 const bootstrap='import("tsx/esm/api").then(({register})=>{register();return import('+JSON.stringify(moduleUrl.href)+')})';
 // Fixed bounded input/one thread, no inherited service credentials, no network port.
 const w=new Worker(dev?bootstrap:moduleUrl,{workerData:input,env:{},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:64},...(dev?{eval:true}:{})});
 let timer:ReturnType<typeof setTimeout>|undefined,stop:()=>void=()=>{};
 try{return await new Promise((resolve,reject)=>{
  stop=()=>reject(Error("Strategy LAB stopped"));signal.addEventListener("abort",stop,{once:true});
  timer=setTimeout(()=>reject(Error("Strategy LAB evaluation timeout")),15000);
  w.once("message",resolve);w.once("error",()=>reject(Error("Strategy LAB evaluation failed")));w.once("exit",()=>reject(Error("Strategy LAB evaluation exited")));
  if(signal.aborted)stop();
 });}finally{clearTimeout(timer);signal.removeEventListener("abort",stop);await w.terminate();}
}
export const disabledBoard=():Board=>({source,status:"disabled",cut:null,modelHash:null,lastSuccess:null,nextRefresh:null,
 marketHistory:{available:false,reason:"historical_source_rights_required"},periods:[]});
export async function readStrategyBoard(store:Pick<ReturnType<typeof strategyDailyStore>,"read">):Promise<Board>{
 const raw=await store.read();
 const result:Board={...raw,source,marketHistory:{available:false,reason:"historical_source_rights_required"},
   lastSuccess:raw.lastSuccess?new Date(raw.lastSuccess).toISOString():null,nextRefresh:raw.nextRefresh?new Date(raw.nextRefresh).toISOString():null};
 if(result.cut===null){if(result.modelHash!==null||result.periods.length)throw Error("Invalid LAB checkpoint");}
 else if(!result.modelHash||!validSnapshot({cut:result.cut,modelHash:result.modelHash,periods:result.periods}))throw Error("Invalid LAB checkpoint");
 if(!futuresValid("StrategyBacktestBoard",result))throw Error("Invalid LAB board");
 return result;
}
export function strategyDailyScheduler(env:NodeJS.ProcessEnv,signal:AbortSignal,compute=computeStrategyDaily,store=strategyDailyStore(env)){
 let pending:Promise<void>|undefined;
 async function tick(){
  if(signal.aborted)return;
  const claim=await store.claim();
  if(!claim.lease||!claim.cut)return;
  try{
   const result=await compute(claim.cut,signal);
   if(result.cut!==claim.cut||!validSnapshot(result)||!futuresValid("StrategyBacktestBoard",{...result,source,status:"ready",
     lastSuccess:result.cut,nextRefresh:result.cut,marketHistory:{available:false,reason:"historical_source_rights_required"}}))throw Error("Invalid LAB results");
   if(!signal.aborted)await store.commit(claim.lease,result);
   // On shutdown the durable lease expires; another process can retry.
  }catch{if(!signal.aborted)await store.fail(claim.lease);}
 }
 return {poll(){if(signal.aborted||pending)return pending;
   return pending=tick().catch(()=>{console.warn("strategy_lab_daily_pass_unavailable");}).finally(()=>{pending=undefined;});
 },async run(){
  while(!signal.aborted){await this.poll();await delay(60000,undefined,{signal}).catch(()=>{});}
 },async close(){await pending;await store.close();}};
}
