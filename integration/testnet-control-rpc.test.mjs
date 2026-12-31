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
