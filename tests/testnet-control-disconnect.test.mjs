import test from "node:test";
import assert from "node:assert/strict";
import {createDisconnectDispatcher,encodeDisconnect,decodeDisconnectReply,disconnectProtocol} from "../src/runtime/testnetControlDisconnect.ts";
import {bindPrivateDisconnectProtocol,bindPrivateReadProtocol} from "../src/runtime/testnetControlUds.ts";
import {encodeControlRead} from "../src/runtime/testnetControlReadV2.ts";
import {request,broker} from "./fixtures/b29-read-uds-process.mjs";
import {mockDisconnect,disconnectRequest,secret,scopeA,scopeB,tokenB,origin,csrf} from "./fixtures/b29-disconnect-uds-process.mjs";

test("staged broker disconnect exact ABI, token scope, capability and sanitization",async()=>{
 const f=mockDisconnect(),call=async r=>{const wire=await f.dispatch(encodeDisconnect(r));assert.ok(!wire.toString().includes(secret));return decodeDisconnectReply(wire,r);};
 const a=disconnectRequest();
 assert.equal((await call(a)).value.state,"disconnected");
 assert.equal((await call(disconnectRequest({token:tokenB}))).value.state,"disconnected");
 assert.deepEqual(f.calls().at(-1).scope,scopeB);
 for(const extra of [{input:{...a.input,tenantId:scopeA.tenantId}},{input:{force:true}},{input:{apiSecret:secret}},{idempotencyKey:"ignored"},{requestId:a.token},{tenantId:scopeA.tenantId},{sessionRevision:"01"},{csrf:null},{protocol:"testnet-control-command.1"}]){
  const r=disconnectRequest(extra);assert.throws(()=>encodeDisconnect(r));
  const bad=JSON.parse(await f.dispatch(Buffer.from(JSON.stringify(r))));assert.equal(bad.code,"invalid_request");assert.equal(bad.requestId,null);
 }
 for(const extra of [{origin:"https://other.invalid"},{csrf:"Z".repeat(43)},{fetchSite:"cross-site"},{sessionRevision:"2"},{token:"Z".repeat(43)}])assert.deepEqual(await call(disconnectRequest(extra)),{ok:false,code:"forbidden"});
 assert.equal(f.calls().length,2);
 assert.equal(JSON.parse(await f.dispatch(encodeDisconnect(disconnectRequest({sentAt:Date.now()-16000})))).code,"expired");
 f.mode("disabled");assert.deepEqual(await call(disconnectRequest()),{ok:false,code:"unavailable"});
 f.mode("revoked");assert.deepEqual(await call(disconnectRequest()),{ok:false,code:"forbidden"});
 for(const mode of ["bad","error","unfenced","substitute","flag-after","revoke-after","revoke-disclose"]){f.mode(mode);const before=f.commits(),result=await call(disconnectRequest());assert.deepEqual(result,{ok:false,code:"outcome_unknown"});if(mode==="revoke-after")assert.equal(f.commits(),before);if(mode==="revoke-disclose")assert.equal(f.commits(),before+1);}
 assert.equal(JSON.parse(await bindPrivateDisconnectProtocol(f.dispatch)(encodeControlRead(request("board")))).code,"invalid_request");
 assert.equal(JSON.parse(await bindPrivateReadProtocol(f.dispatch)(encodeDisconnect(a))).code,"invalid_request");
 for(const value of [{...broker,lastError:secret},{...broker,accountHint:"unexpected"},{...broker,apiSecret:secret}]) {
   const bad=Buffer.from(JSON.stringify({protocol:disconnectProtocol,operation:a.operation,requestId:a.requestId,ok:true,value}));assert.throws(()=>decodeDisconnectReply(bad,a),/testnet_command_outcome_unknown/);
 }
});

test("aborted or expired preparation never enters final commit; one inflight, no default capability",async()=>{
 let now=Date.now(),entered,release,held=false,commits=0;
 const s={tenantId:scopeA.tenantId,userId:scopeA.memberId,sessionRevision:"1",expiresAt:new Date(now+60000).toISOString(),csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]};
 const auth={readPassive:async()=>s,withSession:async(_t,_s,work)=>{held=true;try{return await work();}finally{held=false;}}};
 const ready=new Promise(r=>{entered=r;}),wait=new Promise(r=>{release=r;});
 const service={disconnect:async(_scope,fence)=>{assert.equal(held,false);entered();await wait;return fence(async()=>{assert.equal(held,true);commits++;return broker;});}};
 assert.equal(JSON.parse(await createDisconnectDispatcher(service,auth,origin)(encodeDisconnect(disconnectRequest()))).code,"unavailable");
 const dispatch=createDisconnectDispatcher(service,auth,origin,()=>true,()=>now),ctl=new AbortController(),r=disconnectRequest({sentAt:now});
 const first=dispatch(encodeDisconnect(r),ctl.signal);await ready;assert.equal(JSON.parse(await dispatch(encodeDisconnect(disconnectRequest({sentAt:now})))).code,"busy");
 ctl.abort();now+=31000;release();assert.equal(JSON.parse(await first).code,"outcome_unknown");assert.equal(commits,0);
});
