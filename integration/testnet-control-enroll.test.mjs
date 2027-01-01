import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {createSessionAuthority} from "../src/session/authority.ts";
import {createPostgresTestnetStore,createTestnetPool} from "../src/testnet/store.ts";
import {createTestnetControlService} from "../src/testnet/service.ts";
import {legacyErrorDetail} from "../src/runtime/testnetControlError.ts";
import {createEnrollDispatcher,encodeEnroll,decodeEnrollReply,enrollProtocol} from "../src/runtime/testnetControlEnroll.ts";

test("Staged enroll ABI real PG final authority, venue/generation/watermark/15s and no plaintext persistence or receipt",async t=>{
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
  if(mode==="revoke-before"&&at===1||mode==="revoke-after"&&at===2||mode==="revoke-disclose"&&at===3)await auth.revoke(token,session.csrfToken);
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
 t.after(async()=>{await Promise.all([service.close(),store.close(),auth.close(),db.end()]);});
 const dispatch=createEnrollDispatcher(service,{readPassive:auth.readPassive,withSession},origin,()=>flags);
 const enroll=async(who=issued,key=apiKey,secret=apiSecret,extra={})=>{
   const r={protocol:enrollProtocol,operation:"broker-enroll",requestId:randomUUID(),sentAt:Date.now(),token:who.token,sessionRevision:who.session.sessionRevision,origin,csrf:who.session.csrfToken,fetchSite:"same-origin",
     input:{provider:"delta-india",environment:"india-testnet",apiKey:key,apiSecret:secret,...extra}};
   const wire=await dispatch(encodeEnroll(r));
   assert.ok(![apiKey,apiSecret,newKey,newSecret].some(v=>wire.toString().includes(v)));
   return decodeEnrollReply(wire,r);
 };
 const record=()=>store.getBroker(scope),receiptCount=async()=>(await db.query("select count(*)::int n from ta_testnet.command_receipt where tenant_id=$1 and member_id=$2",[scope.tenantId,scope.memberId])).rows[0].n;
 const unknown={ok:false,code:"outcome_unknown"};
 const rejected=r=>{assert.equal(r.ok,false);assert.equal(r.code,"legacy_rejected");assert.equal(legacyErrorDetail("enroll",r.code,r.legacyError)?.status,409);};
 await tick();mode="revoke-before";phase=0;let before=calls;
 assert.deepEqual(await enroll(await issue()),{ok:false,code:"forbidden"});assert.equal(calls,before);assert.equal(await record(),null);
 await tick();mode="revoke-after";phase=0;
 assert.deepEqual(await enroll(await issue()),unknown);assert.ok(calls>before);assert.equal(await record(),null);
 await tick();mode="revoke-after";phase=0;failedProvider=true;before=calls;
 assert.deepEqual(await enroll(await issue()),unknown);assert.ok(calls>before);assert.equal(await record(),null);
 await tick();mode="normal";phase=0;failedProvider=false;flags=false;before=calls;
 assert.deepEqual(await enroll(),{ok:false,code:"unavailable"});assert.equal(calls,before);assert.equal(await record(),null);
 flags=true;
 const first=await enroll();assert.equal(first.ok,true);assert.equal(first.value.state,"connected");
 const initial=await record();assert.equal(initial.venueUserId,String(venue));assert.ok(!JSON.stringify(initial.encryptedCredentials).includes(apiKey)&&!JSON.stringify(initial.encryptedCredentials).includes(apiSecret));
 await tick();phase=0;mode="stale";rejected(await enroll(issued,newKey,newSecret));assert.equal((await record()).generation,initial.generation);
 await tick();phase=0;mode="refresh";rejected(await enroll(issued,newKey,newSecret));
 const sameGeneration=await record();assert.equal(sameGeneration.generation,initial.generation);assert.deepEqual(sameGeneration.encryptedCredentials,initial.encryptedCredentials);
 await tick();phase=0;mode="generation";rejected(await enroll(issued,newKey,newSecret));
 const rotatedExternally=await record();assert.notEqual(rotatedExternally.generation,initial.generation);assert.deepEqual(rotatedExternally.encryptedCredentials,initial.encryptedCredentials);
 await tick();phase=0;mode="gate";try{rejected(await enroll(issued,newKey,newSecret));}finally{await openGate();}
 assert.equal((await record()).generation,rotatedExternally.generation);
 await tick();phase=0;mode="flag";assert.deepEqual(await enroll(issued,newKey,newSecret),unknown);flags=true;
 assert.equal((await record()).generation,rotatedExternally.generation);
 await tick();phase=0;mode="normal";venueId=venue+1;rejected(await enroll(issued,newKey,newSecret));assert.equal((await record()).venueUserId,String(venue));venueId=venue;
 await tick();phase=0;const rotated=await enroll(issued,newKey,newSecret,{accountId:String(venue)});assert.equal(rotated.ok,true);assert.equal(rotated.value.state,"connected");
 assert.equal((await record()).venueUserId,String(venue));assert.notEqual((await record()).generation,rotatedExternally.generation);
 await tick();phase=0;const beforeDisclosure=await record();mode="revoke-disclose";
 assert.deepEqual(await enroll(await issue(),apiKey,apiSecret),unknown);
 // Final commit is not rolled back by loss of permission before disclosure.
 const undisclosed=await record();assert.notEqual(undisclosed.generation,beforeDisclosure.generation);
 assert.equal(undisclosed.venueUserId,String(venue));
 await tick();phase=0;mode="normal";rejected(await enroll(other));assert.equal(await store.getBroker(foreign),null);
 assert.equal(await receiptCount(),0);
});
