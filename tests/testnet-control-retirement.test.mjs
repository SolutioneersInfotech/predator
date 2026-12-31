import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {encodeRetirement,decodeRetirementReply,createRetirementDispatcher,retirementProtocol} from "../src/runtime/testnetControlRetirement.ts";
import {bindPrivateRetirementProtocol,bindPrivateReadProtocol,bindPrivateCommandProtocol} from "../src/runtime/testnetControlUds.ts";
import {encodeControlRead} from "../src/runtime/testnetControlReadV2.ts";
import {encodeCommand} from "../src/runtime/testnetControlCommand.ts";
import {request} from "./fixtures/b29-read-uds-process.mjs";
import {commandRequest} from "./fixtures/b29-command-uds-process.mjs";
import {mockRetirement,retirementRequest,base,preview,id,csrf,origin,tokenA,tokenB,scopeA,scopeB} from "./fixtures/b29-retirement-uds-process.mjs";

test("all five exact retirement contracts, scoped authority and historical same-key replay",async()=>{
 const f=mockRetirement(),call=async r=>decodeRetirementReply(await f.dispatch(encodeRetirement(r)),r);
 const cases=[["archive",{...base,confirmation:"archive"},{id,disposition:"archive"}],
   ["delete",{...base,confirmation:"delete"},{id,disposition:"delete"}],
   ["discover",base,{...preview,candidates:["77"],truncated:false}],
   ["preview",{...base,orderId:"77"},preview],
   ["preview",base,{...preview,disposition:"quarantine"}],
   ["confirm",{...base,orderId:"77",token:preview.token,expiresAt:preview.expiresAt,disposition:"manual_close",confirmation:"manual_close"},{id,disposition:"manual_close"}]];
 for(const [action,input,value] of cases)assert.deepEqual(await call(retirementRequest(action,input)),{ok:true,value},action);
 const upper={...base,id:"AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",orderId:"77"};
 const r=retirementRequest("preview",upper);
 const first=await call(r);assert.equal(first.value.id,upper.id.toLowerCase());assert.equal(first.value.expiresAt,preview.expiresAt);
 assert.deepEqual(await call({...r,requestId:randomUUID(),sentAt:Date.now()}),first);
 assert.equal(f.prepares().length,cases.length+1);assert.equal(f.commits().length,cases.length+1);
 assert.deepEqual(await call({...r,requestId:randomUUID(),input:{...upper,id:upper.id.toLowerCase()}}),{ok:false,code:"idempotency_conflict"});
 assert.equal(f.prepares().length,cases.length+1);
 assert.equal((await call(retirementRequest("archive",{...base,confirmation:"archive"},{token:tokenB}))).ok,true);
 assert.deepEqual(f.commits().at(-1).scope,scopeB);
 const before=f.prepares().length;
 for(const [action,input] of [["archive",base],["delete",{...base,confirmation:"archive"}],
    ["preview",{...base,orderId:"https://outside.invalid"}],["confirm",{...base,token:"a".repeat(64)}],
    ["create",base],["start",base],["order",base],["reveal-key",base],["owner",base],["refresh",base]])assert.throws(()=>encodeRetirement(retirementRequest(action,input)));
 for(const extra of [{tenantId:scopeB.tenantId},{memberId:scopeB.memberId},{csrf:null},{idempotencyKey:"bad"},{protocol:"testnet-control-command.1"}])
   assert.throws(()=>encodeRetirement(retirementRequest("discover",base,extra)));
 for(const extra of [{origin:"https://other.invalid"},{origin:""},{csrf:"Z".repeat(43)},{fetchSite:"cross-site"},{sessionRevision:"2"},{token:"Z".repeat(43)}])
   assert.deepEqual(await call(retirementRequest("discover",base,extra)),{ok:false,code:"forbidden"});
 f.mode("revoked");assert.deepEqual(await call({...r,requestId:randomUUID()}),{ok:false,code:"forbidden"});assert.equal(f.prepares().length,before);
});

test("retirement initial age, preflight and post-prepare authority, disconnect/absolute deadline and ambiguity",async()=>{
 let now=Date.now(),held=false,prepares=0,commits=0,mode="normal";
 const s={tenantId:scopeA.tenantId,userId:scopeA.memberId,sessionRevision:"1",expiresAt:new Date(now+180000).toISOString(),
   csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]};
 let signal=new AbortController();
 const auth={readPassive:async()=>s,withSession:async(_token,_s,work)=>{
   if(mode==="revoked")throw Error("unauthorized");
   held=true;try{return await work();}finally{held=false;}
 }};
 const service={retirement:{apply:async(_scope,_action,input,_key,fence)=>{
   assert.equal(held,false);prepares++;
   if(mode==="expire-prep")now+=60001;
   if(mode==="abort-prep")signal.abort();
   if(mode==="revoke-prep")mode="revoked";
   if(mode==="slow-prep")now+=40000;
   return fence(async()=>{
     assert.equal(held,true);commits++;
     if(mode==="expire-commit")now+=60001;
     if(mode==="abort-commit")signal.abort();
     return {id:input.id,disposition:"archive"};
   });
 }}};
 const dispatch=createRetirementDispatcher(service,auth,origin,()=>now),run=async(extra={},sig)=>JSON.parse(await dispatch(encodeRetirement(
   retirementRequest("archive",{...base,confirmation:"archive"},{sentAt:now,...extra})),sig));
 assert.equal((await run({sentAt:now-15001})).code,"expired");assert.equal(prepares,0);
 mode="expire-prep";assert.equal((await run()).code,"expired");assert.equal(commits,0);
 now=Date.now();mode="abort-prep";assert.equal((await run({},signal.signal)).code,"expired");assert.equal(commits,0);
 mode="revoke-prep";assert.equal((await run()).code,"forbidden");assert.equal(commits,0);
 mode="slow-prep";assert.equal((await run()).ok,true);assert.equal(commits,1);
 mode="expire-commit";now=Date.now();assert.equal((await run()).code,"outcome_unknown");assert.equal(commits,2);
 mode="abort-commit";signal=new AbortController();now=Date.now();
 assert.equal((await run({},signal.signal)).code,"outcome_unknown");assert.equal(commits,3);
 const f=mockRetirement(),r=retirementRequest("archive",{...base,confirmation:"archive"});
 f.mode("lost");assert.equal(JSON.parse(await f.dispatch(encodeRetirement(r))).code,"outcome_unknown");
 f.mode("normal");assert.equal(JSON.parse(await f.dispatch(encodeRetirement({...r,requestId:randomUUID(),sentAt:Date.now()}))).ok,true);
 assert.equal(f.commits().length,1);assert.equal(f.prepares().length,1);
});

test("retirement fixed ABI and strict per-action reply identity/disposition reject cross-boundary or misleading results",async()=>{
 const f=mockRetirement(),r=retirementRequest("archive",{...base,confirmation:"archive"});
 const retirement=encodeRetirement(r),read=encodeControlRead(request("board")),command=encodeCommand(commandRequest({action:"pause",id,revision:"1"}));
 for(const wire of [read,command])assert.equal(JSON.parse(await bindPrivateRetirementProtocol(f.dispatch)(wire)).code,"invalid_request");
 assert.equal(JSON.parse(await bindPrivateReadProtocol(f.dispatch)(retirement)).code,"invalid_request");
 assert.equal(JSON.parse(await bindPrivateCommandProtocol(f.dispatch)(retirement)).code,"invalid_request");
 assert.equal(f.prepares().length,0);
 const reply=(req,value)=>Buffer.from(JSON.stringify({protocol:retirementProtocol,operation:req.operation,action:req.action,requestId:req.requestId,ok:true,value}));
 assert.throws(()=>decodeRetirementReply(reply(r,{id,disposition:"delete"}),r),/outcome_unknown/);
 assert.throws(()=>decodeRetirementReply(reply(r,{id:randomUUID(),disposition:"archive"}),r),/outcome_unknown/);
 const discover=retirementRequest("discover",base);
 assert.throws(()=>decodeRetirementReply(reply(discover,{...preview,candidates:["77","88"],truncated:false}),discover),/outcome_unknown/);
 assert.throws(()=>decodeRetirementReply(reply(discover,{id,candidates:["77"],truncated:false}),discover),/outcome_unknown/);
 assert.deepEqual(decodeRetirementReply(reply(discover,{id,candidates:[],truncated:false}),discover),{ok:true,value:{id,candidates:[],truncated:false}});
});

test("one retirement operation admitted at a time; no queued prepare on busy",async()=>{
 let entered,release,prepares=0;
 const ready=new Promise(resolve=>{entered=resolve;}),hold=new Promise(resolve=>{release=resolve;});
 const s={tenantId:scopeA.tenantId,userId:scopeA.memberId,sessionRevision:"1",expiresAt:new Date(Date.now()+120000).toISOString(),
   csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]};
 const dispatch=createRetirementDispatcher({retirement:{apply:async(_sc,_action,input,_key,fence)=>{
   prepares++;entered();await hold;return fence(async()=>({id:input.id,disposition:"archive"}));
 }}},{readPassive:async()=>s,withSession:async(_t,_s,work)=>work()},origin);
 const a=retirementRequest("archive",{...base,confirmation:"archive"}),b=retirementRequest("archive",{...base,confirmation:"archive"});
 const first=dispatch(encodeRetirement(a));await ready;
 assert.deepEqual(decodeRetirementReply(await dispatch(encodeRetirement(b)),b),{ok:false,code:"busy"});
 release();assert.equal(decodeRetirementReply(await first,a).ok,true);assert.equal(prepares,1);
});
