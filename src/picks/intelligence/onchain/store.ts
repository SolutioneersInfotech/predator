import pg from "pg";
import {privatePaperConnection} from "../../../staging/database.js";
import type {Commit,Cursor,GrantTerms,Sealed,CommitV2,CursorV2,GrantTermsV2,SealedV2} from "./ingestion.js";
type LeaseCommon={id:string;lease:string;until:number;leaseUntil:number;chunkBlocks:number};
export type LeaseV1=Cursor&LeaseCommon&{terms:GrantTerms};
export type LeaseV2=CursorV2&LeaseCommon&{terms:GrantTermsV2};
export type Lease=LeaseV1|LeaseV2;
export type Receipt=Pick<Lease,"id"|"lease">;
export type Status={health:"unavailable"|"warming"|"ready"|"degraded";sourceCount:number;lastSuccess:number|null;lastSealedCut:number|null;reason:"minimum_chunk_budget_insufficient"|"source_capacity_insufficient"|null};
export interface SpotStore {
 claim:()=>Promise<Lease|Record<string,never>>; valid:(r:Receipt)=>Promise<boolean>;consume:(r:Receipt)=>Promise<boolean>;
 commit:(r:Receipt,b:Commit|CommitV2)=>Promise<boolean>;fail:(r:Receipt,delayMs:number,shrink:boolean,terminal:boolean)=>Promise<boolean>;
 defer:(r:Receipt)=>Promise<boolean>;blockCapacity:(r:Receipt)=>Promise<boolean>;status:()=>Promise<Status>;window:(r:Receipt)=>Promise<(Sealed|SealedV2)[]>;close:()=>Promise<void>;
}
export function onchainSpotStore(env:NodeJS.ProcessEnv):SpotStore {
 const remote=privatePaperConnection(env),password=env.B12_LINEAR_PAPER_PASSWORD,port=Number(env.B03_PORT);
 if((!remote&&env.B03_HOST!=="127.0.0.1")||!Number.isInteger(port)||port<1||port>65535||!password)throw Error("Invalid spot DB binding");
 const pool=new pg.Pool({host:"127.0.0.1",port,database:"ta_paper",user:"ta_paper_linear",password,ssl:false,...remote,max:1,
  connectionTimeoutMillis:3000,idleTimeoutMillis:15000,query_timeout:5000,options:"-c search_path=pg_catalog -c statement_timeout=4s -c lock_timeout=200ms"});
 pool.on("error",()=>console.error("Idle spot research DB connection lost"));
 return onchainSpotStoreFromPool(pool);
}
// Fixed dedicated pool injection; existing legacy defaults remain unchanged.
export function onchainSpotStoreFromPool(pool:pg.Pool,verify?:()=>Promise<unknown>,close=()=>pool.end()):SpotStore{
 const call=async<T>(op:string,p:object={})=>{await verify?.();return (await pool.query<{value:T}>("select ta.onchain_spot_job($1,$2) as value",[op,JSON.stringify(p)])).rows[0]!.value;};
 return {claim:()=>call("claim"),valid:r=>call("valid",r),consume:r=>call("consume",r),status:()=>call("status"),
   window:r=>call("window",r),commit:(r,b)=>call("commit",{...r,...b}),fail:(r,delayMs,shrink,terminal)=>call("fail",{...r,delayMs,shrink,terminal}),
   defer:r=>call("defer",r),blockCapacity:r=>call("block_capacity",r),close};
}
