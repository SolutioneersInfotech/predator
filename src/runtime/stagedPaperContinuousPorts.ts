// Deliberately staged synthetic PAPER worker lane. Not registered in runtime.
// Combined role inventory must be independently proved, requiring exact six
// wrappers and existing flag-conditional research grants, never legacy aliases.
import pg,{type PoolConfig} from "pg";
import {validateSplitPaperProfile,type SplitConfigAttestation} from "./splitConfigAttestation.js";
import {dedicatedSyntheticRoleReadySql} from "./stagedApiDataPorts.js";
import {stagedPaperResearchRoles} from "./stagedPaperResearchPorts.js";
import {continuousWorkerDefinerReadySql,continuousWorkerOwner,continuousWorkerSignatures,continuousWorkerTargets,continuousWorkerWrappers} from "./stagedPaperContinuousSql.js";
import {createFuturesStoreFromPool} from "../derivatives/store.js";
import {continuousRuntimeFromStore} from "../derivatives/continuous/runtime.js";
const unavailable=()=>Error("Dedicated continuous PAPER worker unavailable");
const map=Object.freeze({
 "select ta.continuous_control($1,$2,$3,$4) as value":"select ta.worker_continuous_control($1,$2,$3,$4) as value",
 "select ta.continuous_fence($1,$2)":"select ta.worker_continuous_fence($1,$2)",
 "select ta.worker_continuous_broker($1,$2) as value":"select ta.worker_continuous_broker($1,$2) as value",
 "select ta.linear_run_start($1,$2,$3) as value":"select ta.worker_continuous_run_start($1,$2,$3) as value",
 "select ta.linear_run_action($1,$2,$3,$4) as value":"select ta.worker_continuous_run_action($1,$2,$3,$4) as value",
 "select ta.linear_run_finish($1,$2,$3,$4) as value":"select ta.worker_continuous_run_finish($1,$2,$3,$4) as value"
});
export function stagedContinuousWorkerRole(flags:Parameters<typeof stagedPaperResearchRoles>[0]){
 const base=stagedPaperResearchRoles(flags).linear;
 return Object.freeze({...base,functions:Object.freeze([...base.functions,...continuousWorkerSignatures])});
}
type MakePool=(options:PoolConfig)=>pg.Pool;
export async function createStagedPaperContinuousPorts(profile:unknown,attestation:SplitConfigAttestation,make:MakePool=o=>new pg.Pool(o)){
 const {env,flags}=validateSplitPaperProfile(profile,attestation),role=stagedContinuousWorkerRole(flags);
 const pools:pg.Pool[]=[];let closed=false,closing:Promise<void>|undefined;
 const open=(max:number)=>{const p=make({host:"127.0.0.1",port:Number(env.B03_PORT),database:role.database,user:role.role,password:env[role.key],ssl:false,max,
  connectionTimeoutMillis:3000,query_timeout:5000,idleTimeoutMillis:15000,options:"-c search_path=pg_catalog -c statement_timeout=4s -c lock_timeout=200ms -c idle_in_transaction_session_timeout=10s"});pools.push(p);p.on("error",()=>{});return p;};
 const close=()=>{closed=true;return closing??=Promise.allSettled(pools.map(p=>p.end())).then(results=>{if(results.some(r=>r.status==="rejected"))throw unavailable();});};
 try{
  const probe=open(1);
  const verify=async()=>{
   if(closed)throw unavailable();
   try{
    const r=await probe.query<{ready:boolean}>(dedicatedSyntheticRoleReadySql,[role.role,role.database,role.functions,role.tables,"[]"]);
    const d=await probe.query<{ready:boolean}>(continuousWorkerDefinerReadySql,[continuousWorkerOwner,continuousWorkerWrappers.map(w=>w.signature),continuousWorkerTargets,JSON.stringify(continuousWorkerWrappers)]);
    if(r.rows.length!==1||r.rows[0]?.ready!==true||d.rows.length!==1||d.rows[0]?.ready!==true||closed)throw unavailable();
   }catch{throw unavailable();}return true as const;
  };
  await verify();const store=createFuturesStoreFromPool("PAPER",open(2),role.role,map,verify);
  const runtime=continuousRuntimeFromStore(env,store,(scope,lease)=>store.workerBroker(scope,lease));
  return Object.freeze({status:"continuous_ports_only" as const,runtimeHealth:"unverified" as const,verify,
   runtime:Object.freeze({list:runtime.list,status:runtime.status,pass:runtime.pass,close}),close});
 }catch{await close().catch(()=>{});throw unavailable();}
}
