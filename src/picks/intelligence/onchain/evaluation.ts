import {Worker} from "node:worker_threads";
import {spotEvaluationStore,type EvalJob,type SpotEvaluationStore} from "./evaluationStore.js";
import type {SpotConsensus} from "../spotModel.js";
export async function computeSpot(job:EvalJob,now:number,signal:AbortSignal):Promise<SpotConsensus>{
 if(signal.aborted)throw Error("Spot evaluation stopped");
 const dev=import.meta.url.endsWith(".ts"),url=new URL(dev?"./spotCompute.ts":"./spotCompute.js",import.meta.url);
 const bootstrap='import("tsx/esm/api").then(({register})=>{register();return import('+JSON.stringify(url.href)+')})';
 const worker=new Worker(dev?bootstrap:url,{workerData:{job,now},env:{},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:64},...(dev?{eval:true}:{})});
 let timer:ReturnType<typeof setTimeout>|undefined,stop=()=>{};
 try{return await new Promise((resolve,reject)=>{
  stop=()=>reject(Error("Spot evaluation stopped"));signal.addEventListener("abort",stop,{once:true});
  timer=setTimeout(()=>reject(Error("Spot evaluation timeout")),15000);
  worker.once("message",resolve);worker.once("error",()=>reject(Error("Spot evaluation unavailable")));worker.once("exit",()=>reject(Error("Spot evaluation exited")));
  if(signal.aborted)stop();
 });}finally{clearTimeout(timer);signal.removeEventListener("abort",stop);await worker.terminate();}
}
export function spotEvaluationScheduler(env:NodeJS.ProcessEnv,signal:AbortSignal,store:SpotEvaluationStore=spotEvaluationStore(env),
 compute=computeSpot,now=Date.now){
 const abort=new AbortController(),stop=AbortSignal.any([signal,abort.signal]);let pending:Promise<void>|undefined,next=0;
 async function run(){
  const claimed=await store.claim();if(!claimed.id)return;const job=claimed as EvalJob,r={id:job.id,lease:job.lease};
  try{
   if(stop.aborted||!await store.valid(r))return;
   const result=await compute(job,now(),stop);if(result.cut!==job.cut)throw Error("Spot evaluation cut mismatch");
   if(!stop.aborted&&await store.valid(r))await store.commit(r,result);
  }catch{if(!stop.aborted&&await store.valid(r))await store.fail(r);}
 }
 return {poll(){if(env.TA_ONCHAIN_SPOT_PICKS!=="1"||stop.aborted||pending||next>now())return pending;
   next=now()+60000;return pending=run().catch(()=>console.warn("spot_evaluation_unavailable")).finally(()=>{pending=undefined;});},
 async close(){abort.abort();await pending;await store.close();}};
}
