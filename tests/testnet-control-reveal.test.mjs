import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createRevealDispatcher,encodeReveal,decodeRevealReply,revealProtocol} from "../src/runtime/testnetControlReveal.ts";
import {bindPrivateRevealProtocol,bindPrivateReadProtocol} from "../src/runtime/testnetControlUds.ts";
import {encodeControlRead} from "../src/runtime/testnetControlReadV2.ts";
import {request} from "./fixtures/b29-read-uds-process.mjs";
import {mockReveal,revealRequest,keyA,keyB,secret,scopeA,scopeB,tokenB,origin,csrf} from "./fixtures/b29-reveal-uds-process.mjs";

test("identifier-only reveal ABI, explicit fresh read/no receipt, current authorization and flag",async()=>{
 const f=mockReveal(),call=async r=>{const wire=await f.dispatch(encodeReveal(r));assert.ok(!wire.toString().includes(secret));return decodeRevealReply(wire,r);};
 const a=revealRequest();assert.deepEqual(await call(a),{ok:true,value:{apiKey:keyA}});assert.deepEqual(await call(a),{ok:true,value:{apiKey:keyA}});
 assert.equal(f.calls().length,2);assert.deepEqual(await call(revealRequest({token:tokenB})),{ok:true,value:{apiKey:keyB}});assert.deepEqual(f.calls().at(-1).scope,scopeB);
 for(const extra of [{input:{id:randomUUID()}},{idempotencyKey:randomUUID()},{tenantId:scopeA.tenantId},{sessionRevision:"01"},{csrf:null},{protocol:"testnet-control-command.1"}])assert.throws(()=>encodeReveal(revealRequest(extra)));
 for(const extra of [{origin:"https://other.invalid"},{csrf:"Z".repeat(43)},{fetchSite:"cross-site"},{sessionRevision:"2"},{token:"Z".repeat(43)}])assert.deepEqual(await call(revealRequest(extra)),{ok:false,code:"forbidden"});
 assert.equal(f.calls().length,3);assert.deepEqual(await f.dispatch(encodeReveal(revealRequest({sentAt:Date.now()-16000}))).then(JSON.parse).then(x=>x.code),"expired");
 for(const mode of ["disabled","bad","error","unfenced","substitute","flag-after"]){f.mode(mode);assert.deepEqual(await call(revealRequest()),{ok:false,code:"unavailable"});}
 f.mode("revoke-after");assert.deepEqual(await call(revealRequest()),{ok:false,code:"forbidden"});
 assert.equal(JSON.parse(await bindPrivateRevealProtocol(f.dispatch)(encodeControlRead(request("board")))).code,"invalid_request");
 assert.equal(JSON.parse(await bindPrivateReadProtocol(f.dispatch)(encodeReveal(a))).code,"invalid_request");
 const bad=Buffer.from(JSON.stringify({protocol:revealProtocol,operation:a.operation,requestId:a.requestId,ok:true,value:{apiKey:keyA,apiSecret:secret}}));assert.throws(()=>decodeRevealReply(bad,a),/testnet_control_unavailable/);
});

test("private reveal expired or disconnected before final fence cannot decrypt, one inflight, no flag default",async()=>{
 let now=Date.now(),entered,release,held=false,reads=0;
 const s={tenantId:scopeA.tenantId,userId:scopeA.memberId,sessionRevision:"1",expiresAt:new Date(now+60000).toISOString(),csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]};
 const auth={readPassive:async()=>s,withSession:async(_t,_s,work)=>{held=true;try{return await work();}finally{held=false;}}};
 const ready=new Promise(r=>{entered=r;}),wait=new Promise(r=>{release=r;});
 const service={revealApiKey:async(_scope,fence)=>{assert.equal(held,false);entered();await wait;return fence(async()=>{assert.equal(held,true);reads++;return {apiKey:keyA};});}};
 const noFlag=createRevealDispatcher(service,auth,origin);assert.equal(JSON.parse(await noFlag(encodeReveal(revealRequest()))).code,"unavailable");
 const dispatch=createRevealDispatcher(service,auth,origin,()=>true,()=>now),ctl=new AbortController(),r=revealRequest({sentAt:now});
 const first=dispatch(encodeReveal(r),ctl.signal);await ready;const busy=revealRequest({sentAt:now});assert.equal(JSON.parse(await dispatch(encodeReveal(busy))).code,"busy");
 ctl.abort();now+=16000;release();assert.equal(JSON.parse(await first).code,"expired");assert.equal(reads,0);
});
