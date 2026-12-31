import test from "node:test";
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {encodeCommand,decodeCommandReply,commandProtocol} from "../src/runtime/testnetControlCommand.ts";
import {commandRequest,mockCommand,tokenA,tokenB,id,scopeA,scopeB,csrf,origin,report} from "./fixtures/b29-command-uds-process.mjs";
import {board} from "./fixtures/b29-read-uds-process.mjs";

test("DB-only command protocol checks authority, scope, operation/proof and mandatory origin/CSRF",async()=>{
 const f=mockCommand(),call=async r=>decodeCommandReply(await f.dispatch(encodeCommand(r)),r);
 const pause={action:"pause",id,revision:"1"},stop={action:"stop",id,revision:"2"},resume={action:"resume",id,revision:"3",reconciliationProof:"a".repeat(64)};
 for(const command of [pause,stop,resume,{action:"emergency_stop",id},{action:"emergency_stop"}]){
   const result=await call(commandRequest(command));assert.equal(result.ok,true);assert.equal(result.value.bot?.id??null,command.id??null);
 }
 assert.deepEqual(f.calls()[2].identity,{sessionRevision:"1",sessionKey:createHash("sha256").update(tokenA).digest("hex")});
 assert.deepEqual(await call(commandRequest(pause,{token:tokenB})),{ok:true,value:{bot:report(id,"paused","2"),board}});
 assert.deepEqual(f.calls().at(-1).scope,scopeB);
 const prior=f.calls().length;
 for(const command of [{action:"start",id,revision:"1"},{action:"create",instrumentId:"27",strategyId:"trend",frame:"5m",positionSize:"1",maxPositionSize:"2",maxDailyLoss:"10",stopLossPct:"1",takeProfitPct:"2"},
   {action:"archive",id},{action:"order",id},{action:"pause",id,revision:"1",tenantId:scopeB.tenantId}])assert.throws(()=>encodeCommand(commandRequest(command)));
 for(const extra of [{tenantId:scopeB.tenantId},{memberId:scopeB.memberId},{identity:{sessionKey:"a".repeat(64)}},{operation:"retire"},
   {protocol:"testnet-control-read.2"},{idempotencyKey:"bad"},{csrf:null}])assert.throws(()=>encodeCommand(commandRequest(pause,extra)));
 for(const extra of [{origin:"https://other.invalid"},{origin:""},{csrf:"Z".repeat(43)},{fetchSite:"cross-site"},{sessionRevision:"2"},{token:"Z".repeat(43)}])
   assert.deepEqual(await call(commandRequest(pause,extra)),{ok:false,code:"forbidden"});
 f.mode("revoked");assert.deepEqual(await call(commandRequest(pause)),{ok:false,code:"forbidden"});
 assert.equal(f.calls().length,prior);
});

test("same key explicit authorized replay, conflicting payload refusal and ambiguous outcomes never repeat automatically",async()=>{
 const f=mockCommand(),call=async r=>decodeCommandReply(await f.dispatch(encodeCommand(r)),r);
 const pause={action:"pause",id,revision:"1"},first=commandRequest(pause);
 const result=await call(first);
 assert.deepEqual(await call({...first,requestId:randomUUID(),sentAt:Date.now()}),result);
 assert.deepEqual(await call({...first,requestId:randomUUID(),command:{...pause,action:"stop"}}),{ok:false,code:"idempotency_conflict"});
 assert.equal(f.calls().length,1);
 f.mode("lost");
 const lost=commandRequest({action:"stop",id,revision:"2"});
 assert.deepEqual(await call(lost),{ok:false,code:"outcome_unknown"});
 assert.equal(f.calls().length,2);
 f.mode("normal");
 assert.equal((await call({...lost,requestId:randomUUID(),sentAt:Date.now()})).ok,true);
 assert.equal(f.calls().length,2);
 f.mode("bad");assert.deepEqual(await call(commandRequest(pause)),{ok:false,code:"outcome_unknown"});
 const invalid=commandRequest(pause);
 assert.throws(()=>decodeCommandReply(Buffer.from(JSON.stringify({protocol:commandProtocol,operation:invalid.operation,requestId:invalid.requestId,ok:true,
    value:{bot:report(randomUUID()),board}})),invalid),/outcome_unknown/);
 assert.throws(()=>decodeCommandReply(Buffer.from("{}"),{...invalid,sentAt:Date.now()-16000}),/outcome_unknown/);
});

test("bounded admission and deadline: expired before authority starts no mutation; elapsed after admission is unknown",async()=>{
 const {createCommandDispatcher}=await import("../src/runtime/testnetControlCommand.ts");
 let now=Date.now(),started=0,entered,release;
 const wait=new Promise(resolve=>{release=resolve;});
 const s={tenantId:scopeA.tenantId,userId:scopeA.memberId,sessionRevision:"1",expiresAt:new Date(now+60000).toISOString(),
   csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]};
 const command={action:"pause",id,revision:"1"};
 const req=()=>commandRequest(command,{sentAt:now});
 const dispatch=createCommandDispatcher({command:async()=>{started++;if(started===2)entered();await wait;return {bot:report(id),board};}},
   {readPassive:async()=>s,withSession:async(_token,_session,work)=>work()},origin,()=>now);
 const ready=new Promise(resolve=>{entered=resolve;});
 const a=req(),b=req();
 const first=dispatch(encodeCommand(a)),second=dispatch(encodeCommand(b));await ready;
 const c=req();assert.deepEqual(decodeCommandReply(await dispatch(encodeCommand(c)),c,()=>now),{ok:false,code:"busy"});
 now+=15001;release();
 for(const result of await Promise.all([first,second]))assert.equal(JSON.parse(result).code,"outcome_unknown");
 assert.equal(started,2);
 const fresh=req();
 const beforeExpiry=createCommandDispatcher({command:async()=>assert.fail("expired command admitted")},{
   readPassive:async()=>s,withSession:async(_token,_session,work)=>{now+=15001;return work();}
 },origin,()=>now);
 assert.equal(JSON.parse(await beforeExpiry(encodeCommand(fresh))).code,"expired");
});

test("UUID reply identity is case-insensitive after validation, while original command fingerprint remains exact",async()=>{
 const f=mockCommand(),call=async r=>decodeCommandReply(await f.dispatch(encodeCommand(r)),r);
 const target="AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
 const first=commandRequest({action:"pause",id:target,revision:"1"});
 const accepted=await call(first);
 assert.equal(accepted.ok,true);assert.equal(accepted.value.bot.id,target.toLowerCase());
 assert.equal(f.calls()[0].command.id,target);
 assert.deepEqual(await call({...first,requestId:randomUUID(),sentAt:Date.now()}),accepted);
 assert.deepEqual(await call({...first,requestId:randomUUID(),command:{...first.command,id:target.toLowerCase()}}),{ok:false,code:"idempotency_conflict"});
 assert.equal(f.calls().length,1);
 const targeted=commandRequest({action:"emergency_stop",id:target});
 assert.throws(()=>decodeCommandReply(Buffer.from(JSON.stringify({protocol:commandProtocol,operation:targeted.operation,
   requestId:targeted.requestId,ok:true,value:{bot:null,board}})),targeted),/outcome_unknown/);
});

test("fixed socket protocol gates block cross-boundary frame even with accidentally mispaired dispatcher",async()=>{
 const {bindPrivateReadProtocol,bindPrivateCommandProtocol}=await import("../src/runtime/testnetControlUds.ts");
 const {encodeControlRead,readProtocol}=await import("../src/runtime/testnetControlReadV2.ts");
 const {request}=await import("./fixtures/b29-read-uds-process.mjs");
 const f=mockCommand();
 const command=encodeCommand(commandRequest({action:"pause",id,revision:"1"}));
 const read=encodeControlRead(request("board"));
 const wrongRead=bindPrivateReadProtocol(f.dispatch);
 assert.deepEqual(JSON.parse(await wrongRead(command)),{protocol:readProtocol,requestId:null,ok:false,code:"invalid_request"});
 assert.equal(f.calls().length,0);
 let reads=0;
 const wrongCommand=bindPrivateCommandProtocol(async()=>{reads++;throw Error("must not enter read dispatcher");});
 assert.deepEqual(JSON.parse(await wrongCommand(read)),{protocol:commandProtocol,operation:"bot-lifecycle",requestId:null,ok:false,code:"invalid_request"});
 assert.equal(reads,0);
 const duplicate=Buffer.from(command.toString().replace('"protocol":"testnet-control-command.1"','"protocol":"testnet-control-read.2","protocol":"testnet-control-command.1"'));
 assert.equal(JSON.parse(await bindPrivateCommandProtocol(f.dispatch)(duplicate)).code,"invalid_request");
 assert.equal(f.calls().length,0);
 assert.equal(JSON.parse(await bindPrivateCommandProtocol(f.dispatch)(command)).ok,true);
 assert.equal(f.calls().length,1);
});
