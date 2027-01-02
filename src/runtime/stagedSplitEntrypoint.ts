// Staged independently pinned role entrypoints; no top-level activation,
// installed units, socket listener or production credential source.
import {constants,openSync,lstatSync,fstatSync,readSync,closeSync,realpathSync,readFileSync} from "node:fs";
import {createServer,type Server} from "node:http";
import {once} from "node:events";
import {setTimeout as delay} from "node:timers/promises";
import {validateSplitKernelProfile,validateSplitApiProfile,validateSplitPaperProfile,type SplitConfigAttestation} from "./splitConfigAttestation.js";
import {createStagedPhysicalDedicatedTestnet} from "./dedicatedTestnetProcess.js";
import {createStagedApiComposition} from "./stagedApiComposition.js";
import {createInstalledApiActiveReader} from "./installedApiActiveReceipt.js";
import {validateInstalledApiNewsProfile} from "./installedApiNewsProfile.js";
import {createStagedCombinedPaperWorker} from "./stagedCombinedPaperWorker.js";
type Role="kernel"|"api"|"paper";
type Pin=Readonly<{role:Role;release:string;closureDigest:string;uid:number;gid:number}>;
const unavailable=()=>Error("Staged independent entrypoint unavailable");
const hex=(v:unknown,n:number)=>typeof v==="string"&&new RegExp("^[a-f0-9]{"+n+"}$").test(v);
const exact=(v:unknown,keys:readonly string[])=>!!v&&typeof v==="object"&&Object.getPrototypeOf(v)===Object.prototype&&Reflect.ownKeys(v).length===keys.length&&keys.every(k=>Object.hasOwn(Object.getOwnPropertyDescriptors(v)[k]??{},"value"));
function identity(pin:Pin,role:Role,configuredUid:number){
 if(!exact(pin,["role","release","closureDigest","uid","gid"])||pin.role!==role||!hex(pin.release,40)||!hex(pin.closureDigest,64)||
    !Number.isSafeInteger(pin.uid)||!Number.isSafeInteger(pin.gid)||pin.uid<1000||pin.gid<1000||pin.uid!==configuredUid||
    process.platform!=="linux"||process.pid<=1||process.getuid?.()!==pin.uid||process.geteuid?.()!==pin.uid||
    process.getgid?.()!==pin.gid||process.getegid?.()!==pin.gid||process.getgroups?.().some(g=>g!==pin.gid))throw unavailable();
 const directory="/opt/tradeastra/"+pin.release,s=lstatSync(directory);
 if(process.cwd()!==directory||realpathSync(directory)!==directory||!s.isDirectory()||s.uid!==0||(s.mode&0o7022)!==0)throw unavailable();
 return Object.freeze({...pin});
}
type KernelOptions=Parameters<typeof createStagedPhysicalDedicatedTestnet>[0];
type KernelPin=Parameters<typeof createStagedPhysicalDedicatedTestnet>[1];
type IndependentKernelOptions={identity:Pin;profile:unknown;attestation:SplitConfigAttestation;kernelOwner:KernelPin;origin:string;
 custody:KernelOptions["custody"];peer:KernelOptions["peer"];transport:KernelOptions["transport"];shutdown:AbortSignal;ownerLost:AbortSignal};
function independentKernel(options:IndependentKernelOptions,installed=false){
 const {env,uid}=validateSplitKernelProfile(options.profile,options.attestation),pin=identity(options.identity,"kernel",uid),owner=options.kernelOwner;
 if(owner.release!==pin.release||owner.closureDigest!==pin.closureDigest||owner.kernelUid!==pin.uid||owner.socketGid!==pin.gid||owner.kernelPid!==process.pid||owner.lockFd!==7)throw unavailable();
 return createStagedPhysicalDedicatedTestnet({env,origin:options.origin,custody:options.custody,peer:options.peer,transport:options.transport,shutdown:options.shutdown,ownerLost:options.ownerLost,...(installed?{installedPrivateHints:true as const}:{})},owner);
}
export function createIndependentKernelEntrypoint(options:IndependentKernelOptions){return independentKernel(options);}
export function createInstalledIndependentKernelEntrypoint(options:IndependentKernelOptions){return independentKernel(options,true);}
type PaperOwner=Parameters<typeof createStagedCombinedPaperWorker>[0]["kernelOwner"];
export function createIndependentPaperEntrypoint(options:{identity:Pin;profile:unknown;attestation:SplitConfigAttestation;kernelOwner:PaperOwner;shutdown:AbortSignal}){
 validateSplitPaperProfile(options.profile,options.attestation);
 const configured=options.attestation.services.find(service=>service.service==="paper");
 if(!configured)throw unavailable();
 const pin=identity(options.identity,"paper",configured.configuredUid);
 // Kernel/PAPER first-adoption release remains independently pinned. An API
 // selector advancement cannot silently update this release identity.
 if(options.kernelOwner.release!==pin.release||options.kernelOwner.closureDigest!==pin.closureDigest||options.kernelOwner.paperUid!==pin.uid||options.kernelOwner.paperGid!==pin.gid)throw unavailable();
 return createStagedCombinedPaperWorker({profile:options.profile,expected:options.attestation,kernelOwner:options.kernelOwner,shutdown:options.shutdown});
}
const admissionDirectory="/run/tradeastra-control",admissionPath=admissionDirectory+"/api-admission.json";
const ms=()=>Number(process.hrtime.bigint()/1000000n);
function starttime(){
 const raw=readFileSync("/proc/self/stat","utf8"),i=raw.lastIndexOf(")");
 if(i<0||!raw.startsWith(String(process.pid)+" ("))throw unavailable();
 const value=raw.slice(i+1).trim().split(/\s+/)[19];
 if(!value||!/^([1-9][0-9]*)$/.test(value))throw unavailable();return value;
}
const same=(a:ReturnType<typeof lstatSync>,b:ReturnType<typeof lstatSync>)=>a.dev===b.dev&&a.ino===b.ino&&a.uid===b.uid&&a.gid===b.gid&&a.mode===b.mode&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
function admission(pin:Pin){
 let fd:number|undefined;
 try{
  // Fixed root publication, exact current API process identity, no fallback.
  const parents=["/","/run",admissionDirectory].map(path=>({path,stat:lstatSync(path)}));
  for(const {path,stat:s} of parents)if(!s.isDirectory()||s.uid!==0||(s.mode&0o7022)!==0||realpathSync(path)!==path)throw unavailable();
  const directory=parents[2]!.stat;
  if(directory.gid!==pin.gid||(directory.mode&0o7777)!==0o750)throw unavailable();
  const before=lstatSync(admissionPath);
  if(!before.isFile()||before.uid!==0||before.gid!==pin.gid||(before.mode&0o7777)!==0o640||before.nlink!==1||before.size<2||before.size>2048)throw unavailable();
  fd=openSync(admissionPath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);if(!same(before,fstatSync(fd)))throw unavailable();
  const b=Buffer.alloc(2049);let offset=0;while(offset<b.length){const n=readSync(fd,b,offset,b.length-offset,null);if(!n)break;offset+=n;}
  if(offset!==before.size||!same(before,fstatSync(fd))||!same(before,lstatSync(admissionPath))||parents.some(({path,stat:s})=>!same(s,lstatSync(path))))throw unavailable();
  const raw=new TextDecoder("utf-8",{fatal:true}).decode(b.subarray(0,offset)),r=JSON.parse(raw);
  const keys=["revision","release","closureDigest","pid","starttime","issuedMonoMs","expiresMonoMs","nonce"] as const;
  if(!exact(r,keys)||JSON.stringify(Object.fromEntries([...keys].sort().map(k=>[k,r[k]])))!==raw||r.revision!=="b29-api-admission.1"||
     r.release!==pin.release||r.closureDigest!==pin.closureDigest||r.pid!==process.pid||r.starttime!==starttime()||!hex(r.nonce,64)||
     !Number.isSafeInteger(r.issuedMonoMs)||!Number.isSafeInteger(r.expiresMonoMs)||r.issuedMonoMs>ms()||r.expiresMonoMs<=ms()||r.expiresMonoMs-r.issuedMonoMs>1500)throw unavailable();
  return true;
 }catch{return false;}finally{if(fd!==undefined)closeSync(fd);}
}
type Composition=Awaited<ReturnType<typeof createStagedApiComposition>>;
export function createIndependentApiListener(options:{identity:Pin;profile:unknown;attestation:SplitConfigAttestation;composition:Composition;shutdown:AbortSignal}){
 const {env,uid}=validateSplitApiProfile(options.profile,options.attestation),pin=identity(options.identity,"api",uid),port=Number(env.PORT);
 const stop=new AbortController(),signal=AbortSignal.any([options.shutdown,stop.signal]),composition=options.composition;
 let server:Server|undefined,started=false,closing:Promise<void>|undefined;
 function close(){
  if(!closing)closing=(async()=>{stop.abort();try{await composition.close();}finally{if(server?.listening)await new Promise<void>((resolve,reject)=>server!.close(e=>e?reject(e):resolve()));}})();
  return closing;
 }
 return Object.freeze({
  async start(){
   if(started||signal.aborted)throw unavailable();started=true;
   try{
    const deadline=performance.now()+20000;
    while(!signal.aborted&&performance.now()<deadline&&!admission(pin))await delay(25,undefined,{signal}).catch(()=>{});
    if(signal.aborted||!admission(pin))throw unavailable();
    server=createServer(composition.app);composition.attach(server);server.requestTimeout=15000;server.headersTimeout=5000;
    // Root may withdraw admission before port exposure. No external bind.
    if(signal.aborted||!admission(pin))throw unavailable();
    server.listen(port,"127.0.0.1");await once(server,"listening");
    if(signal.aborted)throw unavailable();
   }catch{await close().catch(()=>{});throw unavailable();}
  },close
 });
}
// Real staged API factory, not invoked by the disposable synthetic issuer
// fixture. Uses the same closed-before-root-admission listener and no legacy
// role/provider credential fallback. No top-level main or production wiring.
export async function prepareIndependentApiEntrypoint(options:{identity:Pin;profile:Parameters<typeof createStagedApiComposition>[0]["profile"];attestation:SplitConfigAttestation;peers:Parameters<typeof createStagedApiComposition>[0]["peers"];shutdown:AbortSignal}){
 const {uid}=validateSplitApiProfile(options.profile,options.attestation);identity(options.identity,"api",uid);
 const composition=await createStagedApiComposition({mode:"staged-api.1",profile:options.profile,attestation:options.attestation,peers:options.peers});
 try{return createIndependentApiListener({identity:options.identity,profile:options.profile,attestation:options.attestation,composition,shutdown:options.shutdown});}
 catch{await composition.close().catch(()=>{});throw unavailable();}
}

// Distinct protected installed API main only. The prior fixture/original
// staged factory keeps its original option shape and no provider config.
export async function prepareIndependentApiEntrypointWithInstalledNews(options:{identity:Pin;profile:Parameters<typeof createStagedApiComposition>[0]["profile"];attestation:SplitConfigAttestation;peers:Parameters<typeof createStagedApiComposition>[0]["peers"];shutdown:AbortSignal;newsProfile:unknown}){
 const {uid,env}=validateSplitApiProfile(options.profile,options.attestation);identity(options.identity,"api",uid);validateInstalledApiNewsProfile(options.newsProfile,env);
 // Older independently emitted API module remains compatible with the
 // ordinary staged role path. Only the explicit approved new profile loads
 // this newer optional factory; never fall back silently if unavailable.
 const {createStagedApiCompositionWithInstalledNews}=await import("./stagedApiComposition.js");
 const composition=await createStagedApiCompositionWithInstalledNews({mode:"staged-api.1",profile:options.profile,attestation:options.attestation,peers:options.peers},options.newsProfile);
 try{return createIndependentApiListener({...options,composition});}
 catch{await composition.close().catch(()=>{});throw unavailable();}
}

// Explicit protected installed role entrypoint only. Ordinary staged role and
// historical fixture module do not eagerly import the newer factory.
export async function prepareInstalledIndependentApiEntrypoint(options:{identity:Pin;profile:Parameters<typeof createStagedApiComposition>[0]["profile"];attestation:SplitConfigAttestation;peers:Parameters<typeof createStagedApiComposition>[0]["peers"];shutdown:AbortSignal;newsProfile:unknown;tickerMode:import("./stagedApiComposition.js").InstalledTickerMode}){
 const {uid,env}=validateSplitApiProfile(options.profile,options.attestation),pin=identity(options.identity,"api",uid);
 const active=createInstalledApiActiveReader(pin);
 if(options.newsProfile!==null)validateInstalledApiNewsProfile(options.newsProfile,env);
 const {createInstalledApiComposition}=await import("./stagedApiComposition.js");
 const composition=await createInstalledApiComposition({mode:"staged-api.1",profile:options.profile,attestation:options.attestation,peers:options.peers},options.newsProfile,options.tickerMode,active.verified);
 try{return createIndependentApiListener({identity:options.identity,profile:options.profile,attestation:options.attestation,composition,shutdown:options.shutdown});}
 catch{await composition.close().catch(()=>{});throw unavailable();}
}
