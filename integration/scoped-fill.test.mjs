import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {createPostgresTestnetStore,createTestnetPool,TestnetFillScopeError} from "../src/testnet/store.ts";

test("scoped fill store preserves pre-observed legacy/late receipts, exact retry and concurrent collision, rejects mismatched durable scope and 043 local abort",async t=>{
 const db=await admin("ta_paper"),a=createPostgresTestnetStore(createTestnetPool(process.env)),b=createPostgresTestnetStore(createTestnetPool(process.env));
 t.after(()=>Promise.all([db.end(),a.close(),b.close()]));
 const scope={tenantId:randomUUID(),memberId:randomUUID()},other={tenantId:randomUUID(),memberId:randomUUID()};
 const botFor=s=>({...s,id:randomUUID(),revision:1,state:"stopped",instrumentId:"17",symbol:"fixture",strategyId:"trend",frame:"5m",
    positionSize:"1",maxPositionSize:"3",maxDailyLoss:"1",stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null});
 const bot=botFor(scope),foreignBot=botFor(other);
 await a.insertBot(bot);await a.insertBot(foreignBot);
 const candidate=(patch={})=>({...scope,botId:bot.id,clientId:randomUUID().replaceAll("-",""),instrumentId:"17",
    terms:{action:"close",product:"17",side:"sell",size:3,limit:null},reservation:"3",...patch});
 const i=candidate();await a.beginIntent(i);await a.recordEvent(i.clientId,"unknown","unknown",{reason:"fixture"});
 const rawId="legacy-"+randomUUID(),facts={id:123,order_id:789,product_id:17,side:"sell",size:1,price:"1.25"};
 const write=(store,id=rawId,f=facts,sc=scope,bid=bot.id,product="17",client=i.clientId)=>store.recordScopedFill(sc,bid,product,client,id,f);
 // Two independent connections race a pre-observed receipt, no durable order
 // ID or risk basis: one INSERT, one exact idempotent repeat.
 await Promise.all([write(a),write(b)]);
 const {rows:[pre]}=await db.query("select state,venue_order_id from ta_testnet.intent where client_id=$1",[i.clientId]);
 assert.deepEqual(pre,{state:"unknown",venue_order_id:null});
 assert.deepEqual((await a.dailyLossJournal(bot)).fills,[{venueId:rawId,clientId:i.clientId,facts}]);
 await a.recordEvent(i.clientId,"observed","observed_working",{venueId:"789"},"789");
 await b.recordEvent(i.clientId,"observed","observed_filled",{venueId:"789"},"789");
 // Historical terminal late evidence and exact raw identity remain accepted.
 const late="late-"+randomUUID();
 await write(a,late,{...facts,id:"late"});await write(b,late,{...facts,id:"late"});
 await assert.rejects(write(a,rawId,{...facts,size:2}),/testnet_fill_conflict/);
 for(const [sc,bid,product,client] of [[other,bot.id,"17",i.clientId],[scope,foreignBot.id,"17",i.clientId],
   [scope,bot.id,"18",i.clientId],[scope,bot.id,"17",randomUUID().replaceAll("-","")]])
   await assert.rejects(write(a,rawId,facts,sc,bid,product,client),TestnetFillScopeError);
 // Existing schema permits independent foreign bot FK and owner fields.
 const wrong=candidate({botId:foreignBot.id});await a.beginIntent(wrong);
 await assert.rejects(write(a,"wrong-"+randomUUID(),facts,scope,foreignBot.id,"17",wrong.clientId),TestnetFillScopeError);
 const aborted=candidate({terms:{action:"close",product:"17",side:"sell",size:1,limit:null,candleClose:1800000000}});
 await a.beginIntent(aborted);
 await a.withLock(scope,"17",()=>a.recordNotDispatched(bot,aborted.clientId,"expired_before_dispatch"));
 await assert.rejects(write(a,"abort-"+randomUUID(),facts,scope,bot.id,"17",aborted.clientId),/local non-dispatch has no fills/);
 const race="race-"+randomUUID(),outcome=await Promise.allSettled([write(a,race,{...facts,id:"a"}),write(b,race,{...facts,id:"b"})]);
 assert.equal(outcome.filter(x=>x.status==="fulfilled").length,1);
 assert.equal(outcome.filter(x=>x.status==="rejected"&&/testnet_fill_conflict/.test(x.reason.message)).length,1);
 // Simulate a conflicting scope mutation between INSERT conflict and
 // fresh replay SELECT on a dedicated synthetic test connection.
 const mutable=candidate();await a.beginIntent(mutable);
 const mutableId="mutable-"+randomUUID();
 await write(a,mutableId,facts,scope,bot.id,"17",mutable.clientId);
 const pool=createTestnetPool(process.env),query=pool.query.bind(pool);
 const racing=createPostgresTestnetStore(pool);
 try{
   let changed=false;
   pool.query=async (...args)=>{
     const result=await query(...args);
     if(!changed&&String(args[0]).includes("inserted as")){
       changed=true;assert.equal(result.rows[0].inserted,false);
       await db.query("update ta_testnet.intent set member_id=$1 where client_id=$2",[other.memberId,mutable.clientId]);
     }
     return result;
   };
   await assert.rejects(write(racing,mutableId,facts,scope,bot.id,"17",mutable.clientId),TestnetFillScopeError);
   assert.equal(changed,true);
 }finally{
   await db.query("update ta_testnet.intent set member_id=$1 where client_id=$2",[scope.memberId,mutable.clientId]);
   await racing.close();
 }
 assert.equal((await a.dailyLossJournal(bot)).fills.length,4);
 assert.equal((await db.query("select count(*)::int as n from ta_testnet.fill where client_id in ($1,$2)",[wrong.clientId,aborted.clientId])).rows[0].n,0);
 // Cancellation journal only on exact current working identity/order;
 // two sessions claim once, no stale or foreign cancel event.
 const cancel=candidate();await a.beginIntent(cancel);
 await a.recordEvent(cancel.clientId,"observed","observed_working",{venueId:"4321"},"4321");
 const claim=(store,sc=scope,bid=bot.id,order="4321")=>store.recordScopedCancelAttempt(sc,bid,"17",cancel.clientId,order);
 assert.equal(await claim(a,other),false);
 assert.equal(await claim(a,scope,foreignBot.id),false);
 assert.equal(await claim(a,scope,bot.id,"4322"),false);
 await db.query("update ta_testnet.intent set member_id=$1 where client_id=$2",[other.memberId,cancel.clientId]);
 assert.equal(await claim(a),false);
 await db.query("update ta_testnet.intent set member_id=$1 where client_id=$2",[scope.memberId,cancel.clientId]);
 const claims=await Promise.all([claim(a),claim(b)]);
 assert.deepEqual(claims.sort(),[false,true]);assert.equal(await claim(a),false);
 assert.deepEqual((await db.query("select state,venue_order_id from ta_testnet.intent where client_id=$1",[cancel.clientId])).rows,[{state:"canceling",venue_order_id:"4321"}]);
 assert.deepEqual((await db.query("select kind,facts from ta_testnet.event where client_id=$1 and kind='canceling'",[cancel.clientId])).rows,[{kind:"canceling",facts:null}]);
});
