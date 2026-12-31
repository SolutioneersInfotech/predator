import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {createPostgresTestnetStore,createTestnetPool,TestnetBusyError,TestnetDeploymentDrainError} from "../src/testnet/store.ts";

test("live intent admission requires exact active canonical lock, scope, generation, bot product and gate",async t=>{
 const db=await admin("ta_paper"),store=createPostgresTestnetStore(createTestnetPool(process.env)),rival=createPostgresTestnetStore(createTestnetPool(process.env));
 t.after(()=>Promise.all([db.end(),store.close(),rival.close()]));
 const scope={tenantId:randomUUID(),memberId:randomUUID()},other={tenantId:randomUUID(),memberId:randomUUID()};
 const venueUserId="9087654321",generation="1";
 const account={...scope,encryptedCredentials:Buffer.from("synthetic"),accountHint:"fixture",venueUserId,generation:"0",state:"connected",lastVerifiedAt:null,lastError:null,snapshot:null};
 assert.equal(await store.upsertBroker(account,"0"),true);
 assert.equal(await store.upsertBroker({...account,...other,venueUserId:"9087654322"},"0"),true);
 const botFor=s=>({...s,id:randomUUID(),revision:1,state:"running",instrumentId:"17",symbol:"fixture",strategyId:"trend",frame:"5m",
    positionSize:"1",maxPositionSize:"3",maxDailyLoss:"1",stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null});
 const bot=botFor(scope),foreign=botFor(other);
 await store.insertBot(bot);await store.insertBot(foreign);
 const day=new Date().toISOString().slice(0,10);
 const candidate=(action="open",patch={})=>({...scope,botId:bot.id,clientId:randomUUID().replaceAll("-",""),instrumentId:"17",
    terms:{action,product:"17",side:action==="open"?"buy":"sell",size:1,limit:null,riskBasis:{venueUserId,generation,admittedAt:Date.now(),currency:"USD",multiplier:"1",flatGenesis:true}},
    reservation:"1",...patch});
 const begin=(i,g=generation,d=day)=>store.beginExecutionIntent(i,g,d);
 await assert.rejects(begin(candidate()),TestnetBusyError);
 await store.withLock(other,"17",()=>assert.rejects(begin(candidate()),TestnetBusyError));
 await store.withLock(scope,"17",()=>assert.rejects(begin(candidate()),TestnetBusyError),"9087654323");
 // Detached inherited async context is not an active lock.
 let release,leaked;
 const hold=new Promise(resolve=>{release=resolve;});
 await store.withLock(scope,"17",async()=>{leaked=hold.then(()=>begin(candidate()));});
 const denied=assert.rejects(leaked,TestnetBusyError);release();await denied;
 const accepted=candidate();
 await store.withLock(scope,"17",async()=>{
   await assert.rejects(rival.withLock(scope,"other-product",()=>assert.fail("canonical lock overlap")),TestnetBusyError);
   for(const g of [undefined,null,"0","01","2","9223372036854775808"])await assert.rejects(store.beginExecutionIntent(candidate(),g,day),TestnetBusyError);
   for(const i of [candidate("open",{botId:foreign.id}),candidate("open",{...other}),candidate("open",{instrumentId:"18",terms:{...candidate().terms,product:"18"}}),
      candidate("open",{terms:{...candidate().terms,product:"18"}}),candidate("open",{reservation:"2"}),candidate("open",{terms:{...candidate().terms,action:"invalid"}})])
      await assert.rejects(begin(i),TestnetBusyError);
   await assert.rejects(begin(candidate()),TestnetBusyError);
   assert.equal(await store.beginDailyRiskEvaluation(bot,day),"pending");
   assert.equal(await store.completeDailyRiskEvaluation(bot,day,false),true);
   await assert.rejects(begin(candidate(),generation,"2000-01-01"),TestnetBusyError);
   const wrongVenue=candidate();wrongVenue.terms.riskBasis.venueUserId="999";
   await assert.rejects(begin(wrongVenue),TestnetBusyError);
   await begin(accepted);
   await assert.rejects(begin(accepted),{code:"23505"});
 });
 const durable=async()=>(await db.query("select i.client_id,i.state,i.terms,e.kind,e.facts from ta_testnet.intent i join ta_testnet.event e using(client_id) where i.bot_id=$1",[bot.id])).rows;
 assert.deepEqual(await durable(),[{client_id:accepted.clientId,state:"submitting",terms:accepted.terms,kind:"submitting",facts:accepted.terms}]);
 assert.equal((await rival.listUnresolvedIntents(bot.id)).length,1);
 // The preexisting fence must serialize through COMMIT even on strict path.
 const sha="c".repeat(40);
 try{
   await db.query("begin");
   await db.query("update ta_testnet.release_admission set attempt_sha=$1,requested_at=now() where singleton",[sha]);
   const blocked=assert.rejects(store.withLock(scope,"17",()=>begin(candidate())),TestnetDeploymentDrainError);
   await db.query("commit");await blocked;
   await store.withLock(scope,"17",async()=>{
      const scheduled=candidate("close");scheduled.terms.candleClose=1800000000;
      await assert.rejects(begin(scheduled),TestnetDeploymentDrainError);
      // Existing verified mark-based protective close with no risk basis remains possible.
      const close=candidate("close");delete close.terms.riskBasis;
      await store.beginExecutionIntent(close,generation);
      await assert.rejects(begin(candidate("close"),"2"),TestnetBusyError);
   });
 }finally{
   await db.query("rollback").catch(()=>{});
   await db.query("update ta_testnet.release_admission set attempt_sha=null,requested_at=null where singleton and attempt_sha=$1",[sha]);
 }
 assert.equal((await durable()).length,2);
 const fresh=await store.getBot(scope,bot.id);
 await store.updateBot({...fresh,state:"paused"},fresh.revision);
 await store.withLock(scope,"17",()=>assert.rejects(begin(candidate("close")),TestnetBusyError));
 // Explicit legacy fixture seam still accepts historical rows; strict live path does not.
 const historical=candidate("close");delete historical.terms.riskBasis;
 await store.beginIntent(historical);
 assert.equal((await durable()).length,3);
});
