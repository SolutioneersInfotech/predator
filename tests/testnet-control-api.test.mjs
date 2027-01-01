import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createStagedPrivateTestnetApi,createPrivateTestnetClients,PrivateTestnetApiError} from "../src/runtime/testnetControlApi.ts";
import {encodeControlRead,decodeControlRead} from "../src/runtime/testnetControlReadV2.ts";
import {encodeCommand,decodeCommandReply} from "../src/runtime/testnetControlCommand.ts";
import {encodeAdmission,decodeAdmissionReply} from "../src/runtime/testnetControlAdmission.ts";
import {encodeRetirement,decodeRetirementReply} from "../src/runtime/testnetControlRetirement.ts";
import {encodeRefresh,decodeRefreshReply} from "../src/runtime/testnetControlRefresh.ts";
import {encodeReveal,decodeRevealReply} from "../src/runtime/testnetControlReveal.ts";
import {encodeEnroll,decodeEnrollReply} from "../src/runtime/testnetControlEnroll.ts";
import {encodeDisconnect,decodeDisconnectReply} from "../src/runtime/testnetControlDisconnect.ts";
import {fixture,scopeA,scopeB,tokenA,tokenB,origin,csrf,id,paperA,paperB,board,broker,performance,lifecycle,preview} from "./fixtures/b29-read-uds-process.mjs";
import {mockCommand} from "./fixtures/b29-command-uds-process.mjs";
import {mockAdmission,create} from "./fixtures/b29-admission-uds-process.mjs";
import {mockRetirement,base,preview as retirementPreview} from "./fixtures/b29-retirement-uds-process.mjs";
import {mockRefresh} from "./fixtures/b29-refresh-uds-process.mjs";
import {mockReveal,keyA} from "./fixtures/b29-reveal-uds-process.mjs";
import {mockEnroll,enrollRequest} from "./fixtures/b29-enroll-uds-process.mjs";
import {mockDisconnect} from "./fixtures/b29-disconnect-uds-process.mjs";

const session=scope=>({tenantId:scope.tenantId,userId:scope.memberId,sessionRevision:"1",expiresAt:new Date(Date.now()+120000).toISOString(),csrfToken:csrf,permissions:["account.read","bot.manage","audit.read","stream.read"]});
const context=(extra={})=>({token:tokenA,session:session(scopeA),origin,csrf,fetchSite:"same-origin",...extra});
const authority={readPassive:async t=>t===tokenA?session(scopeA):t===tokenB?session(scopeB):null};
function mockClients(){
 const calls=[],read=fixture(),command=mockCommand(),admission=mockAdmission(),retirement=mockRetirement(),refresh=mockRefresh(),reveal=mockReveal(),enroll=mockEnroll(),disconnect=mockDisconnect();
 const client=(kind,f,encode,decode)=>async r=>{
  assert.ok(!Object.hasOwn(r,"tenantId")&&!Object.hasOwn(r,"memberId")&&!Object.hasOwn(r,"session"));
  // Do not retain credential frames, even in this fixture.
  calls.push({kind,id:r.requestId,operation:r.operation,token:r.token,idempotencyKey:r.idempotencyKey});
  return decode(await f.dispatch(encode(r)),r);
 };
 return {calls,read,command,admission,retirement,refresh,reveal,enroll,disconnect,clients:{
  read:client("read",read,encodeControlRead,decodeControlRead),command:client("command",command,encodeCommand,decodeCommandReply),
  admission:client("admission",admission,encodeAdmission,decodeAdmissionReply),retirement:client("retirement",retirement,encodeRetirement,decodeRetirementReply),
  refresh:client("refresh",refresh,encodeRefresh,decodeRefreshReply),reveal:client("reveal",reveal,encodeReveal,decodeRevealReply),
  enroll:client("enroll",enroll,encodeEnroll,decodeEnrollReply),disconnect:client("disconnect",disconnect,encodeDisconnect,decodeDisconnectReply)
 }};
}
const error=(status,code)=>e=>e instanceof PrivateTestnetApiError&&e.status===status&&e.code===code&&(code!=="testnet_command_outcome_unknown"||e.retryable===false);

test("all staged Testnet HTTP operation DTOs route only through their fixed codec/kernel client; explicit idempotency preserved",async()=>{
 const f=mockClients(),bind=createStagedPrivateTestnetApi(f.clients,authority,origin,()=>true),a=bind(context());
 assert.deepEqual(await a.board(),board);assert.deepEqual(await a.monitoring(),{fresh:false,state:"disconnected",lastVerifiedAt:null,failures:0,retryAt:null});
 assert.deepEqual(await a.execution(),{armed:true});assert.deepEqual(await a.broker(false),broker);assert.deepEqual(await a.broker(true),broker);
 assert.deepEqual(await a.performance(false),performance);assert.deepEqual(await a.performance(true),performance);
 for(const filter of ["active","archived","all"])assert.deepEqual(await a.lifecycle(filter),lifecycle);
 assert.deepEqual(await a.resumePreview(id),preview);
 assert.equal(await a.watchWatermark(paperA),await a.watermark());assert.equal(await a.botCount(),2);assert.equal((await a.accountProof()).generation,"1");
 assert.deepEqual(await a.refresh(true),broker);assert.deepEqual(await a.reveal(),{apiKey:keyA});
 assert.equal((await a.enroll(enrollRequest().input)).state,"connected");
 assert.equal((await a.disconnect()).state,"disconnected");
 const key=randomUUID(),first=await a.command(create,key);assert.equal(first.bot.state,"stopped");
 assert.deepEqual(await a.command(create,key),first);assert.equal(f.admission.commits().length,1);
 assert.equal((await a.command({action:"start",id,revision:"1"},randomUUID())).bot.state,"running");
 for(const action of ["pause","stop","resume","emergency_stop"])assert.ok((await a.command({action,id,revision:"1"},randomUUID())).bot);
 for(const [action,input] of [["archive",{...base,confirmation:"archive"}],["delete",{...base,confirmation:"delete"}],["discover",base],["preview",{...base,orderId:"77"}],["confirm",{...base,orderId:"77",token:retirementPreview.token,expiresAt:retirementPreview.expiresAt,disposition:"manual_close",confirmation:"manual_close"}]])assert.equal((await a.retirement(action,input,randomUUID())).id,id);
 assert.equal(new Set(f.calls.map(x=>x.id)).size,f.calls.length);
 assert.equal(f.calls.filter(x=>x.idempotencyKey===key).length,2);
 assert.equal(f.calls.filter(x=>x.kind==="enroll").length,1);
 const b=bind(context({token:tokenB,session:session(scopeB)}));assert.equal(await b.botCount(),3);
 assert.notEqual(await b.watchWatermark(paperB),await a.watchWatermark(paperA));
 const publicRead=bind(context({origin:null,csrf:null,fetchSite:null}));assert.deepEqual(await publicRead.board(),board);
 await assert.rejects(publicRead.resumePreview(id),error(403,"forbidden"));
 await assert.rejects(publicRead.disconnect(),error(403,"forbidden"));
});

test("disabled, wrong session/Origin/CSRF/grants/schema fail before IPC; no retries, no stale result disclosure",async()=>{
 const f=mockClients(),bind=createStagedPrivateTestnetApi(f.clients,authority,origin,()=>true);
 await assert.rejects(createStagedPrivateTestnetApi(f.clients,authority,origin)(context()).board(),error(503,"testnet_unavailable"));
 for(const extra of [{token:tokenB},{session:{...session(scopeA),sessionRevision:"2"}},{session:{...session(scopeA),permissions:["account.read"]}},{origin:"https://other.invalid"},{csrf:"X".repeat(43)},{fetchSite:"cross-site"}]){
   await assert.rejects(bind(context(extra)).disconnect(),error(403,"forbidden"));
 }
 assert.equal(f.calls.length,0);
 await assert.rejects(bind(context()).enroll({...enrollRequest().input,tenantId:scopeB.tenantId}),error(422,"invalid_schema"));
 await assert.rejects(bind(context()).retirement("archive",base,randomUUID()),error(422,"invalid_schema"));
 assert.equal(f.calls.length,0);
 let calls=0;const failed={...f.clients,disconnect:async()=>{calls++;throw Error("testnet_command_outcome_unknown");}};
 await assert.rejects(createStagedPrivateTestnetApi(failed,authority,origin,()=>true)(context()).disconnect(),error(503,"testnet_command_outcome_unknown"));assert.equal(calls,1);
 let current=true;const scoped={readPassive:async()=>current?session(scopeA):null};
 const revoked={...f.clients,disconnect:async()=>{current=false;return {ok:true,value:broker};}};
 await assert.rejects(createStagedPrivateTestnetApi(revoked,scoped,origin,()=>true)(context()).disconnect(),error(503,"testnet_command_outcome_unknown"));
 current=true;const readRevoked={...f.clients,read:async()=>{current=false;return {ok:true,value:board};}};
 await assert.rejects(createStagedPrivateTestnetApi(readRevoked,scoped,origin,()=>true)(context()).board(),error(403,"forbidden"));
 const peers=Object.fromEntries(["read","command","admission","retirement","refresh","reveal","enroll","disconnect"].map(k=>[k,{path:"/unused/"+k+".sock"}]));
 assert.throws(()=>createPrivateTestnetClients(peers),error(503,"testnet_unavailable"));
});

test("read DTO capture rejects reserved authorization fields and mutable/non-primitive values before passive auth",async()=>{
 const {capturePrivateReadInput}=await import("../src/runtime/testnetControlApi.ts");
 for(const key of ["token","sessionRevision","csrf","origin","fetchSite","requestId","sentAt","protocol","tenantId","memberId"]){
   assert.throws(()=>capturePrivateReadInput({operation:"board",[key]:tokenB}),error(422,"invalid_schema"));
 }
 const malicious={operation:"resume-preview",id,token:tokenB,sessionRevision:"2",csrf:"X".repeat(43)};
 assert.throws(()=>capturePrivateReadInput(malicious),error(422,"invalid_schema"));
 assert.throws(()=>capturePrivateReadInput({operation:"watch-watermark",paperAccountId:{id:paperB}}),error(422,"invalid_schema"));
 assert.throws(()=>capturePrivateReadInput({operation:"board",[Symbol()]:true}),error(422,"invalid_schema"));
 let getterCalled=false;
 assert.throws(()=>capturePrivateReadInput({operation:"watch-watermark",get paperAccountId(){getterCalled=true;return paperB;}}),error(422,"invalid_schema"));
 assert.equal(getterCalled,false);
 const input={operation:"watch-watermark",paperAccountId:paperA},snapshot=capturePrivateReadInput(input);
 input.operation="board";input.paperAccountId=paperB;input.token=tokenB;input.sessionRevision="2";
 assert.deepEqual(snapshot,{operation:"watch-watermark",paperAccountId:paperA});assert.ok(Object.isFrozen(snapshot));
 const f=mockClients(),real=f.clients.read;
 let entered,release;
 const ready=new Promise(r=>{entered=r;}),wait=new Promise(r=>{release=r;});
 let held=false;
 const auth={readPassive:async t=>{if(!held){held=true;entered();await wait;}return authority.readPassive(t);}};
 let actual;
 const clients={...f.clients,read:async r=>{actual=r;return real(r);}};
 const ctx=context(),bound=createStagedPrivateTestnetApi(clients,auth,origin,()=>true)(ctx);
 assert.throws(()=>bound.watchWatermark(malicious),error(422,"invalid_schema"));
 assert.equal(held,false);assert.equal(f.calls.length,0);
 const pending=bound.watchWatermark(paperA);await ready;
 ctx.token=tokenB;ctx.session.sessionRevision="2";ctx.csrf="X".repeat(43);ctx.origin="https://other.invalid";ctx.session.permissions=[];
 release();assert.equal(await pending,(await createStagedPrivateTestnetApi(f.clients,authority,origin,()=>true)(context()).watchWatermark(paperA)));
 assert.equal(actual.token,tokenA);assert.equal(actual.sessionRevision,"1");assert.equal(actual.csrf,csrf);assert.equal(actual.origin,origin);
 assert.equal(actual.operation,"watch-watermark");assert.equal(actual.paperAccountId,paperA);
 const noStream=context({session:{...session(scopeA),permissions:["account.read","bot.manage","audit.read"]}});
 await assert.rejects(createStagedPrivateTestnetApi(f.clients,authority,origin,()=>true)(noStream).watchWatermark(paperA),error(403,"forbidden"));
});

test("coarse scoped failure without legacy detail is fenced after IPC; lost current authority hides every known reason",async()=>{
 const f=mockClients();
 let current=true,passive=0,ipc=0;
 const auth={readPassive:async()=>{passive++;return current?session(scopeA):null;}};
 const scenarios=[
  ["retirement","account_not_flat",a=>a.retirement("archive",{...base,confirmation:"archive"},randomUUID())],
  ["retirement","outstanding_orders",a=>a.retirement("archive",{...base,confirmation:"archive"},randomUUID())],
  ["retirement","ambiguous_close",a=>a.retirement("preview",base,randomUUID())],
  ["command","testnet_resume_preview_required",a=>a.command({action:"resume",id,revision:"1"},randomUUID())],
  ["admission","testnet_resume_preview_required",a=>a.command({action:"start",id,revision:"1"},randomUUID())]
 ];
 for(const [port,code,run] of scenarios){
  current=true;passive=0;ipc=0;
  const clients={...f.clients,[port]:async()=>{ipc++;current=false;return {ok:false,code};}};
  const bind=createStagedPrivateTestnetApi(clients,auth,origin,()=>true);
  await assert.rejects(run(bind(context())),error(503,"testnet_command_outcome_unknown"));
  assert.equal(passive,2);assert.equal(ipc,1);
 }
 // A still-current caller retains the exact coarse reason.
 current=true;passive=0;ipc=0;
 const allowed={...f.clients,retirement:async()=>{ipc++;return {ok:false,code:"account_not_flat"};}};
 await assert.rejects(createStagedPrivateTestnetApi(allowed,auth,origin,()=>true)(context()).retirement("archive",{...base,confirmation:"archive"},randomUUID()),error(409,"account_not_flat"));
 assert.equal(passive,2);assert.equal(ipc,1);
 // Identifier reveal is a nonmutating POST: revoked after coarse not-found
 // cannot disclose the scoped denial reason, and is not a mutation unknown.
 current=true;passive=0;ipc=0;
 const reveal={...f.clients,reveal:async()=>{ipc++;current=false;return {ok:false,code:"forbidden"};}};
 await assert.rejects(createStagedPrivateTestnetApi(reveal,auth,origin,()=>true)(context()).reveal(),error(403,"forbidden"));
 assert.equal(passive,2);assert.equal(ipc,1);
 // Generic unknown carries no scoped facts and needs no additional lookup.
 current=true;passive=0;ipc=0;
 const lost={...f.clients,disconnect:async()=>{ipc++;current=false;return {ok:false,code:"outcome_unknown"};}};
 await assert.rejects(createStagedPrivateTestnetApi(lost,auth,origin,()=>true)(context()).disconnect(),error(503,"testnet_command_outcome_unknown"));
 assert.equal(passive,1);assert.equal(ipc,1);
});
