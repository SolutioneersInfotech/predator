import test from "node:test";
import assert from "node:assert/strict";
import {createRefreshDispatcher,encodeRefresh,decodeRefreshReply,refreshProtocol} from "../src/runtime/testnetControlRefresh.ts";
import {bindPrivateRefreshProtocol,bindPrivateReadProtocol,bindPrivateCommandProtocol,bindPrivateRetirementProtocol} from "../src/runtime/testnetControlUds.ts";
import {encodeControlRead} from "../src/runtime/testnetControlReadV2.ts";
import {request} from "./fixtures/b29-read-uds-process.mjs";
import {mockRefresh,refreshRequest,scopeA,scopeB,tokenB,origin,csrf,broker} from "./fixtures/b29-refresh-uds-process.mjs";

test("refresh strict credential-blind ABI, exact scope, authorization and sanitized result",async()=>{
 const f=mockRefresh(),call=async r=>decodeRefreshReply(await f.dispatch(encodeRefresh(r)),r);
 assert.deepEqual(await call(refreshRequest()),{ok:true,value:broker});
 assert.deepEqual(await call(refreshRequest({token:tokenB,positionPnlEvidence:true})),{ok:true,value:broker});
 assert.deepEqual(f.calls(),[{scope:scopeA,flag:false},{scope:scopeB,flag:true}]);assert.equal(f.checks(),4);
 for(const extra of [{operation:"broker-enroll"},{operation:"reveal-key"},{operation:"broker-disconnect"},{operation:"create"},{operation:"start"},
   {tenantId:scopeB.tenantId},{input:{apiKey:"fixture",apiSecret:"fixture"}},{positionPnlEvidence:"v1"},{csrf:null}])assert.throws(()=>encodeRefresh(refreshRequest(extra)));
 for(const extra of [{origin:"http://workspace.invalid"},{csrf:"Z".repeat(43)},{fetchSite:"cross-site"},{sessionRevision:"9"},{token:"Z".repeat(43)}])
   assert.deepEqual(await call(refreshRequest(extra)),{ok:false,code:"forbidden"});
 f.mode("revoked");assert.deepEqual(await call(refreshRequest()),{ok:false,code:"forbidden"});assert.equal(f.calls().length,2);
 for(const mode of ["bad","error","revoke-after"]){f.mode(mode);assert.deepEqual(await call(refreshRequest()),{ok:false,code:mode==="revoke-after"?"forbidden":"outcome_unknown"});}
 const r=refreshRequest(),wire=encodeRefresh(r);
 assert.equal(JSON.parse(await bindPrivateRefreshProtocol(f.dispatch)(encodeControlRead(request("board")))).code,"invalid_request");
 for(const bind of [bindPrivateReadProtocol,bindPrivateCommandProtocol,bindPrivateRetirementProtocol])assert.equal(JSON.parse(await bind(f.dispatch)(wire)).code,"invalid_request");
 assert.throws(()=>decodeRefreshReply(Buffer.from(JSON.stringify({protocol:refreshProtocol,operation:r.operation,requestId:r.requestId,ok:true,value:{...broker,apiSecret:"private"}})),r),/outcome_unknown/);
});

test("refresh admission expiry, revocation after start, one operation no queue and unknown after deadline/disconnect",async()=>{
 let now=Date.now(),held=false,mode="normal",calls=0,entered,release;
 const ready=new Promise(r=>{entered=r;}),wait=new Promise(r=>{release=r;});
 const s={tenantId:scopeA.tenantId,userId:scopeA.memberId,sessionRevision:"1",expiresAt:new Date(now+180000).toISOString(),csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]};
 const signal=new AbortController();
 const auth={readPassive:async()=>s,withSession:async(_t,_s,work)=>{if(mode==="revoked")throw Error("unauthorized");held=true;try{return await work();}finally{held=false;}}};
 const dispatch=createRefreshDispatcher({refresh:async()=>{assert.equal(held,false);calls++;
   if(mode==="revoke-after")mode="revoked";
   if(mode==="expire")now+=30001;
   if(mode==="abort")signal.abort();
   if(mode==="delay"){entered();await wait;}return broker;
 }},auth,origin,()=>now);
 const run=async(extra={},sig)=>JSON.parse(await dispatch(encodeRefresh(refreshRequest({sentAt:now,...extra})),sig));
 assert.equal((await run({sentAt:now-15001})).code,"expired");assert.equal(calls,0);
 mode="revoke-after";assert.equal((await run()).code,"outcome_unknown");assert.equal(calls,1);
 mode="expire";assert.equal((await run()).code,"outcome_unknown");
 mode="abort";assert.equal((await run({},signal.signal)).code,"outcome_unknown");
 mode="delay";const first=run();await ready;assert.equal((await run()).code,"busy");release();assert.equal((await first).ok,true);assert.equal(calls,4);
});

test("refresh explicit opt-in only permits contract-validated position evidence at both ends",async()=>{
 const stamp="2026-01-01T00:00:00.000Z",value={...broker,positions:[{productId:"17",symbol:"BTCUSD",size:"1",entryPrice:"1",markPrice:"2",margin:null,
   liquidationPrice:null,unrealizedPnl:"1",unrealizedPnlEvidence:{revision:"verified-position-pnl.1",productId:"17",size:"1",amount:"1",currency:"USD",method:"venue_reported",observedAt:stamp}}]};
 const s={tenantId:scopeA.tenantId,userId:scopeA.memberId,sessionRevision:"1",expiresAt:new Date(Date.now()+60000).toISOString(),csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]};
 const dispatch=createRefreshDispatcher({refresh:async()=>value},{readPassive:async()=>s,withSession:async(_t,_s,work)=>work()},origin);
 for(const optIn of [false,true]){
   const r=refreshRequest({positionPnlEvidence:optIn}),wire=Buffer.from(JSON.stringify({protocol:refreshProtocol,operation:r.operation,requestId:r.requestId,ok:true,value}));
   assert.deepEqual(decodeRefreshReply(await dispatch(encodeRefresh(r)),r),optIn?{ok:true,value}:{ok:false,code:"outcome_unknown"});
   if(optIn)assert.deepEqual(decodeRefreshReply(wire,r),{ok:true,value});else assert.throws(()=>decodeRefreshReply(wire,r),/outcome_unknown/);
 }
});
