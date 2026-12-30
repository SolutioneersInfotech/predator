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
