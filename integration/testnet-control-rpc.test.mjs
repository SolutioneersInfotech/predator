import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {createSessionAuthority} from "../src/session/authority.ts";
import {createControlReadDispatcher,encodeControlRead,decodeControlRead} from "../src/runtime/testnetControlRpc.ts";

test("C2a codec and actual isolated PostgreSQL authority: revision, scope, local grant fence and revoked session",async t=>{
  const db=await admin("ta_paper");
  const auth=createSessionAuthority(process.env,false,["bot.manage","audit.read"]);
  const restricted=createSessionAuthority(process.env);
  t.after(()=>Promise.all([db.end(),auth.close(),restricted.close()]));
  const origin="https://workspace.invalid",scope={tenantId:randomUUID(),memberId:randomUUID()},
    other={tenantId:randomUUID(),memberId:randomUUID()},subject=randomUUID();
  for(const sc of [scope,other]){
    await db.query("insert into ta.tenant values($1,'active')",[sc.tenantId]);
    await db.query("insert into ta.member values($1,$2,'fixture',$3,'active')",[sc.tenantId,sc.memberId,subject]);
  }
  const a=await auth.issue("fixture",subject,scope.tenantId),b=await auth.issue("fixture",subject,other.tenantId);
  // Actual database revision is a Seq string, not a UUID.
  assert.equal(a.session.sessionRevision,"1");assert.equal(b.session.sessionRevision,"1");
  const board={mode:"TESTNET",brokerState:"disconnected",strategies:[],frames:[],instruments:[],items:[]};
  const seen=[];
  const service={board:async sc=>{seen.push(sc);return board;},performance:()=>assert.fail("unexpected"),
    retirement:{list:()=>assert.fail("unexpected")},resumePreview:()=>assert.fail("unexpected")};
  const req=(issued,extra={})=>({protocol:"testnet-control-read.1",requestId:randomUUID(),sentAt:Date.now(),
    token:issued.token,sessionRevision:issued.session.sessionRevision,origin:null,csrf:null,fetchSite:null,operation:"board",...extra});
  const dispatch=createControlReadDispatcher(service,auth,origin);
  const call=async (d,r)=>decodeControlRead(await d(encodeControlRead(r)),r);
  assert.deepEqual(await call(dispatch,req(a)),{ok:true,value:board});
  assert.deepEqual(await call(dispatch,req(b)),{ok:true,value:board});
  assert.deepEqual(seen,[scope,other]);
  assert.deepEqual(await call(dispatch,req(a,{sessionRevision:"2"})),{ok:false,code:"forbidden"});
  assert.throws(()=>encodeControlRead(req(a,{tenantId:other.tenantId})));
  // Passive check saw valid grants; actual local withSession sees fewer.
  const lostGrant=createControlReadDispatcher(service,{readPassive:auth.readPassive,withSession:restricted.withSession},origin);
  assert.deepEqual(await call(lostGrant,req(a)),{ok:false,code:"forbidden"});
  // Revoke after passive success, before acquiring the actual authority lock.
  const revoked=createControlReadDispatcher(service,{readPassive:async token=>{
    const session=await auth.readPassive(token);
    await auth.revoke(token,a.session.csrfToken);return session;
  },withSession:auth.withSession},origin);
  assert.deepEqual(await call(revoked,req(a)),{ok:false,code:"forbidden"});
  assert.deepEqual(await call(dispatch,req(a)),{ok:false,code:"forbidden"});
  assert.deepEqual(seen,[scope,other]);
});

test("read v2 uses actual local PostgreSQL authority for internal read scope and revocation",async t=>{
  const {createControlReadDispatcher:dispatcher,encodeControlRead:encode,decodeControlRead:decode}=await import("../src/runtime/testnetControlReadV2.ts");
  const db=await admin("ta_paper"),auth=createSessionAuthority(process.env,false,["bot.manage","audit.read"]),
    restricted=createSessionAuthority(process.env);
  t.after(()=>Promise.all([db.end(),auth.close(),restricted.close()]));
  const origin="https://workspace.invalid",a={tenantId:randomUUID(),memberId:randomUUID()},b={tenantId:randomUUID(),memberId:randomUUID()},subject=randomUUID();
  for(const scope of [a,b]){
    await db.query("insert into ta.tenant values($1,'active')",[scope.tenantId]);
    await db.query("insert into ta.member values($1,$2,'fixture',$3,'active')",[scope.tenantId,scope.memberId,subject]);
  }
  const issuedA=await auth.issue("fixture",subject,a.tenantId),issuedB=await auth.issue("fixture",subject,b.tenantId);
  const seen=[],store={watermark:async scope=>{seen.push(scope);return scope.tenantId===a.tenantId?"a".repeat(64):"b".repeat(64);},
    botCount:async scope=>{seen.push(scope);return scope.tenantId===a.tenantId?1:2;},
    proof:async scope=>{seen.push(scope);return scope.tenantId===a.tenantId?{generation:"1",stamp:"2026-01-01T00:00:00.000Z"}:null;}};
  const service={};
  const req=(issued,operation,extra={})=>({protocol:"testnet-control-read.2",requestId:randomUUID(),sentAt:Date.now(),
    token:issued.token,sessionRevision:issued.session.sessionRevision,origin:null,csrf:null,fetchSite:null,operation,...extra});
  const call=async(d,r)=>decode(await d(encode(r)),r);
  const normal=dispatcher(service,store,auth,origin);
  assert.deepEqual(await call(normal,req(issuedA,"watermark")),{ok:true,value:"a".repeat(64)});
  assert.deepEqual(await call(normal,req(issuedB,"bot-count")),{ok:true,value:2});
  assert.deepEqual(await call(normal,req(issuedA,"account-proof")),{ok:true,value:{generation:"1",stamp:"2026-01-01T00:00:00.000Z"}});
  assert.throws(()=>encode(req(issuedA,"watermark",{tenantId:b.tenantId,memberId:b.memberId})));
  const lostGrant=dispatcher(service,store,{readPassive:auth.readPassive,withSession:restricted.withSession},origin);
  assert.deepEqual(await call(lostGrant,req(issuedA,"watermark")),{ok:false,code:"forbidden"});
  const revoked=dispatcher(service,store,{readPassive:async token=>{
    const session=await auth.readPassive(token);await auth.revoke(token,issuedA.session.csrfToken);return session;
  },withSession:auth.withSession},origin);
  assert.deepEqual(await call(revoked,req(issuedA,"account-proof")),{ok:false,code:"forbidden"});
  assert.deepEqual(await call(normal,req(issuedA,"bot-count")),{ok:false,code:"forbidden"});
  assert.deepEqual(seen,[a,b,a]);
});

test("watch-watermark uses actual scoped PostgreSQL digest, canonical PAPER grant, pre/post authority and bounded concurrency",async t=>{
  const {createControlReadDispatcher:dispatcher,encodeControlRead:encode,decodeControlRead:decode}=await import("../src/runtime/testnetControlReadV2.ts");
  const {canonicalPaperAnchor}=await import("../src/runtime/watchWatermarkAnchor.ts");
  const {createPostgresTestnetStore,createTestnetPool}=await import("../src/testnet/store.ts");
  const db=await admin("ta_paper"),auth=createSessionAuthority(process.env,true,["bot.manage","audit.read"]),
    restricted=createSessionAuthority(process.env,false,["bot.manage","audit.read"]),
    actual=createPostgresTestnetStore(createTestnetPool(process.env));
  t.after(()=>Promise.all([db.end(),auth.close(),restricted.close(),actual.close()]));
  await db.query("set statement_timeout='3s'");
  const origin="https://workspace.invalid",a={tenantId:randomUUID(),memberId:randomUUID()},
    b={tenantId:randomUUID(),memberId:randomUUID()},subject=randomUUID(),walletA=randomUUID(),walletB=randomUUID(),noncanonical=randomUUID();
  for(const [scope,wallets] of [[a,[walletA,noncanonical]],[b,[walletB]]]){
    await db.query("insert into ta.tenant values($1,'active')",[scope.tenantId]);
    await db.query("insert into ta.member values($1,$2,'fixture',$3,'active')",[scope.tenantId,scope.memberId,subject]);
    await db.query(`insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state)
      select $1,id,'PAPER','fixture',encode(sha256(uuid_send(id)),'hex'),'netted','USD','ready' from unnest($2::uuid[]) id`,[scope.tenantId,wallets]);
    await db.query("insert into ta.account_grant select $1,id,$3 from unnest($2::uuid[]) id",[scope.tenantId,wallets,scope.memberId]);
  }
  const bot=(scope,id)=>({...scope,id,revision:1,state:"stopped",instrumentId:"17",symbol:"BTCUSD",strategyId:"trend",frame:"5m",
    positionSize:"1",maxPositionSize:"1",maxDailyLoss:"1",stopLossPct:"1",takeProfitPct:"2",leverage:"1",
    cumulativeLoss:"0",lastSignal:null,lastError:null});
  const botA=randomUUID(),botB=randomUUID();
  await actual.insertBot(bot(a,botA));await actual.insertBot(bot(b,botB));
  // Synthetic timestamps make the two actual scoped invalidation digests distinguishable.
  await db.query("update ta_testnet.bot set updated_at='2026-01-01T00:00:00Z' where id=$1",[botA]);
  await db.query("update ta_testnet.bot set updated_at='2026-01-02T00:00:00Z' where id=$1",[botB]);
  const expectedA=await actual.watermark(a),expectedB=await actual.watermark(b);
  assert.notEqual(expectedA,expectedB);
  const issuedA=await auth.issue("fixture",subject,a.tenantId),issuedB=await auth.issue("fixture",subject,b.tenantId);
  const binding=(scope,wallet)=>({issuer:"fixture",subject,...scope,accounts:{PAPER:wallet,BACKTEST:randomUUID()},
    permissions:["bot.manage","audit.read"],state:"ready"});
  let bindings=[binding(a,walletA),binding(b,walletB)],during=async()=>{},seen=[];
  const store={watermark:async scope=>{seen.push(scope);const digest=await actual.watermark(scope);await during(scope);return digest;},
    botCount:()=>assert.fail("unexpected read"),proof:()=>assert.fail("unexpected read")};
  const watch={authorize:auth.authorize,canonicalPaperAnchor:async identity=>canonicalPaperAnchor(identity,[],bindings)};
  const req=(issued,paperAccountId,extra={})=>({protocol:"testnet-control-read.2",requestId:randomUUID(),sentAt:Date.now(),
    token:issued.token,sessionRevision:issued.session.sessionRevision,origin:null,csrf:null,fetchSite:null,
    operation:"watch-watermark",paperAccountId,...extra});
  const call=async(d,r)=>decode(await d(encode(r)),r);
  const normal=dispatcher({},store,auth,origin,Date.now,watch);
  assert.deepEqual(await call(normal,req(issuedA,walletA)),{ok:true,value:expectedA});
  assert.deepEqual(await call(normal,req(issuedB,walletB)),{ok:true,value:expectedB});
  // Visibility alone is insufficient: both A accounts really are granted.
  assert.equal(await auth.authorize(issuedA.token,{tenantId:a.tenantId,accountId:noncanonical,mode:"PAPER"}),true);
  assert.deepEqual(await call(normal,req(issuedA,noncanonical)),{ok:false,code:"forbidden"});
  assert.deepEqual(await call(normal,req(issuedA,walletB)),{ok:false,code:"forbidden"});
  assert.deepEqual(await call(normal,req(issuedA,walletA,{sessionRevision:"2"})),{ok:false,code:"forbidden"});
  assert.throws(()=>encode(req(issuedA,walletA,{tenantId:b.tenantId,memberId:b.memberId})));
  assert.deepEqual(seen,[a,b]);
  // Foreign writes do not enter the A digest.
  await db.query("update ta_testnet.bot set updated_at='2026-01-03T00:00:00Z' where id=$1",[botB]);
  assert.deepEqual(await call(normal,req(issuedA,walletA)),{ok:true,value:expectedA});
  assert.notEqual((await call(normal,req(issuedB,walletB))).value,expectedB);
  const restrictedDispatcher=dispatcher({},store,{readPassive:auth.readPassive,withSession:restricted.withSession},origin,Date.now,watch);
  assert.deepEqual(await call(restrictedDispatcher,req(issuedA,walletA)),{ok:false,code:"forbidden"});
  const drop=()=>db.query("delete from ta.account_grant where tenant_id=$1 and account_id=$2 and user_id=$3",[a.tenantId,walletA,a.memberId]);
  const grant=()=>db.query("insert into ta.account_grant values($1,$2,$3)",[a.tenantId,walletA,a.memberId]);
  const lostBefore=dispatcher({},store,{readPassive:auth.readPassive,withSession:async(...args)=>{
    await drop();return auth.withSession(...args);
  }},origin,Date.now,watch);
  const before=seen.length;
  assert.deepEqual(await call(lostBefore,req(issuedA,walletA)),{ok:false,code:"forbidden"});
  assert.equal(seen.length,before);await grant();
  // Grant query in withSession does not lock the grant row. Drop the committed
  // grant during the actual digest read and require a fresh post-transaction denial.
  during=drop;
  assert.deepEqual(await call(normal,req(issuedA,walletA)),{ok:false,code:"forbidden"});
  assert.equal(seen.length,before+1);await grant();
  during=async()=>{bindings=[binding(a,noncanonical),binding(b,walletB)];};
  assert.deepEqual(await call(normal,req(issuedA,walletA)),{ok:false,code:"forbidden"});
  bindings=[binding(a,walletA),binding(b,walletB)];
  during=async()=>{};
  // Four real authority connections can wait concurrently; post checks must
  // only start after their local transaction has released its pool slot.
  let arrived=0,release,all;
  const ready=new Promise(r=>all=r),hold=new Promise(r=>release=r);
  during=async()=>{if(++arrived===4)all();await hold;};
  const pending=Array.from({length:4},()=>call(normal,req(issuedA,walletA)));
  try{
    await Promise.race([ready,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error("watch pool did not admit four reads")),5000);timer.unref();})]);
    assert.equal(JSON.parse(await normal(encode(req(issuedA,walletA)))).code,"busy");
  }finally{release();}
  assert.deepEqual(await Promise.all(pending),Array.from({length:4},()=>({ok:true,value:expectedA})));
  during=async()=>{};
  // Revocation after the local fence completes must never disclose the digest.
  const revokeAfter=dispatcher({},store,{readPassive:auth.readPassive,withSession:async(...args)=>{
    const value=await auth.withSession(...args);await auth.revoke(issuedA.token,issuedA.session.csrfToken);return value;
  }},origin,Date.now,watch);
  assert.deepEqual(await call(revokeAfter,req(issuedA,walletA)),{ok:false,code:"forbidden"});
  assert.deepEqual(await call(normal,req(issuedA,walletA)),{ok:false,code:"forbidden"});
});
