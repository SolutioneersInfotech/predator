import test from "node:test";
import assert from "node:assert/strict";
import {createStagedPaperResearchPorts,stagedPaperResearchRoles} from "../src/runtime/stagedPaperResearchPorts.ts";
import {openStagedHistoryWorkerPort,stagedHistoryWorkerRole} from "../src/runtime/stagedHistoryWorkerPort.ts";
import {historyScheduler} from "../src/strategyDaily/history-store.ts";
import {fixture} from "./strategy-history.fixture.mjs";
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

test("history is dormant by default and refuses any legacy or broader credential profile",async()=>{
 let opened=0;
 const none=historyScheduler({},new AbortController().signal,()=>{opened++;throw Error("unexpected store");});
 assert.equal(none,undefined);assert.equal(opened,0);
 const env={B03_HOST:"127.0.0.1",B03_PORT:"5432",TA_PAPER_HISTORY_PASSWORD:"fixture_only_".repeat(4)};
 for(const patch of [{TA_TESTNET_SECRET_KEY:"forbidden"},{B12_LINEAR_PAPER_PASSWORD:"forbidden"},{TA_PAPER_LINEAR_PASSWORD:"forbidden"},
  {B03_HOST:"remote.invalid"},{B03_PORT:"65536"},{TA_PAPER_HISTORY_PASSWORD:"short"}]){
  await assert.rejects(openStagedHistoryWorkerPort({...env,...patch},()=>{opened++;throw Error("unexpected pool");}),/unavailable/);
 }
 assert.equal(opened,0);
 const {dataset}=fixture(),policy={...dataset,research:false};let reads=0,closed=0;
 const disabled=historyScheduler({TA_STRATEGY_HISTORY_DIR:"/fixture",TA_STRATEGY_HISTORY:JSON.stringify([policy])},new AbortController().signal,
  ()=>({request:async()=>{reads++;},claim:async()=>{reads++;},commit:async()=>{reads++;},close:async()=>{closed++;}}));
 await disabled.poll();await disabled.close();assert.equal(reads,0);assert.equal(closed,1);
});
test("dedicated history port verifies the exact role before each fixed queue operation",async()=>{
 let ready=true,ended=0;const calls=[];
 const env={B03_HOST:"127.0.0.1",B03_PORT:"5432",TA_PAPER_HISTORY_PASSWORD:"fixture_only_".repeat(4)};
 const port=await openStagedHistoryWorkerPort(env,config=>{
  assert.equal(config.database,"ta_paper");assert.equal(config.user,stagedHistoryWorkerRole.role);assert.equal(config.max,1);
  return {on(){},async query(sql,args){
   calls.push({sql,args});
   if(sql.includes("as ready"))return {rows:[{ready}]};
   assert.equal(sql,"SELECT ta.strategy_history_job($1,$2,$3) AS value");
   assert.equal(args[0],"request");return {rows:[{value:{status:"pending"}}]};
  },async end(){ended++;}};
 });
 const {dataset,window}=fixture();assert.equal((await port.request(dataset,window)).status,"pending");
 assert.equal(calls.filter(c=>c.sql.includes("as ready")).length,2);
 ready=false;const before=calls.filter(c=>c.sql.startsWith("SELECT ta.strategy_history_job")).length;
 await assert.rejects(port.claim(dataset),/unavailable/);
 assert.equal(calls.filter(c=>c.sql.startsWith("SELECT ta.strategy_history_job")).length,before);
 await port.close();await port.close();assert.equal(ended,1);
});
