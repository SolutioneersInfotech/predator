import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {createPostgresTestnetStore,createTestnetPool,TestnetEventScopeError,TestnetEventStaleError} from "../src/testnet/store.ts";

test("scoped journal CAS: concurrent transitions, pre-observed legacy fill, null-safe order, stale terminal receipt and 043",async t=>{
 const db=await admin("ta_paper"),a=createPostgresTestnetStore(createTestnetPool(process.env)),b=createPostgresTestnetStore(createTestnetPool(process.env));
 t.after(()=>Promise.all([db.end(),a.close(),b.close()]));
 const scope={tenantId:randomUUID(),memberId:randomUUID()},other={tenantId:randomUUID(),memberId:randomUUID()};
 const botFor=s=>({...s,id:randomUUID(),revision:1,state:"stopped",instrumentId:"17",symbol:"fixture",strategyId:"trend",frame:"5m",
    positionSize:"1",maxPositionSize:"3",maxDailyLoss:"1",stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null});
 const bot=botFor(scope),foreign=botFor(other);await a.insertBot(bot);await a.insertBot(foreign);
 const candidate=(patch={})=>({...scope,botId:bot.id,clientId:randomUUID().replaceAll("-",""),instrumentId:"17",
    terms:{action:"close",product:"17",side:"sell",size:3,limit:null},reservation:"3",...patch});
 const i=candidate();await a.beginIntent(i);
 const observe=(store,prior,order,kind,next,facts,venueId,sc=scope,bid=bot.id,product="17",client=i.clientId)=>
   store.recordScopedEvent(sc,bid,product,client,prior,order,kind,next,facts,venueId);
 const events=async client=>(await db.query("select kind,facts from ta_testnet.event where client_id=$1 order by sequence",[client])).rows;
 // Competing callbacks from identical prior submitting/no order receipt.
 const race=await Promise.allSettled([
  observe(a,"submitting",null,"observed","acknowledged",{venueId:"789"},"789"),
  observe(b,"submitting",null,"unknown","unknown",{status:503},null)]);
 assert.equal(race.filter(r=>r.status==="fulfilled").length,1);
 assert.equal(race.filter(r=>r.status==="rejected"&&r.reason instanceof TestnetEventStaleError).length,1);
 assert.equal((await events(i.clientId)).length,2);
 const current=(await a.listUnresolvedIntents(bot.id))[0];
 if(current.state==="unknown")await observe(a,"unknown",null,"observed","acknowledged",{venueId:"789"},"789");
 await assert.rejects(observe(b,"acknowledged",null,"unknown","unknown",{reason:"stale"}),TestnetEventStaleError);
 await assert.rejects(observe(b,"acknowledged","789","unknown","discrepancy",{observedVenueId:"999"},"999"),TestnetEventStaleError);
 // Repeat unchanged current working observations legitimately; this is
 // state/order CAS, not an event-cursor/idempotency claim.
 await observe(a,"acknowledged","789","observed","observed_working",{venueId:"789",remaining:1},"789");
 await observe(a,"observed_working","789","observed","observed_working",{venueId:"789",remaining:1},"789");
 await observe(b,"observed_working","789","observed","observed_working",{venueId:"789",remaining:1},"789");
 await assert.rejects(observe(a,"observed_working","789","unknown","not_dispatched",{}),/invalid_transition/);
 const before=(await events(i.clientId)).length;
 for(const [sc,bid,product] of [[other,bot.id,"17"],[scope,foreign.id,"17"],[scope,bot.id,"18"]])
  await assert.rejects(observe(a,"observed_working","789","unknown","unknown",{},null,sc,bid,product),TestnetEventScopeError);
 assert.equal((await events(i.clientId)).length,before);
 // Historical unknown order with no stored venue ID/basis: fill before
 // observed event, then terminal evidence. A lost commit ACK's stale
 // unknown fallback must not overwrite or append to that terminal receipt.
 const historical=candidate();await a.beginIntent(historical);
 await a.recordEvent(historical.clientId,"unknown","unknown",{reason:"historical"});
 const facts={id:123,order_id:456,product_id:17,side:"sell",size:3,price:"1.25"};
 await a.recordScopedFill(scope,bot.id,"17",historical.clientId,"legacy-"+randomUUID(),facts);
 await observe(a,"unknown",null,"observed","observed_filled",{venueId:"456",rawState:"filled",remaining:0},"456",scope,bot.id,"17",historical.clientId);
 await assert.rejects(observe(b,"unknown",null,"unknown","unknown",{reason:"lost_commit_ack"},null,scope,bot.id,"17",historical.clientId),TestnetEventStaleError);
 await assert.rejects(observe(b,"observed_filled","456","unknown","unknown",{},null,scope,bot.id,"17",historical.clientId),TestnetEventStaleError);
 assert.equal((await events(historical.clientId)).length,3);
 assert.deepEqual((await db.query("select state,venue_order_id from ta_testnet.intent where client_id=$1",[historical.clientId])).rows,[{state:"observed_filled",venue_order_id:"456"}]);
 // Exact working→canceling journal claim then stale pre-cancel observer
 // cannot reopen it; a later current reconciliation may record cancel.
 assert.equal(await a.recordScopedCancelAttempt(scope,bot.id,"17",i.clientId,"789"),true);
 await assert.rejects(observe(b,"observed_working","789","observed","observed_working",{venueId:"789"},"789"),TestnetEventStaleError);
 await observe(a,"canceling","789","observed","observed_canceled",{venueId:"789"},"789");
 await assert.rejects(observe(b,"observed_canceled","789","unknown","unknown",{}),TestnetEventStaleError);
 // Independent FK inconsistency and durable local abort never mutate.
 const wrong=candidate({botId:foreign.id});await a.beginIntent(wrong);
 await assert.rejects(observe(a,"submitting",null,"unknown","unknown",{},null,scope,foreign.id,"17",wrong.clientId),TestnetEventScopeError);
 assert.equal((await events(wrong.clientId)).length,1);
 const aborted=candidate({terms:{action:"close",product:"17",side:"sell",size:1,limit:null,candleClose:1800000000}});
 await a.beginIntent(aborted);
 await a.withLock(scope,"17",()=>a.recordNotDispatched(bot,aborted.clientId,"expired_before_dispatch"));
 for(const prior of ["submitting","not_dispatched"])
  await assert.rejects(observe(a,prior,null,"unknown","unknown",{},null,scope,bot.id,"17",aborted.clientId),TestnetEventStaleError);
 assert.equal((await events(aborted.clientId)).length,2);
});
