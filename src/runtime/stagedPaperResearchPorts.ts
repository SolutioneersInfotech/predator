// Staged bounded worker directory + research/notification stores. Not a
// standalone SplitPaperPorts implementation: combined composition qualifies
// the continuous lifecycle with the same two scoped role lanes. No dormant
// history or demo-forward operation is admitted by this module.
import pg,{type PoolConfig} from "pg";
import {identityDirectoryFromPools} from "./directory.js";
import {validateSplitPaperProfile,type SplitConfigAttestation,type SplitPaperFlags} from "./splitConfigAttestation.js";
import {dedicatedSyntheticRoleReadySql} from "./stagedApiDataPorts.js";
import {createFuturesStoreFromPool} from "../derivatives/store.js";
import {intelligenceStoreFromPool} from "../picks/intelligence/store.js";
import {onchainSpotStoreFromPool} from "../picks/intelligence/onchain/store.js";
import {spotEvaluationStoreFromPool} from "../picks/intelligence/onchain/evaluationStore.js";
import {strategyDailyStoreFromPool} from "../strategyDaily/store.js";
import {continuousWorkerDefinerReadySql,continuousWorkerOwner,continuousWorkerSignatures,continuousWorkerTargets,continuousWorkerWrappers,continuousWorkerStatementMap} from "./stagedPaperContinuousSql.js";
import {continuousRuntimeFromStore} from "../derivatives/continuous/runtime.js";
import type {NoticeStore} from "../picks/notifications.js";

const unavailable=()=>Error("Dedicated PAPER research ports unavailable");
const spec=(role:string,key:string,functions:string[],tables:string[])=>Object.freeze({database:"ta_paper",role,key,functions:Object.freeze(functions),tables:Object.freeze(tables)});
export function stagedPaperResearchRoles(flags:SplitPaperFlags){
 const functions=["ta.notice_project(jsonb)"];
 if(flags.TA_MARKET_PICKS==="1")functions.push("ta.market_picks(text,jsonb)");
 if(flags.TA_INTELLIGENCE_PICKS==="1")functions.push("ta.intelligence_job(text,jsonb)");
 if(flags.TA_ONCHAIN_SPOT_PICKS==="1")functions.push("ta.onchain_spot_job(text,jsonb)","ta.onchain_spot_eval_job(text,jsonb)");
 if(flags.TA_SYNTHETIC_PICKS==="1")functions.push("ta.lab_pick_scan(text,jsonb)");
 if(flags.TA_STRATEGY_SIMULATION==="1")functions.push("ta.strategy_lab_daily_job(text,jsonb)");
 return Object.freeze({
  identity:spec("ta_paper_worker_identity","TA_PAPER_AUTHORITY_PASSWORD",["ta.runtime_bindings(text,text,uuid,uuid)","ta.workspace_profile_grants(uuid,uuid)"],[]),
  linear:spec("ta_paper_worker_linear","TA_PAPER_LINEAR_PASSWORD",functions,["environment"])
 });
}
type Lane="identity"|"linear";
type MakePool=(options:PoolConfig)=>pg.Pool;
const statement=(sql:string)=>Object.freeze({[sql]:sql});
export function createStagedPaperResearchPorts(profile:unknown,expected:SplitConfigAttestation,make:MakePool=o=>new pg.Pool(o)){
 return createWorkerPorts(profile,expected,make,false).then(p=>{if(p.status!=="research_ports_only")throw unavailable();return p;});
}
export function createStagedCombinedPaperPorts(profile:unknown,expected:SplitConfigAttestation,make:MakePool=o=>new pg.Pool(o)){
 return createWorkerPorts(profile,expected,make,true).then(p=>{if(p.status!=="combined_ports_only")throw unavailable();return p;});
}
async function createWorkerPorts(profile:unknown,expected:SplitConfigAttestation,make:MakePool,combined:boolean){
 // Validates the exact protected worker profile before any connection. No
 // TESTNET key, API/legacy broad credentials, remote DB or ambient env alias.
 const {env,flags}=validateSplitPaperProfile(profile,expected),baseRoles=stagedPaperResearchRoles(flags);
 const roles=combined?{identity:baseRoles.identity,linear:{...baseRoles.linear,functions:[...baseRoles.linear.functions,...continuousWorkerSignatures]}}:baseRoles;
 const lanes=["identity","linear"] as const;
 const pools=new Set<pg.Pool>(),ending=new Map<pg.Pool,Promise<void>>();
 let closed=false,closing:Promise<void>|undefined;
 const end=(pool:pg.Pool)=>{let pending=ending.get(pool);if(!pending){pending=pool.end();ending.set(pool,pending);}return pending;};
 const open=(lane:Lane,max:number)=>{
  if(closed)throw unavailable();const s=roles[lane];
  const p=make({host:"127.0.0.1",port:Number(env.B03_PORT),database:s.database,user:s.role,password:env[s.key],ssl:false,max,
     connectionTimeoutMillis:3000,query_timeout:5000,idleTimeoutMillis:15000,options:"-c search_path=pg_catalog -c statement_timeout=4s -c lock_timeout=200ms"});
  pools.add(p);p.on("error",()=>{});return p;
 };
 const probes={} as Record<Lane,pg.Pool>;
 const verify=async(lane:Lane)=>{
  if(closed)throw unavailable();
  try{
   const s=roles[lane],r=await probes[lane].query<{ready:boolean}>(dedicatedSyntheticRoleReadySql,[s.role,s.database,s.functions,s.tables,"[]"]);
   if(r.rows.length!==1||r.rows[0]?.ready!==true||closed)throw unavailable();
   if(combined&&lane==="linear"){
    const d=await probes[lane].query<{ready:boolean}>(continuousWorkerDefinerReadySql,[continuousWorkerOwner,continuousWorkerWrappers.map(w=>w.signature),continuousWorkerTargets,JSON.stringify(continuousWorkerWrappers)]);
    if(d.rows.length!==1||d.rows[0]?.ready!==true||closed)throw unavailable();
   }
  }catch{throw unavailable();}
  return true as const;
 };
 const verifyBoth=async()=>{for(const lane of lanes)await verify(lane);return true as const;};
 const close=()=>{closed=true;return closing??=Promise.allSettled([...pools].map(end)).then(results=>{if(results.some(r=>r.status==="rejected"))throw unavailable();});};
 const linear=()=>verify("linear");
 const enabled=(k:keyof SplitPaperFlags)=>flags[k]==="1";
 try{
  for(const lane of lanes)probes[lane]=open(lane,1);
  await verifyBoth();
  // No enrollment, workspace mutation, token table, onboarding or BACKTEST
  // directory access. Return exactly two read methods and bounded close.
  const idPool=open("identity",2);
  const base=identityDirectoryFromPools((mode,enroll)=>{if(mode!=="PAPER"||enroll)throw unavailable();return idPool;});
  const directory=Object.freeze({
   async list(...args:Parameters<typeof base.list>){await verify("identity");return base.list(...args);},
   async profileGrants(...args:Parameters<typeof base.profileGrants>){await verify("identity");return base.profileGrants(...args);},
   close:()=>end(idPool)
  });
  const scoped=(sql:string)=>{
   const p=open("linear",1);
   const store=createFuturesStoreFromPool("PAPER",p,roles.linear.role,statement(sql),linear);
   return {store,close:()=>end(p)};
  };
  const notice=scoped("select ta.notice_project($1)");
  const notices:NoticeStore=Object.freeze({projectNotices:notice.store.projectNotices,close:notice.close});
  const market=enabled("TA_MARKET_PICKS")?(()=>{
   const s=scoped("select ta.market_picks($1,$2) as value");
   return Object.freeze({marketPicks:s.store.marketPicks,close:s.close});
  })():undefined;
  const lab=enabled("TA_SYNTHETIC_PICKS")?(()=>{
   const s=scoped("select ta.lab_pick_scan($1,$2) as value");
   return Object.freeze({labReplay:s.store.labReplay,close:s.close});
  })():undefined;
  const intelligence=enabled("TA_INTELLIGENCE_PICKS")?(()=>{
   const p=open("linear",1),s=intelligenceStoreFromPool(p,linear,()=>end(p));
   // Worker need not read global history or own the API presentation lane.
   return Object.freeze({claim:s.claim,valid:s.valid,commit:s.commit,fail:s.fail,close:s.close});
  })():undefined;
  const spot=enabled("TA_ONCHAIN_SPOT_PICKS")?(()=>{
   const p=open("linear",1);return Object.freeze(onchainSpotStoreFromPool(p,linear,()=>end(p)));
  })():undefined;
  const spotEvaluation=enabled("TA_ONCHAIN_SPOT_PICKS")?(()=>{
   const p=open("linear",1);return Object.freeze(spotEvaluationStoreFromPool(p,linear,()=>end(p)));
  })():undefined;
  const strategy=enabled("TA_STRATEGY_SIMULATION")?(()=>{
   const p=open("linear",1);return Object.freeze(strategyDailyStoreFromPool(p,linear,()=>end(p)));
  })():undefined;
  const research=Object.freeze({status:"research_ports_only" as const,runtimeHealth:"unverified" as const,verifyResearchPorts:verifyBoth,
    directory,notices,market,lab,intelligence,spot,spotEvaluation,strategy,close});
  if(!combined)return research;
  const store=createFuturesStoreFromPool("PAPER",open("linear",2),roles.linear.role,continuousWorkerStatementMap,linear);
  const runtime=continuousRuntimeFromStore(env,store,(scope,lease)=>store.workerBroker(scope,lease));
  return Object.freeze({...research,status:"combined_ports_only" as const,
   runtime:Object.freeze({list:runtime.list,status:runtime.status,pass:runtime.pass,close})});
 }catch{await close().catch(()=>{});throw unavailable();}
}
