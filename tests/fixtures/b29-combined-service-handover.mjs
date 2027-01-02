// Same-code actual three-process composition in disposable PG16 only.
// Parent owns synthetic root lifecycle and fixture-only read.2 IPC; the
// production cross-UID mTLS/physical supervisor is NOT replaced or certified.
import assert from "node:assert/strict";
import {fork} from "node:child_process";
import {randomUUID} from "node:crypto";
import {request as httpRequest} from "node:http";
import {fileURLToPath} from "node:url";
import {existsSync,readdirSync} from "node:fs";
import {workerResearchFixtureBundle} from "./b29-worker-research-profile.mjs";
import {buildCombinedApiArtifacts} from "./b29-combined-api-artifacts.mjs";
import {installCombinedFixtureRoles} from "./b29-combined-service-roles.mjs";
import {stagedApiIdentityRoles} from "../../src/runtime/stagedApiIdentity.ts";
import {stagedApiDataRoles} from "../../src/runtime/stagedApiDataPorts.ts";
import {createStagedApiIdentityPorts} from "../../src/runtime/stagedApiIdentity.ts";
const script=fileURLToPath(new URL("./b29-combined-service-child.mjs",import.meta.url));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function bounded(work,ms,label){let timer;try{return await Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("Disposable "+label+" timeout")),ms);})]);}finally{clearTimeout(timer);}}
async function eventually(fn,label,ms=15000){const end=performance.now()+ms;while(performance.now()<end){const v=await fn();if(v)return v;await wait(100);}throw Error("Disposable "+label+" timeout");}
const deny=()=>Error("Disposable child failed");
export async function prepareCombinedFixtureProfiles({db,root,data,port,env,account},paperUid=2103){
 assert.equal(process.env.B29_PG_ROLE_DISPOSABLE,"1");assert.ok(existsSync("/.dockerenv"));assert.notEqual(process.getuid(),0);assert.deepEqual(readdirSync("/sys/class/net"),["lo"]);
 assert.equal((await db.query("show data_directory")).rows[0].data_directory,data);
 assert.ok(paperUid===2103||paperUid===2105);
 const profiles=workerResearchFixtureBundle(port,false);profiles.paper.uid=paperUid;
 for(const s of [...Object.values(stagedApiIdentityRoles),...Object.values(stagedApiDataRoles)])profiles.api.env[s.key]=env[s.key];
 const expected=await installCombinedFixtureRoles(db,root,data,profiles);
 const ports=await createStagedApiIdentityPorts(profiles.api.env);
 let issued;
 try{issued=await ports.auth.issue(account.issuer,account.subject,account.tenantId);}finally{await ports.close();}
 const scope={tenantId:account.tenantId,memberId:account.memberId,accountId:account.accounts.PAPER};
 return {profiles,expected,issued,scope};
}
export async function rehearseIndependentCombinedServices(options){
 const {root}=options,{profiles,expected,issued,scope}=await prepareCombinedFixtureProfiles(options);
 const children=[];let kernel,paper,api,artifacts;let denyApiReady=false;
 function launch(role,artifact){
  if(artifact)artifacts.verify(artifact);
  // Only own synthetic profile is delivered across fixture IPC. No admin,
  // legacy or another role's credentials in child environment or payload.
  const child=fork(artifact?.entry??script,[role],{cwd:artifact?.home??root,execArgv:["--v8-pool-size=2","--max-old-space-size=160",...(artifact?[]:["--import","tsx"])],
   env:{PATH:process.env.PATH??"/usr/bin:/bin",HOME:"/tmp",TMPDIR:"/tmp",LANG:"C",UV_THREADPOOL_SIZE:"2",B29_PG_ROLE_DISPOSABLE:"1"},
   serialization:"advanced",stdio:["ignore","ignore","ignore","ipc"]});
  const pending=new Map();let ended=false;
  const exit=new Promise(resolve=>child.once("exit",(code,signal)=>{ended=true;for(const q of pending.values())q.reject(deny());pending.clear();resolve([code,signal]);}));
  child.once("error",()=>{for(const q of pending.values())q.reject(deny());pending.clear();});
  const send=(m)=>new Promise((resolve,reject)=>{if(!child.connected)return reject(deny());child.send(m,e=>e?reject(deny()):resolve());});
  const call=async(op,value,ms=18000)=>{
   if(ended||!child.connected||pending.size>=8)throw deny();
   const id=randomUUID(),work=new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});});work.catch(()=>{});
   try{await send({kind:"call",id,op,value});return await bounded(work,ms,role+" "+op);}
   finally{pending.delete(id);}
  };
  child.on("message",m=>{
   if(m?.kind==="result"){
    const q=pending.get(m.id);if(q){pending.delete(m.id);m.ok?q.resolve(m.value):q.reject(deny());}return;
   }
   if(m?.kind!=="bridge"||typeof m.id!=="string")return;
   void (async()=>{
    try{
     if(!kernel||kernel.ended)throw deny();let value;
     if(m.op==="kernel-status"&&["api","paper"].includes(role)){if(role==="api"&&denyApiReady)throw deny();value=await kernel.call("status",null,8000);}
     else if(m.op==="kernel-read"&&role==="api")value=await kernel.call("read",m.value,8000);
     else throw deny();
     await send({kind:"bridge-result",id:m.id,ok:true,value});
    }catch{try{await send({kind:"bridge-result",id:m.id,ok:false});}catch{}}
   })();
  });
  const handle={child,call,exit,get ended(){return ended;},
   async start(){return call("start",{profile:profiles[role],expected},30000);},
   async stop(){if(ended){assert.deepEqual(await exit,[0,null]);return;}const receipt=await call("close",null,20000);assert.deepEqual(receipt,{closed:true,providerCalls:0});assert.deepEqual(await bounded(exit,8000,role+" graceful exit"),[0,null]);}
  };
  children.push(handle);return handle;
 }
 function requestAt(port,path,body,extra={}){
  const payload=body===undefined?null:JSON.stringify(body);
  return bounded(new Promise((resolve,reject)=>{
   const req=httpRequest("http://127.0.0.1:"+port+path,{method:payload===null?"GET":"POST",headers:{
    Host:"tradeastra.solutioneers.in","X-Forwarded-Proto":"https",Origin:"https://tradeastra.solutioneers.in",Cookie:"__Host-ta_session="+issued.token,
    "X-CSRF-Token":issued.session.csrfToken,...extra,...(payload===null?{}:{"Content-Type":"application/json","Content-Length":Buffer.byteLength(payload)})}},res=>{
    const parts=[];let total=0;
    res.on("data",b=>{total+=b.length;if(total>2*1024*1024)req.destroy(deny());else parts.push(b);});
    res.on("error",reject);res.once("end",()=>{try{const text=Buffer.concat(parts).toString();resolve({status:res.statusCode,body:text?JSON.parse(text):null,retryAfter:res.headers["retry-after"]});}catch{reject(deny());}});
   });
   req.on("error",reject);req.setTimeout(10000,()=>req.destroy(deny()));req.end(payload??undefined);
  }),12000,"HTTP");
 }
 const boardPath="/api/v1/continuous?profile=broker-selection-v1";
 try{
  artifacts=buildCombinedApiArtifacts(root);
  assert.throws(()=>artifacts.verify({...artifacts.candidate,measured:artifacts.prior.measured}));
  kernel=launch("kernel");const k=await kernel.start();assert.equal(k.pid,kernel.child.pid);
  const initial=await eventually(async()=>{const s=await kernel.call("status");return s.firstScan==="completed"?s:null;},"kernel first scan");
  assert.equal(initial.stage,"running");assert.equal(initial.listeners,"fixture");assert.equal(initial.physicalOwner,"unverified");assert.equal(initial.listenersCount,8);assert.equal(initial.providerCalls,0);
  api=launch("api",artifacts.prior);const first=await api.start();assert.equal(first.pid,api.child.pid);
  paper=launch("paper");const p=await paper.start();assert.equal(p.pid,paper.child.pid);
  const ps=await eventually(async()=>{const s=await paper.call("status");return s.stage==="scanned"?s:null;},"PAPER first scan");
  assert.equal(ps.runtimeHealth,"unverified");assert.equal(ps.providerCalls,0);
  const health=await requestAt(first.port,"/health");assert.equal(health.status,200);assert.equal(health.body.privateTransport,"fixture_unverified");assert.equal(health.body.productionActivated,false);
  const session=await requestAt(first.port,"/api/v1/session");assert.equal(session.status,200);assert.equal(session.body.userId,scope.memberId);assert.equal(session.body.tenantId,scope.tenantId);
  const testnet=await requestAt(first.port,"/api/v1/testnet/sync-health");assert.equal(testnet.status,200);assert.equal(testnet.body.state,"disconnected");
  // Actual existing virtual PAPER API and worker; no exchange operation.
  const create=await requestAt(first.port,boardPath,{action:"create",instrument:"synthetic.crypto.1",variant:"TA-003.futures@1",frame:"1m",scenario:"synthetic",capital:"100000",
   brokerSelection:{provider:"synthetic-primary",environment:"PAPER",accountId:scope.accountId}},{"Idempotency-Key":randomUUID()});
  assert.equal(create.status,200);const id=create.body.id;
  const initialBoard=await requestAt(first.port,boardPath);assert.equal(initialBoard.status,200);
  const bot=initialBoard.body.items.find(x=>x.id===id);assert.ok(bot);
  const start=await requestAt(first.port,boardPath,{action:"start",id,revision:bot.revision},{"Idempotency-Key":randomUUID()});assert.equal(start.status,200);
  const cursor=()=>paper.call("cursor",{scope,id});
  const before=await eventually(async()=>{const s=await cursor();return s.cursor>0?s.cursor:null;},"synthetic PAPER cursor");
  assert.equal((await api.call("status")).providerCalls,0);
  denyApiReady=true;
  // The exact historical reviewed API module already carries the same
  // Retry-After behavior. Prove compatibility, not a fictional difference.
  const oldUnavailable=await requestAt(first.port,"/health");assert.equal(oldUnavailable.status,503);assert.equal(oldUnavailable.retryAfter,"1");
  denyApiReady=false;const oldRestored=await requestAt(first.port,"/health");assert.equal(oldRestored.status,200);assert.equal(oldRestored.retryAfter,undefined);
  await api.stop();artifacts.verify(artifacts.prior);assert.equal(api.ended,true);
  // No API process is alive while the original kernel and actual PAPER
  // worker continue their independently owned synthetic loops.
  const during=await eventually(async()=>{const s=await cursor();return s.cursor>before?s.cursor:null;},"cursor without API");
  assert.ok(during>before);assert.equal(kernel.ended,false);assert.equal(paper.ended,false);
  const kGap=await kernel.call("status"),pGap=await paper.call("status");
  assert.equal(kGap.pid,k.pid);assert.equal(kGap.firstScan,"completed");assert.equal(kGap.providerCalls,0);
  assert.equal(pGap.pid,p.pid);assert.equal(pGap.stage,"scanned");
  api=launch("api",artifacts.candidate);const replacement=await api.start();assert.notEqual(replacement.pid,first.pid);
  const again=await requestAt(replacement.port,"/api/v1/session");assert.equal(again.status,200);assert.equal(again.body.userId,scope.memberId);assert.equal(again.body.tenantId,scope.tenantId);
  const recovered=await requestAt(replacement.port,boardPath);assert.equal(recovered.status,200);
  const item=recovered.body.items.find(x=>x.id===id);assert.ok(item&&item.cursor>=during);
  const read=await requestAt(replacement.port,"/api/v1/testnet/sync-health");assert.equal(read.status,200);assert.equal(read.body.state,"disconnected");
  assert.equal((await kernel.call("status")).pid,k.pid);assert.equal((await paper.call("status")).pid,p.pid);assert.equal((await api.call("status")).providerCalls,0);
  denyApiReady=true;
  const unavailable=await requestAt(replacement.port,"/health");assert.equal(unavailable.status,503);assert.equal(unavailable.retryAfter,"1");
  denyApiReady=false;const restored=await requestAt(replacement.port,"/health");assert.equal(restored.status,200);assert.equal(restored.retryAfter,undefined);
  await api.stop();artifacts.verify(artifacts.candidate);await paper.stop();await kernel.stop();
  console.log("PASS isolated independently compiled prior/candidate API artifact handover with actual kernel/API/PAPER composition: scoped read.2, virtual PAPER cursor across API process replacement, retained kernel/PAPER PIDs, zero provider calls, graceful exits");
 }finally{
  // Failure cleanup only owns these disposable child processes. No actual
  // service manager, host process, provider/order or production state touched.
  for(const child of children.reverse())if(!child.ended){
   try{await child.stop();}catch{if(!child.ended)child.child.kill("SIGKILL");await bounded(child.exit,8000,"fixture child reap");}
  }
  artifacts?.close();
 }
}
