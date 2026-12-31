import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import express from "express";
import {admin} from "../db/scripts/admin.mjs";
import {createSessionAuthority} from "../src/session/authority.ts";
import {createPostgresTestnetStore,createTestnetPool} from "../src/testnet/store.ts";
import {createTestnetControlService} from "../src/testnet/service.ts";
import {testnetRouter} from "../src/testnet/router.ts";

// Actual existing HTTP router, service and disposable PostgreSQL session and
// command/receipt transactions. Every venue response is synthetic; no worker
// is constructed or ticked, and only mocked GET requests are accepted.
test("HTTP create/start current authority before GET and after preparation, exact keyed replay and atomic gate",async t=>{
 const db=await admin("ta_paper"),auth=createSessionAuthority(process.env,false,["bot.manage","audit.read"]),
   store=createPostgresTestnetStore(createTestnetPool(process.env),process.env);
 const origin="https://workspace.invalid",scope={tenantId:randomUUID(),memberId:randomUUID()},foreign={tenantId:randomUUID(),memberId:randomUUID()},subject=randomUUID();
 for(const s of [scope,foreign]){
   await db.query("insert into ta.tenant values($1,'active')",[s.tenantId]);
   await db.query("insert into ta.member values($1,$2,'fixture',$3,'active')",[s.tenantId,s.memberId,subject]);
 }
 const issue=()=>auth.issue("fixture",subject,scope.tenantId),issued=await issue(),other=await auth.issue("fixture",subject,foreign.tenantId);
 const venue=parseInt(randomUUID().slice(0,8),16)+1,apiKey=randomUUID(),apiSecret=randomUUID();
 const calls=[];let offset=0,held=0,phase=0,violations=0,mode="normal",open=false,orders=false;
 const transport=async(url,init)=>{
   if(held!==0||init.method!=="GET")violations++;assert.equal(held,0,"provider GET must not hold authority transaction");assert.equal(init.method,"GET");calls.push(url.pathname);
   const p=url.pathname,result=p.endsWith("balances")?[{user_id:venue,asset_symbol:"USD",balance:"100"}]:
     p.endsWith("trading_preferences")?{user_id:venue}:p.endsWith("products")?
     [91,92,93].map((id,i)=>({id,symbol:["BTCUSD","ETHUSD","SOLUSD"][i],contract_type:"perpetual_futures",state:"live",tick_size:"0.5",contract_value:"0.001",settling_asset:{symbol:"USD"}})):
     p.endsWith("margined")&&open?[{product_id:92,size:1,entry_price:"100",mark_price:"101"}]:
     p.endsWith("orders")&&orders?[{id:345,product_id:92,side:"buy",size:1,unfilled_size:1,state:"open"}]:[];
   return Response.json({success:true,result,meta:{after:null}});
 };
 const service=createTestnetControlService({TA_TESTNET_ARMED:"1",TA_TESTNET_SECRET_KEY:randomUUID()},store,transport,()=>Date.now()+offset);
 const reset=()=>db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
 const tick=async()=>{offset+=11000;await reset();};
 const gate="a".repeat(40),openGate=()=>db.query("update ta_testnet.release_admission set attempt_sha=null,requested_at=null where singleton and attempt_sha=$1",[gate]);
 t.after(()=>Promise.all([service.close(),store.close(),auth.close(),db.end()]));
 await reset();assert.equal((await service.enroll(scope,{apiKey,apiSecret})).state,"connected");
 const withSession=async(token,session,work)=>{
   const at=++phase;
   if(mode==="revoke-before"&&at===1||mode==="revoke-after"&&at===2)await auth.revoke(token,session.csrfToken);
   if(mode==="generation"&&at===2){
     const account=await store.getBroker(scope);
     assert.equal(await store.upsertBroker(account,account.generation),true);
   }
   if(mode==="gate"&&at===2)await db.query("update ta_testnet.release_admission set attempt_sha=$1,requested_at=now() where singleton",[gate]);
   const result=await auth.withSession(token,session,async()=>{held++;try{return await work();}finally{held--;}});
   if(mode==="lost"&&at===2)throw Error("fixture lost after actual committed receipt");
   return result;
 };
 const app=express();app.use(express.json(),async(req,res,next)=>{
   const token=req.get("X-Fixture-Token"),session=token&&await auth.readPassive(token);
   if(!session)return res.sendStatus(403);
   res.locals.token=token;res.locals.session=session;next();
 });app.use("/testnet",testnetRouter(service,{withSession},origin));
 const server=await new Promise(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));});
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const url="http://127.0.0.1:"+server.address().port+"/testnet/bots";
 const create=(instrumentId="91")=>({action:"create",instrumentId,strategyId:"TA-001.futures@1",frame:"5m",positionSize:"1",
   maxPositionSize:"2",maxDailyLoss:"10",stopLossPct:"1",takeProfitPct:"2"});
 const request=async(command,key=randomUUID(),who=issued)=>{
   const response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json","Origin":origin,
      "X-Fixture-Token":who.token,"X-CSRF-Token":who.session.csrfToken,"Idempotency-Key":key},body:JSON.stringify(command)});
   const body=await response.json().catch(()=>null);assert.ok(!JSON.stringify(body).includes(apiKey)&&!JSON.stringify(body).includes(apiSecret));return {status:response.status,body};
 };
 const receipt=async key=>(await db.query("select 1 from ta_testnet.command_receipt where tenant_id=$1 and member_id=$2 and request_key=$3",[scope.tenantId,scope.memberId,key])).rowCount;
 const known=()=>store.listBots(scope);
 // Revoke before prep: no GET, no command receipt/mutation.
 await tick();let before=calls.length,key=randomUUID();phase=0;mode="revoke-before";
 assert.equal((await request(create(),key,await issue())).status,403);assert.equal(calls.length,before);assert.equal(await receipt(key),0);assert.equal((await known()).length,0);
 // Revoke after actual authorized mocked GET: snapshot/quota can persist,
 // but no bot or receipt may be admitted; GET not under auth transaction.
 phase=0;mode="revoke-after";key=randomUUID();
 assert.equal((await request(create(),key,await issue())).status,403);assert.ok(calls.length>before);assert.equal(await receipt(key),0);assert.equal((await known()).length,0);
 const observed=(await store.getBroker(scope)).lastVerifiedAt;
 await tick();phase=0;mode="generation";key=randomUUID();
 assert.equal((await request(create(),key)).status,409);assert.equal(await receipt(key),0);assert.equal((await known()).length,0);
 // Successful create and exact historical replay across another authorized
 // session, no new GET even after freshness expires. Lost response has same recovery.
 await tick();phase=0;mode="normal";const createdKey=randomUUID(),created=await request(create(),createdKey);
 assert.equal(created.status,200,JSON.stringify(created));assert.equal(created.body.bot.state,"stopped");assert.equal(created.body.bot.revision,"1");assert.equal(await receipt(createdKey),1);
 assert.equal((await store.listActivity(created.body.bot.id,20)).filter(x=>x.event==="created").length,1);
 await tick();before=calls.length;phase=0;
 assert.deepEqual(await request(create(),createdKey,await issue()),created);assert.equal(calls.length,before);
 assert.equal((await request({...create(),positionSize:"2"},createdKey)).status,409);assert.equal(calls.length,before);
 assert.equal((await request(create(),createdKey,other)).status,422);assert.equal(calls.length,before);
 phase=0;mode="revoke-after";assert.equal((await request(create(),createdKey,await issue())).status,403);assert.equal(calls.length,before);
 phase=0;mode="lost";const lostKey=randomUUID();assert.equal((await request(create("92"),lostKey)).status,503);assert.equal(await receipt(lostKey),1);
 before=calls.length;phase=0;mode="normal";const lost=await request(create("92"),lostKey);assert.equal(lost.status,200);assert.equal(calls.length,before);
 const start={action:"start",id:created.body.bot.id,revision:"1"};
 await tick();phase=0;mode="revoke-after";key=randomUUID();before=calls.length;
 assert.equal((await request(start,key,await issue())).status,403);assert.ok(calls.length>before);assert.equal(await receipt(key),0);assert.equal((await store.getBot(scope,start.id)).state,"stopped");
 // Gate can close after GET but before commit. Existing gate remains authoritative.
 await tick();phase=0;mode="gate";key=randomUUID();
 try{const refused=await request(start,key);assert.equal(refused.status,409);assert.match(refused.body.message,/Deployment maintenance/);assert.equal(await receipt(key),0);assert.equal((await store.getBot(scope,start.id)).state,"stopped");}finally{await openGate();}
 await tick();phase=0;mode="normal";const startKey=randomUUID(),started=await request(start,startKey);
 assert.equal(started.status,200,JSON.stringify(started));assert.equal(started.body.bot.state,"running");assert.equal(started.body.bot.revision,"2");assert.equal(await receipt(startKey),1);
 assert.equal((await store.listActivity(start.id,20)).filter(x=>x.event==="start").length,1);
 await tick();before=calls.length;assert.deepEqual(await request(start,startKey),started);assert.equal(calls.length,before);
 assert.equal((await request({...start,revision:"2"},startKey)).status,409);assert.equal(calls.length,before);
 assert.equal((await request(start,randomUUID(),other)).status,422);
 const priorRun=await request({...start,revision:"2"});assert.equal(priorRun.status,409);assert.equal(priorRun.body.code,"testnet_resume_preview_required");
 // Existing non-flat or working-order first-start safeguards unchanged.
 const second={action:"start",id:lost.body.bot.id,revision:"1"};
 await tick();open=true;key=randomUUID();const nonflat=await request(second,key);assert.equal(nonflat.status,409);assert.match(nonflat.body.message,/position_mismatch/);assert.equal(await receipt(key),0);open=false;
 await tick();orders=true;key=randomUUID();const working=await request(second,key);assert.equal(working.status,409);assert.match(working.body.message,/working_orders/);assert.equal(await receipt(key),0);orders=false;
 assert.equal((await store.getBot(scope,second.id)).state,"stopped");
 await tick();phase=0;mode="lost";const lostStartKey=randomUUID();assert.equal((await request(second,lostStartKey)).status,503);assert.equal(await receipt(lostStartKey),1);
 before=calls.length;phase=0;mode="normal";const recovered=await request(second,lostStartKey);assert.equal(recovered.status,200);assert.equal(recovered.body.bot.state,"running");assert.equal(calls.length,before);
 // Two HTTP callers use the same key. Canonical lock may report busy during
 // preparation; explicit replay resolves the one committed receipt, never a second create.
 const concurrentKey=randomUUID(),command=create("93"),results=await Promise.all([request(command,concurrentKey),request(command,concurrentKey)]);
 assert.ok(results.some(r=>r.status===200));assert.ok(results.every(r=>[200,409].includes(r.status)));
 const replay=await request(command,concurrentKey);assert.equal(replay.status,200);assert.equal(await receipt(concurrentKey),1);
 assert.equal((await known()).filter(b=>b.instrumentId==="93").length,1);
 assert.notEqual((await store.getBroker(scope)).lastVerifiedAt,observed);
 assert.equal(violations,0);
});
