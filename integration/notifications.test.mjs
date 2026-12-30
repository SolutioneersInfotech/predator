import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {createFuturesStore} from "../src/derivatives/store.ts";
import {isolatedContinuousAnchor} from "./fixtures/continuous-anchor.mjs";
import {futuresValid} from "../src/derivatives/api/validation.ts";

const base={tenantId:randomUUID(),memberId:randomUUID()};
const other={tenantId:"00000000-0000-4000-8000-000000000005",memberId:"00000000-0000-4000-8000-000000000006"};

test("committed notifications survive replay, isolate account grants and distinguish health transitions",async t=>{
 const db=await admin("ta_paper");
 await db.query("insert into ta.tenant values($1,'active')",[base.tenantId]);
 await db.query("insert into ta.member values($1,$2,'fixture',$3,'active')",[base.tenantId,base.memberId,randomUUID()]);
 const scope=await isolatedContinuousAnchor(base);
 let store=createFuturesStore("PAPER",process.env);
 t.after(()=>Promise.all([db.end(),store.close()]));
 const project=()=>store.projectNotices(scope,["testnet","paper"]);
 const get=async(p={},s=scope)=>{
  const page=await store.inbox(s,["testnet"],p);
  assert.ok(futuresValid("NotificationPage",page));return page;
 };
 const bot=randomUUID(),keys=[scope.tenantId,scope.memberId];
 await db.query(`insert into ta_testnet.broker_account(tenant_id,member_id,provider,environment,encrypted_credentials,
   account_hint,verified_venue_id,state,snapshot) values($1,$2,'delta-india','india-testnet',''::bytea,'','981650001','error','{"sync":{"failures":1}}')`,keys);
 await db.query(`insert into ta_testnet.bot(id,tenant_id,member_id,revision,state,instrument_id,symbol,strategy_id,frame,
   position_size,max_position_size,max_daily_loss,stop_loss_pct,take_profit_pct,leverage)
   values ($3,$1,$2,1,'running','84','BTCUSD','fixture','5m','1','2','10','1','2','1')`,[...keys,bot]);
 const activity=event=>db.query("insert into ta_testnet.activity(tenant_id,member_id,bot_id,event,detail) values($1,$2,$3,$4,'PRIVATE_TEXT')",[...keys,bot,event]);
 await project();assert.equal((await get()).unreadCount,0);
 await db.query("begin");await activity("start");await project();assert.equal((await get()).unreadCount,0);await db.query("rollback");
 await activity("start");await activity("feed_stale");await activity("feed_stale");
 await db.query(`update ta_testnet.broker_account set snapshot='{"sync":{"failures":3}}' where (tenant_id,member_id)=($1,$2)`,keys);
 await Promise.all([project(),project()]);await project();
 const page=await get();
 assert.deepEqual(page.items.map(x=>x.type).sort(),["BOT_STARTED","BROKER_DEGRADED","STALE_FEED"]);
 assert.equal(page.unreadCount,3);
 const marker=await store.inbox(scope,["testnet"],{action:"watermark"});
 assert.deepEqual(await store.inbox(scope,["testnet"],{action:"watermark"}),marker);
 assert.equal(JSON.stringify(page).includes("PRIVATE_TEXT"),false);
 assert.equal((await get({severity:"warning"})).items.length,2);
 assert.equal((await store.inbox(scope,["picks"],{})).unreadCount,0);
 for(const s of [await isolatedContinuousAnchor(other),await isolatedContinuousAnchor(base)]){
  assert.equal((await get({},s)).unreadCount,0);
  await assert.rejects(get({action:"read",id:page.items[0].id},s),{code:"42501"});
 }
 await get({action:"read",id:page.items[0].id});
 assert.notDeepEqual(await store.inbox(scope,["testnet"],{action:"watermark"}),marker);
 await get({action:"preferences",muted:["risk"]});
 await store.close();store=createFuturesStore("PAPER",process.env);
 await activity("risk_cap");
 await db.query("update ta_testnet.broker_account set state='connected',last_verified_at=now(),updated_at=now() where (tenant_id,member_id)=($1,$2)",keys);
 await project();await project();
 assert.equal((await get()).unreadCount,3);
 assert.equal((await get({category:"broker"})).items[0].type,"BROKER_RECOVERED");
 assert.deepEqual((await get()).muted,["risk"]);
 assert.equal((await get({action:"readAll"})).unreadCount,0);
 const client=randomUUID().replaceAll("-","");
 await db.query(`insert into ta_testnet.intent(client_id,bot_id,tenant_id,member_id,instrument_id,terms,reservation,state)
   values($4,$3,$1,$2,'84','{"size":3}','1','observed_working')`,[...keys,bot,client]);
 const event=(kind,facts)=>db.query("insert into ta_testnet.event(client_id,kind,facts) values ($1,$2,$3)",[client,kind,facts]);
 await event("unknown",{status:503});await event("unknown",{status:503});
 await project();assert.equal((await get()).unreadCount,1);
 await db.query("insert into ta_testnet.fill(venue_id,client_id,bot_id,facts) values($1,$2,$3,$4)",[randomUUID(),client,bot,{size:1}]);
 await event("observed",{rawState:"open",remaining:2});await project();
 await db.query("update ta_testnet.intent set state='observed_canceled' where client_id=$1",[client]);
 await event("observed",{rawState:"cancelled",remaining:2});await project();
 const execution=await get({category:"execution"});
 assert.deepEqual(execution.items.map(i=>i.type).sort(),["ORDER_CANCELED","ORDER_UNCERTAIN","PARTIAL_FILL"]);
 assert.ok(execution.items.every(i=>i.resourceId===bot&&!i.hypothetical));
 assert.ok(!JSON.stringify(execution).includes(client));
 // An uncertain order stays unresolved through working and partial-fill
 // observations until a confirmed terminal fill; restart/replay emits once.
 const filledClient=randomUUID().replaceAll("-","");
 await db.query(`insert into ta_testnet.intent(client_id,bot_id,tenant_id,member_id,instrument_id,terms,reservation,state)
   values($4,$3,$1,$2,'84','{"size":3}','1','observed_working')`,[...keys,bot,filledClient]);
 const filledEvent=(kind,facts)=>db.query("insert into ta_testnet.event(client_id,kind,facts) values ($1,$2,$3)",[filledClient,kind,facts]);
 await filledEvent("unknown",{status:503});await project();
 await filledEvent("observed",{rawState:"open",remaining:3});await project();
 await db.query("insert into ta_testnet.fill(venue_id,client_id,bot_id,facts) values($1,$2,$3,$4)",[randomUUID(),filledClient,bot,{size:1}]);
 await filledEvent("observed",{rawState:"open",remaining:2});await project();
 await store.close();store=createFuturesStore("PAPER",process.env);
 await db.query("insert into ta_testnet.fill(venue_id,client_id,bot_id,facts) values($1,$2,$3,$4)",[randomUUID(),filledClient,bot,{size:2}]);
 await db.query("update ta_testnet.intent set state='observed_filled' where client_id=$1",[filledClient]);
 await filledEvent("observed",{rawState:"filled",remaining:0});await project();
 await filledEvent("observed",{rawState:"filled",remaining:0});await project();await project();
 const reconciled=(await get({category:"execution"})).items.filter(i=>i.type==="RECONCILED");
 assert.equal(reconciled.length,1);assert.equal(reconciled[0].resourceId,bot);
 assert.ok(!JSON.stringify(reconciled).includes(filledClient));
 // Migration 034 records a verified negative acknowledgement without
 // equating it to a cancel/fill; project that exact evidence as a rejection.
 const rejectedClient=randomUUID().replaceAll("-","");
 await db.query(`insert into ta_testnet.intent(client_id,bot_id,tenant_id,member_id,instrument_id,terms,reservation,state)
   values($4,$3,$1,$2,'84','{"size":3,"action":"open"}','1','observed_rejected')`,[...keys,bot,rejectedClient]);
 await db.query("insert into ta_testnet.event(client_id,kind,facts) values($1,'observed',$2)",
   [rejectedClient,{rawState:"rejected",status:400,code:"insufficient_margin"}]);
 await project();await project();
 const rejection=(await get({category:"execution"})).items.filter(i=>i.type==="ORDER_REJECTED");
 assert.equal(rejection.length,1);assert.equal(rejection[0].resourceId,bot);
 assert.ok(!JSON.stringify(rejection).includes(rejectedClient));
 await db.query("update ta_testnet.bot set last_signal=$1 where id=$2",[{at:new Date(Date.now()+1).toISOString()},bot]);
 await project();await project();
 assert.equal((await get({category:"feed"})).items[0].type,"FEED_RECOVERED");
 await get({action:"preferences",muted:[]});
 await db.query("update ta_testnet.bot set state='emergency_stopped',stop_pending=true where id=$1",[bot]);
 await project();await project();
 assert.equal((await get({severity:"critical"})).items[0].type,"EMERGENCY_STOP");
 await db.query("insert into ta_testnet.activity(tenant_id,member_id,bot_id,event,detail) values($1,$2,$3,'emergency_reconciled',$4)",[...keys,bot,"Bot orders reconciled. Residual account position (1) requires owner review."]);
 const note="Bot orders reconciled. No residual account position observed for this instrument.";
 await db.query("update ta_testnet.bot set last_error=$1,stop_pending=false where id=$2",[note,bot]);
 await db.query("insert into ta_testnet.activity(tenant_id,member_id,bot_id,event,detail) values($1,$2,$3,'emergency_reconciled',$4)",[...keys,bot,note]);
 await project();
 assert.deepEqual((await get({category:"reconciliation"})).items.map(i=>i.type).sort(),["EMERGENCY_RECONCILED","RECONCILIATION_REQUIRED"]);
 const order=randomUUID();
 await db.query(`insert into ta.outbox values($1,$2,1,$3,'b08b.exit.rejected',1,now(),$4)`,
   [scope.tenantId,scope.accountId,randomUUID(),{orderId:order}]);
 const rejected=randomUUID(),expired=randomUUID();
 await db.query(`insert into ta.outbox values($1,$2,2,$3,'b08.observation.recorded',1,now(),$4),
   ($1,$2,3,$5,'b08.order.expired',1,now(),$6)`,
   [scope.tenantId,scope.accountId,randomUUID(),{orderId:rejected,state:"rejected"},randomUUID(),{orderId:expired}]);
 await project();
 const simulation=await store.inbox(scope,["paper"],{});
 assert.deepEqual(simulation.items.map(i=>[i.type,i.environment,i.resourceId]).sort((a,b)=>a[0].localeCompare(b[0])),[
   ["ORDER_EXPIRED","PAPER",expired],["ORDER_REJECTED","PAPER",rejected],["PROTECTION_REJECTED","PAPER",order]]);
 await db.query("delete from ta.account_grant where (tenant_id,account_id,user_id)=($1,$2,$3)",[scope.tenantId,scope.accountId,scope.memberId]);
 await assert.rejects(get(),{code:"42501"});
});
