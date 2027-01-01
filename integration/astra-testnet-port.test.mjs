import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {createSessionAuthority} from "../src/session/authority.ts";
import {createPostgresTestnetStore,createTestnetPool} from "../src/testnet/store.ts";
import {createTestnetControlService} from "../src/testnet/service.ts";
import {createControlReadDispatcher,encodeControlRead,decodeControlRead} from "../src/runtime/testnetControlReadV2.ts";
import {createStagedAstraTestnetPort} from "../src/runtime/astraTestnetPort.ts";

test("Astra read.2 actual disposable PostgreSQL authority and snapshots: scoped parity, changed cut and final revocation",async t=>{
 const db=await admin("ta_paper"),store=createPostgresTestnetStore(createTestnetPool(process.env));
 const api=createSessionAuthority(process.env,false,["bot.manage","audit.read"]),
   kernel=createSessionAuthority(process.env,false,["bot.manage","audit.read"]),
   restricted=createSessionAuthority(process.env);
 let venueRequests=0;
 const service=createTestnetControlService({...process.env,TA_TESTNET_SECRET_KEY:randomUUID()},store,async()=>{
   venueRequests++;assert.fail("Astra must not call exchange");
 });
 t.after(()=>Promise.all([db.end(),store.close(),api.close(),kernel.close(),restricted.close(),service.close()]));
 const origin="https://workspace.invalid",a={tenantId:randomUUID(),memberId:randomUUID()},
   b={tenantId:randomUUID(),memberId:randomUUID()},subject=randomUUID(),stamp=new Date().toISOString();
 const instrument={id:"17",symbol:"BTCUSD",kind:"perpetual_futures",tick:"0.5",lot:"0.001",settlementCurrency:"USD",markPrice:"40000",maxLeverage:"10"};
 for(const [scope,balance] of [[a,"123.45"],[b,"678.90"]]){
   await db.query("insert into ta.tenant values($1,'active')",[scope.tenantId]);
   await db.query("insert into ta.member values($1,$2,'fixture',$3,'active')",[scope.tenantId,scope.memberId,subject]);
   const venueUserId=String(100000000+Math.floor(Math.random()*800000000));
   const snapshot={provider:"delta-india",environment:"india-testnet",mode:"TESTNET",state:"connected",enrolled:true,
     accountHint:"synthetic-not-for-display",lastVerifiedAt:stamp,lastError:null,balances:[{asset:"USD",balance,available:balance,blockedMargin:"0"}],
     positions:[],orders:[],fills:[],instruments:[instrument],pnl:{unrealized:null,realized:null,currency:null},
     sync:{riskVenueUserId:venueUserId,metadataAt:Date.parse(stamp),retryAt:0,failures:0,attemptedAt:Date.parse(stamp)}};
   assert.equal(await store.upsertBroker({...scope,generation:"0",venueUserId,state:"connected",lastVerifiedAt:stamp,lastError:null,
     accountHint:"synthetic-not-for-display",encryptedCredentials:Buffer.from("disposable-fixture-never-decrypted"),snapshot},"0"),true);
 }
 const aa=await api.issue("fixture",subject,a.tenantId),bb=await api.issue("fixture",subject,b.tenantId);
 const reads={
   watermark:s=>store.watermark(s),
   botCount:async s=>(await store.listBots(s)).length,
   proof:async s=>{
     const row=await store.orderEvidenceAccount(s);
     if(!row?.venueUserId||row.tenantId!==s.tenantId||row.memberId!==s.memberId||row.state!=="connected"||
       row.lastError||row.snapshot?.sync?.riskVenueUserId!==row.venueUserId||row.lastVerifiedAt!==row.snapshot.lastVerifiedAt)return null;
     return {generation:row.generation,stamp:row.lastVerifiedAt};
   }
 };
 let held=0,during=async()=>{},calls=[];
 const auth={readPassive:api.readPassive,withSession:async(token,expected,work)=>api.withSession(token,expected,async()=>{
   held++;try{return await work();}finally{held--;}
 })};
 const dispatch=createControlReadDispatcher(service,reads,kernel,origin);
 const read=async r=>{
   assert.equal(held,0,"no API authority lock around IPC");calls.push(r);
   const response=decodeControlRead(await dispatch(encodeControlRead(r)),r);
   await during(r);return response;
 };
 const port=createStagedAstraTestnetPort(read,auth,origin);
 const ctx=x=>({token:x.token,session:x.session,origin,csrf:x.session.csrfToken,fetchSite:"same-origin"});
 const run=(x,question="How much margin is blocked?",topic="margin")=>port(ctx(x),{mode:"testnet",question},topic);
 const rA=await run(aa),rB=await run(bb);
 assert.match(rA.rows[0].value,/123\.45/);assert.doesNotMatch(JSON.stringify(rA),/678\.90|synthetic-not-for-display/);
 assert.match(rB.rows[0].value,/678\.90/);assert.doesNotMatch(JSON.stringify(rB),/123\.45|synthetic-not-for-display/);
 assert.equal(venueRequests,0);
 const n=calls.length;
 await assert.rejects(port({...ctx(aa),token:bb.token},{mode:"testnet",question:"margin"},"margin"),/unauthorized/);
 assert.equal(calls.length,n);
 const over=await run(aa,"Show my bots","bots");assert.match(over.summary,/0 matching TESTNET bots/);
 // Mutate a real synthetic persisted cut only after a decoded broker read;
 // the final proof/watermark must refuse the otherwise valid old projection.
 during=async r=>{
   if(r.operation!=="broker")return;
   during=async()=>{};
   const row=await store.getBroker(a),nextStamp=new Date(Date.now()).toISOString();
   assert.equal(await store.refreshBroker({...row,lastVerifiedAt:nextStamp,snapshot:{...row.snapshot,lastVerifiedAt:nextStamp,
     balances:[{asset:"USD",balance:"345.67",available:"345.67",blockedMargin:"0"}]}}),true);
 };
 assert.deepEqual((await run(aa)).rows,[]);
 assert.match((await run(aa)).rows[0].value,/345\.67/);
 // The final API authority transaction, not merely the remote kernel's
 // earlier session check, must refuse disclosure after final reply revoke.
 let waters=0;
 during=async r=>{if(r.operation==="watermark"&&++waters===2)await api.revoke(aa.token,aa.session.csrfToken);};
 await assert.rejects(run(aa),/unauthorized/);
 during=async()=>{};
 assert.match((await run(bb)).rows[0].value,/678\.90/);
 // A kernel with fewer effective permissions rejects before private reads.
 const restrictedDispatch=createControlReadDispatcher(service,reads,restricted,origin);
 const denied=createStagedAstraTestnetPort(async r=>decodeControlRead(await restrictedDispatch(encodeControlRead(r)),r),auth,origin);
 await assert.rejects(denied(ctx(bb),{mode:"testnet",question:"margin"},"margin"),/unauthorized/);
 assert.equal(venueRequests,0);
});
