import test from "node:test";
import assert from "node:assert/strict";
import {createEnrollDispatcher,encodeEnroll,decodeEnrollReply,enrollProtocol} from "../src/runtime/testnetControlEnroll.ts";
import {bindPrivateEnrollProtocol,bindPrivateReadProtocol} from "../src/runtime/testnetControlUds.ts";
import {encodeControlRead} from "../src/runtime/testnetControlReadV2.ts";
import {request,broker} from "./fixtures/b29-read-uds-process.mjs";
import {mockEnroll,enrollRequest,keyA,secret,scopeA,scopeB,tokenB,origin,csrf} from "./fixtures/b29-enroll-uds-process.mjs";

test("staged credential enrollment exact ABI, token scope, capability and sanitization",async()=>{
 const f=mockEnroll(),call=async r=>{const wire=await f.dispatch(encodeEnroll(r));assert.ok(!wire.toString().includes(secret)&&!wire.toString().includes(keyA));return decodeEnrollReply(wire,r);};
 const a=enrollRequest();
 assert.equal((await call(a)).value.accountHint,"fixture-A");
 assert.equal((await call(enrollRequest({token:tokenB}))).value.accountHint,"fixture-B");
 assert.deepEqual(f.calls().at(-1).scope,scopeB);
 for(const extra of [{input:{...a.input,tenantId:scopeA.tenantId}},{input:{...a.input,environment:"live"}},{input:{...a.input,apiSecret:"short"}},{idempotencyKey:"ignored"},{requestId:secret},{tenantId:scopeA.tenantId},{sessionRevision:"01"},{csrf:null},{protocol:"testnet-control-command.1"}]){
  const r=enrollRequest(extra);assert.throws(()=>encodeEnroll(r));
  const bad=JSON.parse(await f.dispatch(Buffer.from(JSON.stringify(r))));assert.equal(bad.code,"invalid_request");assert.equal(bad.requestId,null);
 }
 for(const extra of [{origin:"https://other.invalid"},{csrf:"Z".repeat(43)},{fetchSite:"cross-site"},{sessionRevision:"2"},{token:"Z".repeat(43)}])assert.deepEqual(await call(enrollRequest(extra)),{ok:false,code:"forbidden"});
 assert.equal(f.calls().length,2);
 assert.equal(JSON.parse(await f.dispatch(encodeEnroll(enrollRequest({sentAt:Date.now()-16000})))).code,"expired");
 f.mode("disabled");assert.deepEqual(await call(enrollRequest()),{ok:false,code:"unavailable"});
 f.mode("revoked");assert.deepEqual(await call(enrollRequest()),{ok:false,code:"forbidden"});
 for(const mode of ["bad","error","unfenced","substitute","flag-after","revoke-after","revoke-disclose"]){f.mode(mode);const before=f.commits(),result=await call(enrollRequest());assert.deepEqual(result,{ok:false,code:"outcome_unknown"});if(mode==="revoke-after")assert.equal(f.commits(),before);if(mode==="revoke-disclose")assert.equal(f.commits(),before+1);}
 assert.equal(JSON.parse(await bindPrivateEnrollProtocol(f.dispatch)(encodeControlRead(request("board")))).code,"invalid_request");
 assert.equal(JSON.parse(await bindPrivateReadProtocol(f.dispatch)(encodeEnroll(a))).code,"invalid_request");
 for(const value of [{...broker,lastError:secret},{...broker,accountHint:keyA},{...broker,apiSecret:secret}]) {
   const bad=Buffer.from(JSON.stringify({protocol:enrollProtocol,operation:a.operation,requestId:a.requestId,ok:true,value}));assert.throws(()=>decodeEnrollReply(bad,a),/testnet_command_outcome_unknown/);
 }
});

test("aborted or expired preparation never enters final commit; one inflight, no default capability",async()=>{
 let now=Date.now(),entered,release,held=false,commits=0;
 const s={tenantId:scopeA.tenantId,userId:scopeA.memberId,sessionRevision:"1",expiresAt:new Date(now+60000).toISOString(),csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]};
 const auth={readPassive:async()=>s,withSession:async(_t,_s,work)=>{held=true;try{return await work();}finally{held=false;}}};
 const ready=new Promise(r=>{entered=r;}),wait=new Promise(r=>{release=r;});
 const service={enroll:async(_scope,_input,fence)=>{assert.equal(held,false);entered();await wait;return fence(async()=>{assert.equal(held,true);commits++;return broker;});}};
 assert.equal(JSON.parse(await createEnrollDispatcher(service,auth,origin)(encodeEnroll(enrollRequest()))).code,"unavailable");
 const dispatch=createEnrollDispatcher(service,auth,origin,()=>true,()=>now),ctl=new AbortController(),r=enrollRequest({sentAt:now});
 const first=dispatch(encodeEnroll(r),ctl.signal);await ready;assert.equal(JSON.parse(await dispatch(encodeEnroll(enrollRequest({sentAt:now})))).code,"busy");
 ctl.abort();now+=31000;release();assert.equal(JSON.parse(await first).code,"outcome_unknown");assert.equal(commits,0);
});

test("enrollment admitted IDs bounded; rejected and unknown frames cannot rerun rotation during process lifetime window",async()=>{
 let now=Date.now(),calls=0;
 const s={tenantId:scopeA.tenantId,userId:scopeA.memberId,sessionRevision:"1",expiresAt:new Date(now+120000).toISOString(),csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]};
 const auth={readPassive:async()=>s,withSession:async(_t,_s,work)=>work()};
 const service={enroll:async(_scope,_input,fence)=>{calls++;return fence(async()=>broker);}};
 const dispatch=createEnrollDispatcher(service,auth,origin,()=>true,()=>now);
 const request=()=>enrollRequest({sentAt:now});
 const r=request(),call=async v=>JSON.parse(await dispatch(encodeEnroll(v)));
 assert.equal((await call(r)).ok,true);
 assert.equal((await call(r)).code,"outcome_unknown");assert.equal(calls,1);
 for(let i=1;i<256;i++)assert.equal((await call(request())).ok,true);
 assert.equal(calls,256);assert.equal((await call(request())).code,"busy");assert.equal(calls,256);
 now-=1;assert.equal((await call(request())).code,"busy");assert.equal(calls,256);
 now+=30001;assert.equal((await call(request())).ok,true);assert.equal(calls,257);
});
