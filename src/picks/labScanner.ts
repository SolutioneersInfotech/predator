import {Worker} from "node:worker_threads";
import {createFuturesStore} from "../derivatives/store.js";
import {futuresValid} from "../derivatives/api/validation.js";
import {validLabCut,type LabCut} from "./labSource.js";
import type {PickPlan} from "./plans.js";
export type LabScope={tenantId:string;memberId:string;accountId:string};
type Claim={lease?:string;nextCut?:number;complete?:boolean};
// Deterministic LAB evaluation has no network or execution port. Isolate its
// CPU and memory from the bot worker; don't inherit secret environment values.
export async function computeLab(cut:LabCut,signal:AbortSignal):Promise<PickPlan[]>{
 if(signal.aborted)throw Error("LAB stopped");
 const dev=import.meta.url.endsWith(".ts");
 const moduleUrl=new URL(dev?"./labCompute.ts":"./labCompute.js",import.meta.url);
 // tsx CLI hooks do not propagate into a Node worker reliably. Register the
 // dev-only ESM hook inside the worker; production uses the compiled JS file.
 const bootstrap='import("tsx/esm/api").then(({register})=>{register();return import('+JSON.stringify(moduleUrl.href)+')})';
 const worker=new Worker(dev?bootstrap:moduleUrl,{
  workerData:cut,env:{},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:128},...(dev?{eval:true}:{})});
 let timer:ReturnType<typeof setTimeout>|undefined;let stop:()=>void;
 try{return await new Promise<PickPlan[]>((resolve,reject)=>{
  stop=()=>reject(Error("LAB stopped"));signal.addEventListener("abort",stop,{once:true});if(signal.aborted)stop();
  timer=setTimeout(()=>reject(Error("LAB evaluation timeout")),15000);
  worker.once("message",value=>resolve(value));worker.once("error",()=>reject(Error("LAB evaluation failed")));
  worker.once("exit",()=>reject(Error("LAB evaluation exited")));
 });}finally{clearTimeout(timer);signal.removeEventListener("abort",stop!);await worker.terminate();}
}
export function labScanner(env:NodeJS.ProcessEnv,signal:AbortSignal,authorized:(s:LabScope)=>Promise<boolean>,
 evaluate=computeLab,store:Pick<ReturnType<typeof createFuturesStore>,"labReplay"|"close">=createFuturesStore("PAPER",env,1)){
 let pending:Promise<void>|undefined,index=0;
 // Shared deterministic source inputs are identical across scopes. Keep at
 // most one checkpoint cache; each durable commit remains independently fenced.
 let cache:{cut:LabCut;plans:PickPlan[]}|undefined;
 const completed=new Map<string,number>();
 async function run(scope:LabScope){
  const key=JSON.stringify([scope.tenantId,scope.memberId,scope.accountId]);
  if((completed.get(key)??0)>Date.now()||!await authorized(scope)||signal.aborted)return false;
  const rememberComplete=()=>{completed.delete(key);completed.set(key,Date.now()+300000);if(completed.size>4096)completed.delete(completed.keys().next().value!);};
  const claim=await store.labReplay<Claim>(scope,"claim");
  if(claim.complete){rememberComplete();return false;}
  if(!claim.lease)return false;
  if(!validLabCut(claim.nextCut))throw Error("Invalid LAB lease");
  try{
   const cut=claim.nextCut;
   const plans=cache?.cut===cut?cache.plans:await evaluate(cut,signal);
   if(!Array.isArray(plans)||plans.length>500||plans.some(p=>p.origin!=="SIMULATED"||p.previewAuthority!=="NONE"||!futuresValid("ExpertPick",p)))throw Error("Invalid LAB plans");
   cache={cut,plans};
   if(signal.aborted||!await authorized(scope))return true;
   await store.labReplay(scope,"commit",{lease:claim.lease,cut,plans});
   if(cut===230)rememberComplete();
  }catch{
   if(!signal.aborted&&await authorized(scope))await store.labReplay(scope,"fail",{lease:claim.lease});
  }
  return true;
 }
 return {poll(scopes:LabScope[]){
  if(signal.aborted||pending||!scopes.length)return;
  return pending=(async()=>{
   for(let n=0;n<Math.min(scopes.length,8)&&!signal.aborted;n++)if(await run(scopes[index++%scopes.length]!))break;
  })().catch(()=>{/* Leases expire; next scheduled pass retries without advancing the checkpoint. */}).finally(()=>{pending=undefined;});
 },async close(){await pending;cache=undefined;completed.clear();await store.close();}};
}
