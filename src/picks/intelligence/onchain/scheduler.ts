import {readFinalizedSwapChunk,type ReadRpc} from "../../../marketData/onchain/uniswapV3.js";
import {basePublicNodeRpc} from "../../../marketData/onchain/publicNode.js";
import {hourSliceVersion,readFinalizedHourSlice} from "../../../marketData/onchain/hourSlice.js";
import {advanceHourSlice,advanceSpotCursor,qualifySpotGrant,validateProspectiveCursor} from "./ingestion.js";
import {onchainSpotStore,type SpotStore,type Lease} from "./store.js";
// Base Denim canonical block cadence is 200ms: 432,000 blocks / UTC day.
// The prospective read path requires at least thirteen calls per normal range,
// before extra swap-block headers; coverage cannot keep up on today's cap.
export function prospectiveDailyCapacity(maxRequestsPerDay:number,maxChunkBlocks=1024,blocksPerDay=432000){
 const claimsPerDay=Math.ceil(blocksPerDay/maxChunkBlocks),minimumRequestsPerDay=claimsPerDay*13;
 return {blocksPerDay,claimsPerDay,minimumRequestsPerDay,feasible:Number.isSafeInteger(maxRequestsPerDay)&&maxRequestsPerDay>=minimumRequestsPerDay};
}
// Exact 30h/24h mock evidence: 2092 adapter calls + 150 scheduler reads,
// 20% reserve => 2691. Not a provider quota or real density guarantee.
export function hourSliceCapacity(job:Lease){
 const p=job.terms.hourSlicePolicy;
 return job.terms.wireMode===hourSliceVersion&&p?.maxBlocks===4096&&p.maxLogs===1000&&p.metadataAgeMs===900000&&
   job.chunkBlocks===4096&&job.terms.maxRequestsPer5m===142&&job.terms.maxRequestsPerDay>=2700;
}
// No broker credentials, shared TESTNET quota or order paths. No source
// transport is constructed before a live operator-qualified receipt.
export function onchainSpotScheduler(env:NodeJS.ProcessEnv,signal:AbortSignal,
 store:SpotStore=onchainSpotStore(env),rpcFactory:(signal:AbortSignal)=>ReadRpc=basePublicNodeRpc,
 readChunk=readFinalizedSwapChunk,now=Date.now,capacity=(job:Lease)=>job.terms.wireMode===hourSliceVersion?hourSliceCapacity(job):prospectiveDailyCapacity(job.terms.maxRequestsPerDay).feasible,readSlice=readFinalizedHourSlice,
 admissionOpen:()=>Promise<boolean>=async()=>env.TA_PROFILE!=="gcp-loopback"){
 let pending:Promise<void>|undefined,next=0,closed=false;
 const abort=new AbortController(),stop=AbortSignal.any([signal,abort.signal]);
 // GCP refuses claims and provider transport while the existing durable
 // deployment admission gate is closed or unavailable. No venue or user
 // broker credentials are needed to read that internal infrastructure gate.
 const admitted=async()=>{try{return await admissionOpen()===true;}catch{return false;}};
 async function run(){
  if(!await admitted()||stop.aborted)return;
  const claimed=await store.claim();if(!claimed.id)return;
  const job=claimed as Lease,r={id:job.id,lease:job.lease};
  let shrink=false,delay=300000,budgetDenied=false,used=0,admissionDenied=false;
  const runSignal=AbortSignal.any([stop,AbortSignal.timeout(75000)]);
  const requireAdmission=async()=>{if(!await admitted()){admissionDenied=true;throw Error("Spot deployment admission unavailable");}};
  const guard=async()=>{await requireAdmission();if(runSignal.aborted||now()>=job.leaseUntil||!await store.valid(r))throw Error("Spot lease unavailable");};
  const consume=async()=>{await requireAdmission();const ok=await store.consume(r);if(!ok){delay=300000;budgetDenied=true;}else used++;return ok;};
  try{
   qualifySpotGrant(job.terms,job.until,now());validateProspectiveCursor(job.terms,job);
   if(!Number.isInteger(job.chunkBlocks)||job.chunkBlocks<16||job.chunkBlocks>(job.terms.wireMode===hourSliceVersion?4096:1024))
    throw Error("Spot source not qualified");
   await guard();
   if(!capacity(job)){await store.blockCapacity(r);return;}
   await requireAdmission();const rpc=rpcFactory(runSignal);
   await guard();if(!await consume())throw Error("Spot budget unavailable");
   await guard();const head=await rpc("eth_getBlockByNumber",["finalized",false]);await guard();
   const value=(head as {number?:unknown})?.number;
   if(typeof value!=="string"||!/^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(value))throw Error("Invalid finalized head");
   const block=Number(BigInt(value));if(!Number.isSafeInteger(block)||block<0)throw Error("Invalid finalized height");
   if(block<job.nextBlock){await store.defer(r);return;}
   const last=Math.min(block,job.nextBlock+job.chunkBlocks-1);
   shrink=true;
   if(job.terms.wireMode===hourSliceVersion){
     const slice=await readSlice({...job.terms,validUntil:job.until},job.terms.hourSlicePolicy!,job.nextBlock,last,job.priorHash,rpc,guard,consume,now,job.cachedMetadata??undefined);
     const commit=advanceHourSlice(job.terms,job.until,job,slice,now());
     await guard();await store.commit(r,commit);return;
   }
   const chunk=await readChunk({...job.terms,validUntil:job.until},job.nextBlock,last,rpc,guard,consume,now,job.priorHash);
   const commit=advanceSpotCursor(job.terms,job,chunk,now());
   await guard();await store.commit(r,commit);
  }catch(error){
   // Planned deployment does not represent data/provider failure. An in-flight
   // read may have completed, but every subsequent guarded call is denied.
   if(admissionDenied){if(!stop.aborted&&await store.valid(r))await store.defer(r);return;}
   if(job.terms.wireMode===hourSliceVersion)shrink=false;
   if(error instanceof Error&&error.message==="Spot RPC rate limited"){delay=900000;shrink=false;}
   // Only shrink for a quota-denied chunk if this very claim consumed its
   // entire five-minute allocation. Otherwise older requests may still be
   // in the rolling window; back off without reducing range on that evidence.
   const exceedsClaimBudget=budgetDenied&&used>=job.terms.maxRequestsPer5m;
   const terminal=exceedsClaimBudget&&job.chunkBlocks===16;
   if(!stop.aborted&&await store.valid(r))await store.fail(r,delay,!terminal&&(shrink&&!budgetDenied||exceedsClaimBudget),terminal);
  }
 }
 return {poll(){if(env.TA_ONCHAIN_SPOT_PICKS!=="1"||closed||stop.aborted||pending||now()<next)return pending;
    next=now()+1000;pending=run().catch(()=>console.warn("onchain_spot_pass_unavailable")).finally(()=>{pending=undefined;});return pending;},
   async close(){closed=true;abort.abort();await pending;await store.close();}};
}

/** Production entry point: the platform admission callback is explicit. */
export function deploymentGatedSpotScheduler(env:NodeJS.ProcessEnv,signal:AbortSignal,admissionOpen:()=>Promise<boolean>){
 return onchainSpotScheduler(env,signal,undefined,undefined,undefined,undefined,undefined,undefined,admissionOpen);
}
