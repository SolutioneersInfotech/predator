import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {createSessionAuthority} from "../src/session/authority.ts";
import {createPostgresTestnetStore,createTestnetPool} from "../src/testnet/store.ts";
import {createTestnetControlService} from "../src/testnet/service.ts";
import {refreshProtocol,createRefreshDispatcher,encodeRefresh,decodeRefreshReply} from "../src/runtime/testnetControlRefresh.ts";

test("actual PG refresh scope, GET-only preparation outside authority, final revocation and persisted snapshot",async t=>{
 const db=await admin("ta_paper"),auth=createSessionAuthority(process.env,false,["bot.manage","audit.read"]),
   store=createPostgresTestnetStore(createTestnetPool(process.env),process.env);
 const origin="https://workspace.invalid",scope={tenantId:randomUUID(),memberId:randomUUID()},foreign={tenantId:randomUUID(),memberId:randomUUID()},subject=randomUUID();
 for(const s of [scope,foreign]){
   await db.query("insert into ta.tenant values($1,'active')",[s.tenantId]);
   await db.query("insert into ta.member values($1,$2,'fixture',$3,'active')",[s.tenantId,s.memberId,subject]);
 }
 const issue=()=>auth.issue("fixture",subject,scope.tenantId);
 const issued=await issue(),other=await auth.issue("fixture",subject,foreign.tenantId),laterRevoked=await issue(),stale=await issue();
 const venue=parseInt(randomUUID().slice(0,8),16)+1;
 let held=false,offset=0,requests=0;
 const transport=async(url,init)=>{
   assert.equal(held,false,"provider GET must not hold authority transaction");assert.equal(init.method,"GET");
   requests++;const p=url.pathname;
   const result=p.endsWith("balances")?[{user_id:venue,asset_symbol:"USD",balance:"1"}]:
     p.endsWith("trading_preferences")?{user_id:venue}:p.endsWith("products")?
     [{id:91,symbol:"BTCUSD",contract_type:"perpetual_futures",state:"live",tick_size:"0.5",contract_value:"0.001",settling_asset:{symbol:"USD"}}]:[];
   return Response.json({success:true,result,meta:{after:null}});
 };
 const service=createTestnetControlService({TA_TESTNET_SECRET_KEY:randomUUID()},store,transport,()=>Date.now()+offset);
 t.after(()=>Promise.all([service.close(),store.close(),auth.close(),db.end()]));
 const resetBudget=()=>db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
 await resetBudget();
 const apiKey=randomUUID(),apiSecret=randomUUID();
 assert.equal((await service.enroll(scope,{apiKey,apiSecret})).state,"connected");
 let checks=0;
 const withSession=(token,session,work)=>auth.withSession(token,session,async()=>{
   assert.equal(held,false);held=true;checks++;try{return await work();}finally{held=false;}
 });
 const normal=createRefreshDispatcher(service,{readPassive:auth.readPassive,withSession},origin);
 const req=(who=issued,flag=false)=>({protocol:refreshProtocol,operation:"broker-refresh",requestId:randomUUID(),sentAt:Date.now(),
    token:who.token,sessionRevision:who.session.sessionRevision,origin,csrf:who.session.csrfToken,fetchSite:"same-origin",input:{},positionPnlEvidence:flag});
 const call=async(r,dispatcher=normal)=>{const wire=await dispatcher(encodeRefresh(r));assert.ok(!wire.includes(apiKey)&&!wire.includes(apiSecret));return decodeRefreshReply(wire,r);};
 let count=requests;
 const empty=await call(req(other));assert.equal(empty.ok,true);assert.equal(empty.value.state,"disconnected");assert.equal(requests,count);
 const revokedBefore=createRefreshDispatcher(service,{readPassive:async token=>{const s=await auth.readPassive(token);await auth.revoke(token,s.csrfToken);return s;},withSession},origin);
 assert.deepEqual(await call(req(stale),revokedBefore),{ok:false,code:"forbidden"});assert.equal(requests,count);
 await resetBudget();offset+=3000;const prior=checks;
 const refreshed=await call(req());assert.equal(refreshed.ok,true,JSON.stringify(refreshed));assert.equal(refreshed.value.state,"connected");assert.ok(requests>count);assert.equal(checks,prior+2);
 count=requests;const optIn=await call(req(issued,true));assert.equal(optIn.ok,true);assert.equal(requests,count);assert.equal(optIn.value.lastVerifiedAt,refreshed.value.lastVerifiedAt);
 let fences=0;
 const revokedAfter=createRefreshDispatcher(service,{readPassive:auth.readPassive,withSession:async(token,s,work)=>{
   if(++fences===2)await auth.revoke(token,s.csrfToken);return withSession(token,s,work);
 }},origin);
 await resetBudget();offset+=3000;count=requests;
 assert.deepEqual(await call(req(laterRevoked,true),revokedAfter),{ok:false,code:"outcome_unknown"});assert.equal(fences,2);assert.ok(requests>count);
 const persisted=await service.getStatus(scope);assert.notEqual(persisted.lastVerifiedAt,refreshed.value.lastVerifiedAt);
 count=requests;assert.equal((await call(req())).value.lastVerifiedAt,persisted.lastVerifiedAt);assert.equal(requests,count);
 assert.equal((await db.query("select 1 from ta_testnet.command_receipt where tenant_id=$1 and member_id=$2",[scope.tenantId,scope.memberId])).rowCount,0);
});
