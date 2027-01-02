// Independent actual reviewed service composition child, ONLY inside the
// deliberately isolated PG16 fixture. No real provider, credential source,
// systemd, broker mutation or production private transport.
import assert from "node:assert/strict";
import {existsSync,readdirSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {createServer} from "node:http";
import {once} from "node:events";
import {validateSplitKernelProfile,validateSplitApiProfile,validateSplitPaperProfile} from "../../src/runtime/splitConfigAttestation.ts";
import {createDedicatedTestnetProcessFixture} from "../../src/runtime/dedicatedTestnetProcess.ts";
import {createStagedApiIdentityPorts} from "../../src/runtime/stagedApiIdentity.ts";
import {createStagedApiDataPorts} from "../../src/runtime/stagedApiDataPorts.ts";
import {assembleStagedApi} from "../../src/runtime/stagedApiComposition.ts";
import {createSplitPaperWorkerFixture} from "../../src/runtime/splitPaperWorker.ts";
import {openStagedCombinedPaperWorker} from "../../src/runtime/stagedCombinedPaperWorker.ts";
import {encodeControlRead,decodeControlRead,readMaxRequest} from "../../src/runtime/testnetControlReadV2.ts";
assert.equal(process.env.B29_PG_ROLE_DISPOSABLE,"1");
assert.ok(existsSync("/.dockerenv")&&process.connected&&process.getuid()!==0);
assert.deepEqual(readdirSync("/sys/class/net"),["lo"]);
const role=process.argv[2];assert.ok(["kernel","api","paper"].includes(role));assert.equal(process.argv.length,3);
const origin="https://tradeastra.solutioneers.in",unavailable=()=>Error("Disposable child unavailable");
const shutdown=new AbortController(),ownerLost=new AbortController(),listeners=new Map(),pending=new Map();
let kernel,api,server,identity,data,paper,opened,work,closing,started=false,providerCalls=0,failed=false;
const respond=(message)=>new Promise((done,reject)=>{if(!process.connected)return reject(unavailable());process.send(message,e=>e?reject(unavailable()):done());});
const bridge=(op,value)=>new Promise((done,reject)=>{
 const id=randomUUID(),timer=setTimeout(()=>{pending.delete(id);reject(unavailable());},12000);
 pending.set(id,{done,reject,timer});
 void respond({kind:"bridge",id,op,value}).catch(()=>{clearTimeout(timer);pending.delete(id);reject(unavailable());});
});
const ready=async()=>{
 const s=await bridge("kernel-status");
 if(!s||s.stage!=="running"||s.firstScan!=="completed"||s.listeners!=="fixture"||s.physicalOwner!=="unverified")throw unavailable();
 return s;
};
const denyProvider=async()=>{providerCalls++;throw unavailable();};
const denyMutation=async()=>{throw unavailable();};
async function start({profile,expected}){
 if(started)throw unavailable();started=true;
 if(role==="kernel"){
  const {env}=validateSplitKernelProfile(profile,expected);assert.equal(env.TA_TESTNET_ARMED,"0");
  kernel=createDedicatedTestnetProcessFixture({env,origin,ownerLost:ownerLost.signal,shutdown:shutdown.signal,verifyExternalOwner:async()=>true,
   custody:{version:"testnet-cross-uid-path.1",kernelUid:2101,apiUid:2102,socketGid:2103},
   peer:{ca:Buffer.from("fixture"),cert:Buffer.from("fixture"),key:Buffer.from("fixture"),peerFingerprint256:"AA:".repeat(31)+"AA"},
   transport:denyProvider},async(name,dispatch)=>{
    assert.ok(!listeners.has(name));listeners.set(name,dispatch);
    return {close:async()=>{listeners.delete(name);},check:()=>{}};
   });
  await kernel.start();
  return {pid:process.pid,readiness:await kernel.observeLocalReadiness()};
 }
 if(role==="api"){
  const {env}=validateSplitApiProfile(profile,expected);
  identity=await createStagedApiIdentityPorts(env);data=await createStagedApiDataPorts(env);
  const clients={read:async r=>{const response=await bridge("kernel-read",encodeControlRead(r));return decodeControlRead(response,r);},
   command:denyMutation,admission:denyMutation,retirement:denyMutation,refresh:denyMutation,reveal:denyMutation,enroll:denyMutation,disconnect:denyMutation};
  const issuer={clientId:env.TA_OIDC_CLIENT_ID,authorizationEndpoint:"https://auth.solutioneers.in/authorize",exchange:denyProvider};
  api=await assembleStagedApi(env,identity,data,clients,issuer,async()=>{await ready();},denyProvider);
  server=createServer(api.app);api.attach(server);server.requestTimeout=15000;server.headersTimeout=5000;
  server.listen(0,"127.0.0.1");await once(server,"listening");
  return {pid:process.pid,port:server.address().port};
 }
 validateSplitPaperProfile(profile,expected);
 paper=createSplitPaperWorkerFixture({profile,expected,shutdown:shutdown.signal,
  kernelScan:async()=>{try{await ready();return {firstScan:"verified",owner:"verified"};}catch{return {firstScan:"pending",owner:"unavailable"};}},
  openPorts:async()=>opened=await openStagedCombinedPaperWorker(profile,expected)});
 work=paper.start();void work.catch(()=>{failed=true;});
 return {pid:process.pid};
}
async function call(op,value){
 if(op==="start")return start(value);
 if(!started||closing||failed)throw unavailable();
 if(op==="status"){
  if(role==="kernel")return {...await kernel.observeLocalReadiness(),pid:process.pid,providerCalls,listenersCount:listeners.size};
  if(role==="api")return {pid:process.pid,providerCalls,ready:await api.verify()};
  if(role==="paper")return {...paper.status,pid:process.pid,providerCalls};
 }
 if(role==="kernel"&&op==="read"){
  // Fixed read-only protocol; no production control capability crosses this
  // test-only parent IPC boundary, no mutations or fallback.
  if(!Buffer.isBuffer(value)||value.length>readMaxRequest)throw unavailable();
  const r=JSON.parse(value.toString("utf8"));
  if(!["sync-health","execution","board","broker","performance","watermark","watch-watermark","bot-count"].includes(r.operation))throw unavailable();
  const dispatch=listeners.get("control.sock");if(!dispatch)throw unavailable();
  return dispatch(value);
 }
 if(role==="paper"&&op==="cursor"){
  if(!opened||!value?.scope||typeof value.id!=="string")throw unavailable();
  const s=await opened.runtime.status(value.scope,value.id);return {cursor:s.cursor,state:s.state};
 }
 throw unavailable();
}
function close(){
 if(!closing)closing=(async()=>{
  shutdown.abort();ownerLost.abort();
  // Drain actual staged components; failure never masquerades as graceful exit.
  if(role==="kernel"&&kernel)await kernel.close();
  if(role==="api"){
   if(api)await api.close();else {await identity?.close();await data?.close();}
   if(server?.listening)await new Promise((done,reject)=>server.close(e=>e?reject(e):done()));
  }
  if(role==="paper"&&paper){await paper.close();await work;}
  for(const v of pending.values()){clearTimeout(v.timer);v.reject(unavailable());}pending.clear();
 })();
 return closing;
}
process.on("message",m=>{
 if(m?.kind==="bridge-result"){
  const q=pending.get(m.id);if(!q)return;pending.delete(m.id);clearTimeout(q.timer);m.ok?q.done(m.value):q.reject(unavailable());return;
 }
 if(m?.kind!=="call"||typeof m.id!=="string")return;
 void (async()=>{
  try{
   const value=m.op==="close"?(await close(),{closed:true,providerCalls}):await call(m.op,m.value);
   await respond({kind:"result",id:m.id,ok:true,value});
   if(m.op==="close"&&process.connected)process.disconnect();
  }catch{
   try{await respond({kind:"result",id:m.id,ok:false});}catch{}
   if(m.op==="start"||m.op==="close"){try{await close();}catch{}process.exitCode=1;if(process.connected)process.disconnect();}
  }
 })();
});
process.once("disconnect",()=>{void close().catch(()=>{process.exitCode=1;});});
