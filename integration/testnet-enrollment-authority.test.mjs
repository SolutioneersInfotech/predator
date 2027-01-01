import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import express from "express";
import {admin} from "../db/scripts/admin.mjs";
import {createSessionAuthority} from "../src/session/authority.ts";
import {createPostgresTestnetStore,createTestnetPool} from "../src/testnet/store.ts";
import {createTestnetControlService} from "../src/testnet/service.ts";
import {testnetRouter} from "../src/testnet/router.ts";
import {createRevealDispatcher,encodeReveal,decodeRevealReply,revealProtocol} from "../src/runtime/testnetControlReveal.ts";
import {legacyErrorDetail} from "../src/runtime/testnetControlError.ts";

test("HTTP enrollment authenticates before GET-only preparation and finally under venue lock; reveal exposes only current identifier",async t=>{
 const db=await admin("ta_paper"),auth=createSessionAuthority(process.env,false,["bot.manage","audit.read"]),store=createPostgresTestnetStore(createTestnetPool(process.env),process.env);
 const origin="https://workspace.invalid",scope={tenantId:randomUUID(),memberId:randomUUID()},foreign={tenantId:randomUUID(),memberId:randomUUID()},subject=randomUUID();
 for(const s of [scope,foreign]){
  await db.query("insert into ta.tenant values($1,'active')",[s.tenantId]);
  await db.query("insert into ta.member values($1,$2,'fixture',$3,'active')",[s.tenantId,s.memberId,subject]);
 }
 const issue=()=>auth.issue("fixture",subject,scope.tenantId),issued=await issue(),other=await auth.issue("fixture",subject,foreign.tenantId);
 const venue=parseInt(randomUUID().slice(0,8),16)+1,apiKey=randomUUID(),apiSecret=randomUUID(),newKey=randomUUID(),newSecret=randomUUID();
 let offset=0,held=0,phase=0,mode="normal",failedProvider=false,venueId=venue,calls=0,flags=true;
 const transport=async(url,init)=>{
  assert.equal(held,0);assert.equal(init.method,"GET");calls++;
  if(failedProvider)return Response.json({success:false},{status:401});
  const p=url.pathname,result=p.endsWith("balances")?[{user_id:venueId,asset_symbol:"USD",balance:"100"}]:p.endsWith("trading_preferences")?{user_id:venueId}:p.endsWith("products")?[{id:91,symbol:"BTCUSD",contract_type:"perpetual_futures",state:"live",tick_size:"0.5",contract_value:"0.001",settling_asset:{symbol:"USD"}}]:[];
  return Response.json({success:true,result,meta:{after:null}});
 };
 const service=createTestnetControlService({TA_TESTNET_ARMED:"1",TA_TESTNET_SECRET_KEY:randomUUID()},store,transport,()=>Date.now()+offset);
 const tick=async()=>{offset+=11000;await db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");};
 const gate="c".repeat(40),openGate=()=>db.query("update ta_testnet.release_admission set attempt_sha=null,requested_at=null where singleton and attempt_sha=$1",[gate]);
 const withSession=async(token,session,work)=>{
  const at=++phase;
  if(at===2&&!failedProvider){
   // Independent connection cannot obtain the canonical venue advisory lock
   // held by the service at the final authority seam.
   const key=createHash("sha256").update("delta-india:india-testnet:"+venue).digest().readInt32BE();
   const witness=(await db.query("select pg_try_advisory_lock($1,$2) as acquired",[1542001,key])).rows[0];
   if(witness.acquired)await db.query("select pg_advisory_unlock($1,$2)",[1542001,key]);
   assert.equal(witness.acquired,false);
  }
  if(mode==="revoke-before"&&at===1||mode==="revoke-after"&&at===2)await auth.revoke(token,session.csrfToken);
  if(mode==="stale"&&at===2)offset+=16000;
  if(mode==="refresh"&&at===2){
   const current=await store.getBroker(scope);
   assert.ok(current);assert.equal(await store.refreshBroker({...current,state:"error",lastError:"fixture changed snapshot"}),true);
  }
  if(mode==="bot"&&at===2)await db.query("update ta_testnet.bot set revision=revision+1,updated_at=clock_timestamp() where tenant_id=$1 and member_id=$2",[scope.tenantId,scope.memberId]);
  if(mode==="generation"&&at===2){const current=await store.getBroker(scope);assert.ok(current);assert.equal(await store.upsertBroker(current,current.generation),true);}
  if(mode==="gate"&&at===2)await db.query("update ta_testnet.release_admission set attempt_sha=$1,requested_at=now() where singleton",[gate]);
  if(mode==="flag"&&at===2)flags=false;
  return auth.withSession(token,session,async()=>{held++;try{return await work();}finally{held--;}});
 };
 const app=express();app.use(express.json(),async(req,res,next)=>{
  const token=req.get("X-Fixture-Token"),session=token&&await auth.readPassive(token);if(!session)return res.sendStatus(403);
  res.locals.token=token;res.locals.session=session;next();
 });app.use("/testnet",testnetRouter(service,{withSession},origin));
 const server=await new Promise(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));});
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));await Promise.all([service.close(),store.close(),auth.close(),db.end()]);});
 const url="http://127.0.0.1:"+server.address().port+"/testnet/broker/";
 const request=async(endpoint,body,who=issued)=>{
  const r=await fetch(url+endpoint,{method:"POST",headers:{Origin:origin,"Content-Type":"application/json","X-Fixture-Token":who.token,"X-CSRF-Token":who.session.csrfToken},body:JSON.stringify(body)});
  const value=await r.json();assert.ok(!JSON.stringify(value).includes(apiSecret)&&!JSON.stringify(value).includes(newSecret));return {status:r.status,body:value,headers:r.headers};
 };
 const enroll=(who=issued,key=apiKey,secret=apiSecret)=>request("enroll",{provider:"delta-india",environment:"india-testnet",apiKey:key,apiSecret:secret},who);
 const record=()=>store.getBroker(scope),receiptCount=async()=>(await db.query("select count(*)::int n from ta_testnet.command_receipt where tenant_id=$1 and member_id=$2",[scope.tenantId,scope.memberId])).rows[0].n;
 await tick();mode="revoke-before";phase=0;let before=calls;
 assert.equal((await enroll(await issue())).status,403);assert.equal(calls,before);assert.equal(await record(),null);
 await tick();mode="revoke-after";phase=0;
 assert.equal((await enroll(await issue())).status,403);assert.ok(calls>before);assert.equal(await record(),null);
 await tick();phase=0;mode="revoke-after";failedProvider=true;before=calls;
 assert.equal((await enroll(await issue())).status,403);assert.ok(calls>before);assert.equal(await record(),null);
 await tick();phase=0;mode="normal";failedProvider=false;
 const first=await enroll();assert.equal(first.status,200);assert.equal(first.body.state,"connected");assert.ok(!JSON.stringify(first.body).includes(apiKey));assert.match(first.headers.get("cache-control"),/no-store/);
 const initial=await record();assert.equal(initial.venueUserId,String(venue));
 await tick();phase=0;mode="stale";let rejected=await enroll(issued,newKey,newSecret);assert.equal(rejected.status,409);assert.match(rejected.body.message,/evidence expired/);assert.equal((await record()).generation,initial.generation);
 await tick();phase=0;mode="refresh";rejected=await enroll(issued,newKey,newSecret);assert.equal(rejected.status,409);assert.match(rejected.body.message,/evidence changed/);
 let sameGeneration=await record();assert.equal(sameGeneration.generation,initial.generation);assert.equal(sameGeneration.state,"error");assert.equal(sameGeneration.lastError,"fixture changed snapshot");assert.deepEqual(sameGeneration.encryptedCredentials,initial.encryptedCredentials);
 await tick();phase=0;mode="normal";assert.equal((await enroll()).status,200);
 await tick();const stopped=(await service.command(scope,{action:"create",instrumentId:"91",strategyId:"TA-001.futures@1",frame:"5m",positionSize:"1",maxPositionSize:"2",maxDailyLoss:"10",stopLossPct:"1",takeProfitPct:"2"})).bot;
 assert.equal(stopped.state,"stopped");sameGeneration=await record();
 await tick();phase=0;mode="bot";rejected=await enroll(issued,newKey,newSecret);assert.equal(rejected.status,409);assert.match(rejected.body.message,/evidence changed/);assert.equal((await record()).generation,sameGeneration.generation);assert.deepEqual((await record()).encryptedCredentials,sameGeneration.encryptedCredentials);
 const moved=await store.getBot(scope,stopped.id);assert.equal(moved.state,"stopped");assert.equal(moved.revision,Number(stopped.revision)+1);
 await tick();phase=0;mode="generation";assert.equal((await enroll(issued,newKey,newSecret)).status,409);
 const rotatedExternally=await record();assert.notEqual(rotatedExternally.generation,sameGeneration.generation);assert.deepEqual(rotatedExternally.encryptedCredentials,sameGeneration.encryptedCredentials);
 await tick();phase=0;mode="gate";try{assert.equal((await enroll(issued,newKey,newSecret)).status,409);}finally{await openGate();}
 assert.equal((await record()).generation,rotatedExternally.generation);
 await tick();phase=0;mode="normal";venueId=venue+1;assert.equal((await enroll(issued,newKey,newSecret)).status,409);assert.equal((await record()).venueUserId,String(venue));venueId=venue;
 await tick();phase=0;const rotated=await enroll(issued,newKey,newSecret);assert.equal(rotated.status,200);assert.equal((await record()).venueUserId,String(venue));assert.notEqual((await record()).generation,rotatedExternally.generation);
 await tick();phase=0;assert.equal((await enroll(other)).status,409);assert.equal(await store.getBroker(foreign),null);
 before=calls;phase=0;assert.equal((await request("reveal-key",{},other)).status,403);
 phase=0;const reveal=await request("reveal-key",{});assert.equal(reveal.status,200);assert.deepEqual(reveal.body,{apiKey:newKey});assert.equal(reveal.headers.has("etag"),false);assert.equal(calls,before);
 phase=0;mode="revoke-after";assert.equal((await request("reveal-key",{},await issue())).status,403);
 phase=0;mode="generation";assert.equal((await request("reveal-key",{})).status,403);assert.equal(calls,before);
 const dispatcher=createRevealDispatcher(service,{readPassive:auth.readPassive,withSession},origin,()=>flags);
 const read=async(who=issued)=>{const r={protocol:revealProtocol,operation:"broker-reveal",requestId:randomUUID(),sentAt:Date.now(),token:who.token,sessionRevision:who.session.sessionRevision,origin,csrf:who.session.csrfToken,fetchSite:"same-origin",input:{}};
  const wire=await dispatcher(encodeReveal(r));assert.ok(!wire.toString().includes(newSecret));return decodeRevealReply(wire,r);};
 phase=0;mode="normal";assert.deepEqual(await read(),{ok:true,value:{apiKey:newKey}});
 phase=0;mode="flag";assert.deepEqual(await read(),{ok:false,code:"unavailable"});
 phase=0;mode="normal";assert.deepEqual(await read(),{ok:false,code:"unavailable"});
 flags=true;phase=0;const deniedReveal=await read(other);
 assert.deepEqual(deniedReveal,{ok:false,code:"forbidden",legacyError:"e5690ec11381baec1983c539"});
 assert.deepEqual(legacyErrorDetail("reveal",deniedReveal.code,deniedReveal.legacyError),{status:403,code:"testnet_request_rejected",message:"No verified TESTNET enrollment.",retryable:false});
 assert.equal(await receiptCount(),0);assert.equal(calls,before);
});
