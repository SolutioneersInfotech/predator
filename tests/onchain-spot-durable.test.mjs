import test from "node:test";
import assert from "node:assert/strict";
import {spotSourceIdentity} from "../src/marketData/onchain/uniswapV3.ts";
import {advanceSpotCursor,qualifySpotGrant} from "../src/picks/intelligence/onchain/ingestion.ts";
import {onchainSpotScheduler} from "../src/picks/intelligence/onchain/scheduler.ts";
const H=3600000,from=1800000000000,now=from+3*H;
import {fixtureTerms,initialCursor,pool,hash,header,meta} from "./fixtures/onchain-prospective.mjs";
const terms=fixtureTerms(from);
const swap=(block,time,price,index=0)=>({block,blockHash:hash(block),time,price:String(price),logIndex:index,baseAtoms:"1000000000000000000",quoteAtoms:String(BigInt(price)*1000000n)});
const chunk=(a,b,swaps=[])=>({identity:terms.identity,chainId:terms.chainId,pool:terms.pool,termsEvidenceHash:terms.termsEvidenceHash,
 poolEvidenceHash:terms.poolEvidenceHash,first:header(...a),last:header(...b),finalized:header(99,now-1000),receivedAt:now,swaps,
 metadataObservation:meta(header(100,now-1000),now)});
const start=initialCursor(terms);
const apply=(cursor,c)=>({nextBlock:c.lastBlock+1,priorHash:c.lastHash,priorAt:c.lastAt,
 openHour:cursor.openHour+c.bars.length*H,partial:c.partial,lastFinalized:{number:c.finalizedBlock,hash:c.finalizedHash,parentHash:c.finalizedParentHash,timestamp:c.finalizedAt},
 lastMetadataEvidence:c.metadataEvidenceHash});
const fixtureCapacity=()=>true;
test("adjacent finalized chunks produce deterministic sealed bars and missing hours without persisting swaps",()=>{
 const a=chunk([2,from-1000],[4,from+1000],[swap(4,from+1000,2100)]);
 const first=advanceSpotCursor(terms,start,a,now);assert.equal(first.bars.length,0);assert.equal(first.partial.trades,1);
 assert.ok(!JSON.stringify(first).includes("logIndex"));
 const b=chunk([5,from+2000],[9,from+2*H],[swap(5,from+2000,1900),swap(6,from+3000,2200)]);
 const next=apply(start,first),second=advanceSpotCursor(terms,next,b,now);
 assert.deepEqual(second,advanceSpotCursor(terms,next,b,now));
 assert.equal(second.bars.length,2);assert.equal(second.bars[1].candle,null);
 assert.deepEqual(Object.fromEntries(["open","high","low","close","volume","quoteVolume","trades","quote"].map(k=>[k,second.bars[0].candle[k]])),
 {open:"2100",high:"2200",low:"1900",close:"2200",volume:"3",quoteVolume:"6200",trades:3,quote:"USDC"});
 assert.equal(second.partial.opensAt,from+2*H);
 assert.throws(()=>advanceSpotCursor(terms,next,{...b,first:{...b.first,parentHash:hash(0)}},now));
 assert.throws(()=>advanceSpotCursor(terms,next,{...b,termsEvidenceHash:"5".repeat(64)},now));
 assert.throws(()=>advanceSpotCursor(terms,next,{...b,swaps:[{...b.swaps[0],quoteAtoms:"1"}]},now));
 assert.throws(()=>advanceSpotCursor(terms,apply(next,second),b,now));
});
test("warmup requires a genuine preceding block and rejects changed pool proof",()=>{
 const c=chunk([2,from-1000],[3,from-1000]);
 assert.equal(advanceSpotCursor(terms,start,c,now).partial,null);
 assert.throws(()=>advanceSpotCursor(terms,{...start,priorAt:from},c,now));
 assert.throws(()=>advanceSpotCursor(terms,start,{...c,poolEvidenceHash:"a".repeat(64)},now));
});
const lease={...start,terms,id:"a",lease:"b",until:now+H,leaseUntil:now+60000,chunkBlocks:16};
function mockStore(overrides={}){
 const events=[];
 const store={claim:async()=>{events.push("claim");return lease;},valid:async()=>true,consume:async()=>true,
 commit:async()=>{events.push("commit");return true;},fail:async(_r,delay,shrink,terminal)=>{events.push(["fail",delay,shrink,terminal]);return true;},
 defer:async()=>{events.push("defer");return true;},blockCapacity:async()=>{events.push("capacity");return true;},close:async()=>{},...overrides};
 return {events,store};
}
test("disabled/empty grant/revoked/budget denied never construct or call network",async()=>{
 const make=()=>{throw Error("must not construct");};
 const controller=new AbortController();
 let claims=0;
 const disabled=mockStore({claim:async()=>{claims++;return lease;}});
 const s=onchainSpotScheduler({},controller.signal,disabled.store,make,undefined,()=>now,fixtureCapacity);
 assert.equal(s.poll(),undefined);await s.close();assert.equal(claims,0);
 const empty=mockStore({claim:async()=>({})});let factory=0;
 const s2=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},controller.signal,empty.store,()=>{factory++;return make();},undefined,()=>now,fixtureCapacity);
 await s2.poll();await s2.close();assert.equal(factory,0);
 const rejected=mockStore({valid:async()=>false});
 const s3=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},controller.signal,rejected.store,()=>{factory++;return make();},undefined,()=>now,fixtureCapacity);
 await s3.poll();await s3.close();assert.equal(factory,0);
 const denied=mockStore({consume:async()=>false});let calls=0;
 const s4=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},controller.signal,denied.store,()=>async()=>{calls++;throw Error("unexpected");},undefined,()=>now,fixtureCapacity);
 await s4.poll();await s4.close();assert.equal(calls,0);assert.deepEqual(denied.events.at(-1),["fail",300000,false,false]);
});
test("scheduler commits bounded contiguous chunk, coalesces calls, and defers if finalized head not advanced",async()=>{
 const controller=new AbortController(),m=mockStore();
 const c=chunk([2,from-1000],[8,from+2*H]);
 let reads=0;
 const scheduler=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},controller.signal,m.store,()=>async()=>({number:"0x8"}),
 async(_a,first,last,_rpc,guard,consume)=>{reads++;assert.equal(first,2);assert.equal(last,8);await guard();assert.equal(await consume(),true);return c;},()=>now,fixtureCapacity);
 const a=scheduler.poll(),b=scheduler.poll();assert.equal(a,b);await a;assert.equal(reads,1);assert.deepEqual(m.events,["claim","commit"]);await scheduler.close();
 const wait=mockStore(),s2=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},controller.signal,wait.store,()=>async()=>({number:"0x0"}),undefined,()=>now,fixtureCapacity);
 await s2.poll();await s2.close();assert.deepEqual(wait.events,["claim","defer"]);
});

test("budget exhausted by this claim shrinks range, minimum range becomes explicitly blocked",async()=>{
 for(const chunkBlocks of [64,16]){
  const l={...lease,chunkBlocks,terms:{...terms,maxRequestsPer5m:16,maxRequestsPerDay:20}};
  let used=0;
  const m=mockStore({claim:async()=>l,consume:async()=>used++<16});
  const ctl=new AbortController(),sched=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},ctl.signal,m.store,
   ()=>async()=>({number:"0x63"}),async(_a,_f,_l,_rpc,_guard,consume)=>{
    while(await consume()){};throw Error("budget unavailable");
   },()=>now,fixtureCapacity);
  await sched.poll();assert.deepEqual(m.events.at(-1),["fail",300000,chunkBlocks>16,chunkBlocks===16]);await sched.close();
 }
});

test("real Base cadence exceeds existing cap even with zero swap-block calls; admission blocks before RPC",async()=>{
 const {prospectiveDailyCapacity}=await import("../src/picks/intelligence/onchain/scheduler.ts");
 assert.deepEqual(prospectiveDailyCapacity(3000),{blocksPerDay:432000,claimsPerDay:422,minimumRequestsPerDay:5486,feasible:false});
 assert.equal(5486+Math.round(432000*0.01),9806);
 const ctl=new AbortController(),m=mockStore();let networks=0;
 const scheduler=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},ctl.signal,m.store,()=>{networks++;throw Error("unexpected source");},undefined,()=>now);
 await scheduler.poll();await scheduler.close();assert.deepEqual(m.events,["claim","capacity"]);assert.equal(networks,0);
});
test("prospective mode rejects missing metadata, stale valid observation substitution, and changed finality",()=>{
 const c=chunk([2,from-1000],[8,from+2*H]);
 assert.throws(()=>advanceSpotCursor(terms,start,{...c,metadataObservation:undefined},now));
 const stale=meta(header(90,now-2000),now-1000);
 assert.throws(()=>advanceSpotCursor(terms,start,{...c,metadataObservation:stale},now));
 const valid=advanceSpotCursor(terms,start,c,now);
 assert.equal(valid.metadataEvidenceHash,c.metadataObservation.evidenceHash);
 assert.throws(()=>qualifySpotGrant({...terms,proofMode:"pool-created.1"},now+H,now)); // durable mode validated before reads
});

test("GCP deployment gate unavailable/closed blocks claim, transport and every further guarded source read",async()=>{
 const ctl=new AbortController(),env={TA_PROFILE:"gcp-loopback",TA_ONCHAIN_SPOT_PICKS:"1"};
 for(const admission of [undefined,async()=>false,async()=>{throw Error("unavailable gate");}]){
   const m=mockStore();let constructed=0;
   const runner=onchainSpotScheduler(env,ctl.signal,m.store,()=>{constructed++;throw Error("unexpected RPC");},undefined,()=>now,fixtureCapacity,undefined,admission);
   await runner.poll();assert.equal(constructed,0);assert.deepEqual(m.events,[]);await runner.close();
 }
 // Gate closes while claiming, before transport, or after construction but
 // before quota/guarded request. Defer lease rather than mark provider failure.
 for(const denyOn of [2,3,5]){
   const m=mockStore();let calls=0,constructed=0,checks=0;
   const runner=onchainSpotScheduler(env,ctl.signal,m.store,()=>{constructed++;return async()=>{calls++;throw Error("unexpected RPC");};},
     undefined,()=>now,fixtureCapacity,undefined,async()=>++checks<denyOn);
   await runner.poll();assert.equal(calls,0);assert.equal(constructed,denyOn===5?1:0);
   assert.deepEqual(m.events,["claim","defer"]);await runner.close();
 }
});

test("scheduler emits only fixed diagnostic stage/category, retaining backoff and no planned-gate warning",async t=>{
 const logs=[];t.mock.method(console,"warn",(...args)=>logs.push(args));
 const ctl=new AbortController(),env={TA_ONCHAIN_SPOT_PICKS:"1",TA_PROFILE:"gcp-loopback"};
 const {SpotRpcError}=await import("../src/marketData/onchain/publicNode.ts");
 for(const [error,category,delay] of [[new SpotRpcError("access_denied","PRIVATE payload user hash 0x123"),"access_denied",300000],[new SpotRpcError("rate_limited","Spot RPC rate limited"),"rate_limited",900000],[new Error("PRIVATE payload user hash 0x123"),"evidence_rejected",300000]]){
   const m=mockStore(),s=onchainSpotScheduler(env,ctl.signal,m.store,()=>async()=>{throw error;},undefined,()=>now,fixtureCapacity,undefined,async()=>true);
   await s.poll();await s.close();
   assert.deepEqual(logs.splice(0),[["onchain_spot_failure stage=finalized_head"],["onchain_spot_failure category="+category]]);
   assert.deepEqual(m.events.at(-1),["fail",delay,false,false]);
 }
 const m=mockStore({consume:async()=>false}),s=onchainSpotScheduler(env,ctl.signal,m.store,()=>async()=>{throw Error("must not call");},undefined,()=>now,fixtureCapacity,undefined,async()=>true);
 await s.poll();await s.close();assert.deepEqual(logs.splice(0),[["onchain_spot_failure stage=finalized_head"],["onchain_spot_failure category=budget_denied"]]);
 const closed=mockStore(),noReads=onchainSpotScheduler(env,ctl.signal,closed.store,()=>{throw Error("must not call");},undefined,()=>now,fixtureCapacity,undefined,async()=>false);
 await noReads.poll();await noReads.close();assert.deepEqual(closed.events,[]);assert.deepEqual(logs,[]);
 let checks=0;const gated=mockStore(),defer=onchainSpotScheduler(env,ctl.signal,gated.store,()=>{throw Error("must not call");},undefined,()=>now,fixtureCapacity,undefined,async()=>++checks<2);
 await defer.poll();await defer.close();assert.deepEqual(gated.events,["claim","defer"]);assert.deepEqual(logs,[]);
});
