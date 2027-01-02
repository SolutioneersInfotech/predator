// Staged worker history port only. No role provisioning, protected profile
// admission, archive grant, scheduler wiring or production startup here.
import pg,{type PoolConfig} from "pg";
import {dedicatedSyntheticRoleReadySql} from "./stagedApiDataPorts.js";
import {historyStoreFromPool} from "../strategyDaily/history-store.js";

export const stagedHistoryWorkerRole=Object.freeze({
 database:"ta_paper",role:"ta_paper_worker_history",key:"TA_PAPER_HISTORY_PASSWORD",
 functions:Object.freeze(["ta.strategy_history_job(text,text,jsonb)"]),tables:Object.freeze([] as string[])
});
const unavailable=()=>Error("Dedicated history worker unavailable");
type MakePool=(config:PoolConfig)=>pg.Pool;
function configuration(input:unknown):PoolConfig{
 if(!input||typeof input!=="object"||Object.getPrototypeOf(input)!==Object.prototype)throw unavailable();
 const d=Object.getOwnPropertyDescriptors(input);
 const keys=["B03_HOST","B03_PORT",stagedHistoryWorkerRole.key];
 if(Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!Object.hasOwn(d[k]??{},"value")))throw unavailable();
 const host=d.B03_HOST!.value,port=d.B03_PORT!.value,password=d[stagedHistoryWorkerRole.key]!.value;
 if(host!=="127.0.0.1"||typeof port!=="string"||!/^[1-9][0-9]{0,4}$/.test(port)||Number(port)>65535||
  typeof password!=="string"||!/^[A-Za-z0-9_-]{32,256}$/.test(password))throw unavailable();
 return {host,port:Number(port),database:stagedHistoryWorkerRole.database,user:stagedHistoryWorkerRole.role,password,ssl:false,max:1,
  connectionTimeoutMillis:3000,query_timeout:5000,idleTimeoutMillis:15000,options:"-c search_path=pg_catalog -c statement_timeout=4s -c lock_timeout=200ms"};
}
// Caller must separately qualify the exact protected role and licensed
// archive configuration before any scheduler uses this port. The current
// split profile deliberately does not accept history configuration.
export async function openStagedHistoryWorkerPort(input:unknown,make:MakePool=o=>new pg.Pool(o)){
 const pool=make(configuration(input)),role=stagedHistoryWorkerRole;
 pool.on("error",()=>{});
 let closed=false,closing:Promise<void>|undefined;
 const close=()=>{closed=true;return closing??=pool.end();};
 const verify=async()=>{
  if(closed)throw unavailable();
  try{
   const r=await pool.query<{ready:boolean}>(dedicatedSyntheticRoleReadySql,[role.role,role.database,role.functions,role.tables,"[]"]);
   if(closed||r.rows.length!==1||r.rows[0]?.ready!==true)throw unavailable();
   return true as const;
  }catch{throw unavailable();}
 };
 try{await verify();return Object.freeze({...historyStoreFromPool(pool,verify,close),verify});}
 catch{await close().catch(()=>{});throw unavailable();}
}
