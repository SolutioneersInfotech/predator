// Executable ONLY in the owned disposable full composition fixture.
// Actual reviewed staged service factories, synthetic issuer, no provider transport.
import assert from "node:assert/strict";
import {readFileSync,closeSync,lstatSync,existsSync,fstatSync,readdirSync} from "node:fs";
import {X509Certificate} from "node:crypto";
import {createServer} from "node:http";
import {once} from "node:events";
import {validateSplitKernelProfile,validateSplitApiProfile,validateSplitPaperProfile} from "./splitConfigAttestation.js";
import {createStagedPhysicalDedicatedTestnet} from "./dedicatedTestnetProcess.js";
import {createStagedApiIdentityPorts} from "./stagedApiIdentity.js";
import {createStagedApiDataPorts} from "./stagedApiDataPorts.js";
import {assembleStagedApi} from "./stagedApiComposition.js";
import {createPrivateTestnetClients} from "./testnetControlApi.js";
import {crossUidPath} from "./testnetCrossUidPath.js";
import {probeSplitPrivatePeer} from "./testnetControlUds.js";
import {createStagedCombinedPaperWorker} from "./stagedCombinedPaperWorker.js";
assert.equal(process.env.B29_HOSTED_COMPOSITION_DISPOSABLE,"1");
assert.ok(existsSync("/.dockerenv")&&process.pid>1);
assert.deepEqual(readdirSync("/sys/class/net"),["lo"]);assert.equal(readFileSync("/proc/net/route","utf8").trim().split("\n").length,1);
const role=process.argv[2],ids={kernel:[2101,2103],api:[2102,2103],paper:[2105,2104]};
assert.ok(Object.hasOwn(ids,role)&&process.argv.length===3);
assert.deepEqual([process.getuid(),process.getgid()],ids[role]);
const config=JSON.parse(readFileSync(9,"utf8"));closeSync(9);
assert.ok(/^[a-f0-9]{40}$/.test(config.release)&&/^[a-f0-9]{64}$/.test(config.closureDigest));
assert.equal(process.cwd(),"/opt/tradeastra/"+config.release);
const {profile,expected}=config,shutdown=new AbortController(),ownerLost=new AbortController();
const starttime=readFileSync("/proc/self/stat","utf8").trim().split(") ").at(-1).split(/\s+/)[19];
let providerCalls=0,close=async()=>{},work;
const denyProvider=async()=>{providerCalls++;throw Error("Disposable provider forbidden");};
const custody={version:"testnet-cross-uid-path.1",kernelUid:2101,apiUid:2102,socketGid:2103};
function material(){
 const {cert,key,other}=config.peer;
 const own=Buffer.from(cert,"base64"),remote=Buffer.from(other,"base64");
 return {ca:Buffer.concat([own,remote]),cert:own,key:Buffer.from(key,"base64"),peerFingerprint256:new X509Certificate(remote).fingerprint256};
}
const endpoints={read:"control.sock",command:"command.sock",retirement:"retirement.sock",refresh:"refresh.sock",admission:"admission.sock",reveal:"reveal.sock",enroll:"enroll.sock",disconnect:"disconnect.sock"};
const signals=()=>shutdown.abort();
process.once("SIGTERM",signals);process.once("SIGINT",signals);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitForAdmission(){
 const file="/run/tradeastra-control/fixture-api-admission.json",end=performance.now()+20000;
 while(!shutdown.signal.aborted&&performance.now()<end){
  try{
   const st=lstatSync(file);assert.ok(st.isFile()&&st.uid===0&&st.gid===2103&&st.nlink===1&&(st.mode&0o7777)===0o640&&st.size<2048);
   const receipt=JSON.parse(readFileSync(file,"utf8"));
   if(receipt.release===config.release&&receipt.closureDigest===config.closureDigest&&receipt.pid===process.pid&&receipt.starttime===starttime)return;
  }catch{}
  await delay(25);
 }
 throw Error("Disposable API admission unavailable");
}
async function start(){
 if(role==="kernel"){
  const {env}=validateSplitKernelProfile(profile,expected);assert.equal(env.TA_TESTNET_ARMED,"0");
  const st=fstatSync(7,{bigint:true});assert.equal(st.uid,0n);assert.equal(st.gid,0n);assert.equal(st.mode&0o7777n,0o600n);
  const pin={release:config.release,closureDigest:config.closureDigest,kernelPid:process.pid,kernelStartTime:starttime,
   lockDev:String(st.dev),lockInode:String(st.ino),kernelUid:2101,socketGid:2103,lockFd:7};
  const kernel=createStagedPhysicalDedicatedTestnet({env,origin:"https://tradeastra.solutioneers.in",ownerLost:ownerLost.signal,shutdown:shutdown.signal,custody,peer:material(),transport:denyProvider},pin);
  close=async()=>kernel.close();console.log("full-kernel-awaiting-owner");
  await kernel.start();
  for(let i=0;i<100&&!shutdown.signal.aborted;i++){
   const s=await kernel.observeLocalReadiness();if(s.stage==="running"&&s.firstScan==="completed"&&s.listeners==="bound"){console.log("full-kernel-ready");return;}
   await delay(100);
  }
  throw Error("Disposable kernel scan unavailable");
 }
 if(role==="api"){
  const {env}=validateSplitApiProfile(profile,expected);
  const peer=material(),peers=Object.fromEntries(Object.entries(endpoints).map(([k,name])=>[k,{...peer,path:crossUidPath(name),ownerUid:2101,crossUidCustody:custody}]));
  const ready=async()=>{await Promise.all(Object.entries(endpoints).map(([k,name])=>probeSplitPrivatePeer(peers[k],name)));};
  const identity=await createStagedApiIdentityPorts(env);let data,api,server;
  close=async()=>{if(api)await api.close();else {await identity.close();await data?.close();}if(server?.listening)await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));};
  data=await createStagedApiDataPorts(env);
  api=await assembleStagedApi(env,identity,data,createPrivateTestnetClients(peers),{
   clientId:env.TA_OIDC_CLIENT_ID,authorizationEndpoint:"https://auth.solutioneers.in/authorize",exchange:denyProvider},ready,denyProvider);
  console.log("full-api-awaiting-admission");
  await waitForAdmission();
  server=createServer(api.app);api.attach(server);server.requestTimeout=15000;server.headersTimeout=5000;
  server.listen(Number(env.PORT),"127.0.0.1");await once(server,"listening");console.log("full-api-ready");return;
 }
 validateSplitPaperProfile(profile,expected);
 const paper=createStagedCombinedPaperWorker({profile,expected,shutdown:shutdown.signal,kernelOwner:config.kernelOwner});
 close=()=>paper.close();work=paper.start();
 // Catch only to avoid an unhandled rejection; the main lifecycle awaits
 // and requires actual withdrawal on kernel proof loss.
 work.catch(()=>{});
 for(let i=0;i<100&&!shutdown.signal.aborted;i++){
  if(paper.status.stage==="scanned"){console.log("full-paper-ready");break;}
  if(paper.status.stage==="unavailable")throw Error("Disposable initial PAPER readiness unavailable");
  await delay(100);
 }
 assert.equal(paper.status.stage,"scanned");
}
try{
 await start();
 if(role==="paper"){
  try{await work;}
  catch{console.log("full-paper-withdrawn");process.exitCode=12;}
 }else if(!shutdown.signal.aborted)await new Promise(resolve=>shutdown.signal.addEventListener("abort",resolve,{once:true}));
}finally{
 shutdown.abort();ownerLost.abort();
 if(!process.exitCode)await close();
 assert.equal(providerCalls,0);console.log("full-"+role+"-zero-provider-calls");
}
