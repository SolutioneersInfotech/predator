import {setTimeout as delay} from "node:timers/promises";
import {isAbsolute,join} from "node:path";
import {researchPool} from "./store.js";
import type {Pool} from "pg";
import {available,datasets,namespace,historyTenantKey,utc,isoDay,validWindow,historyProvenance,sameHistoryProvenance,type Dataset,type Window} from "./history.js";
import {day} from "./model.js";
import {runResearch} from "./schedule.js";
import {futuresValid} from "../derivatives/api/validation.js";

export function historyStore(env:NodeJS.ProcessEnv){
 return historyStoreFromPool(researchPool(env));
}
// Bounded dedicated worker port injection. Existing default remains legacy.
export function historyStoreFromPool(pool:Pool,verify?:()=>Promise<unknown>,close=()=>pool.end()){
 async function call(op:"request"|"claim"|"commit",d:Dataset,p:object={}){
  await verify?.();
  const result=await pool.query("SELECT ta.strategy_history_job($1,$2,$3) AS value",[op,namespace(d),JSON.stringify({...p,tenantHash:historyTenantKey(d)})]);
  return result.rows[0].value;
 }
 return {request:async(d:Dataset,w:Window)=>{
   const result=await call("request",d,{...w,expiresAt:d.expiresAt,provenance:historyProvenance(d)});
   if(result?.status==="ready"&&(!futuresValid("HistoryReport",result.report)||!sameHistoryProvenance(d,result.report.provenance)))throw Error("Invalid history provenance");
   return result;
  },
  claim:async(d:Dataset)=>{const job=await call("claim",d);if(job&&!sameHistoryProvenance(d,job.provenance))throw Error("Invalid history provenance");return job;},
  commit:(d:Dataset,lease:string,report:unknown)=>{if(!futuresValid("HistoryReport",report)||!sameHistoryProvenance(d,(report as {provenance?:unknown}).provenance))return Promise.resolve(false);return call("commit",d,{lease,report});},
  close};
}

export function historyScheduler(env:NodeJS.ProcessEnv,signal:AbortSignal,createStore=()=>historyStore(env)){
 const policies=datasets(env);
 if(!policies.length)return;
 const dir=env.TA_STRATEGY_HISTORY_DIR;
 if(!dir||!isAbsolute(dir))throw Error("History archive directory required");
 const store=createStore();
 let index=0,closed=false,pending:Promise<void>|undefined,closing:Promise<void>|undefined;
 const nextSeed=new Map<string,number>();
 const active=()=>!signal.aborted&&!closed;
 async function tick(){
  const d=policies[index++%policies.length]!;
  if(!active())return;
  if(!available(d,Date.now())){
   // Never run expired work. Allow the restricted queue to purge expired rows.
   if(Date.parse(d.expiresAt)<=Date.now())await store.claim(d);
   return;
  }
  // Reuse the same queue and deduplication key for scheduled and interactive windows.
  if((nextSeed.get(namespace(d))??0)<=Date.now()){
   for(const days of [30,7,15,90,180,365]){
    const w={id:d.id,sha256:d.sha256,start:isoDay(utc(d.end)-days*day),end:d.end};
    if(validWindow(d,w)&&active()&&available(d,Date.now()))await store.request(d,w);
   }
   nextSeed.set(namespace(d),Date.now()+day);
  }
  if(!active()||!available(d,Date.now()))return;
  const job=await store.claim(d);
  if(!job||!active()||!available(d,Date.now()))return;
  const window={id:d.id,sha256:d.sha256,start:job.start,end:job.end};
  const report=await runResearch({dataset:d,window,path:join(dir,d.sha256+".json")},signal);
  if(!futuresValid("HistoryReport",report)||!sameHistoryProvenance(d,(report as {provenance?:unknown}).provenance))throw Error("Invalid history result");
  if(active()&&available(d,Date.now()))await store.commit(d,job.lease,report);
 }
 const poll=()=>{
  if(!active())return pending;
  return pending??=tick().finally(()=>{pending=undefined;});
 };
 return {poll,async run(){
  while(active()){
   try{await poll();}catch{if(active())console.warn("strategy_history_pass_unavailable");}
   if(active())await delay(2500,undefined,{signal}).catch(()=>{});
  }
 },close(){closed=true;return closing??=(async()=>{try{await pending;}finally{await store.close();}})();}};
}
