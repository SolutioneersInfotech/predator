import {legacyErrorDetail} from "../src/runtime/testnetControlError.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {createSessionAuthority} from "../src/session/authority.ts";
import {createPostgresTestnetStore,createTestnetPool} from "../src/testnet/store.ts";
import {createTestnetControlService} from "../src/testnet/service.ts";
import {retirementProtocol,createRetirementDispatcher,encodeRetirement,decodeRetirementReply} from "../src/runtime/testnetControlRetirement.ts";

test("actual PG retirement transport all five ops, fresh GET-only preparation outside authority, historical receipt and final revocation fence",async t=>{
 const db=await admin("ta_paper"),auth=createSessionAuthority(process.env,false,["bot.manage","audit.read"]),
   store=createPostgresTestnetStore(createTestnetPool(process.env),process.env);
 const origin="https://workspace.invalid",scope={tenantId:randomUUID(),memberId:randomUUID()},foreign={tenantId:randomUUID(),memberId:randomUUID()},subject=randomUUID();
 for(const s of [scope,foreign]){
   await db.query("insert into ta.tenant values($1,'active')",[s.tenantId]);
   await db.query("insert into ta.member values($1,$2,'fixture',$3,'active')",[s.tenantId,s.memberId,subject]);
 }
 const issue=()=>auth.issue("fixture",subject,scope.tenantId);
 const issued=await issue(),other=await auth.issue("fixture",subject,foreign.tenantId),laterRevoked=await issue();
 const venue=parseInt(randomUUID().slice(0,8),16)+1,entryOrder=String(100000+parseInt(randomUUID().slice(0,8),16)),exitOrder=String(Number(entryOrder)+1);
 const stamp=1700000000000000,entry={id:randomUUID(),order_id:entryOrder,product_id:91,side:"buy",size:2,price:"101",created_at:stamp},
   exit={id:randomUUID(),order_id:exitOrder,product_id:91,side:"sell",size:2,price:"99",created_at:stamp+3};
 let held=false,offset=0,requests=0,open=false,mixed=false;
 const transport=async(url,init)=>{
   assert.equal(held,false,"provider GET must not hold authority transaction");assert.equal(init.method,"GET");
   requests++;const p=url.pathname;
   const result=p.endsWith("balances")?[{user_id:venue,asset_symbol:"USD",balance:"1"}]:
     p.endsWith("trading_preferences")?{user_id:venue}:p.endsWith("products")?
     [{id:91,symbol:"BTCUSD",contract_type:"perpetual_futures",state:"live",tick_size:"0.5",contract_value:"0.001",settling_asset:{symbol:"USD"}}]:
     p.endsWith("/orders/"+exitOrder)?{id:exitOrder,product_id:91,reduce_only:true,state:"closed",side:"sell",size:2,unfilled_size:0}:
     p.endsWith("fills")?[entry,exit,...(mixed?[{...exit,id:randomUUID(),order_id:"99123",created_at:stamp+1}]:[])]:
     p.endsWith("margined")&&open?[{product_id:91,size:1}]:[];
   return Response.json({success:true,result,meta:{after:null}});
 };
 const service=createTestnetControlService({TA_TESTNET_SECRET_KEY:randomUUID()},store,transport,()=>Date.now()+offset);
 t.after(()=>Promise.all([service.close(),store.close(),auth.close(),db.end()]));
 const resetBudget=()=>db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
 await resetBudget();
 assert.equal((await service.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()})).state,"connected");
 const make=async()=> (await service.command(scope,{action:"create",instrumentId:"91",strategyId:"TA-001.futures@1",frame:"5m",
  positionSize:"1",maxPositionSize:"2",maxDailyLoss:"10",stopLossPct:"1",takeProfitPct:"2"})).bot;
 const historical=await make(),unused=await make(),revokedBot=await make();
 const client=randomUUID().replaceAll("-","");
 await db.query("insert into ta_testnet.intent(client_id,bot_id,tenant_id,member_id,instrument_id,terms,reservation,state,venue_order_id) values($1,$2,$3,$4,'91',$5,'2','observed_filled',$6)",
   [client,historical.id,scope.tenantId,scope.memberId,{product:"91",size:2,side:"buy",action:"open"},entryOrder]);
 await store.recordFill(entry.id,client,historical.id,entry);
 let fences=0;
 const withSession=(token,session,work)=>auth.withSession(token,session,async()=>{
   assert.equal(held,false);held=true;fences++;try{return await work();}finally{held=false;}
 });
 const normal=createRetirementDispatcher(service,{readPassive:auth.readPassive,withSession},origin);
 const req=(action,input,who=issued,extra={})=>({protocol:retirementProtocol,operation:"retirement",action,input,requestId:randomUUID(),sentAt:Date.now(),
    token:who.token,sessionRevision:who.session.sessionRevision,origin,csrf:who.session.csrfToken,fetchSite:"same-origin",idempotencyKey:randomUUID(),...extra});
 const call=async(r,dispatcher=normal)=>decodeRetirementReply(await dispatcher(encodeRetirement(r)),r);
 const replay=r=>({...r,requestId:randomUUID(),sentAt:Date.now()});
 const base={id:historical.id,revision:"1",generation:"1"};
 const reject=(r,code,status=409)=>{assert.equal(r.ok,false);assert.equal(r.code,code);const detail=legacyErrorDetail("retirement",code,r.legacyError);assert.equal(detail?.status,status);assert.equal(detail?.code,code);assert.equal(detail?.retryable,false);};
 const missingCount=requests;
 reject(await call(req("discover",base,other)),"not_found",404);
 reject(await call(req("discover",{...base,generation:"2"})),"account_changed");
 assert.equal(requests,missingCount);
 // Existing prepare makes only mocked GETs outside both session fences.
 await resetBudget();const discover=req("discover",base),priorFences=fences;
 const found=await call(discover);
 assert.equal(found.ok,true,JSON.stringify(found));assert.deepEqual(found.value.candidates,[exitOrder]);
 assert.equal(found.value.disposition,"manual_close");assert.equal(fences,priorFences+2);
 let count=requests;assert.deepEqual(await call(replay(discover)),found);assert.equal(requests,count);
 const preview=req("preview",{...base,orderId:exitOrder});
 await resetBudget();mixed=true;reject(await call(preview),"intervening_fills");mixed=false;
 await resetBudget();const proof=await call(preview);assert.equal(proof.ok,true,JSON.stringify(proof));
 const confirm=req("confirm",{...base,orderId:exitOrder,disposition:"manual_close",confirmation:"manual_close",token:proof.value.token,expiresAt:proof.value.expiresAt});
 await resetBudget();reject(await call(req("confirm",{...confirm.input,token:"a".repeat(64)})),"preview_expired_or_changed");
 await resetBudget();const receipt=await call(confirm);assert.deepEqual(receipt,{ok:true,value:{id:historical.id,disposition:"manual_close"}});
 count=requests;assert.deepEqual(await call(replay(confirm)),receipt);assert.equal(requests,count);
 // An expired historical preview receipt is still exactly replayable and
 // carries its original token/expiry; not replaced with new proof.
 offset=61000;assert.deepEqual(await call(replay(preview)),proof);assert.equal(requests,count);offset=0;
 assert.deepEqual(await call(req("archive",{...base,confirmation:"archive"},issued,{idempotencyKey:confirm.idempotencyKey})),{ok:false,code:"idempotency_conflict"});
 assert.equal(requests,count);
 // Lost response after actual retirement commit: same authorized key
 // replays exact durable historical decision, with no extra mocked GET.
 await resetBudget();const archive=req("archive",{...base,confirmation:"archive"});
 let archiveFences=0;
 const lost=createRetirementDispatcher(service,{readPassive:auth.readPassive,withSession:async(...args)=>{
   const result=await withSession(...args);
   if(++archiveFences===2)throw Error("fixture response lost after committed retirement");
   return result;
 }},origin);
 assert.deepEqual(await call(archive,lost),{ok:false,code:"outcome_unknown"});
 assert.equal((await db.query("select 1 from ta_testnet.retirement where bot_id=$1 and kind='archive'",[historical.id])).rowCount,1);
 count=requests;assert.deepEqual(await call(replay(archive)),{ok:true,value:{id:historical.id,disposition:"archive"}});assert.equal(requests,count);
 await resetBudget();open=true;const deletion=req("delete",{...base,id:unused.id,confirmation:"delete"});
 reject(await call(deletion),"account_not_flat");open=false;
 await resetBudget();assert.deepEqual(await call(deletion),{ok:true,value:{id:unused.id,disposition:"delete"}});
 count=requests;assert.deepEqual(await call(replay(deletion)),{ok:true,value:{id:unused.id,disposition:"delete"}});assert.equal(requests,count);
 // Revoke between authorized preparation and the second session fence.
 // Snapshot and quota changes may exist, but no retirement decision/receipt.
 let rechecks=0;
 const revoked=createRetirementDispatcher(service,{readPassive:auth.readPassive,withSession:async(token,session,work)=>{
    if(++rechecks===2)await auth.revoke(token,session.csrfToken);
    return withSession(token,session,work);
 }},origin);
 const fresh=req("archive",{...base,id:revokedBot.id,confirmation:"archive"},laterRevoked);
 await resetBudget();count=requests;
 assert.deepEqual(await call(fresh,revoked),{ok:false,code:"forbidden"});
 assert.equal(rechecks,2);assert.ok(requests>count);
 assert.equal((await db.query("select 1 from ta_testnet.retirement where bot_id=$1",[revokedBot.id])).rowCount,0);
 assert.equal((await db.query("select 1 from ta_testnet.command_receipt where tenant_id=$1 and member_id=$2 and request_key=$3",
   [scope.tenantId,scope.memberId,fresh.idempotencyKey])).rowCount,0);
 // Existing admin/quarantine semantics remain kernel-local; shared
 // inventory cannot be previewed as quarantine without the actual grant.
 const disputed=await make(),c=randomUUID().replaceAll("-",""),disputedFill=randomUUID();
 await db.query("insert into ta_testnet.intent(client_id,bot_id,tenant_id,member_id,instrument_id,terms,reservation,state,venue_order_id) values($1,$2,$3,$4,'91',$5,'1','observed_filled','7788')",
   [c,disputed.id,scope.tenantId,scope.memberId,{product:"91",size:1,side:"buy",action:"open"}]);
 await store.recordFill(disputedFill,c,disputed.id,{...entry,id:disputedFill,order_id:7788,size:1});
 const quarantine=req("preview",{...base,id:disputed.id});
 await resetBudget();reject(await call(quarantine),"inventory_mismatch");
 await db.query("insert into ta_testnet.retirement_admin values($1,$2)",[scope.tenantId,scope.memberId]);
 await resetBudget();const q=await call(quarantine);assert.equal(q.ok,true,JSON.stringify(q));assert.equal(q.value.disposition,"quarantine");
 // Admin grant loss before confirmation retains disposition fence.
 await db.query("delete from ta_testnet.retirement_admin where tenant_id=$1 and member_id=$2",[scope.tenantId,scope.memberId]);
 await resetBudget();reject(await call(req("confirm",{...base,id:disputed.id,disposition:"quarantine",confirmation:"quarantine",token:q.value.token,expiresAt:q.value.expiresAt})),"inventory_mismatch");
});
