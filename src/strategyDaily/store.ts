import pg from "pg";
import {privatePaperConnection} from "../staging/database.js";
import type {Board,Snapshot} from "./model.js";
type Stored=Pick<Board,"cut"|"modelHash"|"periods"|"lastSuccess"|"nextRefresh"|"status">;
export type Claim={lease?:string;cut?:string};
export function researchPool(env:NodeJS.ProcessEnv){
 const remote=privatePaperConnection(env),password=env.B12_LINEAR_PAPER_PASSWORD,port=Number(env.B03_PORT);
 if((!remote&&env.B03_HOST!=="127.0.0.1")||!Number.isInteger(port)||port<1||port>65535||!password)throw Error("Invalid LAB database binding");
 const pool=new pg.Pool({host:"127.0.0.1",port,database:"ta_paper",user:"ta_paper_linear",password,ssl:false,...remote,max:1,
  connectionTimeoutMillis:3000,idleTimeoutMillis:15000,query_timeout:5000,options:"-c search_path=pg_catalog -c statement_timeout=4s -c lock_timeout=200ms"});
 pool.on("error",()=>console.error("Idle strategy LAB database connection lost"));
 return pool;
}
export function strategyDailyStore(env:NodeJS.ProcessEnv){
 return strategyDailyStoreFromPool(researchPool(env));
}
// Fixed dedicated pool injection; existing legacy defaults remain unchanged.
export function strategyDailyStoreFromPool(pool:pg.Pool,verify?:()=>Promise<unknown>,close=()=>pool.end()){
 const call=async<T>(op:string,p:object={})=>{await verify?.();return (await pool.query<{value:T}>("select ta.strategy_lab_daily_job($1,$2) as value",[op,JSON.stringify(p)])).rows[0]!.value;};
 return {read:()=>call<Stored>("read"),claim:()=>call<Claim>("claim"),commit:(lease:string,s:Snapshot)=>call<boolean>("commit",{lease,...s}),fail:(lease:string)=>call<boolean>("fail",{lease}),close};
}
