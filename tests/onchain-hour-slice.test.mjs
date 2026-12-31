import {test} from "node:test";
import assert from "node:assert/strict";
import {spotIdentity,spotSourceIdentity,SWAP_TOPIC,HOUR} from "../src/marketData/onchain/uniswapV3.ts";
import {canonicalBasePool,prospectivePoolVersion,prospectiveObservationDigest,confirmProspectivePool,compoundProspectiveEvidence} from "../src/marketData/onchain/prospectivePool.ts";
import {hourSliceVersion,hourSlicePolicyDigest,readFinalizedHourSlice,validateHourSlice,validateBaseSlotPhase,MAX_SLICE_CALLS} from "../src/marketData/onchain/hourSlice.ts";

const chain=8453,id=spotIdentity(chain),pool=canonicalBasePool(),epoch=Date.parse("2026-12-01T00:00:00Z"),anchor=100_000,anchorTime=epoch-1000;
const hash=n=>"0x"+BigInt(n).toString(16).padStart(64,"0");
const qty=n=>"0x"+BigInt(n).toString(16);
const word=n=>BigInt.asUintN(256,BigInt(n)).toString(16).padStart(64,"0");
const header=n=>({number:n,hash:hash(n),parentHash:hash(n-1),timestamp:anchorTime+Math.floor((n-anchor+4)/5)*1000});
const rpcHeader=n=>({number:qty(n),hash:hash(n),parentHash:hash(n-1),timestamp:qty(header(n).timestamp/1000)});
const atTime=t=>anchor+(Math.floor((t-anchorTime)/1000)+1)*5-5;
const observedAt=epoch-100;
const observation={version:prospectivePoolVersion,block:header(anchor),observedAt,evidenceHash:prospectiveObservationDigest(id,pool,header(anchor),observedAt)};
const proof=await confirmProspectivePool(id,pool,observation,"f".repeat(64),async(m,p)=>{
 assert.equal(m,"eth_getBlockByNumber");return rpcHeader(anchor);
},()=>epoch+20*60_000);
const auth={chainId:8453,pool,termsEvidenceHash:"a".repeat(64),poolEvidenceHash:compoundProspectiveEvidence(id,pool,proof),
 reviewedAt:epoch-1000,validUntil:epoch+3*86400000,automatedRead:true,derivedDisplay:true,internalRetention:true,
 authenticatedAudience:true,completenessReviewed:true,poolProspective:proof};
const policy={version:hourSliceVersion,qualificationEvidenceHash:"e".repeat(64),maxBlocks:4096,maxLogs:1000,metadataAgeMs:15*60_000};
import {advanceHourSlice} from "../src/picks/intelligence/onchain/ingestion.ts";
import {hourSliceCapacity} from "../src/picks/intelligence/onchain/scheduler.ts";
const grant={...auth,reviewedAt:epoch+21*60_000,identity:spotSourceIdentity(chain,pool),proofMode:"pool-prospective.1",endpoint:"base-publicnode-keyless.1",
  budgetEvidenceHash:"b".repeat(64),capacityEvidenceHash:"c".repeat(64),anchorBlock:anchor,anchorAt:anchorTime,anchorHash:hash(anchor),anchorEvidenceHash:proof.finalityEvidenceHash,
  startHour:epoch+HOUR,maxRequestsPer5m:142,maxRequestsPerDay:3000,wireMode:hourSliceVersion,hourSlicePolicy:policy,hourSlicePolicyHash:hourSlicePolicyDigest(policy)};
const start={nextBlock:anchor+1,priorHash:hash(anchor),priorAt:anchorTime,openHour:grant.startHour,lastFinalized:proof.finalized,lastMetadataEvidence:null,partial:null};
const apply=(c,r)=>({nextBlock:r.lastBlock+1,priorHash:r.lastHash,priorAt:r.lastAt,openHour:c.openHour+r.bars.length*HOUR,partial:r.partial,
 lastFinalized:{number:r.finalizedBlock,hash:r.finalizedHash,parentHash:r.finalizedParentHash,timestamp:r.finalizedAt},lastMetadataEvidence:r.metadataEvidenceHash,
 lastHeader:r.slice.lastHeader,nextBoundary:r.slice.nextBoundary,cachedMetadata:r.slice.cachedMetadata,phase:r.slice.phase});
const guard=async()=>{};
const consume=async()=>true;
const event=(n,logIndex=0,price=2000)=>({address:pool,removed:false,blockNumber:qty(n),blockHash:hash(n),
 transactionHash:hash(n+1_000_000_000),transactionIndex:qty(0),logIndex:qty(logIndex),topics:[SWAP_TOPIC,hash(1),hash(2)],
 data:"0x"+[10n**18n,-BigInt(price)*10n**6n,2n**96n,123n,0n].map(word).join("")});

function fixture(clock,density=10,finalityClock=()=>clock()-20*60_000){
 let calls=0,metadataCalls=0;
 const rpc=async(m,p)=>{
  calls++;
  if(m==="eth_chainId")return qty(chain);
  if(m==="eth_getBlockByNumber"){
   if(p[0]==="latest"){metadataCalls++;return rpcHeader(atTime(clock()));}
   return rpcHeader(p[0]==="finalized"?atTime(finalityClock()):Number(BigInt(p[0])));
  }
  if(m==="eth_call"){
   assert.ok(p[1]?.requireCanonical);return p[0].to===id.factory?"0x"+pool.slice(2).padStart(64,"0"):"0x"+word(p[0].to===id.baseToken?18:6);
  }
  if(m==="eth_getLogs"){
   assert.deepEqual(p[0].topics,[SWAP_TOPIC]);assert.equal(p[0].address,pool);
   const first=Number(BigInt(p[0].fromBlock)),last=Number(BigInt(p[0].toBlock)),logs=[];
   for(let n=first;n<=last;n++)if(n%density===0)logs.push(event(n));
   assert.ok(last-first<policy.maxBlocks);
   return logs;
  }
  throw Error("unexpected RPC");
 };
 return {rpc,count:()=>calls,metadataCalls:()=>metadataCalls};
}
test("hour-bounded slice uses actual boundary headers and sampled canonical hashes, no synthetic swap time",async()=>{
 const clock=()=>epoch+2*HOUR,f=fixture(clock,5),first=anchor+17_000,last=first+4095;
 const chunk=await readFinalizedHourSlice(auth,policy,first,last,hash(first-1),f.rpc,guard,consume,clock);
 assert.equal(chunk.hourOpenAt,epoch);assert.equal(chunk.last.number,anchor+18_000);
 assert.equal(chunk.nextHourBoundary.number,anchor+18_001);
 assert.equal(chunk.nextHourBoundary.parentHash,chunk.last.hash);
 assert.equal(chunk.perSwapTimestamp,null);assert.ok(chunk.trades.length>0);assert.equal(chunk.sampled.length,2);
 assert.equal(chunk.trades.some(t=>Object.hasOwn(t,"time")),false);
 assert.equal(chunk.evidence,"finalized-hour-range-sampled-hashes");
 assert.ok(f.count()<=MAX_SLICE_CALLS);
 validateHourSlice(chunk,auth,policy,hash(first-1),clock());
 assert.throws(()=>validateHourSlice({...chunk,receipt:"0".repeat(64)},auth,policy,hash(first-1),clock()));
 assert.throws(()=>validateHourSlice({...chunk,first:{...chunk.first,timestamp:epoch-HOUR}},auth,policy,hash(first-1),clock()));
 assert.throws(()=>validateHourSlice({...chunk,trades:chunk.trades.map((t,i)=>i===0?{...t,time:epoch}:t)},auth,policy,hash(first-1),clock()));
 const prior=f.count(),next=chunk.last.number+1;
 const nextSlice=await readFinalizedHourSlice(auth,policy,next,next+4095,chunk.last.hash,f.rpc,guard,consume,clock,chunk.metadataObservation);
 assert.equal(nextSlice.hourOpenAt,epoch+HOUR);assert.equal(nextSlice.first.parentHash,chunk.last.hash);assert.equal(f.metadataCalls(),1);
 assert.ok(f.count()-prior<16);
});
test("rejects stale or inconsistent metadata, slot mismatch, unexpected predecessor and dishonest sampled hash",async()=>{
 const clock=()=>epoch+2*HOUR,f=fixture(clock,5),first=anchor+100,last=first+4095;
 await assert.rejects(readFinalizedHourSlice(auth,policy,first,last,hash(1),f.rpc,guard,consume,clock));
 await assert.rejects(readFinalizedHourSlice(auth,policy,first,last,hash(first-1),async(m,p)=>{
  if(m==="eth_getBlockByNumber"&&p[0]===qty(last))return {...rpcHeader(last),timestamp:qty((header(last).timestamp+2000)/1000)};
  return f.rpc(m,p);
 },guard,consume,clock));
 await assert.rejects(readFinalizedHourSlice(auth,policy,first,last,hash(first-1),async(m,p)=>{
  const got=await f.rpc(m,p);
  if(m==="eth_getLogs"&&got.length>2)got[1]={...got[1],blockHash:hash(1)};
  return got;
 },guard,consume,clock));
 const s=await readFinalizedHourSlice(auth,policy,first,last,hash(first-1),f.rpc,guard,consume,clock);
 assert.throws(()=>validateHourSlice({...s,metadataObservation:observation},auth,policy,hash(first-1),clock()));
});
test("rejects cumulative whole-second rounding drift and reused orphaned metadata",async()=>{
 const clock=()=>epoch+2*HOUR,f=fixture(clock,1),first=anchor+101,last=first+4;
 // Five sequential heights in one second: independently rounded adjacent
 // deltas of +1000ms each would pass, but no common 200ms phase exists.
 const drift=Array.from({length:5},(_,i)=>({...header(first+i),timestamp:header(first).timestamp+i*1000}));
 assert.throws(()=>validateBaseSlotPhase(drift));
 assert.doesNotThrow(()=>validateBaseSlotPhase(Array.from({length:5},(_,i)=>header(first+i))));
 const s=await readFinalizedHourSlice(auth,policy,first,last,hash(first-1),f.rpc,guard,consume,clock);
 const next=last+1,metadataHeight=s.metadataObservation.block.number;
 for(const failure of ["orphan","denied"]){
  let checked=0,refreshes=0;
  await assert.rejects(readFinalizedHourSlice(auth,policy,next,next+4,s.last.hash,async(m,p)=>{
   if(m==="eth_getBlockByNumber"&&p[0]==="latest")refreshes++;
   if(m==="eth_getBlockByNumber"&&p[0]===qty(metadataHeight)){
    checked++;if(failure==="denied")throw Error("HTTP 403");
    return {...rpcHeader(metadataHeight),hash:hash(99)};
   }
   return f.rpc(m,p);
  },guard,consume,clock,s.metadataObservation));
  assert.equal(checked,1);assert.equal(refreshes,0);
 }
});
test("dense cap shrinks a successful response; 403/429/timeout/body cap never triggers a retry",async()=>{
 const clock=()=>epoch+2*HOUR,f=fixture(clock,1),first=anchor+1,last=first+4095;
 let requests=0;
 const s=await readFinalizedHourSlice(auth,policy,first,last,hash(first-1),async(m,p)=>{
  if(m==="eth_getLogs")requests++;
  return f.rpc(m,p);
 },guard,consume,clock);
 assert.equal(s.last.number-first+1,512);assert.equal(s.trades.length,512);assert.equal(requests,4);
 for(const failure of ["HTTP 403","HTTP 429","timeout","response byte cap"]){
  let attempts=0;
  await assert.rejects(readFinalizedHourSlice(auth,policy,first,last,hash(first-1),async(m,p)=>{
   if(m==="eth_getLogs"){attempts++;throw Error(failure);}return f.rpc(m,p);
  },guard,consume,clock));
  assert.equal(attempts,1);
 }
});
test("24h plus six-hour catch-up stays inside hard 3000 calls in plausible 200ms, 0.2 logs/block mock",async(t)=>{
 // 30 hours of data after the proof are covered over a simulated 24h window.
 // Initial six-hour post-proof backlog is processed at current wall-clock,
 // later steady-state clock advances as each requested range finalizes.
 const target=anchor+30*18_000;
 let cursor=anchor,parent=hash(anchor),now=epoch+6*HOUR+20*60_000+1000,used=0,slices=0,metadata,closedBoundaryCount=0,tradeCount=0,maxSlice=0,peakBurst=0;
 const initialNow=now,rolling=[];
 const wall=()=>now,f=fixture(wall,5);
 while(cursor<target){
  const first=cursor+1,last=Math.min(target,first+4095);
  now=Math.max(now,header(last).timestamp+20*60_000+1000);
  // Reserve worst-case 40 calls before claiming a slice; defer claim until
  // there is enough space in the rolling five-minute (142-call) quota.
  while(true){
   while(rolling.length&&rolling[0]<=now-300_000)rolling.shift();
   if(rolling.length+MAX_SLICE_CALLS<=142)break;
   now=rolling[0]+300_000;
  }
  const before=used;
  const result=await readFinalizedHourSlice(auth,policy,first,last,parent,f.rpc,guard,async()=>{
   rolling.push(now);peakBurst=Math.max(peakBurst,rolling.length);
   return ++used<=3000&&rolling.length<=142;
  },wall,metadata);
  assert.equal(result.first.number,cursor+1);assert.equal(result.first.parentHash,parent);
  assert.equal(Math.floor(result.last.timestamp/HOUR)*HOUR,result.hourOpenAt);
  if(result.nextHourBoundary)closedBoundaryCount++;
  tradeCount+=result.trades.length;maxSlice=Math.max(maxSlice,used-before);
  cursor=result.last.number;parent=result.last.hash;metadata=result.metadataObservation;slices++;
 }
 assert.equal(cursor,target);assert.equal(tradeCount,108_000);assert.ok(used<=3000);
 assert.equal(used,f.count());assert.ok(maxSlice<=MAX_SLICE_CALLS);assert.ok(peakBurst<=142);assert.ok(now-initialNow<=24*HOUR);
 t.diagnostic(JSON.stringify({coveredHours:30,slices,calls:used,metadataRefreshes:f.metadataCalls(),closedBoundaryCount,trades:tradeCount,maxCallsPerSlice:maxSlice,peakRollingFiveMinutes:peakBurst,elapsedMs:now-initialNow}));
});

test("durable hour slice accumulation, restart, 30 hours catch-up and real rolling reservation",async(t)=>{
 let now=epoch+6*HOUR+20*60_000+1000,cursor=start,used=0,rolling=[],count=0,bars=[],peak=0;
 const initialNow=now,wall=()=>now,f=fixture(wall,5),target=anchor+30*18000;
 assert.equal(hourSliceCapacity({terms:grant,chunkBlocks:4096}),true);
 assert.equal(hourSliceCapacity({terms:{...grant,maxRequestsPerDay:2699},chunkBlocks:4096}),false);
 const take=async()=>{rolling.push(now);peak=Math.max(peak,rolling.length);return ++used<=3000&&rolling.length<=142;};
 while(cursor.nextBlock<=target){
   const first=cursor.nextBlock,last=Math.min(target,first+4095);
   now=Math.max(now,header(last).timestamp+20*60_000+1000);
   while(true){
     while(rolling.length&&rolling[0]<=now-300000)rolling.shift();
     if(rolling.length+41<=142)break;
     now=rolling[0]+300000;
   }
   await take();await f.rpc("eth_getBlockByNumber",["finalized",false]);
   if(count===3){
     const before=JSON.stringify(cursor);let logCalls=0;
     await assert.rejects(readFinalizedHourSlice({...grant,validUntil:auth.validUntil},policy,first,last,cursor.priorHash,async(m,p)=>{
       if(m==="eth_getLogs"){logCalls++;throw Error("Spot RPC rate limited");}return f.rpc(m,p);
     },guard,take,wall,cursor.cachedMetadata??undefined));
     assert.equal(logCalls,1);assert.equal(JSON.stringify(cursor),before);now+=900000;
     while(rolling.length&&rolling[0]<=now-300000)rolling.shift();
   }
   const slice=await readFinalizedHourSlice({...grant,validUntil:auth.validUntil},policy,first,last,cursor.priorHash,f.rpc,guard,take,wall,cursor.cachedMetadata??undefined),
     commit=advanceHourSlice(grant,auth.validUntil,cursor,slice,now);
   assert.equal(JSON.stringify(commit).includes("logIndex"),false);
   bars.push(...commit.bars);cursor=JSON.parse(JSON.stringify(apply(cursor,commit)));count++;if(cursor.nextBlock<=target)now+=60_000;
 }
 assert.equal(cursor.nextBlock,target+1);assert.equal(bars.length,28); // final hour waits actual next header
 assert.ok(bars.every((b,i)=>b.opensAt===grant.startHour+i*HOUR&&b.candle.trades===3600&&b.candle.open==="2000"));
 assert.ok(used<=2700&&peak<=142&&now-initialNow<=24*HOUR);
 t.diagnostic(JSON.stringify({count,sealed:bars.length,used,peak,elapsed:now-initialNow}));
});

test("hour slice diagnostic stages distinguish log, metadata and finality failures without data",async()=>{
 const clock=()=>epoch+2*HOUR,first=anchor+100,last=first+4095;
 for(const [method,expected] of [["eth_getLogs","swap_logs"],["eth_call","metadata"]]){
  const f=fixture(clock,5),phases=[];let denied=0;
  await assert.rejects(readFinalizedHourSlice(auth,policy,first,last,hash(first-1),async(m,p)=>{
    if(m===method){denied++;throw Error("private");}return f.rpc(m,p);
  },guard,consume,clock,undefined,p=>phases.push(p)));
  assert.equal(denied,1);assert.equal(phases.at(-1),expected);
 }
 const f=fixture(clock,5),phases=[];let heads=0;
 await assert.rejects(readFinalizedHourSlice(auth,policy,first,last,hash(first-1),async(m,p)=>{
  if(m==="eth_getBlockByNumber"&&p[0]==="finalized"&&++heads===2)throw Error("private");
  return f.rpc(m,p);
 },guard,consume,clock,undefined,p=>phases.push(p)));
 assert.equal(heads,2);assert.equal(phases.at(-1),"finalized_after_recheck");
});

test("stale finalized replicas reject before log reads and unchanged durable cursor later recovers",async t=>{
 const clock=()=>epoch+2*HOUR,f=fixture(clock,5);
 const first=await readFinalizedHourSlice(auth,policy,start.nextBlock,start.nextBlock+4095,start.priorHash,f.rpc,guard,consume,clock);
 const cursor=apply(start,advanceHourSlice(grant,auth.validUntil,start,first,clock())),saved=JSON.stringify(cursor),next=cursor.nextBlock,last=next+4095;
 const oldClock=()=>clock()-1000,old=fixture(oldClock,5),phases=[];
 // Internally coherent but stale replica read would pass adapter-alone checks.
 const staleSlice=await readFinalizedHourSlice(auth,policy,next,last,cursor.priorHash,old.rpc,guard,consume,clock);
 assert.ok(staleSlice.finalized.number<cursor.lastFinalized.number);
 assert.throws(()=>advanceHourSlice(grant,auth.validUntil,cursor,staleSlice,clock(),p=>phases.push(p)));
 assert.equal(phases.at(-1),"advance_finality");assert.equal(JSON.stringify(cursor),saved);
 // New adapter floor stops after chain identity + finalized head, no logs.
 const guarded=fixture(oldClock,5),early=[];
 await assert.rejects(readFinalizedHourSlice(auth,policy,next,last,cursor.priorHash,guarded.rpc,guard,consume,clock,undefined,p=>early.push(p),cursor.lastFinalized));
 assert.equal(early.at(-1),"slice_finality_floor");assert.equal(guarded.count(),2);assert.equal(JSON.stringify(cursor),saved);
 // A same-height conflicting header also fails without data requests.
 const conflicting=fixture(clock,5);
 await assert.rejects(readFinalizedHourSlice(auth,policy,next,last,cursor.priorHash,async(m,p)=>{
  const result=await conflicting.rpc(m,p);
  return m==="eth_getBlockByNumber"&&p[0]==="finalized"?{...result,hash:hash(1)}:result;
 },guard,consume,clock,undefined,p=>early.push(p),cursor.lastFinalized));
 assert.equal(early.at(-1),"slice_finality_floor");assert.equal(conflicting.count(),2);
 // A later correct replica can still commit the same untouched cursor.
 const recovered=fixture(clock,5);
 const healthy=await readFinalizedHourSlice(auth,policy,next,last,cursor.priorHash,recovered.rpc,guard,consume,clock,cursor.cachedMetadata,undefined,cursor.lastFinalized);
 assert.ok(advanceHourSlice(grant,auth.validUntil,cursor,healthy,clock()).lastBlock>=next);
 // Cumulative phase is a separate durable invariant, not a finality regression.
 const incompatible=cursor.phase[0]>0?[0,0]:[999,999];assert.notDeepEqual(incompatible,cursor.phase);
 assert.throws(()=>advanceHourSlice(grant,auth.validUntil,{...cursor,phase:incompatible},healthy,clock(),p=>phases.push(p)));
 assert.equal(phases.at(-1),"advance_cumulative_phase");

 // The scheduler's existing preliminary finalized read can stop even sooner.
 const {onchainSpotScheduler}=await import("../src/picks/intelligence/onchain/scheduler.ts");
 const logs=[];t.mock.method(console,"warn",(...args)=>logs.push(args));
 const ctl=new AbortController();let calls=0,consumed=0,slices=0,fails=[];
 const store={claim:async()=>({...cursor,id:"private",lease:"private",terms:grant,until:auth.validUntil,leaseUntil:clock()+60000,chunkBlocks:4096}),
  valid:async()=>true,consume:async()=>{consumed++;return true;},commit:async()=>assert.fail("stale commit"),defer:async()=>assert.fail("unexpected defer"),
  fail:async(_r,...args)=>{fails.push(args);return true;},close:async()=>{}};
 const runner=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},ctl.signal,store,()=>async()=>{calls++;return rpcHeader(cursor.lastFinalized.number-1);},
  undefined,clock,undefined,async()=>{slices++;throw Error("unexpected expensive slice");});
 await runner.poll();await runner.close();
 assert.equal(calls,1);assert.equal(consumed,1);assert.equal(slices,0);assert.deepEqual(fails,[[300000,false,false]]);
 assert.deepEqual(logs,[["onchain_spot_failure stage=finalized_head_regression"],["onchain_spot_failure category=evidence_rejected"]]);assert.equal(JSON.stringify(cursor),saved);
});

test("metadata ahead of first but behind second finalized header has distinct durable diagnosis",async()=>{
 const clock=()=>epoch+2*HOUR,f=fixture(clock,5),phases=[];
 const initial=atTime(clock()-10000),latest=atTime(clock()-5000),after=atTime(clock()-3000);
 let heads=0;
 const slice=await readFinalizedHourSlice(auth,policy,start.nextBlock,start.nextBlock+4095,start.priorHash,async(m,p)=>{
  if(m==="eth_getBlockByNumber"&&p[0]==="finalized")return rpcHeader(++heads===1?initial:after);
  if(m==="eth_getBlockByNumber"&&p[0]==="latest")return rpcHeader(latest);
  return f.rpc(m,p);
 },guard,consume,clock);
 assert.ok(slice.metadataObservation.block.number>=slice.finalized.number);
 assert.ok(slice.metadataObservation.block.number<slice.finalizedAfter.number);
 assert.throws(()=>advanceHourSlice(grant,auth.validUntil,start,slice,clock(),p=>phases.push(p)));
 assert.equal(phases.at(-1),"advance_metadata_finality");
});

test("finality recheck identifies end mismatch, head rollback, slot incoherence and final authorization",async()=>{
 const clock=()=>epoch+2*HOUR,first=anchor+100,last=first+4095;
 for(const [mode,expected] of [["end","end_header_recheck"],["rollback","finalized_after_recheck"],["phase","checked_slot_phase"],["guard","final_authorization"]]){
  const f=fixture(clock,5),phases=[];let ends=0,heads=0;
  await assert.rejects(readFinalizedHourSlice(auth,policy,first,last,hash(first-1),async(m,p)=>{
   const result=await f.rpc(m,p);
   if(m==="eth_getBlockByNumber"&&p[0]===qty(last)&&++ends===2&&mode==="end")return {...result,hash:hash(1)};
   if(m==="eth_getBlockByNumber"&&p[0]==="finalized"&&++heads===2){
    if(mode==="rollback")return rpcHeader(atTime(clock()-20*60_000)-1);
    if(mode==="phase")return {...result,timestamp:qty(Number(BigInt(result.timestamp))+3)};
   }
   return result;
  },async()=>{if(mode==="guard"&&phases.at(-1)==="final_authorization")throw Error("private");},consume,clock,undefined,p=>phases.push(p)));
  assert.equal(phases.at(-1),expected);
 }
});

test("near-head batching only defers structurally valid small ranges; boundary/full and stale paths stay strict",async t=>{
 const {onchainSpotScheduler,hourSliceProbeWait,qualifiedHourSliceProbe}=await import("../src/picks/intelligence/onchain/scheduler.ts");
 const clock=()=>epoch+3*HOUR,f=fixture(clock,32);
 const first=await readFinalizedHourSlice(auth,policy,start.nextBlock,start.nextBlock+4095,start.priorHash,f.rpc,guard,consume,clock);
 const cursor=apply(start,advanceHourSlice(grant,auth.validUntil,start,first,clock()));
 // Use a real internally consistent cursor near the observed finalized head.
 // A structurally valid new probe must satisfy the accepted prior finality.
 const tip=cursor.lastFinalized.number,job={...cursor,nextBlock:tip+1,priorHash:hash(tip),priorAt:header(tip).timestamp,lastHeader:header(tip),
  openHour:Math.floor(header(tip).timestamp/HOUR)*HOUR,terms:grant,id:"private",lease:"private",until:auth.validUntil,leaseUntil:clock()+60000,chunkBlocks:4096};
 assert.equal(hourSliceProbeWait(job,qualifiedHourSliceProbe(rpcHeader(tip+4096),clock())),0);
 assert.equal(hourSliceProbeWait({...job,openHour:Math.floor(header(tip).timestamp/HOUR)*HOUR-HOUR},qualifiedHourSliceProbe(rpcHeader(tip+1),clock())),0);
 const small=qualifiedHourSliceProbe(rpcHeader(tip+100),clock());
 assert.ok(hourSliceProbeWait(job,small)>=60000);
 assert.ok(hourSliceProbeWait(job,small)<=180000);
 assert.throws(()=>qualifiedHourSliceProbe({...rpcHeader(tip+1),hash:"private-invalid"},clock()));
 assert.throws(()=>qualifiedHourSliceProbe({...rpcHeader(tip+1),timestamp:qty(clock()/1000+1)},clock()));
 assert.throws(()=>hourSliceProbeWait(job,{...small,number:tip-1}));
 assert.throws(()=>hourSliceProbeWait(job,{...job.lastFinalized,hash:hash(1)}));
 assert.throws(()=>hourSliceProbeWait(job,{...small,timestamp:small.timestamp+5000}));

 const logs=[];t.mock.method(console,"warn",(...args)=>logs.push(args));
 for(const mode of ["small","no-new","full","seal","malformed","stale","conflicting-no-new"]){
  let now=clock(),calls=0,slices=0,deferred=0,failed=0,claims=0;
  const active={...job,...(mode==="seal"?{openHour:job.openHour-HOUR}:{}),...(mode==="stale"?{nextBlock:tip-10}:{}),leaseUntil:now+60000};
  const height=mode==="full"?tip+4096:mode==="no-new"||mode==="conflicting-no-new"?tip:mode==="stale"?tip-1:tip+100;
  const response=mode==="malformed"?{...rpcHeader(height),hash:"private-invalid"}:mode==="conflicting-no-new"?{...rpcHeader(height),hash:hash(1)}:rpcHeader(height);
  const store={claim:async()=>{claims++;return {...active,leaseUntil:now+60000};},valid:async()=>true,consume:async()=>true,
    defer:async()=>{deferred++;return true;},fail:async(_r,delay,shrink,terminal)=>{assert.deepEqual([delay,shrink,terminal],[300000,false,false]);failed++;return true;},close:async()=>{}};
  const runner=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},new AbortController().signal,store,
   ()=>async()=>{calls++;return response;},undefined,()=>now,undefined,async()=>{slices++;throw Error("simulated expensive slice");});
  await runner.poll();assert.equal(calls,1);
  if(mode==="small"){
   assert.equal(deferred,1);assert.equal(slices,0);now+=60000;await runner.poll();assert.equal(claims,1); // local pacing still in effect
  }else if(mode==="no-new"){
   assert.equal(deferred,1);assert.equal(slices,0);now+=60000;await runner.poll();assert.equal(claims,2); // unchanged cadence
  }else if(mode==="full"||mode==="seal")assert.equal(slices,1);
  else {assert.equal(failed,1);assert.equal(slices,0);}
  await runner.close();
 }
});

test("near-head pacing only follows successful defer with open deployment admission",async t=>{
 const {onchainSpotScheduler}=await import("../src/picks/intelligence/onchain/scheduler.ts");
 const initial=epoch+3*HOUR,seen=fixture(()=>initial,32);
 const slice=await readFinalizedHourSlice(auth,policy,start.nextBlock,start.nextBlock+4095,start.priorHash,seen.rpc,guard,consume,()=>initial);
 const cursor=apply(start,advanceHourSlice(grant,auth.validUntil,start,slice,initial));
 const tip=cursor.lastFinalized.number;
 const job={...cursor,nextBlock:tip+1,priorHash:hash(tip),priorAt:header(tip).timestamp,lastHeader:header(tip),
  openHour:Math.floor(header(tip).timestamp/HOUR)*HOUR,terms:grant,id:"fixture",lease:"fixture",until:auth.validUntil,chunkBlocks:4096};
 const logs=[];t.mock.method(console,"warn",(...args)=>logs.push(args));
 for(const mode of ["rejected","throw","closed"]){
  let now=initial,open=true,claims=0,failed=0,deferred=0,calls=0;
  const store={claim:async()=>{claims++;return {...job,leaseUntil:now+60000};},valid:async()=>true,consume:async()=>true,
   defer:async()=>{deferred++;if(mode==="throw")throw Error("private");if(mode==="closed")open=false;return mode!=="rejected";},
   fail:async(_r,...args)=>{assert.deepEqual(args,[300000,false,false]);failed++;return true;},close:async()=>{}};
  const runner=onchainSpotScheduler({TA_PROFILE:"gcp-loopback",TA_ONCHAIN_SPOT_PICKS:"1"},new AbortController().signal,store,
   ()=>async()=>{calls++;return rpcHeader(tip+100);},undefined,()=>now,undefined,async()=>assert.fail("unexpected slice"),async()=>open);
  await runner.poll();assert.equal(deferred,1);assert.equal(calls,1);
  assert.equal(failed,mode==="throw"?1:0);
  if(mode!=="throw")assert.deepEqual(logs,[]);
  else assert.deepEqual(logs.splice(0),[["onchain_spot_failure stage=defer"],["onchain_spot_failure category=storage_unavailable"]]);
  now+=60000;open=true;await runner.poll();assert.equal(claims,2); // no local hint after rejected/failed/closed defer
  await runner.close();logs.splice(0);
 }
});

test("24h representative six-minute finalized steps: old demand versus paced full-range scanner",async t=>{
 const {onchainSpotScheduler}=await import("../src/picks/intelligence/onchain/scheduler.ts");
 const initial=epoch+25*60_000,end=initial+24*HOUR;
 async function trial(batched,regressionEvery=9){
  let now=initial,due=initial,cursor=structuredClone(start),requests=0,peak=0,failures=0,commits=0,defers=0,sliceAttempts=0,quotaDenials=0;
  let rolling=[],sealed=[],sealLag=[],full=0,small=0,firstBudgetCross=null;
  const clock=()=>now,finalityClock=()=>epoch+Math.floor((now-20*60_000-epoch)/(6*60_000))*6*60_000;
  const f=fixture(clock,32,finalityClock);
  const mkRpc=()=>{let heads=0,regression=false;return async(m,p)=>{
    const result=await f.rpc(m,p);
    if(m==="eth_getBlockByNumber"&&p[0]==="finalized"){
     heads++;if(heads===2){sliceAttempts++;regression=sliceAttempts%regressionEvery===0;}
     // Inject a coherent but regressing second finalized head on every ninth
     // attempted slice, matching the class of observed intermittent failures.
     if(regression&&heads===3)return rpcHeader(Number(BigInt(result.number))-1);
    }
    return result;
  };};
  const lease=()=>({...cursor,id:"fixture",lease:"fixture",terms:grant,until:auth.validUntil,leaseUntil:now+75000,chunkBlocks:4096});
  const charge=async()=>{
   while(rolling.length&&rolling[0]<=now-300000)rolling.shift();
   if(batched&&(requests>=3000||rolling.length>=142)){quotaDenials++;return false;}
   requests++;rolling.push(now);peak=Math.max(peak,rolling.length);
   if(requests>3000&&firstBudgetCross===null)firstBudgetCross=now;
   return true;
  };
  const success=(r)=>{const size=r.lastBlock-r.firstBlock+1;size===4096?full++:small++;
   cursor=apply(cursor,r);commits++;due=now+60000;
   for(const b of r.bars){sealed.push(b);sealLag.push(now-b.opensAt-HOUR);}
   return true;
  };
  const fail=async(_r,delay)=>{failures++;due=now+delay;return true;};
  const defer=async()=>{defers++;due=now+60000;return true;};
  const store={claim:async()=>now>=due?lease():{},valid:async()=>true,consume:charge,commit:async(_r,r)=>success(r),fail,defer,close:async()=>{}};
  const runner=batched?onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},new AbortController().signal,store,mkRpc,undefined,clock):null;
  for(;now<end;now+=60000){
   if(runner){await runner.poll();continue;}
   if(now<due)continue;
   // Exact prior scheduling: one eligible probe/minute, no minimum range or
   // local defer pacing. Old demand intentionally uncapped to observe the
   // theoretical count beyond the hard cap (not permitted in production).
   const job=lease(),rpc=mkRpc();
   try{
    await charge();const head=await rpc("eth_getBlockByNumber",["finalized",false]),block=Number(BigInt(head.number));
    if(block<job.nextBlock){await defer();continue;}
    if(block<job.lastFinalized.number)throw Error("stale head");
    const slice=await readFinalizedHourSlice({...grant,validUntil:auth.validUntil},policy,job.nextBlock,Math.min(block,job.nextBlock+4095),
      job.priorHash,rpc,guard,charge,clock,job.cachedMetadata??undefined,undefined,job.lastFinalized);
    success(advanceHourSlice(grant,auth.validUntil,job,slice,clock()));
   }catch{await fail({},300000);}
  }
  await runner?.close();
  assert.equal(requests,f.count());assert.equal(quotaDenials,0);
  assert.ok(sealed.every((b,i)=>b.opensAt===grant.startHour+i*HOUR&&b.candle!==null));
  return {requests,peak,failures,commits,defers,sliceAttempts,full,small,firstBudgetCross,sealed:sealed.length,maxSealLagMs:Math.max(...sealLag),
    meanSealLagMs:Math.round(sealLag.reduce((a,b)=>a+b,0)/sealLag.length),cursorLagBlocks:atTime(finalityClock())-cursor.nextBlock+1,quotaDenials};
 }
 const old=await trial(false),batched=await trial(true),higherFailure=await trial(true,6);
 t.diagnostic(JSON.stringify({old,batched,higherFailure}));
 assert.ok(batched.requests<old.requests);assert.ok(batched.requests<=2700);
 assert.ok(batched.peak<=142);assert.ok(batched.sealed>=old.sealed-1);
 assert.ok(batched.maxSealLagMs<=35*60000);
 assert.ok(higherFailure.requests<=3000);
});

test("swap decode and trade validation diagnostic stages retain exact rejection constraints",async()=>{
 const clock=()=>epoch+2*HOUR,first=anchor+100,last=first+4095,n=first+10;
 const encode=(base,quote,sqrt=2n**96n,liquidity=123n,tick=0n)=>"0x"+[base,quote,sqrt,liquidity,tick].map(word).join("");
 const good=event(n);
 const cases=[
  ["swap_decode_scope",[{...good,removed:true}]],
  ["swap_decode_block_metadata",[{...good,transactionHash:"private-invalid"}]],
  ["swap_decode_topics",[{...good,topics:[SWAP_TOPIC,hash(1)]}]],
  ["swap_decode_abi",[{...good,data:"0x1234"}]],
  ["swap_decode_both_zero",[{...good,data:encode(0n,0n)}]],
  ["swap_decode_zero_side",[{...good,data:encode(1n,0n)}]],
  ["swap_decode_zero_side",[{...good,data:encode(0n,1n)}]],
  ["swap_decode_direction",[{...good,data:encode(1n,1n)}]],
  ["swap_decode_state",[{...good,data:encode(1n,-1n,0n)}]],
  ["swap_decode_price",[{...good,data:encode(2n**254n,-1n)}]], // positive rational rounds to zero
  ["swap_decode_price",[{...good,data:encode(1n,-(2n**254n))}]], // exceeds decimal bound
  ["swap_decode_log_index",[{...good,logIndex:"private-invalid"}]],
  ["swap_trade_range",[event(last+1)]],
  ["swap_trade_order",[good,good]],
  ["swap_trade_canonical_hash",[{...good,blockHash:hash(1)}]],
  ["swap_trade_block_hash",[event(n-1),good,{...event(n,1),blockHash:hash(1)},event(n+1)]],
 ];
 for(const [expected,logs] of cases){
  const f=fixture(clock,5),phases=[];let logCalls=0;
  await assert.rejects(readFinalizedHourSlice(auth,policy,first,last,hash(first-1),async(m,p)=>{
   const result=await f.rpc(m,p);
   if(m==="eth_getLogs"){logCalls++;return logs;}
   return result;
  },guard,consume,clock,undefined,p=>phases.push(p)));
  assert.equal(phases.at(-1),expected);assert.equal(logCalls,1);
 }
 // No progress/UI observation from a rejected event and no change to valid output.
 const f=fixture(clock,5);
 const plain=await readFinalizedHourSlice(auth,policy,first,last,hash(first-1),f.rpc,guard,consume,clock);
 const diagnostic=await readFinalizedHourSlice(auth,policy,first,last,hash(first-1),f.rpc,guard,consume,clock,undefined,()=>{});
 assert.deepEqual(plain,diagnostic);
});

test("deterministic zero-sided fixture never skips event or advances cursor, emits only static category",async t=>{
 const {onchainSpotScheduler}=await import("../src/picks/intelligence/onchain/scheduler.ts");
 const initial=epoch+2*HOUR,logs=[];t.mock.method(console,"warn",(...args)=>logs.push(args));
 let now=initial,due=initial,failures=0,commits=0,logReads=0,total=0;
 const saved=JSON.stringify(start),clock=()=>now;
 const store={claim:async()=>now>=due?{...start,id:"private",lease:"private",terms:grant,until:auth.validUntil,leaseUntil:now+60000,chunkBlocks:4096}:{},
  valid:async()=>true,consume:async()=>true,commit:async()=>{commits++;return true;},defer:async()=>assert.fail("unexpected defer"),
  fail:async(_r,...args)=>{assert.deepEqual(args,[300000,false,false]);failures++;due=now+300000;return true;},close:async()=>{}};
 const scheduler=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},new AbortController().signal,store,()=>{
  const f=fixture(clock,5);
  return async(m,p)=>{total++;const result=await f.rpc(m,p);
   if(m==="eth_getLogs"){logReads++;return [{...event(start.nextBlock+1),data:"0x"+[1n,0n,2n**96n,123n,0n].map(word).join("")}];}
   return result;};
 },undefined,clock);
 for(let i=0;i<3;i++){await scheduler.poll();now+=300000;}
 await scheduler.close();
 assert.equal(failures,3);assert.equal(commits,0);assert.equal(logReads,3);assert.equal(total,18);assert.equal(JSON.stringify(start),saved);
 assert.deepEqual(logs,Array.from({length:3},()=>[["onchain_spot_failure stage=swap_decode_zero_side"],["onchain_spot_failure category=evidence_rejected"]]).flat());
});

import {decodePoolSwapEventV2,validatePoolSwapEventV2,decodePoolSwapLog} from "../src/marketData/onchain/uniswapV3.ts";
import {hourSliceVersionV2,hourSlicePolicyDigestV2,readFinalizedHourSliceV2,validateHourSliceV2} from "../src/marketData/onchain/hourSlice.ts";
import {advanceHourSliceV2} from "../src/picks/intelligence/onchain/ingestion.ts";
const p2={...policy,version:hourSliceVersionV2,nonpriceSemantics:"pool-positive-input-or-zero-deltas.1"};
const g2={...grant,wireMode:hourSliceVersionV2,hourSlicePolicy:p2,hourSlicePolicyHash:hourSlicePolicyDigestV2(p2)};
const a2={...g2,validUntil:auth.validUntil};
const deltas=(n,a,b,i=0)=>({...event(n,i),data:"0x"+[a,b,2n**96n,123n,0n].map(word).join("")});
test("explicit v2 zero-side classification preserves signed evidence, v1 unchanged",()=>{
 for(const [a,b,kind] of [[1n,0n,"positive_input_zero_output"],[0n,1n,"positive_input_zero_output"],[0n,0n,"zero_deltas"]]){
  const raw=deltas(anchor+1,a,b),v=decodePoolSwapEventV2(raw,pool,chain);
  assert.equal(v.disposition,kind);assert.equal(v.price,null);assert.equal(v.baseDeltaAtoms,String(a));assert.equal(v.quoteDeltaAtoms,String(b));
  assert.throws(()=>decodePoolSwapLog(raw,pool,chain));assert.throws(()=>validatePoolSwapEventV2({...v,price:"1"}));
 }
 for(const [a,b] of [[-1n,0n],[0n,-1n],[1n,1n],[-1n,-1n]])assert.throws(()=>decodePoolSwapEventV2(deltas(anchor+1,a,b),pool,chain));
 const priced=decodePoolSwapEventV2(event(anchor+1),pool,chain);assert.equal(priced.disposition,"priced");assert.equal(priced.price,decodePoolSwapLog(event(anchor+1),pool,chain).price);
});
test("v2 receipt retains sampled nonprice events; cross-version and altered event fail closed",async()=>{
 const clock=()=>epoch+2*HOUR,f=fixture(clock),first=anchor+101,last=first+4095;
 const rpc=async(m,p)=>m==="eth_getLogs"?[deltas(first+1,0n,1n),event(first+2),deltas(first+3,0n,0n)]:f.rpc(m,p);
 const s=await readFinalizedHourSliceV2(a2,p2,first,last,hash(first-1),rpc,guard,consume,clock);
 assert.equal(s.events.length,3);assert.equal(s.evidence,"finalized-hour-range-all-events");assert.equal(s.sampled.length,2);
 validateHourSliceV2(s,a2,p2,hash(first-1),clock());
 assert.throws(()=>validateHourSlice(s,a2,policy,hash(first-1),clock()));
 assert.throws(()=>validateHourSliceV2({...s,events:s.events.map((e,i)=>i?e:{...e,quoteDeltaAtoms:"2"})},a2,p2,hash(first-1),clock()));
 assert.throws(()=>validateHourSliceV2({...s,events:s.events.slice(1)},a2,p2,hash(first-1),clock()));
 await assert.rejects(readFinalizedHourSliceV2(auth,p2,first,last,hash(first-1),rpc,guard,consume,clock));
 let legacyReads=0;
 await assert.rejects(readFinalizedHourSlice(a2,policy,first,last,hash(first-1),async(m,p)=>{legacyReads++;return f.rpc(m,p);},guard,consume,clock));
 assert.equal(legacyReads,0);
});
test("v2 accumulator restart and all-zero hour stays missing; priced hours exclude nonprice deltas",async()=>{
 const clock=()=>epoch+4*HOUR,f=fixture(clock,32),last=anchor+3*18000+1;
 const rpc=async(m,p)=>{
  const r=await f.rpc(m,p);if(m!=="eth_getLogs")return r;
  return r.map((e,i)=>header(Number(BigInt(e.blockNumber))).timestamp<g2.startHour+HOUR?deltas(Number(BigInt(e.blockNumber)),1n,0n):i%3===0?deltas(Number(BigInt(e.blockNumber)),0n,0n):e);
 };
 let c=start;const sealed=[];
 for(let i=0;c.nextBlock<=last;i++){
  assert.ok(i<30);const s=await readFinalizedHourSliceV2(a2,p2,c.nextBlock,Math.min(last,c.nextBlock+4095),c.priorHash,rpc,guard,consume,clock,c.cachedMetadata??undefined,()=>{},c.lastFinalized);
  const r=advanceHourSliceV2(g2,a2.validUntil,c,s,clock());assert.equal(r.slice.version,hourSliceVersionV2);
  assert.ok(!JSON.stringify(r).includes("baseDeltaAtoms"));sealed.push(...r.bars);
  if(c.partial){const {eventCount,...bad}=c.partial;assert.throws(()=>advanceHourSliceV2(g2,a2.validUntil,{...c,partial:bad},s,clock()));}
  c=JSON.parse(JSON.stringify(apply(c,r)));
 }
 assert.equal(sealed.length,2);assert.equal(sealed[0].candle,null);assert.ok(sealed[0].eventAudit.eventCount>0);assert.equal(sealed[0].eventAudit.pricedCount,0);
 assert.equal(sealed[0].eventAudit.positiveInputZeroOutputCount,sealed[0].eventAudit.eventCount);assert.equal(sealed[0].eventAudit.receipt,sealed[0].proof);
 assert.ok(sealed[1].eventAudit.zeroDeltasCount>0);assert.equal(sealed[1].candle.trades,sealed[1].eventAudit.pricedCount);assert.equal(sealed[1].candle.volume,String(sealed[1].candle.trades));
});
test("v2 all-event mock 30h/24h catch-up respects request cap and rolling reserve",async(t)=>{
 let now=epoch+6*HOUR+20*60_000+1000,cursor=start,used=0,rolling=[],count=0,bars=[],peak=0;
 const initial=now,wall=()=>now,f=fixture(wall,5),target=anchor+30*18000;
 const rpc=async(m,p)=>{const r=await f.rpc(m,p);return m==="eth_getLogs"?r.map((e,i)=>i%10===0?deltas(Number(BigInt(e.blockNumber)),0n,0n):i%10===1?deltas(Number(BigInt(e.blockNumber)),1n,0n):e):r;};
 const take=async()=>{rolling.push(now);peak=Math.max(peak,rolling.length);return ++used<=3000&&rolling.length<=142;};
 assert.equal(hourSliceCapacity({terms:g2,chunkBlocks:4096}),true);
 while(cursor.nextBlock<=target){
  const first=cursor.nextBlock,last=Math.min(target,first+4095);now=Math.max(now,header(last).timestamp+20*60_000+1000);
  while(true){while(rolling.length&&rolling[0]<=now-300000)rolling.shift();if(rolling.length+41<=142)break;now=rolling[0]+300000;}
  await take();await rpc("eth_getBlockByNumber",["finalized",false]);
  if(count===3){await assert.rejects(readFinalizedHourSliceV2(a2,p2,first,last,cursor.priorHash,async(m,p)=>{if(m==="eth_getLogs")throw Error("Spot RPC rate limited");return rpc(m,p);},guard,take,wall,cursor.cachedMetadata??undefined));now+=900000;while(rolling.length&&rolling[0]<=now-300000)rolling.shift();}
  const slice=await readFinalizedHourSliceV2(a2,p2,first,last,cursor.priorHash,rpc,guard,take,wall,cursor.cachedMetadata??undefined),commit=advanceHourSliceV2(g2,a2.validUntil,cursor,slice,now);
  bars.push(...commit.bars);cursor=JSON.parse(JSON.stringify(apply(cursor,commit)));count++;if(cursor.nextBlock<=target)now+=60000;
 }
 assert.equal(cursor.nextBlock,target+1);assert.equal(bars.length,28);assert.ok(bars.every(b=>b.eventAudit.eventCount===3600&&b.eventAudit.pricedCount<3600&&b.candle.trades===b.eventAudit.pricedCount));
 assert.equal(used,2251);assert.equal(peak,71);assert.ok(now-initial<=24*HOUR);
 t.diagnostic(JSON.stringify({count,sealed:bars.length,used,peak,elapsed:now-initial}));
});
