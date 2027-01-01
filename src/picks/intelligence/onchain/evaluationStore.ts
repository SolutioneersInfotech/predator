import pg from "pg";
import {privatePaperConnection} from "../../../staging/database.js";
import type {StoredSpotBoard} from "./board.js";
import type {SpotConsensus,SpotResearchPolicy} from "../spotModel.js";
import type {SpotBar} from "../../../marketData/onchain/uniswapV3.js";
export class SpotBoardBusy extends Error {}
export type EvalJob={id:string;lease:string;cut:number;bars:SpotBar[];policy:SpotResearchPolicy};
export type EvalReceipt=Pick<EvalJob,"id"|"lease">;
export interface SpotEvaluationStore {
 read:()=>Promise<StoredSpotBoard>;claim:()=>Promise<EvalJob|Record<string,never>>;valid:(r:EvalReceipt)=>Promise<boolean>;
 commit:(r:EvalReceipt,o:SpotConsensus)=>Promise<boolean>;fail:(r:EvalReceipt)=>Promise<boolean>;close:()=>Promise<void>;
}
export function spotEvaluationStore(env:NodeJS.ProcessEnv):SpotEvaluationStore{
 const remote=privatePaperConnection(env),password=env.B12_LINEAR_PAPER_PASSWORD,port=Number(env.B03_PORT);
 if((!remote&&env.B03_HOST!=="127.0.0.1")||!Number.isInteger(port)||port<1||port>65535||!password)throw Error("Invalid spot evaluation DB binding");
 const pool=new pg.Pool({host:"127.0.0.1",port,database:"ta_paper",user:"ta_paper_linear",password,ssl:false,...remote,max:1,
 connectionTimeoutMillis:3000,idleTimeoutMillis:15000,query_timeout:5000,options:"-c search_path=pg_catalog -c statement_timeout=4s -c lock_timeout=200ms"});
 pool.on("error",()=>console.error("Idle spot evaluation DB connection lost"));
 return spotEvaluationStoreFromPool(pool);
}
// Fixed dedicated pool injection; existing legacy defaults remain unchanged.
export function spotEvaluationStoreFromPool(pool:pg.Pool,verify?:()=>Promise<unknown>,close=()=>pool.end()):SpotEvaluationStore{
 const call=async<T>(op:string,p:object={})=>{await verify?.();return (await pool.query<{value:T}>("select ta.onchain_spot_eval_job($1,$2) as value",[op,JSON.stringify(p)])).rows[0]!.value;};
 let reading=false;
 const read=async():Promise<StoredSpotBoard>=>{
  if(reading||pool.waitingCount!==0||pool.totalCount!==pool.idleCount)throw new SpotBoardBusy("Spot board busy");
  reading=true;try{return await call("read");}finally{reading=false;}
 };
 return {read,claim:()=>call("claim"),valid:r=>call("valid",r),commit:(r,observation)=>call("commit",{...r,observation}),
 fail:r=>call("fail",r),close};
}
