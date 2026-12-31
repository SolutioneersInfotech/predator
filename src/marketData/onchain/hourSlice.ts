// Base Denim-only, prospective, hour-bounded log-range qualification.
// Does not invent a swap timestamp from a block number, or masquerade as strict per-log-header data.
import {createHash} from "node:crypto";
import {decimal,round,SCALE} from "../../quantitative/decimal.js";
import {SWAP_TOPIC,HOUR,spotIdentity,spotSourceIdentity,decodePoolSwapLog,validateSpotAuthorization,validateCurrentSpotMetadata,
 type Block,type ReadRpc,type SpotAuthorization,type DecodedPoolSwap,type SwapDecodePhase} from "./uniswapV3.js";
import {observeProspectivePool,validateProspectiveObservation,verifyProspectiveRange,type ProspectivePoolObservation} from "./prospectivePool.js";

export const hourSliceVersion="base-finalized-hour-slice.1" as const;
export const MAX_SLICE_BLOCKS=4096,MAX_SLICE_LOGS=1000,MAX_METADATA_AGE_MS=15*60_000;
export const MAX_SLICE_SPLITS=4,MAX_SLICE_CALLS=40;
const DENIM_START=Date.parse("2026-11-05T18:00:00Z");
const SLOT_MS=200;
const sha=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const hash=/^0x[0-9a-f]{64}$/;
const digest=/^[0-9a-f]{64}$/;
const integer=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
function must(ok:unknown):asserts ok {if(!ok)throw Error("Unqualified Base finalized hour slice");}
const obj=(v:unknown):Record<string,unknown>=>{must(v&&typeof v==="object"&&!Array.isArray(v));return v as Record<string,unknown>;};
const number=(v:unknown)=>{must(typeof v==="string"&&/^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(v)&&v.length<=16);const n=Number(BigInt(v));must(integer(n));return n;};
const quantity=(n:number)=>"0x"+n.toString(16);
const keys=(v:object,expected:readonly string[])=>JSON.stringify(Object.keys(v).sort())===JSON.stringify([...expected].sort());
function validBlock(b:Block){
 must(b&&keys(b,["number","hash","parentHash","timestamp"])&&integer(b.number)&&b.number>0&&typeof b.hash==="string"&&hash.test(b.hash)&&typeof b.parentHash==="string"&&hash.test(b.parentHash)&&
  integer(b.timestamp)&&b.timestamp%1000===0&&b.timestamp>=DENIM_START);
}
function block(raw:unknown,expected?:number):Block {
 const r=obj(raw),b={number:number(r.number),hash:r.hash,parentHash:r.parentHash,timestamp:number(r.timestamp)*1000} as Block;
 validBlock(b);must(expected===undefined||b.number===expected);return b;
}
const facts=(b:Block)=>[b.number,b.hash,b.parentHash,b.timestamp];
const same=(a:Block,b:Block)=>a.number===b.number&&a.hash===b.hash&&a.parentHash===b.parentHash&&a.timestamp===b.timestamp;

// Whole-second RPC header timestamps may repeat under Denim. Checked headers
// must be consistent with the 200ms no-skip monotonic slot rule. This is a
// structural check of actual headers, never a timestamp generator for trades.
export function validateBaseSlotPhase(headers:readonly Block[]){
 const byHeight=new Map<number,Block>();
 for(const b of headers){
  validBlock(b);const old=byHeight.get(b.number);must(!old||same(old,b));byHeight.set(b.number,b);
 }
 const sorted=[...byHeight.values()].sort((a,b)=>a.number-b.number);
 const origin=sorted[0];must(origin);
 // All whole-second timestamps must share ONE possible full-time slot
 // phase, not a sequence of independently rounded adjacent differences.
 let lower=BigInt(origin.timestamp),upper=lower+999n;
 for(let i=1;i<sorted.length;i++){
  const a=sorted[i-1]!,b=sorted[i]!,steps=b.number-a.number;
  const phase=BigInt(b.timestamp)-BigInt(b.number-origin.number)*BigInt(SLOT_MS);
  if(phase>lower)lower=phase;
  if(phase+999n<upper)upper=phase+999n;
  must(lower<=upper&&(steps!==1||b.parentHash===a.hash));
 }
}

export type HourSlicePolicy=Readonly<{
 version:typeof hourSliceVersion;qualificationEvidenceHash:string;maxBlocks:number;maxLogs:number;metadataAgeMs:number;
}>;
export function hourSlicePolicyDigest(p:HourSlicePolicy){
 must(p&&keys(p,["version","qualificationEvidenceHash","maxBlocks","maxLogs","metadataAgeMs"])&&p.version===hourSliceVersion&&digest.test(p.qualificationEvidenceHash)&&integer(p.maxBlocks)&&p.maxBlocks>0&&p.maxBlocks<=MAX_SLICE_BLOCKS&&
  integer(p.maxLogs)&&p.maxLogs>=2&&p.maxLogs<=MAX_SLICE_LOGS&&integer(p.metadataAgeMs)&&p.metadataAgeMs>0&&p.metadataAgeMs<=MAX_METADATA_AGE_MS);
 return sha([p.version,p.qualificationEvidenceHash,p.maxBlocks,p.maxLogs,p.metadataAgeMs]);
}
export type HourSlice=Readonly<{
 version:typeof hourSliceVersion;identity:string;chainId:8453;pool:string;termsEvidenceHash:string;poolEvidenceHash:string;policyHash:string;
 hourOpenAt:number;first:Block;last:Block;finalized:Block;finalizedAfter:Block;
 sampled:readonly Block[];nextHourBoundary:Block|null;metadataObservation:ProspectivePoolObservation;receivedAt:number;
 trades:readonly DecodedPoolSwap[];receipt:string;evidence:"finalized-hour-range-sampled-hashes";perSwapTimestamp:null;executionAuthority:"NONE";
}>;

function sampleHeights(trades:readonly DecodedPoolSwap[],first:number,last:number){
 const distinct=[...new Set(trades.map(t=>t.block).filter(n=>n>first&&n<last))].sort((a,b)=>a-b);
 return distinct.length<=2?distinct:[distinct[0]!,distinct.at(-1)!];
}
function tradeFacts(t:DecodedPoolSwap){
 return [t.block,t.blockHash,t.transactionIndex,t.logIndex,t.price,t.baseAtoms,t.quoteAtoms];
}
function receiptFor(s:Omit<HourSlice,"receipt">){
 return sha([s.version,s.identity,s.chainId,s.pool,s.termsEvidenceHash,s.poolEvidenceHash,s.policyHash,s.hourOpenAt,
  facts(s.first),facts(s.last),facts(s.finalized),facts(s.finalizedAfter),s.sampled.map(facts),s.nextHourBoundary?facts(s.nextHourBoundary):null,
  s.metadataObservation.evidenceHash,s.receivedAt,s.trades.map(tradeFacts),s.evidence,s.perSwapTimestamp,s.executionAuthority]);
}
type SwapValidationPhase="swap_trade_count"|"swap_trade_range"|"swap_trade_order"|"swap_trade_canonical_hash"|"swap_trade_block_hash"|"swap_trade_amounts"|"swap_trade_price"|"swap_trade_shape"|"swap_trade_samples";
function validateTrades(trades:readonly DecodedPoolSwap[],first:Block,last:Block,sampled:readonly Block[],maxLogs:number,onPhase:(phase:SwapValidationPhase)=>void=()=>{}){
 onPhase("swap_trade_count");must(Array.isArray(trades)&&trades.length<maxLogs);
 const known=new Map([first,last,...sampled].map(b=>[b.number,b.hash]));
 const hashes=new Map<number,string>();
 let previous:DecodedPoolSwap|undefined;
 for(const t of trades){
  onPhase("swap_trade_range");must(t&&integer(t.block)&&t.block>=first.number&&t.block<=last.number&&hash.test(t.blockHash)&&integer(t.transactionIndex)&&integer(t.logIndex));
  onPhase("swap_trade_order");must(!previous||t.block>previous.block||t.block===previous.block&&t.logIndex>previous.logIndex&&t.transactionIndex>=previous.transactionIndex);
  onPhase("swap_trade_canonical_hash");must(!known.has(t.block)||known.get(t.block)===t.blockHash);
  onPhase("swap_trade_block_hash");must(!hashes.has(t.block)||hashes.get(t.block)===t.blockHash);
  onPhase("swap_trade_amounts");must(/^[1-9]\d{0,77}$/.test(t.baseAtoms)&&/^[1-9]\d{0,77}$/.test(t.quoteAtoms));
  onPhase("swap_trade_price");must(decimal(t.price)>0n&&decimal(t.price)===round(BigInt(t.quoteAtoms)*10n**18n*SCALE,BigInt(t.baseAtoms)*10n**6n));
  // No time field or wallet/address/hash of the submitting transaction is retained.
  onPhase("swap_trade_shape");must(keys(t,["baseAtoms","block","blockHash","logIndex","price","quoteAtoms","transactionIndex"]));
  hashes.set(t.block,t.blockHash);previous=t;
 }
 onPhase("swap_trade_samples");must(JSON.stringify(sampled.map(b=>b.number))===JSON.stringify(sampleHeights(trades,first.number,last.number)));
}

/** Durable storage/replay boundary: require the exact protected policy/rights
 * and predecessor hash. Evidence digests detect changes; not a cryptographic
 * guarantee a trusted RPC returned every log. */
export function validateHourSlice(s:HourSlice,a:SpotAuthorization,p:HourSlicePolicy,expectedParentHash:string,asOf:number){
 validateSpotAuthorization(a,asOf);
 must(s&&keys(s,["version","identity","chainId","pool","termsEvidenceHash","poolEvidenceHash","policyHash","hourOpenAt","first","last",
  "finalized","finalizedAfter","sampled","nextHourBoundary","metadataObservation","receivedAt","trades","receipt","evidence","perSwapTimestamp","executionAuthority"])&&
  a.chainId===8453&&a.poolProspective&&a.poolCreation===undefined&&s.version===hourSliceVersion&&s.chainId===8453&&
  s.identity===spotSourceIdentity(8453,a.pool)&&s.pool===a.pool&&s.termsEvidenceHash===a.termsEvidenceHash&&s.poolEvidenceHash===a.poolEvidenceHash&&
  s.policyHash===hourSlicePolicyDigest(p)&&s.evidence==="finalized-hour-range-sampled-hashes"&&s.perSwapTimestamp===null&&s.executionAuthority==="NONE"&&
  integer(s.hourOpenAt)&&s.hourOpenAt%HOUR===0&&s.first.timestamp>=s.hourOpenAt&&s.last.timestamp<s.hourOpenAt+HOUR&&s.first.timestamp<=s.last.timestamp&&
  s.first.number<=s.last.number&&s.last.number-s.first.number<p.maxBlocks&&s.last.number<=s.finalized.number&&s.finalized.number<=s.finalizedAfter.number&&
  integer(s.receivedAt)&&s.receivedAt<=asOf&&s.receivedAt>=s.finalizedAfter.timestamp&&Array.isArray(s.sampled)&&s.sampled.length<=2);
 verifyProspectiveRange(spotIdentity(8453),a.pool,a.poolProspective,a.poolEvidenceHash,s.first,s.finalized,expectedParentHash,asOf);
 if(s.nextHourBoundary!==null)must(s.nextHourBoundary.number===s.last.number+1&&s.nextHourBoundary.timestamp>=s.hourOpenAt+HOUR&&
  s.nextHourBoundary.number<=s.finalized.number);
 validateBaseSlotPhase([s.first,s.last,s.finalized,s.finalizedAfter,...s.sampled,s.metadataObservation.block,...(s.nextHourBoundary?[s.nextHourBoundary]:[])]);
 validateCurrentSpotMetadata(8453,s.pool,s.metadataObservation,s.finalized,s.receivedAt);
 must(s.receivedAt-s.metadataObservation.observedAt<=p.metadataAgeMs);
 validateTrades(s.trades,s.first,s.last,s.sampled,p.maxLogs);
 must(s.receipt===receiptFor(s));
}

export type HourSlicePhase=SwapDecodePhase|SwapValidationPhase|"slice_authorization"|"chain_identity"|"slice_finalized_head"|"slice_finality_floor"|"range_boundary"|"swap_logs"|"swap_validation"|"sample_headers"|"metadata"|"end_header_recheck"|"finalized_after_recheck"|"checked_slot_phase"|"final_authorization"|"slice_validation";
/** Read one explicit prospective hour slice. Every network call uses the
 * protected lease and shared daily/burst quota. The caller persists one
 * contiguous result, never advances failed or uncommitted ranges. */
export async function readFinalizedHourSlice(a:SpotAuthorization,p:HourSlicePolicy,first:number,requestedLast:number,expectedParentHash:string,
 rpc:ReadRpc,guard:()=>Promise<void>,consume:()=>Promise<boolean>,now=Date.now,cachedMetadata?:ProspectivePoolObservation,onPhase:(phase:HourSlicePhase)=>void=()=>{},minimumFinalized?:Block):Promise<HourSlice>{
 onPhase("slice_authorization");
 a=structuredClone(a);p=structuredClone(p);cachedMetadata=cachedMetadata===undefined?undefined:structuredClone(cachedMetadata);
 validateSpotAuthorization(a,now());const policyHash=hourSlicePolicyDigest(p);
 must(a.chainId===8453&&a.poolProspective&&a.poolCreation===undefined&&integer(first)&&integer(requestedLast)&&first>a.poolProspective.observation.block.number&&
  requestedLast>=first&&requestedLast-first<p.maxBlocks&&hash.test(expectedParentHash));
 const market=spotIdentity(8453);
 let calls=0;
 const read:ReadRpc=async(method,params)=>{
  validateSpotAuthorization(a,now());await guard();must(++calls<=MAX_SLICE_CALLS&&await consume());
  await guard();validateSpotAuthorization(a,now());const result=await rpc(method,params);
  await guard();validateSpotAuthorization(a,now());return result;
 };
 onPhase("chain_identity");
 must(number(await read("eth_chainId",[]))===8453);
 onPhase("slice_finalized_head");
 const finalized=block(await read("eth_getBlockByNumber",["finalized",false]));
 must(finalized.timestamp<=now()&&finalized.number>=first);
 if(minimumFinalized!==undefined){
  // Reject a demonstrably stale finalized replica immediately. The durable
  // advance still independently rechecks this exact floor before commit.
  onPhase("slice_finality_floor");
  validBlock(minimumFinalized);
  must(finalized.number>=minimumFinalized.number&&finalized.timestamp>=minimumFinalized.timestamp&&
   (finalized.number!==minimumFinalized.number||same(finalized,minimumFinalized)));
 }
 const headers=new Map<number,Block>();
 async function header(n:number){
  let b=headers.get(n);if(!b){b=block(await read("eth_getBlockByNumber",[quantity(n),false]),n);headers.set(n,b);}
  must(b.number<=finalized.number&&b.timestamp<=finalized.timestamp);return b;
 }
 onPhase("range_boundary");
 const start=await header(first);
 verifyProspectiveRange(market,a.pool,a.poolProspective,a.poolEvidenceHash,start,finalized,expectedParentHash,now());
 const hourOpenAt=Math.floor(start.timestamp/HOUR)*HOUR,hourEnd=hourOpenAt+HOUR;
 let end=await header(Math.min(requestedLast,finalized.number)),nextHourBoundary:Block|null=null;
 if(end.timestamp>=hourEnd){
  // Binary search observed canonical headers, not an inferred per-swap time.
  let lo=start,hi=end;
  while(hi.number-lo.number>1){
   const mid=await header(lo.number+Math.floor((hi.number-lo.number)/2));
   if(mid.timestamp<hourEnd)lo=mid;else hi=mid;
  }
  end=lo;nextHourBoundary=hi;
 }
 must(start.timestamp>=hourOpenAt&&end.timestamp<hourEnd&&end.timestamp>=start.timestamp);
 let raw:unknown,splits=0;
 for(;;){
  onPhase("swap_logs");
  raw=await read("eth_getLogs",[{address:a.pool,topics:[SWAP_TOPIC],fromBlock:quantity(first),toBlock:quantity(end.number)}]);
  must(Array.isArray(raw));
  if(raw.length<p.maxLogs)break;
  // Only a successful array at/over the local cap permits shrinking.
  // A transport timeout/429/403/response size error propagates without retry.
  must(++splits<=MAX_SLICE_SPLITS&&end.number>first);
  onPhase("range_boundary");
  end=await header(first+Math.floor((end.number-first)/2));nextHourBoundary=null;
 }
 onPhase("swap_decode_scope");
 const trades=(raw as unknown[]).map(r=>decodePoolSwapLog(r,a.pool,8453,onPhase)).sort((x,y)=>x.block-y.block||x.logIndex-y.logIndex);
 onPhase("sample_headers");
 const sampled:Block[]=[];
 for(const height of sampleHeights(trades,first,end.number)){
  must(height>=first&&height<=end.number);sampled.push(await header(height));
 }
 validateTrades(trades,start,end,sampled,p.maxLogs,onPhase);
 onPhase("metadata");
 // Reuse only an explicit verified observation from the same protected source.
 // Invalid proof rejects; ordinary staleness or finalized-head progression
 // requires a new hash-pinned current observation, never a latest-tag fallback.
 let metadataObservation=cachedMetadata;
 if(metadataObservation!==undefined){
  validateProspectiveObservation(market,a.pool,metadataObservation);must(metadataObservation.observedAt<=now());
  if(metadataObservation.block.number<finalized.number){
   must(metadataObservation.block.timestamp<=finalized.timestamp);metadataObservation=undefined;
  }else{
   validateCurrentSpotMetadata(8453,a.pool,metadataObservation,finalized,now());
   if(now()-metadataObservation.observedAt>p.metadataAgeMs)metadataObservation=undefined;
  }
 }
 if(metadataObservation===undefined)metadataObservation=await observeProspectivePool(market,a.pool,read,now);
 else{
  // A cached observation may still be an unfinalized latest block. Prove
  // its exact canonical header again before reuse; never refresh an orphan.
  const cachedBlock=metadataObservation.block;
  const canonical=block(await read("eth_getBlockByNumber",[quantity(cachedBlock.number),false]),cachedBlock.number);
  must(same(canonical,cachedBlock));
 }
 validateCurrentSpotMetadata(8453,a.pool,metadataObservation,finalized,now());
 onPhase("end_header_recheck");
 const again=block(await read("eth_getBlockByNumber",[quantity(end.number),false]),end.number);must(same(end,again));
 onPhase("finalized_after_recheck");
 const finalizedAfter=block(await read("eth_getBlockByNumber",["finalized",false]));
 must(finalizedAfter.number>=finalized.number&&finalizedAfter.timestamp<=now());
 onPhase("checked_slot_phase");
 validateBaseSlotPhase([...headers.values(),finalized,finalizedAfter,again,metadataObservation.block]);
 onPhase("final_authorization");
 await guard();const receivedAt=now();validateSpotAuthorization(a,receivedAt);
 onPhase("slice_validation");
 const output:Omit<HourSlice,"receipt">={version:hourSliceVersion,identity:spotSourceIdentity(8453,a.pool),chainId:8453,pool:a.pool,
  termsEvidenceHash:a.termsEvidenceHash,poolEvidenceHash:a.poolEvidenceHash,policyHash,hourOpenAt,first:start,last:end,finalized,finalizedAfter,
  sampled,nextHourBoundary,metadataObservation,receivedAt,trades,evidence:"finalized-hour-range-sampled-hashes",perSwapTimestamp:null,executionAuthority:"NONE"};
 const slice={...output,receipt:receiptFor(output)};
 validateHourSlice(slice,a,p,expectedParentHash,receivedAt);return slice;
}
