import {readFinalizedSwapChunk,type ReadRpc,type Block} from "../../../marketData/onchain/uniswapV3.js";
import {basePublicNodeRpc,SpotRpcError} from "../../../marketData/onchain/publicNode.js";
import {hourSliceVersion,hourSliceVersionV2,readFinalizedHourSlice,readFinalizedHourSliceV2,validateBaseSlotPhase,type HourSlicePhase} from "../../../marketData/onchain/hourSlice.js";
import {advanceHourSlice,advanceHourSliceV2,advanceSpotCursor,qualifySpotGrant,qualifySpotGrantV2,validateProspectiveCursor,type AdvanceHourPhase} from "./ingestion.js";
import {onchainSpotStore,type SpotStore,type Lease,type LeaseV1,type LeaseV2} from "./store.js";
// Base Denim canonical block cadence is 200ms: 432,000 blocks / UTC day.
// The prospective read path requires at least thirteen calls per normal range,
// before extra swap-block headers; coverage cannot keep up on today's cap.
export function prospectiveDailyCapacity(maxRequestsPerDay:number,maxChunkBlocks=1024,blocksPerDay=432000){
 const claimsPerDay=Math.ceil(blocksPerDay/maxChunkBlocks),minimumRequestsPerDay=claimsPerDay*13;
 return {blocksPerDay,claimsPerDay,minimumRequestsPerDay,feasible:Number.isSafeInteger(maxRequestsPerDay)&&maxRequestsPerDay>=minimumRequestsPerDay};
}
// Exact 30h/24h mock evidence: 2092 adapter calls + 150 scheduler reads,
// 20% reserve => 2691. Not a provider quota or real density guarantee.
const hourMode=(job:Lease)=>job.terms.wireMode===hourSliceVersion||job.terms.wireMode===hourSliceVersionV2;
export function hourSliceCapacity(job:Lease){
 const p=job.terms.hourSlicePolicy;
 return hourMode(job)&&p?.maxBlocks===4096&&p.maxLogs===1000&&p.metadataAgeMs===900000&&
   job.chunkBlocks===4096&&job.terms.maxRequestsPer5m===142&&job.terms.maxRequestsPerDay>=2700;
}
// A near-head full-size request saves repeated metadata/finality reads.
// This is only a scheduler hint, never inferred swap times or coverage.
export const HOUR_SLICE_MIN_BATCH_BLOCKS=4096;
export const HOUR_SLICE_MAX_NEAR_HEAD_DELAY_MS=180000;
const HOUR=3600000;
function probeQuantity(value:unknown):number{
 if(typeof value!=="string"||!/^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(value)||value.length>16)throw Error("Invalid finalized header");
 const n=Number(BigInt(value));if(!Number.isSafeInteger(n)||n<0)throw Error("Invalid finalized header");
 return n;
}
export function qualifiedHourSliceProbe(raw:unknown,now:number):Block{
 const r=raw as {number?:unknown;hash?:unknown;parentHash?:unknown;timestamp?:unknown};
 if(!r||typeof r!=="object"||Array.isArray(r))throw Error("Invalid finalized header");
 const b={number:probeQuantity(r.number),hash:r.hash,parentHash:r.parentHash,timestamp:probeQuantity(r.timestamp)*1000} as Block;
 validateBaseSlotPhase([b]);
 if(b.timestamp>now)throw Error("Invalid finalized header");
 return b;
}
export function hourSliceProbeWait(job:Lease,head:Block):number{
 // Only called for structurally valid nonregressing heads with new blocks.
 // A boundary already finalized overrides the batch threshold.
 const prior=job.lastFinalized,anchor=job.terms.poolProspective.observation.block;
 if(head.number<prior.number||head.timestamp<prior.timestamp||
   head.number===prior.number&&(head.hash!==prior.hash||head.parentHash!==prior.parentHash||head.timestamp!==prior.timestamp))
   throw Error("Unqualified finalized head");
 validateBaseSlotPhase([anchor,prior,head]);
 // Reject a head inconsistent with the complete persisted slot phase rather
 // than silently deferring it. Full receipt validation is still independent.
 if(job.phase!=null){
  const [lower,upper]=job.phase;
  if(!Number.isInteger(lower)||!Number.isInteger(upper)||lower<0||upper>999||lower>upper)throw Error("Invalid stored slot phase");
  const phase=BigInt(head.timestamp)-BigInt(anchor.timestamp)-(BigInt(head.number)-BigInt(anchor.number))*200n;
  if(phase>BigInt(upper)||phase+999n<BigInt(lower))throw Error("Unqualified finalized head");
 }
 const available=head.number-job.nextBlock+1;
 const remaining=HOUR_SLICE_MIN_BATCH_BLOCKS-available;
 const untilSeal=job.openHour+HOUR-head.timestamp;
 if(available<=0||remaining<=0||untilSeal<=0)return 0;
 // Finalized heads advance in batches, not continuously. These deltas are
 // bounded scheduling hints only, not a promised arrival time. Durable
 // defer remains one minute and release/restart may only lose this hint.
 return Math.max(60000,Math.min(HOUR_SLICE_MAX_NEAR_HEAD_DELAY_MS,remaining*200,untilSeal));
}
type SpotPhase=HourSlicePhase|AdvanceHourPhase|"finalized_head_regression"|"claim"|"grant"|"cursor"|"capacity"|"transport"|"finalized_head"|"strict_slice"|"advance"|"commit"|"defer"|"failure_record";
const rpcCategories:ReadonlySet<string>=new Set(["request_unavailable","request_timeout","rate_limited","access_denied","http_unavailable","response_size","response_invalid","response_unavailable"]);
function failureCategory(error:unknown,phase:SpotPhase,budgetDenied:boolean,leaseDenied:boolean,storageDenied:boolean){
 if(budgetDenied)return "budget_denied";
 if(leaseDenied)return "lease_unavailable";
 if(storageDenied)return "storage_unavailable";
 if(error instanceof SpotRpcError&&rpcCategories.has(error.category))return error.category;
 if(error instanceof Error&&error.message==="Spot RPC rate limited")return "rate_limited";
 if(["claim","commit","defer","failure_record"].includes(phase))return "storage_unavailable";
 if(phase==="transport")return "request_unavailable";
 return "evidence_rejected";
}
function warnFailure(phase:SpotPhase,category:string){
 // Containment requires every logger argument to be a static literal.
 // Two adjacent synchronous emissions preserve phase/category without
 // interpolation, raw exception, parameters, source identity or data.
 switch(phase){
  case "claim":console.warn("onchain_spot_failure stage=claim");break;
  case "grant":console.warn("onchain_spot_failure stage=grant");break;
  case "cursor":console.warn("onchain_spot_failure stage=cursor");break;
  case "capacity":console.warn("onchain_spot_failure stage=capacity");break;
  case "transport":console.warn("onchain_spot_failure stage=transport");break;
  case "finalized_head":console.warn("onchain_spot_failure stage=finalized_head");break;
  case "strict_slice":console.warn("onchain_spot_failure stage=strict_slice");break;
  case "advance":console.warn("onchain_spot_failure stage=advance");break;
  case "commit":console.warn("onchain_spot_failure stage=commit");break;
  case "defer":console.warn("onchain_spot_failure stage=defer");break;
  case "failure_record":console.warn("onchain_spot_failure stage=failure_record");break;
  case "slice_authorization":console.warn("onchain_spot_failure stage=slice_authorization");break;
  case "chain_identity":console.warn("onchain_spot_failure stage=chain_identity");break;
  case "slice_finalized_head":console.warn("onchain_spot_failure stage=slice_finalized_head");break;
  case "finalized_head_regression":console.warn("onchain_spot_failure stage=finalized_head_regression");break;
  case "slice_finality_floor":console.warn("onchain_spot_failure stage=slice_finality_floor");break;
  case "advance_grant":console.warn("onchain_spot_failure stage=advance_grant");break;
  case "advance_cursor":console.warn("onchain_spot_failure stage=advance_cursor");break;
  case "advance_receipt":console.warn("onchain_spot_failure stage=advance_receipt");break;
  case "advance_adjacency":console.warn("onchain_spot_failure stage=advance_adjacency");break;
  case "advance_finality":console.warn("onchain_spot_failure stage=advance_finality");break;
  case "advance_slot_phase":console.warn("onchain_spot_failure stage=advance_slot_phase");break;
  case "advance_metadata_finality":console.warn("onchain_spot_failure stage=advance_metadata_finality");break;
  case "advance_cumulative_phase":console.warn("onchain_spot_failure stage=advance_cumulative_phase");break;
  case "advance_partial":console.warn("onchain_spot_failure stage=advance_partial");break;
  case "advance_boundary":console.warn("onchain_spot_failure stage=advance_boundary");break;
  case "advance_aggregate":console.warn("onchain_spot_failure stage=advance_aggregate");break;
  case "range_boundary":console.warn("onchain_spot_failure stage=range_boundary");break;
  case "swap_logs":console.warn("onchain_spot_failure stage=swap_logs");break;
  case "swap_validation":console.warn("onchain_spot_failure stage=swap_validation");break;
  case "swap_decode_scope":console.warn("onchain_spot_failure stage=swap_decode_scope");break;
  case "swap_decode_block_metadata":console.warn("onchain_spot_failure stage=swap_decode_block_metadata");break;
  case "swap_decode_topics":console.warn("onchain_spot_failure stage=swap_decode_topics");break;
  case "swap_decode_abi":console.warn("onchain_spot_failure stage=swap_decode_abi");break;
  case "swap_decode_both_zero":console.warn("onchain_spot_failure stage=swap_decode_both_zero");break;
  case "swap_decode_zero_side":console.warn("onchain_spot_failure stage=swap_decode_zero_side");break;
  case "swap_decode_direction":console.warn("onchain_spot_failure stage=swap_decode_direction");break;
  case "swap_decode_state":console.warn("onchain_spot_failure stage=swap_decode_state");break;
  case "swap_decode_price":console.warn("onchain_spot_failure stage=swap_decode_price");break;
  case "swap_decode_log_index":console.warn("onchain_spot_failure stage=swap_decode_log_index");break;
  case "swap_trade_count":console.warn("onchain_spot_failure stage=swap_trade_count");break;
  case "swap_trade_range":console.warn("onchain_spot_failure stage=swap_trade_range");break;
  case "swap_trade_order":console.warn("onchain_spot_failure stage=swap_trade_order");break;
  case "swap_trade_canonical_hash":console.warn("onchain_spot_failure stage=swap_trade_canonical_hash");break;
  case "swap_trade_block_hash":console.warn("onchain_spot_failure stage=swap_trade_block_hash");break;
  case "swap_trade_amounts":console.warn("onchain_spot_failure stage=swap_trade_amounts");break;
  case "swap_trade_price":console.warn("onchain_spot_failure stage=swap_trade_price");break;
  case "swap_trade_shape":console.warn("onchain_spot_failure stage=swap_trade_shape");break;
  case "swap_trade_samples":console.warn("onchain_spot_failure stage=swap_trade_samples");break;
  case "sample_headers":console.warn("onchain_spot_failure stage=sample_headers");break;
  case "metadata":console.warn("onchain_spot_failure stage=metadata");break;
  case "end_header_recheck":console.warn("onchain_spot_failure stage=end_header_recheck");break;
  case "finalized_after_recheck":console.warn("onchain_spot_failure stage=finalized_after_recheck");break;
  case "checked_slot_phase":console.warn("onchain_spot_failure stage=checked_slot_phase");break;
  case "final_authorization":console.warn("onchain_spot_failure stage=final_authorization");break;
  case "slice_validation":console.warn("onchain_spot_failure stage=slice_validation");break;
  default:console.warn("onchain_spot_failure stage=unknown");
 }
 switch(category){
  case "request_unavailable":console.warn("onchain_spot_failure category=request_unavailable");break;
  case "request_timeout":console.warn("onchain_spot_failure category=request_timeout");break;
  case "rate_limited":console.warn("onchain_spot_failure category=rate_limited");break;
  case "access_denied":console.warn("onchain_spot_failure category=access_denied");break;
  case "http_unavailable":console.warn("onchain_spot_failure category=http_unavailable");break;
  case "response_size":console.warn("onchain_spot_failure category=response_size");break;
  case "response_invalid":console.warn("onchain_spot_failure category=response_invalid");break;
  case "response_unavailable":console.warn("onchain_spot_failure category=response_unavailable");break;
  case "budget_denied":console.warn("onchain_spot_failure category=budget_denied");break;
  case "lease_unavailable":console.warn("onchain_spot_failure category=lease_unavailable");break;
  case "storage_unavailable":console.warn("onchain_spot_failure category=storage_unavailable");break;
  case "evidence_rejected":console.warn("onchain_spot_failure category=evidence_rejected");break;
  case "commit_rejected":console.warn("onchain_spot_failure category=commit_rejected");break;
  default:console.warn("onchain_spot_failure category=unknown");
 }
}
// No broker credentials, shared TESTNET quota or order paths. No source
// transport is constructed before a live operator-qualified receipt.
export function onchainSpotScheduler(env:NodeJS.ProcessEnv,signal:AbortSignal,
 store:SpotStore=onchainSpotStore(env),rpcFactory:(signal:AbortSignal)=>ReadRpc=basePublicNodeRpc,
 readChunk=readFinalizedSwapChunk,now=Date.now,capacity=(job:Lease)=>hourMode(job)?hourSliceCapacity(job):prospectiveDailyCapacity(job.terms.maxRequestsPerDay).feasible,readSlice=readFinalizedHourSlice,
 admissionOpen:()=>Promise<boolean>=async()=>env.TA_PROFILE!=="gcp-loopback",readSliceV2=readFinalizedHourSliceV2){
 let pending:Promise<void>|undefined,next=0,closed=false;
 const abort=new AbortController(),stop=AbortSignal.any([signal,abort.signal]);
 // GCP refuses claims and provider transport while the existing durable
 // deployment admission gate is closed or unavailable. No venue or user
 // broker credentials are needed to read that internal infrastructure gate.
 const admitted=async()=>{try{return await admissionOpen()===true;}catch{return false;}};
 async function run(){
  if(!await admitted()||stop.aborted)return;
  let phase:SpotPhase="claim";
  let claimed:Awaited<ReturnType<SpotStore["claim"]>>;
  try{claimed=await store.claim();}catch{if(!stop.aborted)warnFailure("claim","storage_unavailable");return;}
  if(!claimed.id)return;
  const job=claimed as Lease,r={id:job.id,lease:job.lease};
  let shrink=false,delay=300000,budgetDenied=false,used=0,admissionDenied=false,leaseDenied=false,storageDenied=false;
  const runSignal=AbortSignal.any([stop,AbortSignal.timeout(75000)]);
  const requireAdmission=async()=>{if(!await admitted()){admissionDenied=true;throw Error("Spot deployment admission unavailable");}};
  const guard=async()=>{await requireAdmission();
   if(runSignal.aborted||now()>=job.leaseUntil){leaseDenied=true;throw Error("Spot lease unavailable");}
   let valid:boolean;try{valid=await store.valid(r);}catch(error){storageDenied=true;throw error;}
   if(!valid){leaseDenied=true;throw Error("Spot lease unavailable");}
  };
  const consume=async()=>{await requireAdmission();let ok:boolean;try{ok=await store.consume(r);}catch(error){storageDenied=true;throw error;}if(!ok){delay=300000;budgetDenied=true;}else used++;return ok;};
  try{
   phase="grant";if(job.terms.wireMode===hourSliceVersionV2)qualifySpotGrantV2(job.terms,job.until,now());else qualifySpotGrant(job.terms,job.until,now());phase="cursor";validateProspectiveCursor(job.terms,job);
   if(!Number.isInteger(job.chunkBlocks)||job.chunkBlocks<16||job.chunkBlocks>(hourMode(job)?4096:1024))
    throw Error("Spot source not qualified");
   await guard();
   phase="capacity";if(!capacity(job)){try{await store.blockCapacity(r);}catch(error){storageDenied=true;throw error;}return;}
   phase="transport";await requireAdmission();const rpc=rpcFactory(runSignal);
   phase="finalized_head";
   await guard();if(!await consume())throw Error("Spot budget unavailable");
   await guard();const head=await rpc("eth_getBlockByNumber",["finalized",false]);await guard();
   const value=(head as {number?:unknown})?.number;
   if(typeof value!=="string"||!/^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(value))throw Error("Invalid finalized head");
   const block=Number(BigInt(value));if(!Number.isSafeInteger(block)||block<0)throw Error("Invalid finalized height");
   const hourHead=hourMode(job)?qualifiedHourSliceProbe(head,now()):null;
   // A valid unchanged finalized head keeps the legacy no-new-block defer.
   // Contradictory facts at the accepted exact height are never "no data".
   if(hourHead&&block===job.lastFinalized.number&&
      (hourHead.hash!==job.lastFinalized.hash||hourHead.parentHash!==job.lastFinalized.parentHash||hourHead.timestamp!==job.lastFinalized.timestamp)){
    phase="finalized_head_regression";throw Error("Unqualified finalized head");
   }
   if(block<job.nextBlock){phase="defer";await store.defer(r);return;}
   // An already-read finalized tip below the accepted floor cannot qualify
   // a slice from this observation. Fail closed before expensive RPCs;
   // the existing no-new-block defer above and five-minute failure policy
   // remain unchanged. The adapter and durable advance also check the floor.
   if(hourMode(job)&&block<job.lastFinalized.number){
    phase="finalized_head_regression";throw Error("Unqualified finalized head");
   }
   if(hourHead){
    const wait=hourSliceProbeWait(job,hourHead);
    if(wait>0){
     phase="defer";
     if(await store.defer(r)&&!stop.aborted&&await admitted())next=Math.max(next,now()+wait);
     return;
    }
   }
   const last=Math.min(block,job.nextBlock+job.chunkBlocks-1);
   shrink=true;
   if(job.terms.wireMode===hourSliceVersionV2){
     const j=job as LeaseV2;
     phase="slice_authorization";const slice=await readSliceV2({...j.terms,validUntil:j.until},j.terms.hourSlicePolicy,j.nextBlock,last,j.priorHash,rpc,guard,consume,now,j.cachedMetadata??undefined,value=>{phase=value;},j.lastFinalized);
     phase="advance";const commit=advanceHourSliceV2(j.terms,j.until,j,slice,now(),value=>{phase=value;});
     await guard();phase="commit";if(!await store.commit(r,commit)&&!stop.aborted)warnFailure(phase,"commit_rejected");return;
   }
   if(job.terms.wireMode===hourSliceVersion){
     phase="slice_authorization";const slice=await readSlice({...job.terms,validUntil:job.until},job.terms.hourSlicePolicy!,job.nextBlock,last,job.priorHash,rpc,guard,consume,now,job.cachedMetadata??undefined,value=>{phase=value;},job.lastFinalized);
     phase="advance";const commit=advanceHourSlice(job.terms,job.until,job as LeaseV1,slice,now(),value=>{phase=value;});
     await guard();phase="commit";if(!await store.commit(r,commit)&&!stop.aborted)warnFailure(phase,"commit_rejected");return;
   }
   const strict=job as LeaseV1;
   phase="strict_slice";const chunk=await readChunk({...strict.terms,validUntil:strict.until},job.nextBlock,last,rpc,guard,consume,now,job.priorHash);
   phase="advance";const commit=advanceSpotCursor(strict.terms,strict,chunk,now());
   await guard();phase="commit";if(!await store.commit(r,commit)&&!stop.aborted)warnFailure(phase,"commit_rejected");
  }catch(error){
   // Planned deployment does not represent data/provider failure. An in-flight
   // read may have completed, but every subsequent guarded call is denied.
   if(admissionDenied){if(!stop.aborted&&await store.valid(r))await store.defer(r);return;}
   if(!stop.aborted)warnFailure(phase,failureCategory(error,phase,budgetDenied,leaseDenied,storageDenied));
   if(hourMode(job))shrink=false;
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
    next=now()+1000;pending=run().catch(()=>{if(!stop.aborted)warnFailure("failure_record","storage_unavailable");}).finally(()=>{pending=undefined;});return pending;},
   async close(){closed=true;abort.abort();await pending;await store.close();}};
}

/** Production entry point: the platform admission callback is explicit. */
export function deploymentGatedSpotScheduler(env:NodeJS.ProcessEnv,signal:AbortSignal,admissionOpen:()=>Promise<boolean>){
 return onchainSpotScheduler(env,signal,undefined,undefined,undefined,undefined,undefined,undefined,admissionOpen);
}
