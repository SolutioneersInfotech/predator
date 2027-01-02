// Production-shaped independently pinned service executable, not installed
// or called by any existing runtime, unit, receiver or workflow. The actual
// trusted root bootstrap/role profile and first-adoption gates remain
// separately qualified. Never run with synthetic fixture or ambient config.
import {constants,closeSync,fstatSync,readSync,readFileSync,readlinkSync,type BigIntStats} from "node:fs";
import {X509Certificate,createPrivateKey} from "node:crypto";
import {pathToFileURL} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {validateSplitKernelProfile,validateSplitApiProfile,validateSplitPaperProfile,splitPaperFlags,type SplitConfigAttestation} from "./splitConfigAttestation.js";
import {validateKernelOwnerPin,monotonicMs,type KernelOwnerPin} from "./kernelOwnerReceipt.js";
import {crossUidPath,type CrossUidCustody} from "./testnetCrossUidPath.js";
import type {PrivateTestnetPeers} from "./testnetControlApi.js";
import {validateInstalledApiNewsProfile} from "./installedApiNewsProfile.js";
type SlotRole="kernel"|"paper"|"api-a"|"api-b";
type Role="kernel"|"paper"|"api";
type Identity=Readonly<{role:Role;release:string;closureDigest:string;uid:number;gid:number}>;
type Peer=Readonly<{ca:Buffer;cert:Buffer;key:Buffer;peerFingerprint256:string}>;
type Profile={uid:number;env:NodeJS.ProcessEnv};
type Decoded=Readonly<{slot:SlotRole;identity:Identity;profile:Profile;expected:SplitConfigAttestation;custody?:CrossUidCustody;peer?:Peer;kernelOwner?:KernelOwnerPin;newsProfile?:unknown;tickerMode?:"existing_delta_india_testnet_public"|"disabled"}>;
const unavailable=()=>Error("Installed split role unavailable");
const require=(ok:unknown)=>{if(!ok)throw unavailable();};
const roles=["kernel","paper","api-a","api-b"] as const;
const service=(r:SlotRole):Role=>r==="kernel"||r==="paper"?r:"api";
const hex=(v:unknown,n:number):v is string=>typeof v==="string"&&new RegExp("^[a-f0-9]{"+n+"}$").test(v);
const id=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=1000&&x<=2147483647;
const record=(value:unknown):Record<string,unknown>=>{
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype)throw unavailable();
 const descriptors=Object.getOwnPropertyDescriptors(value);
 if(Reflect.ownKeys(descriptors).some(k=>typeof k!=="string"||!("value" in descriptors[k as string]!)||!descriptors[k as string]!.enumerable))throw unavailable();
 return Object.fromEntries(Object.entries(descriptors).map(([k,v])=>[k,v.value]));
};
function exact(v:unknown,keys:readonly string[]){
 const r=record(v);require(Object.keys(r).length===keys.length&&keys.every(k=>Object.hasOwn(r,k)));return r;
}
function canonical(v:unknown):unknown{
 if(Array.isArray(v))return v.map(canonical);
 if(v&&typeof v==="object"){const r=record(v);return Object.fromEntries(Object.keys(r).sort().map(k=>[k,canonical(r[k])]));}
 return v;
}
const pem=(v:unknown)=>{
 if(typeof v!=="string"||v.length<4||v.length>87500||!/^[A-Za-z0-9+/]+={0,2}$/.test(v))throw unavailable();
 const b=Buffer.from(v,"base64");require(b.length>1&&b.length<=65536&&b.toString("base64")===v);return b;
};
function validCert(bytes:Buffer,now:number){
 const x=new X509Certificate(bytes);require(bytes.toString("utf8").trim()===x.toString().trim()&&Date.parse(x.validFrom)<=now&&now<Date.parse(x.validTo));return x;
}
function material(input:unknown):Peer{
 const p=exact(input,["ca","cert","key","peerCert","ownFingerprint256","peerFingerprint256"]),ca=pem(p.ca),cert=pem(p.cert),key=pem(p.key),other=pem(p.peerCert),now=Date.now();
 const root=validCert(ca,now),own=validCert(cert,now),remote=validCert(other,now);
 require(root.ca&&!own.ca&&!remote.ca&&own.verify(root.publicKey)&&remote.verify(root.publicKey)&&
  own.fingerprint256===p.ownFingerprint256&&remote.fingerprint256===p.peerFingerprint256&&own.fingerprint256!==remote.fingerprint256&&
  !own.publicKey.export({type:"spki",format:"der"}).equals(remote.publicKey.export({type:"spki",format:"der"})));
 require(/^-----BEGIN ((?:RSA |EC )?PRIVATE KEY)-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END \1-----\r?\n?$/.test(key.toString("utf8")));
 require(own.checkPrivateKey(createPrivateKey({key,format:"pem"})));
 return Object.freeze({ca,cert,key,peerFingerprint256:remote.fingerprint256});
}
// Pure scoped protected envelope decoding. Does not establish root custody,
// bind a port, create clients, mTLS, DB connections, provider or authority.
// The actual executable independently checks the inherited fixed FD.
export function decodeInstalledSplitProfile(text:string,slot:SlotRole):Decoded{
 try{
  require(roles.includes(slot)&&typeof text==="string"&&Buffer.byteLength(text,"utf8")<=262144);
  const parsed:unknown=JSON.parse(text),role=service(slot);
  require(JSON.stringify(canonical(parsed))===text);
  const v=exact(parsed,["revision","slot","release","closureDigest","gid","socketGid","profile","expected",role==="paper"?"kernelOwner":"peer",...(role==="api"?["newsProfile","tickerMode"]:[])]);
  if(v.revision!=="b29-installed-role-envelope.1"||v.slot!==slot||!hex(v.release,40)||!hex(v.closureDigest,64)||!id(v.gid)||!id(v.socketGid))throw unavailable();
  const expected=exact(v.expected,["revision","status","services","paper","testnet","actualPrivileges"]) as unknown as SplitConfigAttestation;
  require(Array.isArray(expected.services)&&expected.services.length===3&&expected.services.map(x=>x.service).join(",")==="kernel,api,paper"&&
   expected.services.every(x=>{exact(x,["service","configuredUid","databaseRoles"]);return id(x.configuredUid)&&Array.isArray(x.databaseRoles);})&&
   new Set(expected.services.map(x=>x.configuredUid)).size===3);
  const paperSummary=exact(expected.paper,["dbPort","flags"]),paperFlags=exact(paperSummary.flags,splitPaperFlags);
  require(typeof paperSummary.dbPort==="string"&&splitPaperFlags.every(k=>paperFlags[k]==="0"||paperFlags[k]==="1"));
  const testnetSummary=exact(expected.testnet,["configured","requestedArmed","runtimeHealth","physicalOwner"]);
  require(testnetSummary.configured===true&&typeof testnetSummary.requestedArmed==="boolean"&&testnetSummary.runtimeHealth==="unverified"&&testnetSummary.physicalOwner==="unverified");
  const expectedRoles=[
   ["ta_paper_testnet_kernel","ta_paper_testnet_authority","ta_paper_testnet_attestation","ta_paper_testnet_session"],
   ["ta_paper_api_identity","ta_backtest_api_identity","ta_paper_api_onboarding","ta_backtest_api_onboarding","ta_paper_api_linear","ta_backtest_api_linear","ta_backtest_api_replay","ta_paper_api_operator"],
   ["ta_paper_worker_identity","ta_paper_worker_linear",...(paperFlags.TA_MARKET_PICKS==="1"||paperFlags.TA_INTELLIGENCE_PICKS==="1"?["ta_paper_poll"]:[]),...(paperFlags.TA_ONCHAIN_SPOT_PICKS==="1"?["ta_paper_spot_admission"]:[])]
  ];
  require(expected.services.every((x,i)=>JSON.stringify(x.databaseRoles)===JSON.stringify(expectedRoles[i])));
  const uid=expected.services.find(x=>x.service===role)?.configuredUid;
  if(!id(uid))throw unavailable();
  const profile=exact(v.profile,["uid","env"]);require(profile.uid===uid);
  const env=role==="kernel"?validateSplitKernelProfile(profile,expected).env:role==="api"?validateSplitApiProfile(profile,expected).env:validateSplitPaperProfile(profile,expected).env;
  const identity=Object.freeze({role,release:v.release,closureDigest:v.closureDigest,uid,gid:v.gid});
  if(role==="paper"){
   require(v.gid!==v.socketGid);
   if(!validateKernelOwnerPin(v.kernelOwner)||v.kernelOwner.paperUid!==uid||v.kernelOwner.paperGid!==v.gid||v.kernelOwner.release!==v.release||v.kernelOwner.closureDigest!==v.closureDigest)throw unavailable();
   return Object.freeze({slot,identity,profile:Object.freeze({uid,env}),expected,kernelOwner:Object.freeze({...v.kernelOwner})});
  }
  require(v.gid===v.socketGid);
  const custody=Object.freeze({version:"testnet-cross-uid-path.1" as const,kernelUid:expected.services[0]!.configuredUid,apiUid:expected.services[1]!.configuredUid,socketGid:v.socketGid});
  if(role==="api"&&v.tickerMode!=="existing_delta_india_testnet_public"&&v.tickerMode!=="disabled")throw unavailable();
  const newsProfile=role==="api"&&v.newsProfile!==null?Object.freeze({revision:"b29-api-news-profile.1",env:validateInstalledApiNewsProfile(v.newsProfile,env)}):undefined;
  return Object.freeze({slot,identity,profile:Object.freeze({uid,env}),expected,custody,peer:material(v.peer),...(newsProfile?{newsProfile}:{}),...(role==="api"?{tickerMode:v.tickerMode as "existing_delta_india_testnet_public"|"disabled"}:{})});
 }catch{throw unavailable();}
}
const same=(a:BigIntStats,b:BigIntStats)=>a.dev===b.dev&&a.ino===b.ino&&a.uid===b.uid&&a.gid===b.gid&&a.mode===b.mode&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
function readonlyFd(fd:number){
 const info=readFileSync("/proc/self/fdinfo/"+fd,"utf8");require(info.length<=16384);
 const values=info.split("\n").filter(x=>x.startsWith("flags:"));
 if(values.length!==1)throw unavailable();const raw=values[0]!.split(":")[1]!.trim();
 require(/^[0-7]{1,20}$/.test(raw)&&(Number.parseInt(raw,8)&3)===constants.O_RDONLY);
}
function installedEnvelope(slot:SlotRole){
 const path="/etc/tradeastra/split/"+slot+".profile.json";
 try{
  const before=fstatSync(9,{bigint:true});readonlyFd(9);
  require(before.isFile()&&before.uid===0n&&before.gid===0n&&(before.mode&0o7777n)===0o400n&&before.nlink===1n&&before.size>1n&&before.size<=262144n&&readlinkSync("/proc/self/fd/9")===path);
  const b=Buffer.alloc(Number(before.size)+1);let total=0;
  while(total<b.length){const n=readSync(9,b,total,b.length-total,null);if(!n)break;total+=n;}
  require(BigInt(total)===before.size&&same(before,fstatSync(9,{bigint:true}))&&readlinkSync("/proc/self/fd/9")===path);
  return decodeInstalledSplitProfile(new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(b.subarray(0,total)),slot);
 }finally{try{closeSync(9);}catch{/* Never reuse the protected descriptor. */}}
}
function ownStarttime(){
 const raw=readFileSync("/proc/self/stat","utf8"),end=raw.lastIndexOf(")");
 require(end>=0&&raw.startsWith(String(process.pid)+" ("));
 const value=raw.slice(end+1).trim().split(/\s+/)[19];if(!value||!/^[1-9][0-9]*$/.test(value))throw unavailable();return value;
}
function kernelPin(identity:Identity){
 readonlyFd(7);const lock=fstatSync(7,{bigint:true});require(lock.isFile()&&lock.uid===0n&&lock.gid===0n&&(lock.mode&0o7777n)===0o600n&&lock.nlink===1n&&readlinkSync("/proc/self/fd/7")==="/opt/tradeastra/.kernel-owner.lock");
 return Object.freeze({release:identity.release,closureDigest:identity.closureDigest,kernelPid:process.pid,kernelStartTime:ownStarttime(),lockDev:lock.dev.toString(),lockInode:lock.ino.toString(),kernelUid:identity.uid,socketGid:identity.gid,lockFd:7});
}
function peers(value:Decoded):PrivateTestnetPeers{
 if(!value.custody||!value.peer)throw unavailable();
 const custody=value.custody,peer=value.peer,one=(name:Parameters<typeof crossUidPath>[0])=>({path:crossUidPath(name),ownerUid:custody.kernelUid,crossUidCustody:custody,
  ca:Buffer.from(peer.ca),cert:Buffer.from(peer.cert),key:Buffer.from(peer.key),peerFingerprint256:peer.peerFingerprint256});
 return {read:one("control.sock"),command:one("command.sock"),retirement:one("retirement.sock"),refresh:one("refresh.sock"),
  admission:one("admission.sock"),reveal:one("reveal.sock"),enroll:one("enroll.sock"),disconnect:one("disconnect.sock")};
}
async function waitAbort(signal:AbortSignal){if(!signal.aborted)await new Promise<void>(resolve=>signal.addEventListener("abort",()=>resolve(),{once:true}));}
async function main(){
 const [,,arg,...extra]=process.argv;
 if(process.platform!=="linux"||process.pid<=1||typeof arg!=="string"||!roles.includes(arg as SlotRole)||extra.length||Object.keys(process.env).some(k=>!["PATH","UV_THREADPOOL_SIZE"].includes(k)))throw unavailable();
 const slot=arg as SlotRole,config=installedEnvelope(slot),{identity,expected,profile}=config;
 require(process.argv[1]==="/opt/tradeastra/"+identity.release+"/dist/runtime/installedSplitService.js");
 require(process.getuid?.()===identity.uid&&process.geteuid?.()===identity.uid&&process.getgid?.()===identity.gid&&process.getegid?.()===identity.gid&&process.getgroups?.().every(g=>g===identity.gid));
 // No real runtime/factory import until the explicit fixed protected FD,
 // path and process identity have all qualified. Unprotected invocation
 // refuses without starting transport/DB/issuer code or its dependencies.
 const {createInstalledIndependentKernelEntrypoint,prepareInstalledIndependentApiEntrypoint,createIndependentPaperEntrypoint}=await import("./stagedSplitEntrypoint.js");
 const stop=new AbortController(),signal=stop.signal,interrupt=()=>stop.abort();
 process.once("SIGTERM",interrupt);process.once("SIGINT",interrupt);
 try{
  if(identity.role==="kernel"){
   if(!config.peer||!config.custody)throw unavailable();
   // Existing guarded GET/dispatch transport and guarded invalidation-only
   // private feed; no independent broker facts or execution authority.
   const ownerLost=new AbortController(),kernel=createInstalledIndependentKernelEntrypoint({identity,profile,attestation:expected,kernelOwner:kernelPin(identity),
    origin:"https://tradeastra.solutioneers.in",custody:config.custody,peer:config.peer,transport:fetch,shutdown:signal,ownerLost:ownerLost.signal});
   try{
    await kernel.start();const end=performance.now()+20000;
    while(!signal.aborted&&performance.now()<end){
     const state=await kernel.observeLocalReadiness();
     if(state.stage==="running"&&state.firstScan==="completed"&&state.listeners==="bound"){console.info("tradeastra_split_kernel_local_ready");await waitAbort(signal);return;}
     await delay(100,undefined,{signal}).catch(()=>{});
    }
    if(!signal.aborted)throw unavailable();
   }finally{ownerLost.abort();await kernel.close();}
  }else if(identity.role==="api"){
   // Real verified OIDC factory; no fixture issuer, no broad kernel roles.
   // The listener still waits for exact separate root startup admission.
   if(config.tickerMode===undefined)throw unavailable();
   const api=await prepareInstalledIndependentApiEntrypoint({identity,profile,attestation:expected,peers:peers(config),shutdown:signal,newsProfile:config.newsProfile??null,tickerMode:config.tickerMode});
   try{console.info("tradeastra_split_api_waiting_admission");await api.start();console.info("tradeastra_split_api_listener_local_ready");await waitAbort(signal);}
   finally{await api.close();}
  }else{
   if(!config.kernelOwner)throw unavailable();
   const paper=createIndependentPaperEntrypoint({identity,profile,attestation:expected,kernelOwner:config.kernelOwner,shutdown:signal});
   const work=paper.start();void work.then(()=>stop.abort(),()=>stop.abort());
   try{
    const end=performance.now()+20000;
    while(!signal.aborted&&performance.now()<end&&paper.status.stage!=="scanned"){if(paper.status.stage==="unavailable")throw unavailable();await delay(100,undefined,{signal}).catch(()=>{});}
    if(!signal.aborted){require(paper.status.stage==="scanned");console.info("tradeastra_split_paper_local_ready");}
    // Nonsecret per-pass progress from the actual installed PAPER loop.
    // Never refresh from a sticky "scanned" state or a previous timestamp.
    let reported=0;
    while(!signal.aborted){
      const stamp=paper.lastVerifiedScanMonoMs,now=monotonicMs();
      if(stamp>reported&&now>=stamp&&now-stamp<1000&&process.stdout.writableLength===0){console.info("tradeastra_split_paper_scan");reported=stamp;}
      await delay(5000,undefined,{signal}).catch(()=>{});
    }
    await work;
   }finally{stop.abort();await paper.close();}
  }
 }finally{stop.abort();process.off("SIGTERM",interrupt);process.off("SIGINT",interrupt);}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 main().catch(()=>{console.error("tradeastra_split_role_unavailable");process.exitCode=1;});
}
