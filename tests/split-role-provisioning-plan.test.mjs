import test from "node:test";
import assert from "node:assert/strict";
import {buildSplitRoleProvisioningPlan} from "../src/runtime/splitRoleProvisioningPlan.ts";
import {workerResearchProfile} from "./fixtures/b29-worker-research-profile.mjs";
const existing={TA_MARKET_PICKS:"0",TA_INTELLIGENCE_PICKS:"0",TA_ONCHAIN_SPOT_PICKS:"1",TA_SYNTHETIC_PICKS:"1",TA_STRATEGY_SIMULATION:"1"};
test("exact offline role plan derives current composed roles and retains explicit adoption gaps",()=>{
 const p=buildSplitRoleProvisioningPlan(existing);
 assert.equal(p.activation,"FORBIDDEN");assert.equal(p.loginInitially,false);assert.equal(p.actualEffectivePrivileges,"unverified");
 assert.equal(p.revision,"b29-split-role-plan.2");
 assert.equal(p.roles.length,15);assert.ok(p.roles.every(r=>r.qualification==="fixture_contract"));
 assert.ok(p.blockers.includes("demo_forward_and_licensed_history_uncomposed"));
 assert.ok(p.blockers.includes("provider_private_stream_and_assistant_parity_unverified"));
 assert.equal(p.roles.find(r=>r.role==="ta_paper_poll"),undefined);
 assert.ok(p.roles.find(r=>r.role==="ta_paper_spot_admission"));
 const kernel=p.roles.find(r=>r.role==="ta_paper_testnet_kernel");
 assert.ok(kernel.grantFacts.every(f=>!f.startsWith("function:ta.")));
 assert.ok(p.kernelExpectedPublicFacts.length>0);
 assert.ok(p.roles.filter(r=>r.group==="api").every(r=>r.grantFacts.every(f=>!f.includes("ta_testnet"))));
 assert.deepEqual(p.roles.filter(r=>r.group==="paper").map(r=>r.role),["ta_paper_worker_identity","ta_paper_worker_linear","ta_paper_spot_admission"]);
 assert.ok(p.definerPlans.every(d=>!d.login&&d.functions.every(f=>/^[a-f0-9]{64}$/.test(f.sourceDigest))));
 assert.equal(new Set(p.roles.map(r=>r.key)).size,p.roles.length);
});
test("only approved explicit flags select optional lanes, no secret config accepted",()=>{
 const p=buildSplitRoleProvisioningPlan({...existing,TA_MARKET_PICKS:"1"});
 assert.equal(p.roles.length,16);assert.ok(p.roles.find(r=>r.role==="ta_paper_poll"));
 const off=buildSplitRoleProvisioningPlan({...existing,TA_ONCHAIN_SPOT_PICKS:"0"});
 assert.equal(off.roles.length,14);
 for(const bad of [{...existing,TA_TESTNET_SECRET_KEY:"x"},{...existing,TA_ONCHAIN_SPOT_PICKS:true},{...existing,TA_MARKET_PICKS:"yes"},null])
  assert.throws(()=>buildSplitRoleProvisioningPlan(bad),/unavailable/);
});


test("every flag combination inventories only composed current worker lanes",()=>{
 const keys=Object.keys(existing),off=workerResearchProfile(5432,false),on=workerResearchProfile(5432,true);
 for(const fixture of [off,on]){
  const p=buildSplitRoleProvisioningPlan(fixture.flags);
  for(const s of fixture.expected.services)assert.deepEqual(p.roles.filter(r=>r.group===s.service).map(r=>r.role),s.databaseRoles);
 }
 for(let mask=0;mask<32;mask++){
  const flags=Object.fromEntries(keys.map((k,i)=>[k,mask&(1<<i)?"1":"0"]));
  const p=buildSplitRoleProvisioningPlan(flags);
  const expected=["ta_paper_worker_identity","ta_paper_worker_linear"];
  if(flags.TA_MARKET_PICKS==="1"||flags.TA_INTELLIGENCE_PICKS==="1")expected.push("ta_paper_poll");
  if(flags.TA_ONCHAIN_SPOT_PICKS==="1")expected.push("ta_paper_spot_admission");
  assert.deepEqual(p.roles.filter(r=>r.group==="paper").map(r=>r.role),expected);
  assert.equal(p.roles.length,12+expected.length);
  assert.equal(p.activation,"FORBIDDEN");
 }
});
