import test from "node:test";
import assert from "node:assert/strict";
import {createStagedPaperResearchPorts,stagedPaperResearchRoles} from "../src/runtime/stagedPaperResearchPorts.ts";
import {workerResearchProfile} from "./fixtures/b29-worker-research-profile.mjs";
function fake(){
 const pools=[],calls=[];let ready=true;const make=config=>{
  assert.equal(config.host,"127.0.0.1");assert.equal(config.database,"ta_paper");assert.ok(["ta_paper_worker_identity","ta_paper_worker_linear"].includes(config.user));assert.ok(config.max<=2);
  const p={config,ended:0,on(){},async query(sql,args){calls.push({sql,args,role:config.user});
   if(sql.includes("as ready"))return {rows:[{ready}]};
   if(sql.includes("runtime_bindings")||sql.includes("workspace_profile_grants"))return {rows:[]};
   throw Error("unexpected fixture statement");
  },async end(){assert.equal(++this.ended,1);}};
  pools.push(p);return p;
 };
 return {make,pools,calls,setReady:v=>ready=v};
}
test("exact staged research roles and conditional producers; no broad control, wallet or TESTNET",async()=>{
 for(const enabled of [false,true]){
  const {profile,expected,flags}=workerResearchProfile(5432,enabled),f=fake();
  const roles=stagedPaperResearchRoles(flags);
  assert.deepEqual(roles.identity.functions,["ta.runtime_bindings(text,text,uuid,uuid)","ta.workspace_profile_grants(uuid,uuid)"]);
  assert.ok(!roles.linear.functions.some(x=>/continuous|linear_run|testnet|onboard|notification_inbox|market_scan_settings|intelligence_history/.test(x)));
  assert.equal(roles.linear.functions.length,enabled?7:1);
  const ports=await createStagedPaperResearchPorts(profile,expected,f.make);
  assert.equal(ports.status,"research_ports_only");assert.equal(ports.runtimeHealth,"unverified");assert.equal(ports.runtime,undefined);
  assert.deepEqual(Object.keys(ports.directory).sort(),["close","list","profileGrants"]);assert.deepEqual(await ports.directory.list(),[]);
  for(const k of ["market","lab","intelligence","spot","spotEvaluation","strategy"])assert.equal(!!ports[k],enabled);
  if(enabled){assert.equal(ports.intelligence.history,undefined);assert.equal(ports.market.marketSettings,undefined);}
  f.setReady(false);const before=f.calls.filter(x=>x.sql.includes("select *")).length;
  await assert.rejects(ports.directory.list(),/unavailable/);assert.equal(f.calls.filter(x=>x.sql.includes("select *")).length,before);
  await ports.directory.close();await ports.close();await ports.close();assert.ok(f.pools.every(p=>p.ended===1));
 }
});
test("wrong or legacy credential profiles fail before any pool",async()=>{
 for(const key of ["B12_LINEAR_PAPER_PASSWORD","TA_TESTNET_SECRET_KEY","TA_API_PAPER_LINEAR_PASSWORD","DATABASE_URL"]){
  const {profile,expected}=workerResearchProfile(),f=fake();profile.env[key]="x".repeat(40);
  await assert.rejects(createStagedPaperResearchPorts(profile,expected,f.make));assert.equal(f.pools.length,0);
 }
 const {profile,expected}=workerResearchProfile(),f=fake();f.setReady(false);
 await assert.rejects(createStagedPaperResearchPorts(profile,expected,f.make),/unavailable/);assert.ok(f.pools.every(p=>p.ended===1));
});
