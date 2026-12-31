// Bounded, deterministic incremental accumulation. Persist aggregates, not logs.
import {createHash} from "node:crypto";
import {decimal,format,round,SCALE} from "../../../quantitative/decimal.js";
import {spotSourceIdentity,spotIdentity,validateCurrentSpotMetadata,type Block,type Chunk,type SpotAuthorization,type SpotBar} from "../../../marketData/onchain/uniswapV3.js";

import {compoundProspectiveEvidence,verifyProspectiveRange,type ProspectivePoolAttestation,type ProspectivePoolObservation} from "../../../marketData/onchain/prospectivePool.js";

import {hourSliceVersion,hourSliceVersionV2,hourSlicePolicyDigest,hourSlicePolicyDigestV2,validateBaseSlotPhase,validateHourSlice,validateHourSliceV2,type HourSlice,type HourSlicePolicy,type HourSliceV2,type HourSlicePolicyV2} from "../../../marketData/onchain/hourSlice.js";

const HOUR=3600000;
const hash=/^[0-9a-f]{64}$/,blockHash=/^0x[0-9a-f]{64}$/;
const atoms=/^(?:0|[1-9][0-9]{0,85})$/;
const int=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0;
const sha=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
function must(ok:unknown):asserts ok{if(!ok)throw Error("Invalid spot cursor or chunk");}
export type GrantBaseTerms=Readonly<Omit<SpotAuthorization,"validUntil">&{
 proofMode:"pool-prospective.1";poolProspective:ProspectivePoolAttestation;poolCreation?:never;
 identity:string;endpoint:"base-publicnode-keyless.1";budgetEvidenceHash:string;
 maxRequestsPer5m:number;maxRequestsPerDay:number;
 anchorBlock:number;anchorHash:string;anchorAt:number;startHour:number;anchorEvidenceHash:string;
}>;
export type GrantTerms=GrantBaseTerms&Readonly<{
 wireMode?:typeof hourSliceVersion;hourSlicePolicy?:HourSlicePolicy;hourSlicePolicyHash?:string;capacityEvidenceHash?:string;
}>;
export type GrantTermsV2=GrantBaseTerms&Readonly<{
 wireMode:typeof hourSliceVersionV2;hourSlicePolicy:HourSlicePolicyV2;hourSlicePolicyHash:string;capacityEvidenceHash:string;
}>;
export type Partial=Readonly<{opensAt:number;receivedAt:number;receipt:string;trades:number;
 open:string|null;high:string|null;low:string|null;close:string|null;baseAtoms:string;quoteAtoms:string}>;
export type Cursor=Readonly<{nextBlock:number;priorHash:string;priorAt:number;openHour:number;lastFinalized:Block;lastMetadataEvidence:string|null;lastHeader?:Block|null;nextBoundary?:Block|null;cachedMetadata?:ProspectivePoolObservation|null;phase?:readonly [number,number]|null;partial:Partial|null}>;
export type Sealed={opensAt:number;proof:string;candle:SpotBar|null};
export type Commit={firstBlock:number;firstParentHash:string;firstAt:number;lastBlock:number;lastHash:string;lastAt:number;
 finalizedBlock:number;finalizedHash:string;finalizedParentHash:string;finalizedAt:number;metadataEvidenceHash:string;
 slice?:{firstHeader:Block;lastHeader:Block;nextBoundary:Block|null;cachedMetadata:ProspectivePoolObservation;phase:readonly [number,number];policyHash:string;receipt:string};
 metadataBlock:number;metadataBlockHash:string;metadataParentHash:string;metadataBlockAt:number;metadataObservedAt:number;identity:string;termsEvidenceHash:string;poolEvidenceHash:string;bars:Sealed[];partial:Partial|null};
function qualifySpotGrantBase(t:GrantBaseTerms,until:number,now:number){
 must(t&&t.chainId===8453&&t.pool==="0xd0b53d9277642d899df5c87a3966a349a798f224"&&
  t.identity===spotSourceIdentity(t.chainId,t.pool)&&t.endpoint==="base-publicnode-keyless.1"&&
  hash.test(t.termsEvidenceHash)&&hash.test(t.poolEvidenceHash)&&hash.test(t.budgetEvidenceHash)&&hash.test(t.anchorEvidenceHash)&&blockHash.test(t.anchorHash)&&
  int(t.anchorBlock)&&t.anchorBlock>0&&int(t.anchorAt)&&t.anchorAt%1000===0&&int(t.startHour)&&t.startHour%HOUR===0&&t.anchorAt<t.startHour&&
  int(t.reviewedAt)&&t.reviewedAt<=now&&now-t.reviewedAt<30*24*HOUR&&int(until)&&until>now&&until>t.startHour&&until<=t.reviewedAt+30*24*HOUR&&
  t.automatedRead===true&&t.derivedDisplay===true&&t.internalRetention===true&&
  t.authenticatedAudience===true&&t.completenessReviewed===true&&int(t.maxRequestsPer5m)&&t.maxRequestsPer5m>=16&&t.maxRequestsPer5m<=142&&
  int(t.maxRequestsPerDay)&&t.maxRequestsPerDay>=t.maxRequestsPer5m&&t.maxRequestsPerDay<=3000);
 must(t.proofMode==="pool-prospective.1"&&t.poolProspective&&t.poolCreation===undefined&&
   compoundProspectiveEvidence(spotIdentity(t.chainId),t.pool,t.poolProspective)===t.poolEvidenceHash&&
   t.poolProspective.confirmedAt<=t.reviewedAt&&t.reviewedAt<t.startHour&&
   t.anchorBlock===t.poolProspective.observation.block.number&&t.anchorHash===t.poolProspective.observation.block.hash&&
   t.anchorAt===t.poolProspective.observation.block.timestamp&&t.anchorEvidenceHash===t.poolProspective.finalityEvidenceHash);
}
export function qualifySpotGrant(t:GrantTerms,until:number,now:number){
 qualifySpotGrantBase(t,until,now);
 if(t.wireMode!==undefined)must(t.wireMode===hourSliceVersion&&t.hourSlicePolicy&&hourSlicePolicyDigest(t.hourSlicePolicy)===t.hourSlicePolicyHash&&
   typeof t.capacityEvidenceHash==="string"&&hash.test(t.capacityEvidenceHash));
 else must(t.hourSlicePolicy===undefined&&t.hourSlicePolicyHash===undefined&&t.capacityEvidenceHash===undefined);

}
export function qualifySpotGrantV2(t:GrantTermsV2,until:number,now:number){
 qualifySpotGrantBase(t,until,now);
 must(t.wireMode===hourSliceVersionV2&&t.hourSlicePolicy&&hourSlicePolicyDigestV2(t.hourSlicePolicy)===t.hourSlicePolicyHash&&
  typeof t.capacityEvidenceHash==="string"&&hash.test(t.capacityEvidenceHash));
}
const same=(a:Block,b:Block)=>a.number===b.number&&a.hash===b.hash&&a.parentHash===b.parentHash&&a.timestamp===b.timestamp;
export function validateProspectiveCursor(t:GrantBaseTerms,cursor:Cursor){
 must(int(cursor.nextBlock)&&cursor.nextBlock>t.anchorBlock&&int(cursor.priorAt)&&cursor.priorAt%1000===0&&cursor.priorAt>=t.anchorAt&&
   int(cursor.openHour)&&cursor.openHour>=t.startHour&&blockHash.test(cursor.priorHash)&&cursor.lastFinalized&&
   int(cursor.lastFinalized.number)&&cursor.lastFinalized.number>=t.poolProspective.finalized.number&&
   int(cursor.lastFinalized.timestamp)&&cursor.lastFinalized.timestamp%1000===0&&cursor.lastFinalized.timestamp>=t.poolProspective.finalized.timestamp&&
   blockHash.test(cursor.lastFinalized.hash)&&blockHash.test(cursor.lastFinalized.parentHash)&&
   (cursor.lastFinalized.number!==t.poolProspective.finalized.number||same(cursor.lastFinalized,t.poolProspective.finalized)));
 if(cursor.nextBlock===t.anchorBlock+1)must(cursor.priorHash===t.anchorHash&&cursor.priorAt===t.anchorAt&&
   cursor.openHour===t.startHour&&cursor.partial===null&&cursor.lastMetadataEvidence===null&&same(cursor.lastFinalized,t.poolProspective.finalized));
 else must(typeof cursor.lastMetadataEvidence==="string"&&hash.test(cursor.lastMetadataEvidence));
}
const empty=(hour:number,t:GrantTerms,priorHash:string):Partial=>({opensAt:hour,receivedAt:0,trades:0,
 receipt:sha(["spot-hour-coverage.1",t.identity,t.termsEvidenceHash,t.poolEvidenceHash,hour,priorHash]),
 open:null,high:null,low:null,close:null,baseAtoms:"0",quoteAtoms:"0"});
function checkPartial(p:Partial,hour:number,now:number){
 must(p.opensAt===hour&&hash.test(p.receipt)&&int(p.receivedAt)&&p.receivedAt<=now&&int(p.trades)&&p.trades<=10_000_000&&
  atoms.test(p.baseAtoms)&&atoms.test(p.quoteAtoms)&&BigInt(p.baseAtoms)<10n**38n&&BigInt(p.quoteAtoms)<10n**26n);
 const fields=[p.open,p.high,p.low,p.close];
 if(!p.trades)must(fields.every(x=>x===null)&&p.baseAtoms==="0"&&p.quoteAtoms==="0");
 else{
  must(fields.every(x=>typeof x==="string"&&decimal(x)>0n)&&BigInt(p.baseAtoms)>0n&&BigInt(p.quoteAtoms)>0n);
  const [o,h,l,c]=fields.map(x=>decimal(x!));must(l!<=o!&&l!<=c!&&h!>=o!&&h!>=c!);
 }
}
/** Revalidate adjacency and scope before calculating a bounded atomic commit. */
export function advanceSpotCursor(t:GrantTerms,cursor:Cursor,chunk:Chunk,now:number):Commit{
 must(t.wireMode===undefined&&t.proofMode==="pool-prospective.1"&&t.poolProspective&&t.poolCreation===undefined&&t.chainId===8453&&t.pool==="0xd0b53d9277642d899df5c87a3966a349a798f224"&&t.identity===spotSourceIdentity(t.chainId,t.pool)&&
   hash.test(t.termsEvidenceHash)&&hash.test(t.poolEvidenceHash)&&
   chunk.identity===t.identity&&chunk.chainId===t.chainId&&chunk.pool===t.pool&&
   chunk.termsEvidenceHash===t.termsEvidenceHash&&chunk.poolEvidenceHash===t.poolEvidenceHash);
 must(int(cursor.nextBlock)&&cursor.nextBlock>0&&blockHash.test(cursor.priorHash)&&int(cursor.priorAt)&&int(cursor.openHour)&&
   cursor.openHour%HOUR===0&&(!cursor.partial?cursor.priorAt<cursor.openHour:cursor.priorAt<cursor.openHour+HOUR));
 must(int(now)&&int(chunk.receivedAt)&&chunk.receivedAt<=now&&chunk.receivedAt>=chunk.finalized.timestamp&&
   int(chunk.first.number)&&int(chunk.last.number)&&int(chunk.finalized.number)&&int(chunk.first.timestamp)&&chunk.first.timestamp%1000===0&&int(chunk.last.timestamp)&&chunk.last.timestamp%1000===0&&
   chunk.first.number===cursor.nextBlock&&chunk.first.parentHash===cursor.priorHash&&chunk.first.timestamp>=cursor.priorAt&&
   chunk.first.number<=chunk.last.number&&chunk.last.number-chunk.first.number<10000&&
   chunk.last.number<=chunk.finalized.number&&chunk.first.timestamp<=chunk.last.timestamp&&chunk.last.timestamp<=chunk.finalized.timestamp&&
   blockHash.test(chunk.first.hash)&&blockHash.test(chunk.last.hash)&&blockHash.test(chunk.finalized.hash)&&
   (!cursor.partial||cursor.partial.receivedAt<=chunk.receivedAt)&&chunk.swaps.length<1000);
 validateProspectiveCursor(t,cursor);
 verifyProspectiveRange(spotIdentity(t.chainId),t.pool,t.poolProspective,t.poolEvidenceHash,chunk.first,chunk.finalized,cursor.priorHash,now);
 must(chunk.metadataObservation&&chunk.finalized.number>=cursor.lastFinalized.number&&chunk.finalized.timestamp>=cursor.lastFinalized.timestamp&&
   (chunk.finalized.number!==cursor.lastFinalized.number||same(chunk.finalized,cursor.lastFinalized)));
 validateCurrentSpotMetadata(t.chainId,t.pool,chunk.metadataObservation,chunk.finalized,chunk.receivedAt);
 if(cursor.partial)checkPartial(cursor.partial,cursor.openHour,now);
 const nextHour=Math.max(cursor.openHour,Math.floor(chunk.last.timestamp/HOUR)*HOUR);
 must(nextHour-cursor.openHour<=24*HOUR);
 let previous:Chunk["swaps"][number]|undefined;
 const buckets=new Map<number,Chunk["swaps"][number][]>();
 for(const s of chunk.swaps){
  must(int(s.block)&&s.block>=chunk.first.number&&s.block<=chunk.last.number&&blockHash.test(s.blockHash)&&int(s.logIndex)&&
    int(s.time)&&s.time>=chunk.first.timestamp&&s.time<=chunk.last.timestamp&&
    (!previous||s.time>=previous.time&&(s.block>previous.block||s.block===previous.block&&s.logIndex>previous.logIndex))&&
    atoms.test(s.baseAtoms)&&atoms.test(s.quoteAtoms)&&BigInt(s.baseAtoms)>0n&&BigInt(s.quoteAtoms)>0n&&decimal(s.price)>0n&&
    decimal(s.price)===round(BigInt(s.quoteAtoms)*10n**18n*SCALE,BigInt(s.baseAtoms)*10n**6n));
  previous=s;
  if(s.time<cursor.openHour)continue;
  const hour=Math.floor(s.time/HOUR)*HOUR,b=buckets.get(hour)??[];b.push(s);buckets.set(hour,b);
 }
 const bars:Sealed[]=[];
 let partial=cursor.partial;
 if(chunk.last.timestamp>=cursor.openHour)for(let hour=cursor.openHour;hour<=nextHour;hour+=HOUR){
  const base=hour===cursor.openHour&&partial?partial:empty(hour,t,cursor.priorHash);
  const swaps=buckets.get(hour)??[];
  let o=base.open,h=base.high,l=base.low,c=base.close,v=BigInt(base.baseAtoms),q=BigInt(base.quoteAtoms);
  for(const s of swaps){o??=s.price;c=s.price;h=h===null||decimal(s.price)>decimal(h)?s.price:h;
    l=l===null||decimal(s.price)<decimal(l)?s.price:l;v+=BigInt(s.baseAtoms);q+=BigInt(s.quoteAtoms);}
  const receipt=sha(["spot-hour-coverage.1",base.receipt,hour,chunk.first.number,chunk.first.hash,chunk.last.number,chunk.last.hash,
    chunk.finalized.number,chunk.finalized.hash,chunk.metadataObservation.evidenceHash,swaps.map(s=>[s.block,s.blockHash,s.logIndex,s.time,s.baseAtoms,s.quoteAtoms])]);
  const updated:Partial={opensAt:hour,receivedAt:chunk.receivedAt,receipt,trades:base.trades+swaps.length,
    open:o,high:h,low:l,close:c,baseAtoms:String(v),quoteAtoms:String(q)};
  checkPartial(updated,hour,now);
  if(hour===nextHour){partial=updated;break;}
  const candle:SpotBar|null=updated.trades?{identity:t.identity,termsEvidenceHash:t.termsEvidenceHash,poolEvidenceHash:t.poolEvidenceHash,
    opensAt:hour,closesAt:hour+HOUR,availableAt:chunk.receivedAt,open:o!,high:h!,low:l!,close:c!,
    volume:format(v),quoteVolume:format(q*10n**12n),trades:updated.trades,receipt,
    chainId:t.chainId,pool:t.pool,base:"WETH",quote:"USDC",basis:"finalized_pool_swap_average",executionAuthority:"NONE"}:null;
  bars.push({opensAt:hour,proof:receipt,candle});
  partial=null;
 }
 return {firstBlock:chunk.first.number,firstParentHash:chunk.first.parentHash,firstAt:chunk.first.timestamp,
   lastBlock:chunk.last.number,lastHash:chunk.last.hash,lastAt:chunk.last.timestamp,finalizedBlock:chunk.finalized.number,
   finalizedHash:chunk.finalized.hash,finalizedParentHash:chunk.finalized.parentHash,finalizedAt:chunk.finalized.timestamp,
   metadataEvidenceHash:chunk.metadataObservation.evidenceHash,metadataBlock:chunk.metadataObservation.block.number,
   metadataBlockHash:chunk.metadataObservation.block.hash,metadataParentHash:chunk.metadataObservation.block.parentHash,
   metadataBlockAt:chunk.metadataObservation.block.timestamp,metadataObservedAt:chunk.metadataObservation.observedAt,
   identity:t.identity,termsEvidenceHash:t.termsEvidenceHash,poolEvidenceHash:t.poolEvidenceHash,bars,partial};
}

export type AdvanceHourPhase="advance_grant"|"advance_cursor"|"advance_receipt"|"advance_adjacency"|"advance_finality"|"advance_slot_phase"|"advance_metadata_finality"|"advance_cumulative_phase"|"advance_partial"|"advance_boundary"|"advance_aggregate";
/** Separate wire mode: aggregate observed hour-bounded trades with no inferred timestamps.
 * Keep cumulative integer phase bounds relative to immutable observation. */
export function advanceHourSlice(t:GrantTerms,until:number,cursor:Cursor,s:HourSlice,now:number,onPhase:(phase:AdvanceHourPhase)=>void=()=>{}):Commit {
 onPhase("advance_grant");qualifySpotGrant(t,until,now);
 must(t.wireMode===hourSliceVersion&&t.hourSlicePolicy);
 onPhase("advance_cursor");validateProspectiveCursor(t,cursor);
 const anchor=t.poolProspective.observation.block;
 const initial=cursor.nextBlock===t.anchorBlock+1;
 const previous=initial?anchor:cursor.lastHeader;
 must(previous&&previous.number===cursor.nextBlock-1&&previous.hash===cursor.priorHash&&previous.timestamp===cursor.priorAt&&
   (initial?cursor.phase==null&&cursor.cachedMetadata==null&&cursor.nextBoundary==null:
     Array.isArray(cursor.phase)&&cursor.phase.length===2&&cursor.phase.every(Number.isInteger)&&cursor.cachedMetadata&&cursor.cachedMetadata.evidenceHash===cursor.lastMetadataEvidence));
 onPhase("advance_receipt");validateHourSlice(s,{...t,validUntil:until},t.hourSlicePolicy,cursor.priorHash,now);
 onPhase("advance_adjacency");must(s.first.number===cursor.nextBlock&&s.first.parentHash===previous.hash&&
   (!cursor.nextBoundary||same(cursor.nextBoundary,s.first)));
 onPhase("advance_finality");must(s.finalized.number>=cursor.lastFinalized.number&&s.finalized.timestamp>=cursor.lastFinalized.timestamp&&
   (s.finalized.number!==cursor.lastFinalized.number||same(s.finalized,cursor.lastFinalized)));
 const headers=[anchor,previous,cursor.lastFinalized,s.first,s.last,s.finalized,s.finalizedAfter,...s.sampled,s.metadataObservation.block,...(s.nextHourBoundary?[s.nextHourBoundary]:[])];
 onPhase("advance_slot_phase");validateBaseSlotPhase(headers);
 onPhase("advance_metadata_finality");validateCurrentSpotMetadata(8453,t.pool,s.metadataObservation,s.finalizedAfter,s.receivedAt);
 onPhase("advance_cumulative_phase");
 let lo=BigInt(cursor.phase?.[0]??0),hi=BigInt(cursor.phase?.[1]??999);
 must(lo>=0n&&hi<=999n&&lo<=hi);
 for(const b of headers){
   const phase=BigInt(b.timestamp)-BigInt(anchor.timestamp)-(BigInt(b.number)-BigInt(anchor.number))*200n;
   if(phase>lo)lo=phase;if(phase+999n<hi)hi=phase+999n;must(lo<=hi);
 }
 let partial=cursor.partial;const bars:Sealed[]=[];
 const seal=(p:Partial,proof:string)=>{
   const candle:SpotBar|null=p.trades?{identity:t.identity,termsEvidenceHash:t.termsEvidenceHash,poolEvidenceHash:t.poolEvidenceHash,
     opensAt:p.opensAt,closesAt:p.opensAt+HOUR,availableAt:s.receivedAt,open:p.open!,high:p.high!,low:p.low!,close:p.close!,
     volume:format(BigInt(p.baseAtoms)),quoteVolume:format(BigInt(p.quoteAtoms)*10n**12n),trades:p.trades,receipt:proof,
     chainId:8453,pool:t.pool,base:"WETH",quote:"USDC",basis:"finalized_pool_swap_average",executionAuthority:"NONE"}:null;
   bars.push({opensAt:p.opensAt,proof,candle});
 };
 let hour=cursor.openHour;
 if(partial){
   onPhase("advance_partial");checkPartial(partial,hour,now);must(partial.receivedAt<=s.receivedAt);
   onPhase("advance_boundary");if(s.hourOpenAt>hour){
     must(s.hourOpenAt===hour+HOUR&&s.first.timestamp>=hour+HOUR&&previous.timestamp<hour+HOUR);
     seal(partial,sha(["spot-hour-slice-cut.1",partial.receipt,s.receipt,s.first.number,s.first.hash]));partial=null;hour+=HOUR;
   }
 }else{onPhase("advance_boundary");must(previous.timestamp<hour);}
 must(s.hourOpenAt<=hour);
 if(s.hourOpenAt===hour){
   onPhase("advance_aggregate");
   const base=partial??empty(hour,t,cursor.priorHash);
   let o=base.open,h=base.high,l=base.low,c=base.close,v=BigInt(base.baseAtoms),q=BigInt(base.quoteAtoms);
   for(const trade of s.trades){o??=trade.price;c=trade.price;h=h===null||decimal(trade.price)>decimal(h)?trade.price:h;
     l=l===null||decimal(trade.price)<decimal(l)?trade.price:l;v+=BigInt(trade.baseAtoms);q+=BigInt(trade.quoteAtoms);}
   const receipt=sha(["spot-hour-slice-coverage.1",base.receipt,hour,s.policyHash,s.receipt]);
   partial={opensAt:hour,receivedAt:s.receivedAt,receipt,trades:base.trades+s.trades.length,open:o,high:h,low:l,close:c,baseAtoms:String(v),quoteAtoms:String(q)};
   checkPartial(partial,hour,now);
   if(s.nextHourBoundary){seal(partial,sha(["spot-hour-slice-cut.1",receipt,s.receipt,s.nextHourBoundary.number,s.nextHourBoundary.hash]));partial=null;}
 }
 return {firstBlock:s.first.number,firstParentHash:s.first.parentHash,firstAt:s.first.timestamp,lastBlock:s.last.number,lastHash:s.last.hash,lastAt:s.last.timestamp,
   finalizedBlock:s.finalizedAfter.number,finalizedHash:s.finalizedAfter.hash,finalizedParentHash:s.finalizedAfter.parentHash,finalizedAt:s.finalizedAfter.timestamp,
   metadataEvidenceHash:s.metadataObservation.evidenceHash,metadataBlock:s.metadataObservation.block.number,
   metadataBlockHash:s.metadataObservation.block.hash,metadataParentHash:s.metadataObservation.block.parentHash,metadataBlockAt:s.metadataObservation.block.timestamp,
   metadataObservedAt:s.metadataObservation.observedAt,identity:t.identity,termsEvidenceHash:t.termsEvidenceHash,poolEvidenceHash:t.poolEvidenceHash,bars,partial,
   slice:{firstHeader:s.first,lastHeader:s.last,nextBoundary:s.nextHourBoundary,cachedMetadata:s.metadataObservation,phase:[Number(lo),Number(hi)],policyHash:s.policyHash,receipt:s.receipt}};
}

// .2 is a separate cursor/receipt schema. No .1 partial or sealed evidence
// is reinterpreted. A fresh approved grant starts at its own prospective anchor.
export type PartialV2=Partial&Readonly<{eventCount:number;positiveInputZeroOutputCount:number;zeroDeltasCount:number}>;
export type EventAuditV2=Readonly<{version:"spot-hour-event-audit.1";eventCount:number;pricedCount:number;positiveInputZeroOutputCount:number;zeroDeltasCount:number;receipt:string}>;
export type CursorV2=Omit<Cursor,"partial">&Readonly<{partial:PartialV2|null}>;
export type SealedV2=Sealed&Readonly<{eventAudit:EventAuditV2}>;
export type CommitV2=Omit<Commit,"slice"|"partial"|"bars">&{
 slice:NonNullable<Commit["slice"]>&Readonly<{version:typeof hourSliceVersionV2}>;partial:PartialV2|null;bars:SealedV2[];
};
const countsV2=(p:PartialV2)=>[p.eventCount,p.trades,p.positiveInputZeroOutputCount,p.zeroDeltasCount];
function checkPartialV2(p:PartialV2,hour:number,now:number){
 checkPartial(p,hour,now);
 must(JSON.stringify(Object.keys(p).sort())===JSON.stringify(["opensAt","receivedAt","receipt","trades","open","high","low","close","baseAtoms","quoteAtoms",
  "eventCount","positiveInputZeroOutputCount","zeroDeltasCount"].sort())&&
  countsV2(p).every(n=>int(n)&&n<=10_000_000)&&p.eventCount===p.trades+p.positiveInputZeroOutputCount+p.zeroDeltasCount);
}
const emptyV2=(hour:number,t:GrantTermsV2,priorHash:string):PartialV2=>({opensAt:hour,receivedAt:0,
 receipt:sha(["spot-hour-event-coverage.2",t.identity,t.termsEvidenceHash,t.poolEvidenceHash,t.hourSlicePolicyHash,hour,priorHash]),
 trades:0,eventCount:0,positiveInputZeroOutputCount:0,zeroDeltasCount:0,open:null,high:null,low:null,close:null,baseAtoms:"0",quoteAtoms:"0"});
export function advanceHourSliceV2(t:GrantTermsV2,until:number,cursor:CursorV2,s:HourSliceV2,now:number,onPhase:(phase:AdvanceHourPhase)=>void=()=>{}):CommitV2{
 onPhase("advance_grant");qualifySpotGrantV2(t,until,now);
 onPhase("advance_cursor");validateProspectiveCursor(t,cursor);
 const anchor=t.poolProspective.observation.block;
 const initial=cursor.nextBlock===t.anchorBlock+1;
 const previous=initial?anchor:cursor.lastHeader;
 must(previous&&previous.number===cursor.nextBlock-1&&previous.hash===cursor.priorHash&&previous.timestamp===cursor.priorAt&&
  (initial?cursor.phase==null&&cursor.cachedMetadata==null&&cursor.nextBoundary==null:
    Array.isArray(cursor.phase)&&cursor.phase.length===2&&cursor.phase.every(Number.isInteger)&&cursor.cachedMetadata&&cursor.cachedMetadata.evidenceHash===cursor.lastMetadataEvidence));
 onPhase("advance_receipt");validateHourSliceV2(s,{...t,validUntil:until},t.hourSlicePolicy,cursor.priorHash,now);
 onPhase("advance_adjacency");must(s.first.number===cursor.nextBlock&&s.first.parentHash===previous.hash&&(!cursor.nextBoundary||same(cursor.nextBoundary,s.first)));
 onPhase("advance_finality");must(s.finalized.number>=cursor.lastFinalized.number&&s.finalized.timestamp>=cursor.lastFinalized.timestamp&&
  (s.finalized.number!==cursor.lastFinalized.number||same(s.finalized,cursor.lastFinalized)));
 const headers=[anchor,previous,cursor.lastFinalized,s.first,s.last,s.finalized,s.finalizedAfter,...s.sampled,s.metadataObservation.block,...(s.nextHourBoundary?[s.nextHourBoundary]:[])];
 onPhase("advance_slot_phase");validateBaseSlotPhase(headers);
 onPhase("advance_metadata_finality");validateCurrentSpotMetadata(8453,t.pool,s.metadataObservation,s.finalizedAfter,s.receivedAt);
 onPhase("advance_cumulative_phase");
 let lo=BigInt(cursor.phase?.[0]??0),hi=BigInt(cursor.phase?.[1]??999);
 must(lo>=0n&&hi<=999n&&lo<=hi);
 for(const b of headers){const phase=BigInt(b.timestamp)-BigInt(anchor.timestamp)-(BigInt(b.number)-BigInt(anchor.number))*200n;
  if(phase>lo)lo=phase;if(phase+999n<hi)hi=phase+999n;must(lo<=hi);}
 let partial=cursor.partial;const bars:SealedV2[]=[];
 const seal=(p:PartialV2,boundary:Block)=>{
  checkPartialV2(p,p.opensAt,now);
  const proof=sha(["spot-hour-event-cut.2",p.receipt,s.receipt,boundary.number,boundary.hash,countsV2(p)]);
  const eventAudit:EventAuditV2={version:"spot-hour-event-audit.1",eventCount:p.eventCount,pricedCount:p.trades,
   positiveInputZeroOutputCount:p.positiveInputZeroOutputCount,zeroDeltasCount:p.zeroDeltasCount,receipt:proof};
  const candle:SpotBar|null=p.trades?{identity:t.identity,termsEvidenceHash:t.termsEvidenceHash,poolEvidenceHash:t.poolEvidenceHash,
    opensAt:p.opensAt,closesAt:p.opensAt+HOUR,availableAt:s.receivedAt,open:p.open!,high:p.high!,low:p.low!,close:p.close!,
    volume:format(BigInt(p.baseAtoms)),quoteVolume:format(BigInt(p.quoteAtoms)*10n**12n),trades:p.trades,receipt:proof,
    chainId:8453,pool:t.pool,base:"WETH",quote:"USDC",basis:"finalized_pool_swap_average",executionAuthority:"NONE"}:null;
  bars.push({opensAt:p.opensAt,proof,candle,eventAudit});
 };
 let hour=cursor.openHour;
 if(partial){
  onPhase("advance_partial");checkPartialV2(partial,hour,now);must(partial.receivedAt<=s.receivedAt);
  onPhase("advance_boundary");if(s.hourOpenAt>hour){
   must(s.hourOpenAt===hour+HOUR&&s.first.timestamp>=hour+HOUR&&previous.timestamp<hour+HOUR);
   seal(partial,s.first);partial=null;hour+=HOUR;
  }
 }else{onPhase("advance_boundary");must(previous.timestamp<hour);}
 must(s.hourOpenAt<=hour);
 if(s.hourOpenAt===hour){
  onPhase("advance_aggregate");const base=partial??emptyV2(hour,t,cursor.priorHash);
  let o=base.open,h=base.high,l=base.low,c=base.close,v=BigInt(base.baseAtoms),q=BigInt(base.quoteAtoms),
   priced=base.trades,positive=base.positiveInputZeroOutputCount,zero=base.zeroDeltasCount;
  for(const e of s.events){
   if(e.disposition==="positive_input_zero_output"){positive++;continue;}
   if(e.disposition==="zero_deltas"){zero++;continue;}
   must(e.disposition==="priced"&&typeof e.price==="string");
   o??=e.price;c=e.price;h=h===null||decimal(e.price)>decimal(h)?e.price:h;l=l===null||decimal(e.price)<decimal(l)?e.price:l;
   const bv=BigInt(e.baseDeltaAtoms),qv=BigInt(e.quoteDeltaAtoms);v+=bv<0n?-bv:bv;q+=qv<0n?-qv:qv;priced++;
  }
  const eventCount=base.eventCount+s.events.length;
  const receipt=sha(["spot-hour-event-coverage.2",base.receipt,hour,s.policyHash,s.receipt,[eventCount,priced,positive,zero]]);
  partial={opensAt:hour,receivedAt:s.receivedAt,receipt,trades:priced,eventCount,positiveInputZeroOutputCount:positive,zeroDeltasCount:zero,
   open:o,high:h,low:l,close:c,baseAtoms:String(v),quoteAtoms:String(q)};
  checkPartialV2(partial,hour,now);
  if(s.nextHourBoundary){seal(partial,s.nextHourBoundary);partial=null;}
 }
 return {firstBlock:s.first.number,firstParentHash:s.first.parentHash,firstAt:s.first.timestamp,lastBlock:s.last.number,lastHash:s.last.hash,lastAt:s.last.timestamp,
  finalizedBlock:s.finalizedAfter.number,finalizedHash:s.finalizedAfter.hash,finalizedParentHash:s.finalizedAfter.parentHash,finalizedAt:s.finalizedAfter.timestamp,
  metadataEvidenceHash:s.metadataObservation.evidenceHash,metadataBlock:s.metadataObservation.block.number,metadataBlockHash:s.metadataObservation.block.hash,
  metadataParentHash:s.metadataObservation.block.parentHash,metadataBlockAt:s.metadataObservation.block.timestamp,metadataObservedAt:s.metadataObservation.observedAt,
  identity:t.identity,termsEvidenceHash:t.termsEvidenceHash,poolEvidenceHash:t.poolEvidenceHash,bars,partial,
  slice:{version:hourSliceVersionV2,firstHeader:s.first,lastHeader:s.last,nextBoundary:s.nextHourBoundary,cachedMetadata:s.metadataObservation,phase:[Number(lo),Number(hi)],policyHash:s.policyHash,receipt:s.receipt}};
}
