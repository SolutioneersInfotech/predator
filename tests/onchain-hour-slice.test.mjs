import {test} from "node:test";
import assert from "node:assert/strict";
import {spotIdentity,SWAP_TOPIC,HOUR} from "../src/marketData/onchain/uniswapV3.ts";
import {canonicalBasePool,prospectivePoolVersion,prospectiveObservationDigest,confirmProspectivePool,compoundProspectiveEvidence} from "../src/marketData/onchain/prospectivePool.ts";
import {hourSliceVersion,readFinalizedHourSlice,validateHourSlice,validateBaseSlotPhase,MAX_SLICE_CALLS} from "../src/marketData/onchain/hourSlice.ts";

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
const guard=async()=>{};
const consume=async()=>true;
const event=(n,logIndex=0,price=2000)=>({address:pool,removed:false,blockNumber:qty(n),blockHash:hash(n),
 transactionHash:hash(n+1_000_000_000),transactionIndex:qty(0),logIndex:qty(logIndex),topics:[SWAP_TOPIC,hash(1),hash(2)],
 data:"0x"+[10n**18n,-BigInt(price)*10n**6n,2n**96n,123n,0n].map(word).join("")});

function fixture(clock,density=10){
 let calls=0,metadataCalls=0;
 const rpc=async(m,p)=>{
  calls++;
  if(m==="eth_chainId")return qty(chain);
  if(m==="eth_getBlockByNumber"){
   if(p[0]==="latest"){metadataCalls++;return rpcHeader(atTime(clock()));}
   return rpcHeader(p[0]==="finalized"?atTime(clock()-20*60_000):Number(BigInt(p[0])));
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
