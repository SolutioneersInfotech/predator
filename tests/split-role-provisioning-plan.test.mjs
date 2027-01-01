import test from "node:test";
import assert from "node:assert/strict";
import {buildSplitRoleProvisioningPlan} from "../src/runtime/splitRoleProvisioningPlan.ts";
const existing={TA_MARKET_PICKS:"0",TA_INTELLIGENCE_PICKS:"0",TA_ONCHAIN_SPOT_PICKS:"1",TA_SYNTHETIC_PICKS:"1",TA_STRATEGY_SIMULATION:"1"};
test("exact offline role plan derives current known ACLs and explicitly blocks missing worker ports",()=>{
 const p=buildSplitRoleProvisioningPlan(existing);
 assert.equal(p.activation,"FORBIDDEN");assert.equal(p.loginInitially,false);assert.equal(p.actualEffectivePrivileges,"unverified");
 assert.equal(p.roles.length,19);assert.equal(p.roles.filter(r=>r.qualification==="unimplemented").length,4);
 assert.equal(p.roles.find(r=>r.role==="ta_paper_poll"),undefined);
 assert.ok(p.roles.find(r=>r.role==="ta_paper_spot_admission"));
 const kernel=p.roles.find(r=>r.role==="ta_paper_testnet_kernel");
 assert.ok(kernel.grantFacts.every(f=>!f.startsWith("function:ta.")));
 assert.ok(p.kernelExpectedPublicFacts.length>0);
 assert.ok(p.roles.filter(r=>r.group==="api").every(r=>r.grantFacts.every(f=>!f.includes("ta_testnet"))));
 assert.ok(p.roles.filter(r=>r.qualification==="unimplemented").every(r=>r.grantFacts.length===0));
 assert.ok(p.definerPlans.every(d=>!d.login&&d.functions.every(f=>/^[a-f0-9]{64}$/.test(f.sourceDigest))));
 assert.equal(new Set(p.roles.map(r=>r.key)).size,p.roles.length);
});
test("only approved explicit flags select optional lanes, no secret config accepted",()=>{
 const p=buildSplitRoleProvisioningPlan({...existing,TA_MARKET_PICKS:"1"});
 assert.equal(p.roles.length,20);assert.ok(p.roles.find(r=>r.role==="ta_paper_poll"));
 const off=buildSplitRoleProvisioningPlan({...existing,TA_ONCHAIN_SPOT_PICKS:"0"});
 assert.equal(off.roles.length,18);
 for(const bad of [{...existing,TA_TESTNET_SECRET_KEY:"x"},{...existing,TA_ONCHAIN_SPOT_PICKS:true},{...existing,TA_MARKET_PICKS:"yes"},null])
  assert.throws(()=>buildSplitRoleProvisioningPlan(bad),/unavailable/);
});
