import {test} from "node:test";
import assert from "node:assert/strict";
import {simulatedPlans,observePlan} from "../src/picks/plans.ts";
import {decimal} from "../src/quantitative/decimal.ts";

let compiled;
const plans=()=>compiled??=simulatedPlans();
test("synthetic pick publications use actual four-family decisions, five categories and bounded exact levels",()=>{
 const items=plans();
 assert.ok(items.length>0&&items.length<500);
 assert.equal(new Set(items.map(p=>p.category)).size,5);
 assert.equal(new Set(items.map(p=>p.strategyId)).size,4);
 for(const p of items){
  assert.match(p.pickId,/^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-8[a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(p.probability,null);assert.equal(p.expectedRoePct,null);assert.equal(p.previewAuthority,"NONE");
  assert.equal(p.origin,"SIMULATED");assert.ok(p.score.points>=0&&p.score.points<=100);
  assert.ok(p.score.corroborators.length>0);
  assert.ok(Date.parse(p.expiresAt)>Date.parse(p.effectiveAt));
  assert.equal(p.revisions.length,Number(p.revision));
  if(p.direction==="BUY"){
   assert.ok(decimal(p.stop)<decimal(p.entryRange.low));
   assert.ok(p.targets.every(t=>decimal(t.price)>decimal(p.entryRange.high)));
  }else{
   assert.ok(decimal(p.stop)>decimal(p.entryRange.high));
   assert.ok(p.targets.every(t=>decimal(t.price)<decimal(p.entryRange.low)));
  }
 }
 assert.ok(items.some(p=>p.status==="ACTIVE"));
 assert.ok(items.some(p=>p.status==="EXPIRED"));
 assert.ok(items.some(p=>p.status==="INVALIDATED"));
});
test("entry and target/stop observations are hypothetical close observations and deduplicate by terminal state",()=>{
 const p=structuredClone(plans().find(p=>p.direction==="BUY"));
 p.status="ACTIVE";p.historicalOutcomes=[];p.revision="1";p.revisions=p.revisions.slice(0,1);
 const at=Date.parse(p.effectiveAt);
 observePlan(p,at+1,p.entryRange.low);
 assert.equal(p.historicalOutcomes[0].kind,"ENTRY_ZONE");
 observePlan(p,at+2,p.targets[0].price);
 assert.equal(p.historicalOutcomes.at(-1).kind,"TARGET_OBSERVED");
 observePlan(p,at+3,p.stop);
 assert.equal(p.status,"COMPLETED");assert.equal(p.historicalOutcomes.at(-1).kind,"STOP_OBSERVED");
 const after=JSON.stringify(p);observePlan(p,at+4,p.stop);assert.equal(JSON.stringify(p),after);
 assert.ok(p.historicalOutcomes.every(o=>o.quality==="HYPOTHETICAL"));
});
test("half-open expiry rejects same-boundary entry and publication does not infer crossed zones",()=>{
 const p=structuredClone(plans()[0]);p.status="ACTIVE";p.historicalOutcomes=[];
 observePlan(p,Date.parse(p.expiresAt),p.entryRange.low);
 assert.equal(p.status,"EXPIRED");assert.equal(p.historicalOutcomes.length,0);
 assert.throws(()=>simulatedPlans(231),/Invalid synthetic cut/);
});
test("replay compilation and causal publication terms are stable across future extension",()=>{
 assert.deepEqual(simulatedPlans(),plans());
 const prefix=simulatedPlans(219);
 for(const p of prefix){
  const complete=plans().find(x=>x.pickId===p.pickId);
  assert.ok(complete);
  assert.equal(complete.manifestHash,p.manifestHash);
  assert.deepEqual(complete.entryRange,p.entryRange);
  assert.deepEqual(complete.targets,p.targets);
  assert.equal(complete.stop,p.stop);
 }
});
test("simultaneous target observations retain distinct governing revisions",()=>{
 const p=structuredClone(plans().find(p=>p.direction==="BUY"));
 p.status="ACTIVE";p.historicalOutcomes=[];p.revision="1";p.revisions=p.revisions.slice(0,1);
 const at=Date.parse(p.effectiveAt);
 observePlan(p,at+1,p.entryRange.low);
 observePlan(p,at+2,p.targets[2].price);
 const targets=p.historicalOutcomes.filter(x=>x.kind==="TARGET_OBSERVED");
 assert.equal(targets.length,3);
 assert.equal(new Set(targets.map(x=>x.governingRevision)).size,3);
 assert.equal(new Set(targets.map(x=>x.observedAt)).size,1);
});
