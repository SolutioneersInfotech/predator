import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {createSessionAuthority} from "../src/session/authority.ts";
import {createPostgresTestnetStore,createTestnetPool} from "../src/testnet/store.ts";
import {createTestnetControlService} from "../src/testnet/service.ts";
import {createStagedPrivateTestnetApi,PrivateTestnetApiError} from "../src/runtime/testnetControlApi.ts";
import {legacyErrorDetail} from "../src/runtime/testnetControlError.ts";
import {createDisconnectDispatcher,encodeDisconnect,decodeDisconnectReply,disconnectProtocol} from "../src/runtime/testnetControlDisconnect.ts";

test("Staged disconnect ABI real authority, fresh verified flat and journal fences, explicit repeat after unknown",{timeout:90000},async t=>{
 const db=await admin("ta_paper"),auth=createSessionAuthority(process.env,false,["bot.manage","audit.read"]),
   store=createPostgresTestnetStore(createTestnetPool(process.env),process.env);
 t.after(()=>Promise.all([store.close(),auth.close(),db.end()]));
 const origin="https://workspace.invalid",subject=randomUUID();
 let held=0,phase=0,mode="normal",transportMode="normal",venue=0,hook=async()=>{},enabled=true;
 const calls=[],reset=()=>db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
 const transport=async(url,init)=>{
   assert.equal(held,0,"GET outside authority transaction");assert.equal(init.method,"GET");
   calls.push(url.pathname);
   const p=url.pathname,result=p.endsWith("balances")?[{user_id:venue,asset_symbol:"USD",balance:"100"}]:
     p.endsWith("trading_preferences")?{user_id:venue}:p.endsWith("products")?
     [{id:91,symbol:"BTCUSD",contract_type:"perpetual_futures",state:"live",tick_size:"0.5",contract_value:"0.001",settling_asset:{symbol:"USD"}}]:
     p.endsWith("margined")&&transportMode==="position"?[{product_id:91,size:1}]:
     p.endsWith("orders")&&transportMode==="order"?[{id:345,product_id:91,side:"buy",size:1,unfilled_size:1,state:"open"}]:[];
   return Response.json({success:true,result,meta:{after:null}});
 };
 const svc=createTestnetControlService({TA_TESTNET_ARMED:"1",TA_TESTNET_SECRET_KEY:randomUUID()},store,transport);
 t.after(()=>svc.close());
 const fixture=async(enroll=true)=>{
   const scope={tenantId:randomUUID(),memberId:randomUUID()};
   await db.query("insert into ta.tenant values($1,'active')",[scope.tenantId]);
   await db.query("insert into ta.member values($1,$2,'fixture',$3,'active')",[scope.tenantId,scope.memberId,subject]);
   const issue=()=>auth.issue("fixture",subject,scope.tenantId),issued=await issue();
   const apiKey=randomUUID(),apiSecret=randomUUID();
   venue=parseInt(randomUUID().slice(0,8),16)+1;
   if(enroll){
     await reset();
     assert.equal((await svc.enroll(scope,{apiKey,apiSecret})).state,"connected");
   }
   const bot={...scope,id:randomUUID(),revision:1,state:"running",instrumentId:"91",symbol:"BTCUSD",strategyId:"TA-001.futures@1",frame:"5m",
     positionSize:"1",maxPositionSize:"2",maxDailyLoss:"10",stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null};
   if(enroll)await store.insertBot(bot);
   return {scope,issue,issued,apiKey,apiSecret,bot};
 };
 const withSession=async(token,session,work)=>{
   const at=++phase;
   if(mode==="revoke-before"&&at===1||mode==="revoke-after"&&at===2||mode==="revoke-disclose"&&at===3)await auth.revoke(token,session.csrfToken);
   if(at===2)await hook();
   const response=await auth.withSession(token,session,async()=>{held++;try{return await work();}finally{held--;}});
   if(mode==="lost"&&at===2)throw Error("synthetic response lost after committed disconnect");
   return response;
 };
 const dispatch=createDisconnectDispatcher(svc,{readPassive:auth.readPassive,withSession},origin,()=>enabled);
 const request=async(f,who=f.issued,extra={})=>{
   const r={protocol:disconnectProtocol,operation:"broker-disconnect",requestId:randomUUID(),sentAt:Date.now(),token:who.token,sessionRevision:who.session.sessionRevision,
     origin,csrf:who.session.csrfToken,fetchSite:"same-origin",input:{},...extra};
   const wire=await dispatch(encodeDisconnect(r));
   assert.ok(!wire.toString().includes(f.apiKey)&&!wire.toString().includes(f.apiSecret));
   return decodeDisconnectReply(wire,r);
 };
 const unknown={ok:false,code:"outcome_unknown"},forbidden={ok:false,code:"forbidden"};
 let f=await fixture(false),n=calls.length;
 phase=0;assert.equal((await request(f)).value.state,"disconnected");assert.equal(await store.getBroker(f.scope),null);assert.equal(calls.length,n);
 f=await fixture();
 const current=()=>store.getBroker(f.scope),bot=()=>store.getBot(f.scope,f.bot.id);
 const before=await current(),originalBot=await bot();
 enabled=false;phase=0;n=calls.length;assert.deepEqual(await request(f),{ok:false,code:"unavailable"});assert.equal(calls.length,n);enabled=true;
 for(const attempt of ["revoke-before","revoke-after","position","order","generation","cut","gate","unresolved"]){
   await reset();phase=0;mode="normal";transportMode="normal";hook=async()=>{};
   if(attempt.startsWith("revoke"))mode=attempt;
   if(attempt==="position"||attempt==="order")transportMode=attempt;
   if(attempt==="generation")hook=async()=>{const a=await current();assert.equal(await store.upsertBroker(a,a.generation),true);};
   if(attempt==="cut")hook=async()=>{const a=await current();assert.equal(await store.refreshBroker({...a,snapshot:{...a.snapshot,pnl:{...a.snapshot.pnl,currency:"CHANGED"}}}),true);};
   const gate="b".repeat(40);
   if(attempt==="gate")hook=()=>db.query("update ta_testnet.release_admission set attempt_sha=$1,requested_at=clock_timestamp() where singleton",[gate]);
   if(attempt==="unresolved")await store.beginIntent({...f.scope,clientId:randomUUID().replaceAll("-",""),botId:f.bot.id,instrumentId:"91",terms:{action:"open",product:"91",side:"buy",size:1,limit:null},reservation:"1"});
   n=calls.length;
   try{
     const result=await request(f,await f.issue());
     if(attempt.startsWith("revoke"))assert.deepEqual(result,attempt==="revoke-before"?forbidden:unknown,attempt);
     else{assert.equal(result.code,"legacy_rejected",attempt);assert.equal(legacyErrorDetail("disconnect",result.code,result.legacyError)?.status,409,attempt);}
     if(attempt==="revoke-before")assert.equal(calls.length,n);
     assert.notEqual((await current()).state,"disconnected");
     assert.deepEqual((await current()).encryptedCredentials,before.encryptedCredentials);
     assert.deepEqual(await bot(),originalBot);
   }finally{if(attempt==="gate")await db.query("update ta_testnet.release_admission set attempt_sha=null,requested_at=null where singleton and attempt_sha=$1",[gate]);}
 }
 mode="normal";transportMode="normal";hook=async()=>{};
 // A verified empty account commits once; independent foreign session sees
 // only its own absent broker, not another tenant's binding.
 f=await fixture();await reset();phase=0;
 const original=await current();
 const foreign=await fixture(false);venue=Number(original.venueUserId);n=calls.length;
 assert.equal((await request(foreign)).value.state,"disconnected");assert.equal(await store.getBroker(foreign.scope),null);assert.equal(calls.length,n);
 assert.deepEqual((await current()).encryptedCredentials,original.encryptedCredentials);
 phase=0;mode="revoke-disclose";assert.deepEqual(await request(f,await f.issue()),unknown);
 const committed=await current();assert.equal(committed.state,"disconnected");assert.equal(committed.encryptedCredentials.length,0);
 assert.equal(committed.generation,String(BigInt(original.generation)+1n));assert.equal((await bot()).state,"stopped");
 n=calls.length;phase=0;mode="normal";assert.equal((await request(f)).value.state,"disconnected");assert.equal(calls.length,n);assert.equal((await current()).generation,committed.generation);
 phase=0;mode="revoke-before";assert.deepEqual(await request(f,await f.issue()),forbidden);assert.equal(calls.length,n);
 // Actual committed disconnect with lost COMMIT acknowledgement must not
 // claim no mutation; deliberate repeat is fenced and performs no new GET.
 f=await fixture();await reset();phase=0;mode="normal";
 const initial=(await current()).generation;
 const lockMethod=store.withLock.bind(store);
 store.withLock=(scope,key,work,venue)=>lockMethod(scope,key,async client=>{
   if(key==="disconnect"){
     const query=client.query.bind(client);
     client.query=async(text,...args)=>{
       const result=await query(text,...args);
       if(text==="commit")throw Object.assign(Error("synthetic lost commit acknowledgement"),{code:"57014"});
       return result;
     };
   }
   return work(client);
 },venue);
 try{assert.deepEqual(await request(f),unknown);}finally{store.withLock=lockMethod;}
 assert.equal((await current()).state,"disconnected");n=calls.length;phase=0;
 assert.equal((await request(f)).value.state,"disconnected");assert.equal(calls.length,n);assert.equal((await current()).generation,String(BigInt(initial)+1n));
 // Compose real identity authority, the staged API adapter and the
 // actual kernel dispatcher/codec on the already disconnected scope.
 // No synthetic permission bypass and no authority transaction across IPC.
 let adapterCalls=0;
 const bind=createStagedPrivateTestnetApi({disconnect:async r=>{adapterCalls++;return decodeDisconnectReply(await dispatch(encodeDisconnect(r)),r);}},auth,origin,()=>true);
 const ctx={token:f.issued.token,session:f.issued.session,origin,csrf:f.issued.session.csrfToken,fetchSite:"same-origin"};
 phase=0;assert.equal((await bind(ctx).disconnect()).state,"disconnected");assert.equal(adapterCalls,1);assert.equal(calls.length,n);
 assert.equal((await current()).generation,String(BigInt(initial)+1n));
 await assert.rejects(bind({...ctx,token:(await foreign.issue()).token}).disconnect(),
   e=>e instanceof PrivateTestnetApiError&&e.status===403);assert.equal(adapterCalls,1);
 assert.equal((await db.query("select count(*)::int n from ta_testnet.command_receipt where tenant_id=$1 and member_id=$2",[f.scope.tenantId,f.scope.memberId])).rows[0].n,0);
});
