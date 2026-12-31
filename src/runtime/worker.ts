import {spotEvaluationScheduler} from "../picks/intelligence/onchain/evaluation.js";
import {deploymentGatedSpotScheduler} from "../picks/intelligence/onchain/scheduler.js";
import {intelligenceScheduler} from "../picks/intelligence/scheduler.js";
import {strategyDailyScheduler} from "../strategyDaily/schedule.js";
import {labScanner,type LabScope} from "../picks/labScanner.js";
import {noticeProjector} from "../picks/notifications.js";
import {marketScanner} from "../picks/scanner.js";
import {validateRuntimeStorage} from './storage-readiness.js';
import {identityDirectory} from './directory.js';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {configuration,mergeBindings,applyProfiles} from './config.js';
import {paperDispatcher} from "../derivatives/continuous/dispatch.js";
import {continuousRuntime} from '../derivatives/continuous/runtime.js';
import {listenDelta} from "../testnet/privateHints.js";
import {createTestnetExecutionService,type AuthorizeScopeFn} from '../testnet/service.js';
import {createPostgresTestnetStore,createTestnetPool} from '../testnet/store.js';
import {createExecutionKernelLoop} from "./executionKernel.js";
import {diagnosticFor} from './diagnostics.js';
export async function runWorker(env:NodeJS.ProcessEnv,signal:AbortSignal){
 const config=configuration(env);
 const {bindings}=config;
 const directory=env.TA_IDENTITY_STORE==='database'?identityDirectory(env):undefined;
 try{await validateRuntimeStorage(env,config,directory,false);}catch(error){await directory?.close();throw error;}
 // A standby may validate its storage but cannot construct dispatchers,
 // start streams, reconcile or schedule until the predecessor has exited.
 const supervised=env.TA_WORKER_HOST==="1";
 if(supervised){
  try{
   if(env.TA_PROFILE!=="gcp-loopback"||!process.send||!process.connected)throw Error("Worker host required");
   await new Promise<void>((resolve,reject)=>{
    process.once("message",message=>message==="acquire"?resolve():reject(Error("Invalid worker handover")));
    signal.addEventListener("abort",()=>reject(Error("Worker stopped")),{once:true});
    process.send!("prepared");
   });
   if(signal.aborted||!process.connected)throw Error("Worker stopped");
  }catch(error){await directory?.close();throw error;}
 }
 const runtime=continuousRuntime(env);
 const notices=noticeProjector(env);
 const testnetStore=env.TA_TESTNET_SECRET_KEY&&env.TA_TESTNET_SECRET_KEY.length>=32?createPostgresTestnetStore(createTestnetPool(env)):undefined;
 const testnet=testnetStore?createTestnetExecutionService(env,testnetStore,fetch,Date.now,listenDelta):undefined;
 const authorizeScope:AuthorizeScopeFn=async scope=>{
  const active=mergeBindings(bindings,directory?await directory.list(undefined,undefined,scope.tenantId,scope.memberId):[]);
  const match=active.find(b=>b.tenantId===scope.tenantId&&b.memberId===scope.memberId);
  return Boolean(match&&['bot.manage','audit.read'].every(p=>match.permissions.includes(p)));
 };
 // account.read is implicit in session authority, not a configurable binding permission.
 const permitted=(b:typeof bindings[number])=>["bot.manage","audit.read"].every(p=>b.permissions.includes(p));
 const dispatcher=paperDispatcher(runtime,async({scope})=>{
  const active=mergeBindings(bindings,directory?await directory.list(undefined,undefined,scope.tenantId,scope.memberId):[]);
  return active.some(b=>b.tenantId===scope.tenantId&&b.memberId===scope.memberId&&b.accounts.PAPER===scope.accountId&&permitted(b));
 },signal);
 const quota=testnetStore??(env.TA_MARKET_PICKS==="1"?createPostgresTestnetStore(createTestnetPool(env)):undefined);
 const scanner=env.TA_MARKET_PICKS==="1"&&quota?marketScanner(env,signal,async scope=>{
  const current=applyProfiles(mergeBindings(bindings,directory?await directory.list(undefined,undefined,scope.tenantId,scope.memberId):[]),directory?await directory.profileGrants(scope.tenantId,scope.memberId):[]);
  return current.some(b=>b.tenantId===scope.tenantId&&b.memberId===scope.memberId&&
   b.accounts.PAPER===scope.accountId&&b.permissions.includes("picks.read"));
 },cooldown=>quota.admitRequest("poll",cooldown)):undefined;
 // Lazy infrastructure-only poll coordination: an empty licensed source
 // catalogue does not require a TESTNET key or create a quota connection.
 let intelligenceQuota:ReturnType<typeof createPostgresTestnetStore>|undefined;
 const intelligence=env.TA_INTELLIGENCE_PICKS==="1"?intelligenceScheduler(env,signal,async cooldown=>{
  try{
   const budgetStore=quota??(intelligenceQuota??=createPostgresTestnetStore(createTestnetPool(env)));
   return await budgetStore.admitRequest("poll",cooldown);
  }catch{return false;}
 }):undefined;
 // Read only the existing platform deployment admission gate. This is
 // infrastructure, not a broker connection/entitlement. Reuse the restricted
 // SELECT-capable operator store or lazily open one when no broker key exists.
 let spotAdmissionStore:ReturnType<typeof createPostgresTestnetStore>|undefined;
 const spotAdmissionOpen=async()=>{
  if(env.TA_PROFILE!=="gcp-loopback")return true;
  try{
   const gate=quota??(spotAdmissionStore??=createPostgresTestnetStore(createTestnetPool(env)));
   return await gate.entryAdmissionOpen();
  }catch{return false;}
 };
 const spot=env.TA_ONCHAIN_SPOT_PICKS==="1"?deploymentGatedSpotScheduler(env,signal,spotAdmissionOpen):undefined;
 const spotEvaluation=env.TA_ONCHAIN_SPOT_PICKS==="1"?spotEvaluationScheduler(env,signal):undefined;
 // Dedicated deterministic LAB scheduling neither depends on TESTNET reconciliation
 // nor uses its quota or public/private feed. Only primary persisted bindings.
 const labStop=new AbortController();
 const labSignal=AbortSignal.any([signal,labStop.signal]);
 const labAuthorized=async(s:LabScope)=>{
  if(!directory||labSignal.aborted)return false;
  const bindings=applyProfiles(mergeBindings([],await directory.list(undefined,undefined,s.tenantId,s.memberId)),await directory.profileGrants(s.tenantId,s.memberId));
  return bindings.some(b=>b.tenantId===s.tenantId&&b.memberId===s.memberId&&b.accounts.PAPER===s.accountId&&b.permissions.includes("picks.read"));
 };
 const lab=env.TA_SYNTHETIC_PICKS==="1"&&directory?labScanner(env,labSignal,labAuthorized):undefined;
 async function synchronizeLab(){
  while(lab&&!labSignal.aborted){
   try{
    const current=applyProfiles(mergeBindings([],await directory!.list()),await directory!.profileGrants());
    await lab.poll(current.filter(b=>b.permissions.includes("picks.read")).map(b=>({tenantId:b.tenantId,memberId:b.memberId,accountId:b.accounts.PAPER})));
   }catch{/* Later bounded pass retries; durable scanner leases protect the cut. */}
   await delay(5000,undefined,{signal:labSignal}).catch(()=>{});
  }
 }
 let labSync:Promise<void>|undefined;
 const strategyStop=new AbortController(),strategySignal=AbortSignal.any([signal,strategyStop.signal]);
 const strategyDaily=env.TA_STRATEGY_SIMULATION==="1"?strategyDailyScheduler(env,strategySignal):undefined;
 let strategySync:Promise<void>|undefined;
 let announced=false;
 const kernel=testnet?createExecutionKernelLoop(testnet,authorizeScope,signal):undefined;
 const scanned=()=>!kernel||kernel.scanned;
 try{
 if(lab)labSync=synchronizeLab();
 if(kernel)await kernel.start();
 while(!signal.aborted){
  const discovered=[];
  const scopes=[];
  const persisted=directory?await directory.list():[];
  const profiles=directory?await directory.profileGrants():[];
  const members=applyProfiles(mergeBindings(bindings,persisted),profiles);
  for(const b of members){
   if(scanner&&b.permissions.includes("picks.read"))scopes.push({tenantId:b.tenantId,memberId:b.memberId,accountId:b.accounts.PAPER});
   if(signal.aborted)break;
   if(!permitted(b))continue;
   const scope={tenantId:b.tenantId,memberId:b.memberId,accountId:b.accounts.PAPER};
   const jobs=await runtime.list(scope);
   for(const job of jobs)if(job.started)discovered.push({scope,id:job.id,state:job.state});
  }
  await dispatcher.reconcile(discovered);
  if(scanned()){scanner?.poll(scopes);intelligence?.poll();spot?.poll();spotEvaluation?.poll();}
  // Research starts only after the normal startup/reconciliation pass is safe.
  if(scanned()&&strategyDaily&&!strategySync&&!signal.aborted)strategySync=strategyDaily.run();
  if(!signal.aborted)notices.poll(members);

  if(scanned()&&!announced&&!signal.aborted&&env.TA_PROFILE==="gcp-loopback"){console.info("tradeastra_worker_ready");if(supervised)process.send!("ready");announced=true;}
  if(!signal.aborted)await delay(250,undefined,{signal}).catch(()=>{});
 }}finally{labStop.abort();kernel?.stop();strategyStop.abort();await strategySync;await strategyDaily?.close();await labSync;await lab?.close();await dispatcher.close();await kernel?.join();await scanner?.close();await intelligence?.close();await spot?.close();await spotEvaluation?.close();await spotAdmissionStore?.close();await intelligenceQuota?.close();await notices.close();testnet?.close();await runtime.close();await quota?.close();await directory?.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const c=new AbortController();
if(process.env.TA_WORKER_HOST==="1")process.once("disconnect",()=>c.abort());
for(const s of ['SIGINT','SIGTERM'] as const)process.on(s,()=>c.abort());runWorker(process.env,c.signal).catch(error=>{const diagnostic=diagnosticFor(error,"worker");console.error('{"event":"runtime_worker_unavailable"}');process.stderr.write(JSON.stringify({code:diagnostic.code,action:diagnostic.action})+"\n");process.exitCode=1;}).finally(()=>{if(process.env.TA_WORKER_HOST==="1"&&process.connected)process.disconnect();});}
