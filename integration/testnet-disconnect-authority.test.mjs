import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import express from "express";
import {admin} from "../db/scripts/admin.mjs";
import {createSessionAuthority} from "../src/session/authority.ts";
import {createPostgresTestnetStore,createTestnetPool,TestnetStopDisconnectedError} from "../src/testnet/store.ts";
import {createTestnetControlService} from "../src/testnet/service.ts";
import {testnetRouter} from "../src/testnet/router.ts";

test("disconnect HTTP authority, fresh flat CAS, durable pending/intent fences and concurrent emergency stop",{timeout:90000},async t=>{
 const db=await admin("ta_paper"),auth=createSessionAuthority(process.env,false,["bot.manage","audit.read"]),
   store=createPostgresTestnetStore(createTestnetPool(process.env),process.env),
   rival=createPostgresTestnetStore(createTestnetPool(process.env));
 t.after(()=>Promise.all([store.close(),rival.close(),auth.close(),db.end()]));
 const origin="https://workspace.invalid",subject=randomUUID();
 let held=0,phase=0,mode="normal",transportMode="normal",venue=0,hook=async()=>{};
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
   if(mode==="revoke-before"&&at===1||mode==="revoke-after"&&at===2)await auth.revoke(token,session.csrfToken);
   if(at===2)await hook();
   const response=await auth.withSession(token,session,async()=>{held++;try{return await work();}finally{held--;}});
   if(mode==="lost"&&at===2)throw Error("synthetic response lost after committed disconnect");
   return response;
 };
 const app=express();
 app.use(express.json(),async(req,res,next)=>{
   const token=req.get("X-Fixture-Token"),session=token&&await auth.readPassive(token);
   if(!session)return res.sendStatus(403);
   res.locals.token=token;res.locals.session=session;next();
 });
 app.use(testnetRouter(svc,{withSession},origin));
 const server=await new Promise(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));});
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const request=async(f,who=f.issued)=>{
   const response=await fetch("http://127.0.0.1:"+server.address().port+"/broker/disconnect",{method:"POST",
     headers:{"Content-Type":"application/json","Origin":origin,"X-Fixture-Token":who.token,"X-CSRF-Token":who.session.csrfToken},body:"{}",
     signal:AbortSignal.timeout(10000)});
   const body=await response.json().catch(()=>null);
   assert.ok(!JSON.stringify(body).includes(f.apiKey)&&!JSON.stringify(body).includes(f.apiSecret));
   return {status:response.status,body};
 };
 let f=await fixture(false),n=calls.length;
 phase=0;assert.equal((await request(f)).status,200);assert.equal(await store.getBroker(f.scope),null);
 assert.equal(calls.length,n);
 f=await fixture();
 const current=()=>store.getBroker(f.scope),bot=()=>store.getBot(f.scope,f.bot.id);
 const before=await current(),originalBot=await bot();
 for(const attempt of ["revoke-before","revoke-after","position","order","generation","cut","gate","unresolved"]){
   await reset();phase=0;mode="normal";transportMode="normal";hook=async()=>{};
   if(attempt.startsWith("revoke"))mode=attempt;
   if(attempt==="position"||attempt==="order")transportMode=attempt;
   if(attempt==="generation")hook=async()=>{const a=await current();assert.equal(await store.upsertBroker(a,a.generation),true);};
   if(attempt==="cut")hook=async()=>{const a=await current();assert.equal(await store.refreshBroker({...a,snapshot:{...a.snapshot,pnl:{...a.snapshot.pnl,currency:"CHANGED"}}}),true);};
   const gate="b".repeat(40);
   if(attempt==="gate")hook=()=>db.query("update ta_testnet.release_admission set attempt_sha=$1,requested_at=clock_timestamp() where singleton",[gate]);
   if(attempt==="unresolved"){
     await store.beginIntent({...f.scope,clientId:randomUUID().replaceAll("-",""),botId:f.bot.id,instrumentId:"91",
       terms:{action:"open",product:"91",side:"buy",size:1,limit:null},reservation:"1"});
   }
   n=calls.length;
   try{
     const r=await request(f,await f.issue());assert.equal(r.status,attempt.startsWith("revoke")?403:409,JSON.stringify([attempt,r]));
     if(attempt==="revoke-before")assert.equal(calls.length,n);
     assert.notEqual((await current()).state,"disconnected");
     assert.deepEqual((await current()).encryptedCredentials,before.encryptedCredentials);
     assert.deepEqual(await bot(),originalBot);
   }finally{if(attempt==="gate")await db.query("update ta_testnet.release_admission set attempt_sha=null,requested_at=null where singleton and attempt_sha=$1",[gate]);}
 }
 mode="normal";transportMode="normal";hook=async()=>{};
 // Retired historical records are immutable, not a reason to overlook
 // contradictory account-wide ownership. Even if both bots have an
 // authorized disposition, duplicate canonical order/fill identity blocks.
 for(const collision of ["order","fill"]){
   f=await fixture();await reset();phase=0;
   await db.query("update ta_testnet.bot set state='stopped' where id=$1",[f.bot.id]);
   const other={...f.bot,id:randomUUID(),state:"stopped"};
   await store.insertBot(other);
   const account=await current(),alias=randomUUID();
   for(const [i,b] of [f.bot,other].entries()){
     const client=randomUUID().replaceAll("-","");
     const order=collision==="order"?(i===0?"123":"00123"):String(400+i);
     const fill=collision==="fill"?(i===0?alias:alias.replaceAll("-","").toUpperCase()):randomUUID();
     await db.query(`insert into ta_testnet.intent(client_id,bot_id,tenant_id,member_id,instrument_id,terms,reservation,state,venue_order_id)
       values($1,$2,$3,$4,$5,'{}','0','observed_filled',$6)`,[client,b.id,b.tenantId,b.memberId,b.instrumentId,order]);
     await db.query("insert into ta_testnet.fill(venue_id,client_id,bot_id,facts) values($1,$2,$3,'{}')",[fill,client,b.id]);
     // Synthetic admin fixture only; no actual retirement/provider action.
     await db.query(`insert into ta_testnet.retirement(bot_id,tenant_id,member_id,generation,venue,instrument,kind,revision,evidence)
       values($1,$2,$3,$4,$5,$6,'archive',1,'{}')`,[b.id,b.tenantId,b.memberId,account.generation,account.venueUserId,b.instrumentId]);
   }
   let storeEntered=false,journalEntered=false;
   const original=store.deleteBrokerVerified.bind(store);
   store.deleteBrokerVerified=(scope,proof,check)=>{storeEntered=true;return original(scope,proof,ids=>{journalEntered=true;return check(ids);});};
   try{
     assert.equal((await request(f)).status,409,collision);
     assert.equal(storeEntered,true);assert.equal(journalEntered,false);
     assert.deepEqual((await current()).encryptedCredentials,account.encryptedCredentials);
   }finally{store.deleteBrokerVerified=original;}
 }
 const delay=()=>new Promise(resolve=>setTimeout(resolve,30));
 // Stop is the first durable lock holder. Disconnect cannot erase a
 // credential after that already-committed pending emergency stop.
 f=await fixture(); await reset();phase=0;
 let stopLocked,allowStop,finalEntered;
 const stopped=new Promise(resolve=>stopLocked=resolve),waitStop=new Promise(resolve=>allowStop=resolve),
   entered=new Promise(resolve=>finalEntered=resolve);
 let stopFirst;
 // Stage the stop after the ordinary sync has committed its fresh cut,
 // before the disconnect's final local authority/venue-lock transaction.
 hook=async()=>{
   stopFirst=rival.withCommand(f.scope,randomUUID(),"stop-first",async()=>{
     const count=await rival.requestStop(f.scope,f.bot.id);stopLocked();await waitStop;return {count};
   });
   await stopped;finalEntered();
 };
 const rejected=request(f);
 try{await Promise.race([entered,rejected.then(result=>assert.fail(JSON.stringify(result)))]);await delay();}
 finally{allowStop();}
 assert.equal((await stopFirst).count,1);assert.equal((await rejected).status,409);
 assert.equal((await current()).state,"connected");assert.ok((await bot()).stopPending);
 // Stop may commit while the long read-only history qualification is
 // paused. The old repeatable-read snapshot must then fail its final locks.
 f=await fixture();await reset();phase=0;hook=async()=>{};
 let historyStarted,allowHistory;
 const history=new Promise(resolve=>historyStarted=resolve),waitHistory=new Promise(resolve=>allowHistory=resolve);
 const originalDelete=store.deleteBrokerVerified.bind(store);
 store.deleteBrokerVerified=(scope,proof,verify)=>originalDelete(scope,proof,async ids=>{
   const verified=await verify(ids);assert.equal(verified,true);
   historyStarted();await waitHistory;return verified;
 });
 const stale=request(f);
 try{
   await Promise.race([history,stale.then(result=>assert.fail(JSON.stringify(result)))]);
   const urgent=await rival.withCommand(f.scope,randomUUID(),"stop-during-history",()=>rival.requestStop(f.scope,f.bot.id));
   assert.equal(urgent,1);
 }finally{allowHistory();}
 assert.equal((await stale).status,409);assert.equal((await current()).state,"connected");
 assert.ok((await bot()).stopPending);
 store.deleteBrokerVerified=originalDelete;
 // Disconnect first: an emergency stop waiting on the broker lock must
 // observe disconnected rather than strand a credentialless pending stop.
 f=await fixture();await reset();phase=0;hook=async()=>{};
 let disconnectLocked,allowDisconnect;
 const locked=new Promise(resolve=>disconnectLocked=resolve),waitDisconnect=new Promise(resolve=>allowDisconnect=resolve);
 const originalLock=store.withLock.bind(store);
 store.withLock=(scope,key,work,venue)=>originalLock(scope,key,async client=>{
   if(key==="disconnect"){
     const query=client.query.bind(client);
     client.query=async(text,...args)=>{
       const result=await query(text,...args);
       if(text.includes("select 1 from ta_testnet.broker_account")&&text.includes("for update")){
         disconnectLocked();await waitDisconnect;
       }
       return result;
     };
   }
   return work(client);
 },venue);
 const initialGeneration=(await current()).generation;
 const disconnectFirst=request(f);
 let stopAfter;
 try{
   await Promise.race([locked,disconnectFirst.then(result=>assert.fail(JSON.stringify(result)))]);
   stopAfter=assert.rejects(rival.withCommand(f.scope,randomUUID(),"stop-after",
     ()=>rival.requestStop(f.scope,f.bot.id)),TestnetStopDisconnectedError);
   await delay();
 }finally{allowDisconnect();}
 const success=await disconnectFirst;assert.equal(success.status,200,JSON.stringify(success));await stopAfter;
 store.withLock=originalLock;
 const disconnected=await current(),stoppedBot=await bot();
 assert.equal(disconnected.generation,String(BigInt(initialGeneration)+1n));
 assert.equal(disconnected.encryptedCredentials.length,0);assert.equal(disconnected.snapshot,null);
 assert.equal(stoppedBot.state,"stopped");assert.equal(stoppedBot.stopPending,false);
 n=calls.length;
 phase=0;assert.equal((await request(f)).status,200);assert.equal(calls.length,n);
 assert.equal((await current()).generation,disconnected.generation);
 // Lost response after commit: repeat without another read or mutation.
 f=await fixture();await reset();phase=0;mode="lost";
 const initial=(await current()).generation;
 assert.equal((await request(f)).status,503);assert.equal((await current()).state,"disconnected");
 n=calls.length;phase=0;mode="normal";assert.equal((await request(f)).status,200);
 assert.equal(calls.length,n);assert.equal((await current()).generation,String(BigInt(initial)+1n));
 // Lost actual PostgreSQL COMMIT acknowledgment (including timeout code)
 // is a 503 unknown outcome, never a false 409 that claims no deletion.
 f=await fixture();await reset();phase=0;mode="normal";
 const committedGeneration=(await current()).generation;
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
 try{assert.equal((await request(f)).status,503);}
 finally{store.withLock=lockMethod;}
 assert.equal((await current()).state,"disconnected");
 n=calls.length;phase=0;assert.equal((await request(f)).status,200);
 assert.equal(calls.length,n);assert.equal((await current()).generation,String(BigInt(committedGeneration)+1n));
});
