import test from "node:test";
import express from "express";
import {once} from "node:events";
import {spotBoardRouter} from "../src/picks/intelligence/onchain/router.ts";
import {SpotBoardBusy} from "../src/picks/intelligence/onchain/evaluationStore.ts";
import assert from "node:assert/strict";
import {spotSourceIdentity} from "../src/marketData/onchain/uniswapV3.ts";
import {disabledSpotBoard,readSpotBoard,finalizeSpotBoard} from "../src/picks/intelligence/onchain/board.ts";
import {spotEvaluationScheduler} from "../src/picks/intelligence/onchain/evaluation.ts";
const H=3600000,cut=1800000000000,now=cut+1000,pool="0xd0b53d9277642d899df5c87a3966a349a798f224",env={TA_ONCHAIN_SPOT_PICKS:"1"};
const active={source:"tradeastra-spot",status:"ready",reason:null,sourceCount:1,
 coverage:{completeHours:192,missingHours:0,unscannedHours:0,qualifiedHours:192,requiredHours:192,lastSealedCut:cut,lastIngestionAt:now},
 instrument:{chainId:8453,pool,identity:spotSourceIdentity(8453,pool),base:"WETH",quote:"USDC",basis:"finalized_pool_swap_average",timeframe:"1h",evidence:"finalized-hour-range-sampled-hashes"},
 observation:{model:"tradeastra-spot-consensus.1",cut,asOf:now,market:"on-chain-spot",base:"WETH",quote:"USDC",direction:"bullish",
  votes:{trend:1,momentum:1,channel:0},referencePrice:"2000",confidencePct:null,confidenceReason:"prospective_calibration_required",
 takeProfit:null,stopLoss:null,levelsReason:"reviewed_spot_cost_and_liquidity_model_required",leverageSuggestion:null,executionAuthority:"NONE",hypothetical:true},
 historyAvailable:false,validUntil:cut+H};
const stored=b=>({...b,sourceValidUntil:b.sourceCount?cut+2*H:null,qualityValidUntil:b.sourceCount?cut+2*H:null});
test("disabled board makes no DB read, old or unauthorized observation never emitted",async()=>{
 let reads=0;
 assert.deepEqual(await readSpotBoard({}, {read:async()=>{reads++;return active;}},()=>now),disabledSpotBoard());assert.equal(reads,0);
 assert.deepEqual(await readSpotBoard(env,{read:async()=>stored(active)},()=>now),active);
 const empty={...active,status:"healthy-empty",observation:{...active.observation,direction:"neutral",votes:{trend:0,momentum:0,channel:0}}};
 assert.deepEqual(await readSpotBoard(env,{read:async()=>stored(empty)},()=>now),empty);
 const stale=await readSpotBoard(env,{read:async()=>stored(active)},()=>cut+H);
 assert.equal(stale.status,"stale");assert.equal(stale.observation,null);
 const expired=finalizeSpotBoard({board:active,sourceValidUntil:now+1,qualityValidUntil:now+1},()=>now+2);
 assert.equal(expired.status,"unconfigured");assert.equal(expired.instrument,null);
 const expiredQuality=finalizeSpotBoard({board:active,sourceValidUntil:now+H,qualityValidUntil:now+1},()=>now+2);
 assert.equal(expiredQuality.status,"warming");assert.equal(expiredQuality.observation,null);assert.equal(expiredQuality.coverage.qualifiedHours,null);
 const capacity={...active,status:"degraded",reason:"source_capacity_insufficient",observation:null,validUntil:null};
 assert.deepEqual(await readSpotBoard(env,{read:async()=>stored(capacity)},()=>now),capacity);
 const expiredCapacity=finalizeSpotBoard({board:capacity,sourceValidUntil:now+H,qualityValidUntil:now+1},()=>now+2);
 assert.equal(expiredCapacity.status,"degraded");assert.equal(expiredCapacity.reason,"source_capacity_insufficient");assert.equal(expiredCapacity.coverage.qualifiedHours,null);
 for(const patch of [{instrument:{...active.instrument,evidence:"verified-every-trade"}},{observation:{...active.observation,confidencePct:90}},{coverage:{...active.coverage,qualifiedHours:191}},
  {instrument:{...active.instrument,identity:"b".repeat(64)}},{observation:{...active.observation,termsEvidenceHash:"x"}},{status:"unconfigured"},{status:"warming",observation:null,validUntil:null,reason:"feature_disabled"}])
  await assert.rejects(readSpotBoard(env,{read:async()=>stored({...active,...patch})},()=>now));
});
test("coalesced evaluation never computes with no claim or revoked lease",async()=>{
 const signal=new AbortController().signal;let computed=0,claims=0;
 const mock={claim:async()=>{claims++;return {};},valid:async()=>false,close:async()=>{}};
 const off=spotEvaluationScheduler({},signal,mock,async()=>{computed++;throw Error("unexpected");},()=>now);
 assert.equal(off.poll(),undefined);await off.close();assert.equal(claims,0);
 const on=spotEvaluationScheduler(env,signal,mock,async()=>{computed++;throw Error("unexpected");},()=>now);
 const a=on.poll(),b=on.poll();assert.equal(a,b);await a;await on.close();assert.equal(claims,1);assert.equal(computed,0);
});

test("HTTP spot API enforces session CSRF, membership and exact no-query GET, independent of broker",async t=>{
 const sessions={a:{csrfToken:"cs",tenantId:"one",userId:"member-a",permissions:[]},b:{csrfToken:"cs",tenantId:"two",userId:"member-b",permissions:[]}};
 let member=true,reads=0,busy=false;
 const auth={withSession:async(id,s,fn)=>{assert.equal(s,sessions[id]);if(!member)throw Error("unauthorized");return fn();}};
 const stored={...disabledSpotBoard(),status:"unconfigured",reason:"source_unconfigured"};
 const store={read:async()=>{if(busy)throw new SpotBoardBusy("busy");reads++;return {...stored,sourceValidUntil:null,qualityValidUntil:null};},close:async()=>{}};
 const app=express();app.use((req,res,next)=>{const id=req.get("X-Test-Session");if(sessions[id]){res.locals.token=id;res.locals.session=sessions[id];}next();});
 app.use("/expert-picks/intelligence/spot",spotBoardRouter(env,auth,store).router);
 const server=app.listen(0,"127.0.0.1");t.after(()=>server.close());await once(server,"listening");
 const url="http://127.0.0.1:"+server.address().port+"/expert-picks/intelligence/spot";
 const get=(q="",headers={"X-Test-Session":"a","X-CSRF-Token":"cs"},method="GET")=>fetch(url+q,{headers,method});
 assert.equal((await get("",{})).status,401);assert.equal((await get("",{"X-Test-Session":"a"})).status,403);
 assert.equal((await get("",undefined,"POST")).status,405);assert.equal((await get("?tenantId=two")).status,422);assert.equal(reads,0);
 const response=await get();assert.equal(response.status,200);assert.equal(response.headers.get("cache-control"),"private, no-store");
 assert.ok(response.headers.get("date"));assert.deepEqual(await response.json(),stored);
 const other=await get("",{"X-Test-Session":"b","X-CSRF-Token":"cs"});assert.deepEqual(await other.json(),stored);assert.equal(reads,2);
 busy=true;const limited=await get();assert.equal(limited.status,503);assert.equal(limited.headers.get("retry-after"),"1");
 member=false;assert.equal((await get()).status,403);assert.equal(reads,2);
});
