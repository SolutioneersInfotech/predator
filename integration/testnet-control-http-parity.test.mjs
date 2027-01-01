import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {randomUUID} from "node:crypto";
import {testnetRouter} from "../src/testnet/router.ts";
import {createStagedTestnetHttpRouter} from "../src/runtime/testnetControlHttp.ts";
import {TestnetError} from "../src/testnet/service.ts";
import {RetirementError} from "../src/testnet/retirement.ts";
import {TestnetBusyError,TestnetCommandConflict} from "../src/testnet/store.ts";
import {createControlReadDispatcher,encodeControlRead,decodeControlRead} from "../src/runtime/testnetControlReadV2.ts";
import {createCommandDispatcher,encodeCommand,decodeCommandReply} from "../src/runtime/testnetControlCommand.ts";
import {createAdmissionDispatcher,encodeAdmission,decodeAdmissionReply} from "../src/runtime/testnetControlAdmission.ts";
import {createRetirementDispatcher,encodeRetirement,decodeRetirementReply} from "../src/runtime/testnetControlRetirement.ts";
import {createRefreshDispatcher,encodeRefresh,decodeRefreshReply} from "../src/runtime/testnetControlRefresh.ts";
import {createRevealDispatcher,encodeReveal,decodeRevealReply} from "../src/runtime/testnetControlReveal.ts";
import {createEnrollDispatcher,encodeEnroll,decodeEnrollReply} from "../src/runtime/testnetControlEnroll.ts";
import {createDisconnectDispatcher,encodeDisconnect,decodeDisconnectReply} from "../src/runtime/testnetControlDisconnect.ts";
import {scopeA,scopeB,tokenA,tokenB,origin,csrf,id,board,broker,performance,lifecycle,preview} from "../tests/fixtures/b29-read-uds-process.mjs";
import {report} from "../tests/fixtures/b29-command-uds-process.mjs";
import {create} from "../tests/fixtures/b29-admission-uds-process.mjs";
import {base,preview as retirementPreview} from "../tests/fixtures/b29-retirement-uds-process.mjs";
import {enrollRequest} from "../tests/fixtures/b29-enroll-uds-process.mjs";

test("standalone staged HTTP router matches legacy request validation, success DTO/status/cache and known safe service failures", {timeout:30000},async t=>{
 let rejected=null,revoked=false,held=0,enabled=true,mode="normal",calls=0,apiCalls=0;
 const session=scope=>({tenantId:scope.tenantId,userId:scope.memberId,sessionRevision:"1",expiresAt:new Date(Date.now()+120000).toISOString(),csrfToken:csrf,permissions:["account.read","bot.manage","audit.read","stream.read"]});
 const auth={readPassive:async token=>revoked?null:token===tokenA?session(scopeA):token===tokenB?session(scopeB):null,
   withSession:async(token,s,work)=>{const current=await auth.readPassive(token);if(!current||current.userId!==s.userId)throw Error("unauthorized");held++;try{return await work();}finally{held--;}}};
 const response=(scope,value)=>{assert.deepEqual(scope,scopeA);calls++;if(rejected)throw rejected;return value;};
 const service={
  board:async s=>response(s,board),monitoring:async s=>response(s,{fresh:false,state:"disconnected",lastVerifiedAt:null,failures:0,retryAt:null}),executionArmed:()=>true,
  performance:async(s,flag)=>response(s,performance),getStatus:async(s,flag)=>response(s,broker),
  resumePreview:async(s,b,identity)=>response(s,preview),
  command:async(s,c,key,identity,fence)=>(fence??(async f=>f()))(async()=>response(s,{bot:report(c.id??id,c.action==="create"?"stopped":"running",c.action==="create"?"1":"2"),board})),
  retirement:{list:async(s,f)=>response(s,lifecycle),apply:async(s,a,input,key,fence)=>fence(async()=>response(s,a==="discover"?{...retirementPreview,candidates:["77"],truncated:false}:a==="preview"?retirementPreview:{id,disposition:a==="confirm"?input.disposition:a}))},
  refresh:async s=>response(s,broker),revealApiKey:async(s,fence)=>fence(async()=>response(s,{apiKey:"fixture-public-identifier"})),
  enroll:async(s,input,fence)=>fence(async()=>response(s,{...broker,state:"connected",enrolled:true,accountHint:"fixture-mask"})),
  disconnect:async(s,fence)=>fence(async()=>response(s,broker))
 };
 const port=(dispatch,encode,decode)=>async r=>{assert.equal(held,0,"API authority lock cannot cross IPC");apiCalls++;if(mode==="lost")throw Error("testnet_command_outcome_unknown");return decode(await dispatch(encode(r)),r);};
 const clients={
 read:port(createControlReadDispatcher(service,{watermark:async()=>"",botCount:async()=>0,proof:async()=>null},auth,origin),encodeControlRead,decodeControlRead),
 command:port(createCommandDispatcher(service,auth,origin),encodeCommand,decodeCommandReply),
 admission:port(createAdmissionDispatcher(service,auth,origin),encodeAdmission,decodeAdmissionReply),
 retirement:port(createRetirementDispatcher(service,auth,origin),encodeRetirement,decodeRetirementReply),
 refresh:port(createRefreshDispatcher(service,auth,origin),encodeRefresh,decodeRefreshReply),
 reveal:port(createRevealDispatcher(service,auth,origin,()=>true),encodeReveal,decodeRevealReply),
 enroll:port(createEnrollDispatcher(service,auth,origin,()=>true),encodeEnroll,decodeEnrollReply),
 disconnect:port(createDisconnectDispatcher(service,auth,origin,()=>true),encodeDisconnect,decodeDisconnectReply)
 };
 const app=express();app.use(express.json(),(req,res,next)=>{
   // Deliberately simulate prior authorized middleware snapshot; adapter
   // independently checks current authority against real token.
   res.set("X-Correlation-Id","fixture-correlation");res.set("Cache-Control","no-store");
   res.locals.token=req.get("X-Fixture-Token")??tokenA;
   res.locals.session=session(scopeA);
   if(req.get("X-Fixture-Permissions")==="none")res.locals.session.permissions=[];
   next();
 });
 app.use("/legacy",testnetRouter(service,auth,origin));app.use("/staged",createStagedTestnetHttpRouter(clients,auth,origin,()=>enabled));
 const server=await new Promise(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));});t.after(()=>new Promise(resolve=>server.close(resolve)));
 const root="http://127.0.0.1:"+server.address().port;
 const request=async(prefix,path,body,headers={})=>{
  const r=await fetch(root+"/"+prefix+path,{method:body===undefined?"GET":"POST",headers:{Origin:origin,"X-CSRF-Token":csrf,"Sec-Fetch-Site":"same-origin","Content-Type":"application/json","Idempotency-Key":randomUUID(),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:r.status,body:await r.json(),cache:r.headers.get("cache-control"),cdn:r.headers.get("cdn-cache-control"),pragma:r.headers.get("pragma"),etag:r.headers.has("etag")};
 };
 const compare=async(path,body,headers={})=>{
  const a=await request("legacy",path,body,headers),b=await request("staged",path,body,headers);
  assert.deepEqual(b,a,path);return b;
 };
 for(const path of ["/sync-health","/execution","/performance","/performance?accountPnlEvidence=v1","/broker","/broker?positionPnlEvidence=v1","/bots","/bots/lifecycle?filter=all","/bots/resume-preview?id="+id])assert.equal((await compare(path)).status,200);
 for(const [path,body] of [["/broker/refresh",{}],["/broker/refresh?positionPnlEvidence=v1",{}],["/broker/reveal-key",{}],["/broker/enroll",enrollRequest().input],["/broker/disconnect",{}],
  ["/bots",create],["/bots",{action:"start",id,revision:"1"}],["/bots",{action:"pause",id,revision:"1"}],["/bots",{action:"resume",id,revision:"1"}],["/bots",{action:"stop",id,revision:"1"}],["/bots",{action:"emergency_stop",id,revision:"1"}],
  ["/bots/archive",{...base,confirmation:"archive"}],["/bots/delete",{...base,confirmation:"delete"}],["/bots/reconciliation/discover",base],["/bots/reconciliation/preview",{...base,orderId:"77"}],["/bots/reconciliation/confirm",{...base,orderId:"77",token:retirementPreview.token,expiresAt:retirementPreview.expiresAt,disposition:"manual_close",confirmation:"manual_close"}]])assert.equal((await compare(path,body)).status,200);
 const before=apiCalls;
 for(const [path,body,headers] of [["/performance?accountPnlEvidence=v2"],["/broker?positionPnlEvidence=v2"],["/bots/lifecycle?filter=x"],["/bots/resume-preview?id=invalid"],["/broker/reveal-key?x=y",{}],["/broker/enroll",{apiSecret:"bad"}],["/broker/refresh",{force:true}],["/broker/disconnect",{force:true}],["/bots",{action:"force"}],["/bots/archive",base],["/bots",create,{"Idempotency-Key":"invalid"}],["/broker/disconnect",{},{"X-CSRF-Token":"wrong"}],["/bots",undefined,{"X-Fixture-Permissions":"none"}],["/broker/reveal-key",{},{"Origin":"https://other.invalid"}]])assert.ok([403,422].includes((await compare(path,body,headers)).status));
 assert.equal(apiCalls,before);
 for(const [path,body,err] of [
   ["/bots",create,new TestnetError(422,"Unsupported strategy.")],
   ["/bots",{action:"start",id,revision:"1"},new TestnetError(409,"Deployment maintenance is holding new TESTNET entries. Retry after the release.")],
   ["/bots",{action:"pause",id,revision:"1"},new TestnetError(409,"Bot revision conflict.")],
   ["/bots",{action:"resume",id,revision:"1"},new TestnetError(409,"Resume with reconciliation preview required.","testnet_resume_preview_required")],
   ["/bots",{action:"stop",id,revision:"1"},new TestnetError(404,"Bot not found.")],
   ["/bots",{action:"stop",id,revision:"1"},new TestnetBusyError()],
   ["/bots",{action:"stop",id,revision:"1"},new TestnetCommandConflict()],
   ["/bots/resume-preview?id="+id,undefined,new TestnetError(404,"Bot not found.")],
   ["/bots/archive",{...base,confirmation:"archive"},new RetirementError(409,"account_changed","TESTNET retirement blocked. Refresh lifecycle and verify account changed.")],
   ["/broker/reveal-key",{},new TestnetError(403,"No verified TESTNET enrollment.")],
   ["/broker/enroll",enrollRequest().input,new TestnetError(409,"TESTNET enrollment evidence changed. Refresh before retrying.")],
   ["/broker/disconnect",{},new TestnetError(409,"Fresh verified flat TESTNET account, no working orders and fully reconciled bot history required before disconnecting.")]
 ]){rejected=err;assert.equal((await compare(path,body)).status,err.status??409);}
 rejected=null;
 // Additional staged safeguards: current token/authority beyond the prior
 // middleware snapshot, no cross-site POST, no fallback or retry transport.
 let count=apiCalls;
 assert.equal((await request("staged","/bots",undefined,{"X-Fixture-Token":tokenB})).status,403);
 revoked=true;assert.equal((await request("staged","/bots")).status,403);revoked=false;
 assert.equal((await request("staged","/broker/disconnect",{},{"Sec-Fetch-Site":"cross-site"})).status,403);
 enabled=false;assert.equal((await request("staged","/bots")).status,503);enabled=true;assert.equal(apiCalls,count);
 mode="lost";const lost=await request("staged","/broker/disconnect",{});assert.equal(lost.status,503);assert.equal(lost.body.code,"testnet_command_outcome_unknown");assert.equal(lost.body.retryable,false);assert.equal(apiCalls,++count);
 mode="normal";rejected=Error("fixture provider raw credential should never appear");const unknown=await request("staged","/broker/enroll",enrollRequest().input);
 assert.equal(unknown.status,503);assert.equal(unknown.body.retryable,false);assert.ok(!JSON.stringify(unknown).includes("fixture provider"));assert.equal(apiCalls,++count);
});
