import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import {encodeAdmission,decodeAdmissionReply,createAdmissionDispatcher,admissionProtocol} from "../src/runtime/testnetControlAdmission.ts";
import {bindPrivateAdmissionProtocol,bindPrivateReadProtocol} from "../src/runtime/testnetControlUds.ts";
import {encodeControlRead} from "../src/runtime/testnetControlReadV2.ts";
import {request,board} from "./fixtures/b29-read-uds-process.mjs";
import {report} from "./fixtures/b29-command-uds-process.mjs";
import {admissionRequest,create,mockAdmission,id,tokenA,tokenB,scopeA,scopeB,origin,csrf} from "./fixtures/b29-admission-uds-process.mjs";
const start={action:"start",id,revision:"1"};
const replay=r=>({...r,requestId:randomUUID(),sentAt:Date.now()});

test("admission exact create/start, current scope/identity, receipt and strict ABI",async()=>{
 const f=mockAdmission(),call=async r=>decodeAdmissionReply(await f.dispatch(encodeAdmission(r)),r);
 const a=admissionRequest(create),first=await call(a);assert.equal(first.ok,true);assert.equal(first.value.bot.state,"stopped");assert.equal(first.value.bot.revision,"1");
 assert.deepEqual(await call(replay(a)),first);
 assert.deepEqual(await call({...replay(a),command:{...create,positionSize:"2"}}),{ok:false,code:"idempotency_conflict"});
 assert.equal(f.prepares().length,1);assert.equal(f.commits().length,1);
 assert.deepEqual(f.commits()[0].scope,scopeA);assert.deepEqual(f.commits()[0].identity,{sessionRevision:"1",sessionKey:createHash("sha256").update(tokenA).digest("hex")});
 const b=admissionRequest(start,{token:tokenB}),started=await call(b);assert.equal(started.ok,true);assert.equal(started.value.bot.state,"running");assert.equal(started.value.bot.revision,"2");assert.deepEqual(f.commits().at(-1).scope,scopeB);
 for(const action of ["pause","resume","stop","emergency_stop","archive","order","refresh"])assert.throws(()=>encodeAdmission(admissionRequest({action,id,revision:"1"})));
 for(const extra of [{tenantId:scopeB.tenantId},{memberId:scopeB.memberId},{sessionRevision:"01"},{idempotencyKey:"bad"},{csrf:null},{sentAt:-1},{protocol:"testnet-control-command.1"}])assert.throws(()=>encodeAdmission(admissionRequest(start,extra)));
 for(const extra of [{origin:"https://other.invalid"},{csrf:"Z".repeat(43)},{fetchSite:"cross-site"},{sessionRevision:"2"},{token:"Z".repeat(43)}])assert.deepEqual(await call(admissionRequest(start,extra)),{ok:false,code:"forbidden"});
 assert.equal(f.prepares().length,2);
 const reply=(r,v)=>Buffer.from(JSON.stringify({protocol:admissionProtocol,operation:r.operation,requestId:r.requestId,ok:true,value:v}));
 for(const bad of [report(randomUUID(),"running","2"),report(id,"stopped","2"),report(id,"running","3")])assert.throws(()=>decodeAdmissionReply(reply(b,{bot:bad,board}),b),/outcome_unknown/);
 const wrong={...report(id,"stopped","1"),maxPositionSize:"3"};assert.throws(()=>decodeAdmissionReply(reply(a,{bot:wrong,board}),a),/outcome_unknown/);
 assert.equal(JSON.parse(await bindPrivateAdmissionProtocol(f.dispatch)(encodeControlRead(request("board")))).code,"invalid_request");
 assert.equal(JSON.parse(await bindPrivateReadProtocol(f.dispatch)(encodeAdmission(a))).code,"invalid_request");
 f.mode("revoked");assert.deepEqual(await call(replay(a)),{ok:false,code:"forbidden"});
});

test("admission preflight/post-preparation fence, absolute age, disconnect, lost receipt, single inflight",async()=>{
 let now=Date.now(),held=false,prepares=0,commits=0,mode="normal",signal=new AbortController(),entered,release;
 const s={tenantId:scopeA.tenantId,userId:scopeA.memberId,sessionRevision:"1",expiresAt:new Date(now+180000).toISOString(),csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]};
 const auth={readPassive:async()=>s,withSession:async(_token,_s,work)=>{if(mode==="revoked")throw Error("unauthorized");held=true;try{return await work();}finally{held=false;}}};
 const wait=new Promise(resolve=>{release=resolve;}),ready=new Promise(resolve=>{entered=resolve;});
 const service={command:async(_scope,c,_key,_identity,fence)=>{
  assert.equal(held,false);prepares++;
  if(mode==="expire-prep")now+=60001;if(mode==="abort-prep")signal.abort();if(mode==="revoke-prep")mode="revoked";
  if(mode==="slow-prep")now+=40000;if(mode==="busy"){entered();await wait;}
  return fence(async()=>{assert.equal(held,true);commits++;if(mode==="abort-commit")signal.abort();if(mode==="expire-commit")now+=60001;return {bot:report(c.id,"running","2"),board};});
 }};
 const dispatch=createAdmissionDispatcher(service,auth,origin,()=>now),run=async(extra={},sig)=>JSON.parse(await dispatch(encodeAdmission(admissionRequest(start,{sentAt:now,...extra})),sig));
 assert.equal((await run({sentAt:now-15001})).code,"expired");assert.equal(prepares,0);
 mode="expire-prep";assert.equal((await run()).code,"expired");assert.equal(commits,0);
 now=Date.now();mode="abort-prep";assert.equal((await run({},signal.signal)).code,"expired");assert.equal(commits,0);
 mode="revoke-prep";assert.equal((await run()).code,"forbidden");assert.equal(commits,0);
 mode="slow-prep";assert.equal((await run()).ok,true);assert.equal(commits,1);
 now=Date.now();mode="expire-commit";assert.equal((await run()).code,"outcome_unknown");assert.equal(commits,2);
 now=Date.now();mode="abort-commit";signal=new AbortController();assert.equal((await run({},signal.signal)).code,"outcome_unknown");assert.equal(commits,3);
 now=Date.now();mode="busy";const pending=run();await ready;assert.equal((await run()).code,"busy");release();assert.equal((await pending).ok,true);assert.equal(commits,4);
 const f=mockAdmission(),r=admissionRequest(create);f.mode("lost");assert.equal(JSON.parse(await f.dispatch(encodeAdmission(r))).code,"outcome_unknown");
 f.mode("normal");assert.equal(JSON.parse(await f.dispatch(encodeAdmission(replay(r)))).ok,true);assert.equal(f.commits().length,1);assert.equal(f.prepares().length,1);
});
