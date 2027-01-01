import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {createSessionAuthority} from "../src/session/authority.ts";
import {createPostgresTestnetStore,createTestnetPool} from "../src/testnet/store.ts";
import {createTestnetControlService} from "../src/testnet/service.ts";
import {sealResumeSnapshot} from "../src/testnet/resume.ts";
import {legacyErrorDetail} from "../src/runtime/testnetControlError.ts";
import {createCommandDispatcher,encodeCommand,decodeCommandReply,commandProtocol} from "../src/runtime/testnetControlCommand.ts";

test("actual disposable PG lifecycle command authority, scoped receipt concurrency, resume identity and lost commit receipt",async t=>{
 const db=await admin("ta_paper"),auth=createSessionAuthority(process.env,false,["bot.manage","audit.read"]),
   restricted=createSessionAuthority(process.env),store=createPostgresTestnetStore(createTestnetPool(process.env));
 const origin="https://workspace.invalid",a={tenantId:randomUUID(),memberId:randomUUID()},b={tenantId:randomUUID(),memberId:randomUUID()},subject=randomUUID();
 const providerCalls=[];
 const service=createTestnetControlService({TA_TESTNET_ARMED:"1",TA_TESTNET_SECRET_KEY:randomUUID()},store,async(...args)=>{
   providerCalls.push(args.length);throw Error("provider access forbidden in this fixture");
 });
 t.after(()=>Promise.all([db.end(),auth.close(),restricted.close(),store.close(),service.close()]));
 for(const scope of [a,b]){
   await db.query("insert into ta.tenant values($1,'active')",[scope.tenantId]);
   await db.query("insert into ta.member values($1,$2,'fixture',$3,'active')",[scope.tenantId,scope.memberId,subject]);
 }
 const issued=await auth.issue("fixture",subject,a.tenantId),foreign=await auth.issue("fixture",subject,b.tenantId),otherSession=await auth.issue("fixture",subject,a.tenantId);
 const botFor=(scope,instrumentId="17")=>({...scope,id:randomUUID(),state:"running",revision:1,instrumentId,symbol:"BTCUSD",strategyId:"TA-001.futures@1",frame:"5m",
   positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"3",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null});
 const bot={...botFor(a),id:"a"+randomUUID().slice(1)},other=botFor(b),peer={...botFor(a,"18"),state:"stopped",symbol:"ETHUSD"};
 await store.insertBot(bot);await store.insertBot(other);await store.insertBot(peer);
 const venueUserId="94321101",stamp=new Date().toISOString(),snapshot={provider:"delta-india",environment:"india-testnet",mode:"TESTNET",state:"connected",enrolled:true,
   accountHint:"fixture",lastVerifiedAt:stamp,lastError:null,balances:[],positions:[],orders:[],fills:[],
   instruments:[{id:"17",symbol:"BTCUSD",kind:"perpetual_futures",tick:"0.5",lot:"1",settlementCurrency:"USD",markPrice:"100",maxLeverage:"10"}],
   pnl:{unrealized:null,realized:null,currency:null},sync:{metadataAt:Date.now(),retryAt:0,failures:0,attemptedAt:Date.now(),riskVenueUserId:venueUserId}};
 snapshot.sync.resumeProof=sealResumeSnapshot(snapshot,stamp,venueUserId,true);
 assert.equal(await store.upsertBroker({...a,encryptedCredentials:Buffer.from("synthetic unusable"),accountHint:"fixture",venueUserId,generation:"0",
    state:"connected",lastVerifiedAt:stamp,lastError:null,snapshot},"0"),true);
 const req=(who,command,extra={})=>({protocol:commandProtocol,operation:"bot-lifecycle",requestId:randomUUID(),sentAt:Date.now(),
   token:who.token,sessionRevision:who.session.sessionRevision,origin,csrf:who.session.csrfToken,fetchSite:"same-origin",idempotencyKey:randomUUID(),command,...extra});
 const normal=createCommandDispatcher(service,auth,origin),call=async(d,r)=>decodeCommandReply(await d(encodeCommand(r)),r);
 const p=req(issued,{action:"pause",id:bot.id.toUpperCase(),revision:"1"});
 const same={...p,requestId:randomUUID()};
 const result=await Promise.all([call(normal,p),call(normal,same)]);
 assert.deepEqual(result[0],result[1]);assert.equal(result[0].ok,true);assert.equal(result[0].value.bot.state,"paused");
 assert.equal(result[0].value.bot.id,bot.id);
 assert.deepEqual(await call(normal,{...p,requestId:randomUUID(),command:{...p.command,id:bot.id}}),{ok:false,code:"idempotency_conflict"});
 assert.equal((await store.getBot(a,bot.id)).revision,2);
 assert.equal((await store.listActivity(bot.id,20)).filter(x=>x.event==="pause").length,1);
 assert.deepEqual(await call(normal,req(issued,{action:"stop",id:bot.id,revision:"2"},{idempotencyKey:p.idempotencyKey})),{ok:false,code:"idempotency_conflict"});
 assert.equal((await call(normal,req(foreign,{action:"pause",id:other.id,revision:"1"},{idempotencyKey:p.idempotencyKey}))).ok,true);
 const notFound=r=>{assert.equal(r.ok,false);assert.equal(r.code,"not_found");assert.deepEqual(legacyErrorDetail("command",r.code,r.legacyError),{status:404,code:"testnet_request_rejected",message:"Bot not found.",retryable:false});};
 notFound(await call(normal,req(foreign,{action:"pause",id:bot.id,revision:"2"})));
 assert.throws(()=>encodeCommand(req(issued,{action:"pause",id:bot.id,revision:"2"},{tenantId:b.tenantId})));
 const lostGrant=createCommandDispatcher(service,{readPassive:auth.readPassive,withSession:restricted.withSession},origin);
 assert.deepEqual(await call(lostGrant,p),{ok:false,code:"forbidden"});
 // Current exact resume identity is derived inside the command dispatcher.
 const identity={sessionRevision:issued.session.sessionRevision,sessionKey:createHash("sha256").update(issued.token).digest("hex")};
 const preview=await service.resumePreview(a,bot.id,identity);
 assert.equal(preview.action,"resume",JSON.stringify(preview.blockers));
 const resume=req(issued,{action:"resume",id:bot.id,revision:preview.revision,reconciliationProof:preview.proof});
 const resumed=await call(normal,resume);assert.equal(resumed.ok,true);assert.equal(resumed.value.bot.state,"running");
 assert.deepEqual(await call(normal,{...resume,requestId:randomUUID(),sentAt:Date.now()}),resumed);
 assert.deepEqual(await call(normal,req(otherSession,resume.command,{idempotencyKey:resume.idempotencyKey})),{ok:false,code:"idempotency_conflict"});
 // Simulate lost outer authority/transport response after local durable
 // mutation and receipt committed, not a rollback or new provider retry.
 const stop=req(issued,{action:"stop",id:bot.id,revision:"3"});
 const lost=createCommandDispatcher(service,{readPassive:auth.readPassive,withSession:async(...args)=>{
   await auth.withSession(...args);throw Error("fixture outer response lost");
 }},origin);
 assert.deepEqual(await call(lost,stop),{ok:false,code:"outcome_unknown"});
 assert.equal((await store.getBot(a,bot.id)).revision,4);
 assert.equal((await call(normal,{...stop,requestId:randomUUID(),sentAt:Date.now()})).value.bot.state,"stopped");
 assert.equal((await store.getBot(a,bot.id)).revision,4);
 // Revocation between passive lookup and the authority fence must block
 // an already-committed replay as well as a fresh mutation.
 const revoked=createCommandDispatcher(service,{readPassive:async token=>{
   const s=await auth.readPassive(token);await auth.revoke(token,issued.session.csrfToken);return s;
 },withSession:auth.withSession},origin);
 assert.deepEqual(await call(revoked,stop),{ok:false,code:"forbidden"});
 assert.deepEqual(await call(normal,req(issued,{action:"emergency_stop"})),{ok:false,code:"forbidden"});
 // Seed a historical tombstone directly in this disposable fixture only.
 // Actual retirement trigger suppresses a targeted UPDATE, so no legitimate
 // successful targeted reply is null and no receipt/mutation is committed.
 const archived={...botFor(a,"19"),state:"stopped",symbol:"SOLUSD"};
 await store.insertBot(archived);
 await db.query("insert into ta_testnet.retirement(bot_id,tenant_id,member_id,generation,venue,instrument,kind,revision,evidence) values($1,$2,$3,1,$4,$5,'archive',1,'{}')",
   [archived.id,a.tenantId,a.memberId,venueUserId,archived.instrumentId]);
 const archivedStop=req(otherSession,{action:"emergency_stop",id:archived.id.toUpperCase()});
 notFound(await call(normal,archivedStop));
 assert.equal((await db.query("select revision,stop_pending from ta_testnet.bot where id=$1",[archived.id])).rows[0].revision,1);
 assert.equal((await db.query("select 1 from ta_testnet.command_receipt where tenant_id=$1 and member_id=$2 and request_key=$3",[a.tenantId,a.memberId,archivedStop.idempotencyKey])).rowCount,0);
 const emergency=req(otherSession,{action:"emergency_stop"});
 const en=await call(normal,emergency);assert.equal(en.ok,true);assert.equal(en.value.bot,null);
 assert.equal((await store.getBot(a,bot.id)).stopPending,true);assert.equal((await store.getBot(a,peer.id)).stopPending,true);
 assert.equal((await store.getBot(b,other.id)).stopPending,false);
 const revision=(await store.getBot(a,bot.id)).revision;
 assert.deepEqual(await call(normal,{...emergency,requestId:randomUUID(),sentAt:Date.now()}),en);
 assert.equal((await store.getBot(a,bot.id)).revision,revision);
 assert.deepEqual(providerCalls,[]);
});
