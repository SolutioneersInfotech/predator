import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {once} from "node:events";
import {qualifyDeltaLinear} from "../src/picks/intelligence/linear.ts";
import {mockProduct,mockRaw,mockProof} from "./fixtures/intelligence-linear.mjs";
import {bars as fixture} from "./fixtures/market-window.mjs";
import {advanceIntelligence,confidence,qualify,window} from "../src/picks/intelligence/model.ts";
import {computeIntelligence,intelligenceScheduler,readIntelligence} from "../src/picks/intelligence/scheduler.ts";
import {intelligenceRouter} from "../src/picks/intelligence/router.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";
const step=300000,base=1800000000000;
const timed=n=>{
 const cut=base+n*step,now=cut+2500;
 const bars=fixture(n).map((b,i)=>({...b,product:mockProduct(b.product),
  resolution:"5m",opensAt:cut-(window-i)*step,closesAt:cut-(window-i-1)*step,availableAt:now,receivedAt:now}));
 const product=bars[0].product,proof=mockProof(product),terms={provider:product.provider,environment:product.environment,instrumentKey:product.instrumentKey,
  revision:product.revision,resolution:"5m",reference:"test fixture only, not rights",strategyUse:true,derivedDisplay:true,
  permanentRetention:true,allAuthenticated:true,metadataUse:true,linearPayoff:true,linearTermsHash:proof.evidence,minPrice:"1",maxPrice:"100000",researchEquityUSD:"1000000",feeCeilingPerLot:"0.0001",maxLots:5,
  costEvidence:"test fixture only"};
 const job={id:"11111111-1111-4111-8111-111111111111",lease:"22222222-2222-4222-8222-222222222222",until:now+100*step,cut,terms,state:null};
 return {job,bars,now,proof};
};
const empty={status:"unavailable",reason:"licensed_source_required",sourceCount:0,healthyCount:0,asOf:null,items:[]};

test("confidence has no probability or numeric score before sufficient prospective observations",()=>{
 assert.deepEqual(confidence({sample:29,success:29,missing:0}),{kind:"prospective_net_directional_frequency",samples:29,successes:29,missing:0,
  ratePct:null,confidencePct:null,intervalPct:null,reason:"insufficient_prospective_samples"});
 assert.equal(confidence({sample:30,success:30,missing:8}).reason,"insufficient_observation_coverage");
 const c=confidence({sample:30,success:20,missing:2});
 assert.equal(c.ratePct,67);assert.ok(c.confidencePct<c.ratePct);assert.ok(c.intervalPct[1]>c.ratePct);
 assert.throws(()=>confidence({sample:30,success:31,missing:0}));
});

test("causal consensus validates full exact source and future cut before computing",async()=>{
 const {job,bars,now,proof}=timed(1);
 for(const key of ["strategyUse","derivedDisplay","permanentRetention","allAuthenticated","metadataUse","linearPayoff"]){
  assert.throws(()=>qualify({...job.terms,[key]:false},job.until,now));
 }
 assert.throws(()=>advanceIntelligence(job,bars.slice(1),now,proof));
 for(const patch of [{availableAt:now+1},{finality:"provisional"},{product:{...bars[0].product,revision:"c".repeat(64)}}]){
   const invalid=structuredClone(bars);Object.assign(invalid.at(-1),patch);
   assert.throws(()=>advanceIntelligence(job,invalid,now,proof));
 }
 const result=await computeIntelligence(job,bars,now,new AbortController().signal,proof);
 assert.equal(result.cut,job.cut);assert.equal(result.health,"ready");
 assert.equal(result.state.buy.sample+result.state.sell.sample,0);assert.ok(futuresValid("TradeAstraPickBoard",{source:"tradeastra",status:"ready",reason:null,sourceCount:1,
  healthyCount:1,asOf:job.cut,items:result.item?[result.item]:[]}));
 assert.ok(result.item,"Fixture must produce actual consensus");
 if(result.item){
  assert.equal(result.item.executionAuthority,"NONE");assert.equal(result.item.leverageSuggestion,null);assert.equal(result.item.llmValidation,"disabled");
  assert.equal(result.item.confidence.confidencePct,null);assert.ok(result.state.pending.entryOpenAt>now);
 }
});

test("scheduler with no grants or unregistered source makes zero network/compute calls and commits only fenced results",async()=>{
 const {job,bars,now,proof}=timed(1),signal=new AbortController().signal;
 let claim={},valid=true,created=0,reads=0,computed=0,commits=0,fail=0,clock=now;
 const store={claim:async()=>claim,valid:async()=>valid,commit:async()=>{commits++;return true;},fail:async()=>{fail++;return true;},close:async()=>{},
  read:async()=>empty};
 const reg=new Map([["delta-india/india-testnet",()=>{created++;return{provider:"delta-india",environment:"india-testnet",discover:async()=>[],
  resolve:()=>bars[0].product,proveLinear:async()=>proof,history:async()=>{reads++;return{candles:bars,missing:[]};},close(){}};}]]);
 const scheduler=intelligenceScheduler({TA_INTELLIGENCE_PICKS:"1"},signal,async()=>true,reg,async()=>{
  computed++;return{cut:job.cut,health:"ready",item:null,outcome:null,state:{policy:"tradeastra-consensus.1",cut:job.cut,buy:{sample:0,success:0,missing:0},sell:{sample:0,success:0,missing:0},pending:null}};
 },store,()=>clock);
 await scheduler.poll();assert.equal(created,0);
 clock+=1100;claim={...job,terms:{...job.terms,provider:"unapproved-source"}};await scheduler.poll();
 assert.equal(created,0);assert.equal(fail,1);
 clock+=1100;claim={...job,terms:{...job.terms,linearTermsHash:"c".repeat(64)}};await scheduler.poll();
 assert.equal(created,1);assert.equal(fail,2);assert.equal(reads,0);assert.equal(computed,0);
 clock+=1100;claim=job;await scheduler.poll();
 assert.equal(created,1);assert.equal(reads,1);assert.equal(computed,1);assert.equal(commits,1);
 clock+=1100;valid=false;await scheduler.poll();
 assert.equal(reads,1);assert.equal(commits,1);await scheduler.close();
 assert.deepEqual(await readIntelligence({},store),{source:"tradeastra",...empty});
});

test("authenticated real-only HTTP route requires current session/CSRF, not broker or account scope",async t=>{
 const session={csrfToken:"csrf",tenantId:"org",userId:"member",permissions:[]};
 let member=true,reads=0;
 const auth={withSession:async(id,s,fn)=>{assert.equal(id,"token");assert.equal(s,session);if(!member)throw Error("unauthorized");return fn();}};
 const store={read:async()=>{reads++;return empty;},close:async()=>{}};
 const app=express();app.use((req,res,next)=>{if(req.get("X-Test-Session")){res.locals.token="token";res.locals.session=session;}next();});
 app.use("/expert-picks/intelligence",intelligenceRouter({},auth,store).router);
 const server=app.listen(0,"127.0.0.1");t.after(()=>server.close());await once(server,"listening");
 const url="http://127.0.0.1:"+server.address().port+"/expert-picks/intelligence";
 const get=(path="",headers={"X-Test-Session":"1","X-CSRF-Token":"csrf"},method="GET")=>fetch(url+path,{headers,method});
 assert.equal((await get("",{})).status,401);assert.equal((await get("",{"X-Test-Session":"1"})).status,403);
 assert.equal((await get("?tenantId=a")).status,422);assert.equal((await get("",undefined,"POST")).status,405);
 const res=await get();assert.equal(res.status,200);assert.deepEqual(await res.json(),{source:"tradeastra",...empty});assert.equal(reads,1);
 member=false;assert.equal((await get()).status,403);assert.equal(reads,1);
});

test("held-out prospective maturation is one nonoverlapping sample counted after actual complete future horizon",async()=>{
 const first=timed(1);
 const a=advanceIntelligence(first.job,first.bars,first.now,first.proof);
 assert.ok(a.item&&a.state.pending);assert.equal(a.state.buy.sample+a.state.sell.sample,0);
 const pending=structuredClone(a.state.pending);
 assert.equal(pending.entryOpenAt,first.job.cut+step);assert.equal(pending.exitCut,first.job.cut+6*step);
 const duplicate={...first.job,state:a.state};
 assert.throws(()=>advanceIntelligence(duplicate,first.bars,first.now,first.proof));
 const interim=timed(2);
 const b=advanceIntelligence({...interim.job,state:a.state},interim.bars,interim.now,interim.proof);
 assert.deepEqual(b.state.pending,pending);assert.equal(b.state.buy.sample+b.state.sell.sample,0);
 const mature=timed(7);
 const c=advanceIntelligence({...mature.job,state:b.state},mature.bars,mature.now,mature.proof);
 assert.equal(c.state.buy.sample+c.state.sell.sample,1);
 assert.equal(c.state[pending.direction==="BUY"?"sell":"buy"].sample,0);assert.equal(c.state.buy.success+c.state.sell.success,0); // flat future close cannot overcome modeled costs
 assert.equal(c.state.buy.missing+c.state.sell.missing,0);
 assert.equal(c.outcome.kind,"failure");assert.equal(c.outcome.manifest,pending.manifest);assert.ok(c.outcome.observationHash);
 if(c.state.pending)assert.ok(c.state.pending.entryOpenAt>=pending.exitCut);
 const later=timed(205);
 const unavailable=advanceIntelligence({...later.job,state:a.state},later.bars,later.now,later.proof);
 assert.equal(unavailable.state.buy.sample+unavailable.state.sell.sample,0);assert.equal(unavailable.state.buy.missing+unavailable.state.sell.missing,1);assert.equal(unavailable.outcome.kind,"missing");assert.equal(unavailable.outcome.entry,null);
});

test("linear proof requires raw explicit vanilla/noninverse/nonquanto, matched contract unit, multiplier, and lot",()=>{
 const {job,bars,now,proof}=timed(1),p=bars[0].product,raw=mockRaw(p);
 for(const patch of [{notional_type:undefined},{is_inverse:true},{is_inverse:undefined},{is_quanto:true},{is_quanto:undefined},
  {contract_unit_currency:"USD"},{underlying_asset:{symbol:"ETH"}},{lot_size:"2"},{tick_size:"1"},{contract_value:"2"},
  {settling_asset:{symbol:"INR"}}]){
  assert.throws(()=>qualifyDeltaLinear(p,{...raw,...patch}));
 }
 assert.throws(()=>qualifyDeltaLinear({...p,contractUnit:"USD"},raw));
 assert.throws(()=>advanceIntelligence({...job,terms:{...job.terms,linearTermsHash:"c".repeat(64)}},bars,now,proof));
});
