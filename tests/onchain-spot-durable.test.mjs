import test from "node:test";
import assert from "node:assert/strict";
import {spotSourceIdentity} from "../src/marketData/onchain/uniswapV3.ts";
import {advanceSpotCursor} from "../src/picks/intelligence/onchain/ingestion.ts";
import {onchainSpotScheduler} from "../src/picks/intelligence/onchain/scheduler.ts";
const H=3600000,from=1800000000000,now=from+3*H;
const hash=n=>"0x"+BigInt(n).toString(16).padStart(64,"0");
const terms={chainId:8453,pool:"0xd0b53d9277642d899df5c87a3966a349a798f224",identity:spotSourceIdentity(8453,"0xd0b53d9277642d899df5c87a3966a349a798f224"),
 termsEvidenceHash:"2".repeat(64),poolEvidenceHash:"3".repeat(64),budgetEvidenceHash:"4".repeat(64),
 anchorEvidenceHash:"5".repeat(64),anchorBlock:0,anchorHash:hash(0),anchorAt:from-2000,startHour:from,
 endpoint:"base-publicnode-keyless.1",maxRequestsPer5m:100,maxRequestsPerDay:1000,
 reviewedAt:now-1,automatedRead:true,derivedDisplay:true,internalRetention:true,authenticatedAudience:true,completenessReviewed:true};
const header=(n,t)=>({number:n,hash:hash(n),parentHash:hash(n-1),timestamp:t});
const swap=(block,time,price,index=0)=>({block,blockHash:hash(block),time,price:String(price),logIndex:index,baseAtoms:"1000000000000000000",quoteAtoms:String(BigInt(price)*1000000n)});
const chunk=(a,b,swaps=[])=>({identity:terms.identity,chainId:terms.chainId,pool:terms.pool,termsEvidenceHash:terms.termsEvidenceHash,
 poolEvidenceHash:terms.poolEvidenceHash,first:header(...a),last:header(...b),finalized:header(99,now-1000),receivedAt:now,swaps});
const start={nextBlock:1,priorHash:hash(0),priorAt:from-2000,openHour:from,partial:null};
const apply=(cursor,c)=>({nextBlock:c.lastBlock+1,priorHash:c.lastHash,priorAt:c.lastAt,
 openHour:cursor.openHour+c.bars.length*H,partial:c.partial});
test("adjacent finalized chunks produce deterministic sealed bars and missing hours without persisting swaps",()=>{
 const a=chunk([1,from-1000],[3,from+1000],[swap(3,from+1000,2100)]);
 const first=advanceSpotCursor(terms,start,a,now);assert.equal(first.bars.length,0);assert.equal(first.partial.trades,1);
 assert.ok(!JSON.stringify(first).includes("logIndex"));
 const b=chunk([4,from+2000],[8,from+2*H],[swap(4,from+2000,1900),swap(5,from+3000,2200)]);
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
 const c=chunk([1,from-1000],[2,from-500]);
 assert.equal(advanceSpotCursor(terms,start,c,now).partial,null);
 assert.throws(()=>advanceSpotCursor(terms,{...start,priorAt:from},c,now));
 assert.throws(()=>advanceSpotCursor(terms,start,{...c,poolEvidenceHash:"a".repeat(64)},now));
});
const lease={...start,terms,id:"a",lease:"b",until:now+H,leaseUntil:now+60000,chunkBlocks:16};
function mockStore(overrides={}){
 const events=[];
 const store={claim:async()=>{events.push("claim");return lease;},valid:async()=>true,consume:async()=>true,
 commit:async()=>{events.push("commit");return true;},fail:async(_r,delay,shrink,terminal)=>{events.push(["fail",delay,shrink,terminal]);return true;},
 defer:async()=>{events.push("defer");return true;},close:async()=>{},...overrides};
 return {events,store};
}
test("disabled/empty grant/revoked/budget denied never construct or call network",async()=>{
 const make=()=>{throw Error("must not construct");};
 const controller=new AbortController();
 let claims=0;
 const disabled=mockStore({claim:async()=>{claims++;return lease;}});
 const s=onchainSpotScheduler({},controller.signal,disabled.store,make,undefined,()=>now);
 assert.equal(s.poll(),undefined);await s.close();assert.equal(claims,0);
 const empty=mockStore({claim:async()=>({})});let factory=0;
 const s2=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},controller.signal,empty.store,()=>{factory++;return make();},undefined,()=>now);
 await s2.poll();await s2.close();assert.equal(factory,0);
 const rejected=mockStore({valid:async()=>false});
 const s3=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},controller.signal,rejected.store,()=>{factory++;return make();},undefined,()=>now);
 await s3.poll();await s3.close();assert.equal(factory,0);
 const denied=mockStore({consume:async()=>false});let calls=0;
 const s4=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},controller.signal,denied.store,()=>async()=>{calls++;throw Error("unexpected");},undefined,()=>now);
 await s4.poll();await s4.close();assert.equal(calls,0);assert.deepEqual(denied.events.at(-1),["fail",300000,false,false]);
});
test("scheduler commits bounded contiguous chunk, coalesces calls, and defers if finalized head not advanced",async()=>{
 const controller=new AbortController(),m=mockStore();
 const c=chunk([1,from-1000],[8,from+2*H]);
 let reads=0;
 const scheduler=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},controller.signal,m.store,()=>async()=>({number:"0x8"}),
 async(_a,first,last,_rpc,guard,consume)=>{reads++;assert.equal(first,1);assert.equal(last,8);await guard();assert.equal(await consume(),true);return c;},()=>now);
 const a=scheduler.poll(),b=scheduler.poll();assert.equal(a,b);await a;assert.equal(reads,1);assert.deepEqual(m.events,["claim","commit"]);await scheduler.close();
 const wait=mockStore(),s2=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},controller.signal,wait.store,()=>async()=>({number:"0x0"}),undefined,()=>now);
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
   },()=>now);
  await sched.poll();assert.deepEqual(m.events.at(-1),["fail",300000,chunkBlocks>16,chunkBlocks===16]);await sched.close();
 }
});
