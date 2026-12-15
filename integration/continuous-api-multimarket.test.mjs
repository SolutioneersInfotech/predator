import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {startDemo} from "../src/demo/server.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";
import {continuousRuntime} from "../src/derivatives/continuous/runtime.ts";
import {setTimeout as delay} from "node:timers/promises";
test("authenticated opt-in discovery, mixed snapshots, legacy isolation and dated rollover",{timeout:240000},async t=>{
 const server=await startDemo({...process.env,B11_OFFLINE_DEMO:"1",B132B_OFFLINE_PAPER:"1",B11_PORT:"35624"});
 const worker=continuousRuntime(process.env);
 t.after(()=>Promise.all([server.close(),worker.close()]));
 const users={};
 async function call(user,path="/continuous?profile=multimarket-v1",body,expected=200,key=randomUUID(),extra={}){
  const u=users[user]??{};
  const res=await fetch(server.origin+"/api/v1"+path,{method:body?"POST":"GET",headers:{
   ...(u.cookie?{Cookie:u.cookie,"X-CSRF-Token":u.csrf}:{}),
   ...(body?{Origin:server.origin,"Content-Type":"application/json","Idempotency-Key":key}:{}),...extra},
   ...(body?{body:JSON.stringify(body)}:{})});
  const data=await res.json();assert.equal(res.status,expected,JSON.stringify(data));
  if(path==="/demo/session"&&res.ok)users[user]={cookie:res.headers.get("set-cookie").split(";")[0],csrf:data.csrfToken};
  return data;
 }
 await call("anon",undefined,undefined,401);
 await call("a","/demo/session",{},200,undefined,{"X-TradeAstra-Demo":"first"});
 await call("b","/demo/session",{},200,undefined,{"X-TradeAstra-Demo":"second"});
 const board=await call("a");
 assert.ok(futuresValid("MultiMarketBotBoard",board));assert.equal(board.instruments.length,9);
 await call("a",undefined,undefined,403,undefined,{"X-CSRF-Token":"bad"});
 const invalid={action:"create",instrument:"synthetic.wti.1",variant:"TA-001.futures@1",frame:"1d",scenario:"synthetic",capital:"3200"};
 await call("a",undefined,invalid,422);
 await call("a",undefined,{...invalid,instrument:"synthetic.crypto.1",capital:"3199"},422);
 await call("a",undefined,{...invalid,instrument:"synthetic.crypto.1",capital:"100001"},422);
 await call("a",undefined,{...invalid,instrument:"synthetic.sp500.reference"},422);
 const ids=[];
 for(const [index,instrument] of board.instruments.entries()){
  const user=index<8?"a":"b",key=randomUUID();
  const command={action:"create",instrument:instrument.id,variant:instrument.eligibleStrategies[0],frame:"1d",scenario:instrument.scenarios[0],capital:"3200"};
  const receipt=await call(user,undefined,command,200,key);
  assert.deepEqual(await call(user,undefined,command,200,key),receipt);
  ids.push({id:receipt.id,user,instrument:instrument.id});
 }
 const mixed=await call("a");assert.ok(futuresValid("MultiMarketBotBoard",mixed));
 const legacy=await call("a","/continuous");assert.ok(futuresValid("BotBoard",legacy));
 assert.ok(legacy.items.every(i=>["fixture.btc.paper.1","synthetic.crypto.1"].includes(i.instrument)));
 assert.equal(legacy.instruments.length,2);assert.equal("profile" in legacy,false);
 const gold=ids.find(i=>i.instrument==="synthetic.gold.1");
 await call("b",undefined,{action:"start",id:gold.id,revision:"1"},404);
 await call("a","/continuous",{action:"start",id:gold.id,revision:"1"},422);
 for(const action of ["start","pause","resume","stop"]){
  const current=(await call("a")).items.find(i=>i.id===gold.id);
  await call("a",undefined,{action,id:gold.id,revision:current.revision});
 }
 const current=(await call("a")).items.find(i=>i.id===gold.id);
 await call("a",undefined,{action:"start",id:gold.id,revision:current.revision});
 const scope={tenantId:"00000000-0000-4000-8000-000000000001",memberId:"00000000-0000-4000-8000-000000000002",accountId:"b1100000-0000-4000-8000-000000000001"};
 while((await worker.status(scope,gold.id)).cursor<1045){
  const cursor=(await worker.status(scope,gold.id)).cursor;
  await worker.pass(scope,gold.id,Math.min(12,1045-cursor));await delay(105);
 }
 const pending=(await call("a")).items.find(i=>i.id===gold.id);
 assert.equal(pending.contract.expiryState,"awaiting_successor");
 assert.equal(pending.contract.rollover,"pending");
 assert.equal(pending.health,"awaiting rollover");
 assert.equal(pending.contract.revision,"synthetic.gold.1");
 assert.equal(pending.lots,0);
 await worker.pass(scope,gold.id,12);
 const rolled=(await call("a")).items.find(i=>i.id===gold.id);
 assert.equal(rolled.contract.revision,"synthetic.gold.2");assert.equal(rolled.contract.rollover,"rolled");
 assert.equal(rolled.fundingState,"not_applicable");assert.equal(rolled.liquidation,"not_applicable");
 const silver=ids.find(i=>i.instrument==="synthetic.silver.1");
 await call("a",undefined,{action:"start",id:silver.id,revision:"1"});
 while((await worker.status(scope,silver.id)).cursor<1050){await worker.pass(scope,silver.id,12);await delay(105);}
 const settled=(await call("a")).items.find(i=>i.id===silver.id);
 assert.equal(settled.contract.expiryState,"terminal_flat");
 assert.equal(settled.health,"terminal expiry");
 assert.equal(settled.lots,0);
 assert.ok(futuresValid("BotBoard",await call("a","/continuous")));
});
