import pg from "pg";
import {privatePaperConnection} from "../../staging/database.js";
import {nonQueuedHistory,type HistoryBoard} from "./history.js";
import type {Job,Pick as IntelligencePick,Snapshot} from "./model.js";
export type Board={source:"tradeastra";status:"unavailable"|"warming"|"ready"|"degraded";
 reason:"licensed_source_required"|"scanner_disabled"|"source_degraded"|"source_warming"|"capacity_configuration_invalid"|null;
 sourceCount:number;healthyCount:number;asOf:number|null;items:IntelligencePick[]};
type Receipt=Pick<Job,"id"|"lease">;
// One bounded service pool; the function exposes only the shared real board
// and fenced job receipt. No private financial membership or trading access.
export function intelligenceStore(env:NodeJS.ProcessEnv){
 const remote=privatePaperConnection(env),password=env.B12_LINEAR_PAPER_PASSWORD,port=Number(env.B03_PORT);
 if((!remote&&env.B03_HOST!=="127.0.0.1")||!Number.isInteger(port)||port<1||port>65535||!password)throw Error("Invalid intelligence DB binding");
 const pool=new pg.Pool({host:"127.0.0.1",port,database:"ta_paper",user:"ta_paper_linear",password,ssl:false,...remote,max:1,
  connectionTimeoutMillis:3000,idleTimeoutMillis:15000,query_timeout:5000,options:"-c search_path=pg_catalog -c statement_timeout=4s -c lock_timeout=200ms"});
 pool.on("error",()=>console.error("Idle intelligence DB connection lost"));
 return intelligenceStoreFromPool(pool);
}
// Fixed dedicated pool injection; existing legacy defaults remain unchanged.
export function intelligenceStoreFromPool(pool:pg.Pool,verify?:()=>Promise<unknown>,close=()=>pool.end()){
 const call=async<T>(op:string,p:object={})=>{await verify?.();return (await pool.query<{value:T}>("select ta.intelligence_job($1,$2) as value",[op,JSON.stringify(p)])).rows[0]!.value;};
 const history=nonQueuedHistory(()=>pool.waitingCount===0&&pool.totalCount===pool.idleCount,
  async r=>{await verify?.();return (await pool.query<{value:HistoryBoard}>("select ta.intelligence_history($1) as value",[JSON.stringify(r)])).rows[0]!.value;});
 return {history,read:()=>call<Omit<Board,"source">>("read"),claim:()=>call<Job|Record<string,never>>("claim"),
  valid:(r:Receipt)=>call<boolean>("valid",r),commit:(r:Receipt,s:Snapshot)=>call<boolean>("commit",{...r,...s}),
  fail:(r:Receipt)=>call<boolean>("fail",r),close};
}
