// Staged composition only; no active entrypoint, owner election or runtime activation.
import {createDedicatedTestnetKernelPool,validateDedicatedKernelCredentialEnvironment,validateDedicatedTestnetKernelPool} from "../testnet/dedicatedKernelStorage.js";
import {createTestnetScopeAuthority,createTestnetRetirementAttester} from "../testnet/narrowIdentityPorts.js";
import {createKernelSessionAuthority} from "./stagedKernelSessionAuthority.js";
import {createPostgresTestnetStore} from "../testnet/store.js";
import {createTestnetExecutionService,createTestnetControlService,type AuthorizeScopeFn} from "../testnet/service.js";
import type {Session} from "../session/authority.js";
import {listenDeltaGuarded} from "../testnet/privateHints.js";
import {createExecutionKernelLoop} from "./executionKernel.js";
import {createControlReadDispatcher} from "./testnetControlReadV2.js";
import {createCommandDispatcher} from "./testnetControlCommand.js";
import {createRetirementDispatcher} from "./testnetControlRetirement.js";
import {createRefreshDispatcher} from "./testnetControlRefresh.js";
import {createAdmissionDispatcher} from "./testnetControlAdmission.js";
import {createRevealDispatcher} from "./testnetControlReveal.js";
import {createEnrollDispatcher} from "./testnetControlEnroll.js";
import {createDisconnectDispatcher} from "./testnetControlDisconnect.js";
import {startPrivateReadServer,startPrivateCommandServer,startPrivateRetirementServer,startPrivateRefreshServer,startPrivateAdmissionServer,startPrivateRevealServer,startPrivateEnrollServer,startPrivateDisconnectServer,bindPrivateReadProtocol,bindPrivateCommandProtocol,bindPrivateRetirementProtocol,bindPrivateRefreshProtocol,bindPrivateAdmissionProtocol,bindPrivateRevealProtocol,bindPrivateEnrollProtocol,bindPrivateDisconnectProtocol} from "./testnetControlUds.js";
import {crossUidPath,crossUidSocketNames,type CrossUidCustody,type CrossUidSocketName,observeCrossUidCustody,sameCrossUidSocket,type CustodySnapshot} from "./testnetCrossUidPath.js";
import type {Pool} from "pg";
import {AsyncLocalStorage} from "node:async_hooks";
import {createStagedKernelCustodyPolicy,awaitStagedInitialPhysicalCustody} from "./kernelCustodyPolicy.js";
import type {RetainedKernelOwnerPin} from "./retainedKernelOwner.js";
import {answerSupervisorOnce,runSupervisorReadinessHeartbeat} from "./kernelSupervisorChannel.js";
import {validKernelScanChallenge,monotonicMs,challengeMaxAge,scanMaxAge,type KernelScanAnswer} from "./kernelOwnerReceipt.js";

const unavailable=()=>Error("Dedicated TESTNET process unavailable");
const kernelKeys=["B03_HOST","B03_PORT","TA_PROFILE","TA_RUNTIME","TA_IDENTITY_STORE","TA_EXECUTION_MODE","TA_TESTNET_ARMED","TA_TESTNET_KERNEL_PASSWORD","TA_TESTNET_AUTHORITY_PASSWORD","TA_TESTNET_SECRET_KEY"];
const passwordKeys=["TA_TESTNET_SESSION_PASSWORD","TA_TESTNET_ATTESTATION_PASSWORD"] as const;
const pattern=/^[A-Za-z0-9_-]{32,256}$/;
export function projectDedicatedProcessEnvironment(env:NodeJS.ProcessEnv){
  const descriptors=Object.getOwnPropertyDescriptors(env);
  if(Reflect.ownKeys(descriptors).some(key=>typeof key!=="string"||![...kernelKeys,...passwordKeys].includes(key)||!("value" in descriptors[key]!)))throw unavailable();
  const execution:NodeJS.ProcessEnv=Object.fromEntries(kernelKeys.filter(k=>Object.hasOwn(env,k)).map(k=>[k,env[k]]));
  validateDedicatedKernelCredentialEnvironment(execution);
  const secrets=[execution.TA_TESTNET_KERNEL_PASSWORD,execution.TA_TESTNET_AUTHORITY_PASSWORD,execution.TA_TESTNET_SECRET_KEY,...passwordKeys.map(k=>env[k])];
  if(new Set(secrets).size!==5||passwordKeys.some(k=>!env[k]||!pattern.test(env[k]!)))throw unavailable();
  const base={B03_HOST:execution.B03_HOST,B03_PORT:execution.B03_PORT};
  // No key or other role's password enters either narrow identity lane.
  return {execution,authority:{...base,TA_TESTNET_AUTHORITY_PASSWORD:execution.TA_TESTNET_AUTHORITY_PASSWORD},
    session:{...base,TA_TESTNET_SESSION_PASSWORD:env.TA_TESTNET_SESSION_PASSWORD},
    attestation:{...base,TA_TESTNET_ATTESTATION_PASSWORD:env.TA_TESTNET_ATTESTATION_PASSWORD}};
}

type Dispatch=(wire:Buffer,signal?:AbortSignal)=>Promise<Buffer>;
type Servers={ [K in CrossUidSocketName]:Dispatch };
type Bound={close:()=>Promise<void>;check:()=>void};
type Bind=(name:CrossUidSocketName,dispatch:Dispatch)=>Promise<Bound>;
type Peer=Readonly<{ca:Buffer;cert:Buffer;key:Buffer;peerFingerprint256:string}>;
type Options={env:NodeJS.ProcessEnv;origin:string;custody:CrossUidCustody;peer:Peer;
    ownerLost:AbortSignal;shutdown:AbortSignal;verifyExternalOwner:()=>Promise<true>;
    transport:typeof fetch;installedPrivateHints?:true;controls?:Readonly<{enroll:boolean;reveal:boolean;disconnect:boolean}>;wait?:(signal:AbortSignal)=>Promise<unknown>};
const fixedStarters={"control.sock":startPrivateReadServer,"command.sock":startPrivateCommandServer,"retirement.sock":startPrivateRetirementServer,
 "refresh.sock":startPrivateRefreshServer,"admission.sock":startPrivateAdmissionServer,"reveal.sock":startPrivateRevealServer,"enroll.sock":startPrivateEnrollServer,
 "disconnect.sock":startPrivateDisconnectServer};
const fixedBinders={"control.sock":bindPrivateReadProtocol,"command.sock":bindPrivateCommandProtocol,"retirement.sock":bindPrivateRetirementProtocol,
 "refresh.sock":bindPrivateRefreshProtocol,"admission.sock":bindPrivateAdmissionProtocol,"reveal.sock":bindPrivateRevealProtocol,"enroll.sock":bindPrivateEnrollProtocol,"disconnect.sock":bindPrivateDisconnectProtocol};
// Fixed real listener adapter. No path, protocol negotiation or same-UID
// fallback. The hosted disposable cross-UID test exercises this exact seam.
export async function bindDedicatedKernelListener(custody:CrossUidCustody,peer:Peer,name:CrossUidSocketName,dispatch:Dispatch):Promise<Bound>{
    const boundCustody=structuredClone(custody),pin=peer.peerFingerprint256;
    const config={ca:Buffer.from(peer.ca),cert:Buffer.from(peer.cert),key:Buffer.from(peer.key),peerFingerprint256:pin,crossUidCustody:boundCustody,ownerUid:boundCustody.kernelUid,path:crossUidPath(name)};
    const server=await fixedStarters[name](config,dispatch);
    let observed:CustodySnapshot;
    try{observed=observeCrossUidCustody(boundCustody,"kernel",config.path,name,pin,"ready");}
    catch{await server.close().catch(()=>{});throw unavailable();}
    return {close:server.close,check:()=>{
      const current=observeCrossUidCustody(boundCustody,"kernel",config.path,name,pin,"ready");
      if(!sameCrossUidSocket(observed,current))throw unavailable();
    }};
}
function compose(options:Options,fixtureBind?:Bind,physicalPolicy?:ReturnType<typeof createStagedKernelCustodyPolicy>){
  const env=projectDedicatedProcessEnvironment(options.env),origin=options.origin;
  let parsed:URL;try{parsed=new URL(origin);}catch{throw unavailable();}
  if(parsed.protocol!=="https:"||parsed.origin!==origin)throw unavailable();
  const owner=options.verifyExternalOwner,transport=options.transport,wait=options.wait;
  const controls={enroll:false,reveal:false,disconnect:false,...options.controls};
  if(Object.keys(controls).length!==3||Object.values(controls).some(x=>typeof x!=="boolean"))throw unavailable();
  const custody=structuredClone(options.custody),peer={ca:Buffer.from(options.peer.ca),cert:Buffer.from(options.peer.cert),key:Buffer.from(options.peer.key),peerFingerprint256:options.peer.peerFingerprint256};
  const stop=new AbortController(),signal=AbortSignal.any([options.ownerLost,options.shutdown,stop.signal]);
  const listeners:Bound[]=[],pending=new Set<Promise<Buffer>>();
  let stage:"idle"|"starting"|"running"|"closed"="idle",lastScan=0,lastScanMono=0;
  let pool:Pool|undefined,store:ReturnType<typeof createPostgresTestnetStore>|undefined;
  let session:Awaited<ReturnType<typeof createKernelSessionAuthority>>|undefined,attester:Awaited<ReturnType<typeof createTestnetRetirementAttester>>|undefined,authority:Awaited<ReturnType<typeof createTestnetScopeAuthority>>|undefined;
  let control:ReturnType<typeof createTestnetControlService>|undefined,execution:ReturnType<typeof createTestnetExecutionService>|undefined,loop:ReturnType<typeof createExecutionKernelLoop>|undefined;
  let startup:Promise<void>|undefined,closing:Promise<void>|undefined,readinessExchange:Promise<boolean>|undefined,ordinary=0,command=0;
  const active=()=>{if(signal.aborted)throw unavailable();};
  async function checkOwner(){
    active();let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      const deadline=new Promise<never>((_resolve,reject)=>{timer=setTimeout(()=>reject(unavailable()),1000);});
      if(await Promise.race([Promise.resolve().then(owner),deadline])!==true)throw unavailable();
    }catch{stop.abort();throw unavailable();}finally{if(timer)clearTimeout(timer);}active();
  }
  async function checkStorage(){
    await checkOwner();if(!pool)throw unavailable();await validateDedicatedTestnetKernelPool(pool);active();
  }
  // Only the explicitly staged physical factory installs this context.
  // The service classifies candle intents before entering it; protective
  // exits and reconciliation do not enter it. No inference from HTTP body.
  const newAdmission=new AsyncLocalStorage<true>();
  const fresh=()=>!signal.aborted&&physicalPolicy?.observe().freshAdmissionEvidence===true;
  const stagedAdmission=physicalPolicy?Object.freeze({fresh,
    dispatch:async<T>(work:()=>Promise<T>)=>{
      if(!fresh())throw unavailable();
      return newAdmission.run(true,work);
    }}):undefined;
  const guardedTransport:typeof fetch=async(input,init)=>{
     await checkStorage();
     if(physicalPolicy)await checkOwner();
     active();
     // Final evidence check occurs AFTER asynchronous storage and owner checks
     // and directly before the physical transport invocation. A denied local
     // dispatch remains conservative journal ambiguity unless the existing
     // service has an exact durable local-abort proof.
     if(newAdmission.getStore()===true&&!fresh())throw unavailable();
     return transport(input,init);
  };
  function guard(name:CrossUidSocketName,dispatch:Dispatch):Dispatch{
    // Reserve command admission separately from long ordinary work. Never
    // build an unbounded queue across the eight individually bounded ABIs.
    return (wire,clientSignal)=>{
      if(stage!=="running"||signal.aborted) return Promise.reject(unavailable());
      const emergency=name==="command.sock";
      if(emergency?command>=1:ordinary>=2)return Promise.reject(unavailable());
      if(emergency)command++;else ordinary++;
      const admitted=Promise.resolve().then(async()=>{
        await checkStorage();if(stage!=="running")throw unavailable();
        for(const listener of listeners)listener.check();
        const result=await dispatch(wire,clientSignal?AbortSignal.any([clientSignal,signal]):signal);
        // A durable operation may already have committed; withholding is
        // ambiguous delivery, not evidence of rollback or permission.
        active();for(const listener of listeners)listener.check();return result;
      });
      pending.add(admitted);
      void admitted.finally(()=>{pending.delete(admitted);if(emergency)command--;else ordinary--;}).catch(()=>{});
      return admitted;
    };
  }
  async function bind(name:CrossUidSocketName,dispatch:Dispatch):Promise<Bound>{
    return fixtureBind?fixtureBind(name,fixedBinders[name](dispatch)):bindDedicatedKernelListener(custody,peer,name,dispatch);
  }
  async function initialize(){
    await checkOwner();
    pool=createDedicatedTestnetKernelPool(env.execution);await checkStorage();
    authority=await createTestnetScopeAuthority(env.authority);active();
    session=await createKernelSessionAuthority(env.session);active();
    attester=await createTestnetRetirementAttester(env.attestation);active();
    store=createPostgresTestnetStore(pool,undefined,{retirementAttestation:"narrow"});
    control=createTestnetControlService(env.execution,store,guardedTransport,Date.now,stagedAdmission);
    if(options.installedPrivateHints&&!physicalPolicy)throw unavailable();
    execution=createTestnetExecutionService(env.execution,store,guardedTransport,Date.now,options.installedPrivateHints?listenDeltaGuarded:undefined,stagedAdmission);
    const auth={
      readPassive:async(token:string)=>{await checkStorage();const s=await session!.readPassive(token);active();return s;},
      withSession:async<T>(token:string,expected:Session,fn:()=>Promise<T>,account?:string)=>{
        await checkStorage();
        const result=await session!.withSession(token,expected,async()=>{await checkOwner();return fn();},account);
        active();return result;
      }
    };
    const watch={
      authorize:async(...args:Parameters<typeof session.authorize>)=>{await checkStorage();const result=await session!.authorize(...args);active();return result;},
      canonicalPaperAnchor:async(...args:Parameters<typeof session.canonicalPaperAnchor>)=>{await checkStorage();const result=await session!.canonicalPaperAnchor(...args);active();return result;}
    };
    const readStore={
      watermark:store.watermark.bind(store),
      botCount:async(scope:Parameters<typeof store.listBots>[0])=>(await store!.listBots(scope)).length,
      proof:async(scope:Parameters<typeof store.getBroker>[0])=>{
        const a=await store!.getBroker(scope);
        if(!a?.venueUserId||a.tenantId!==scope.tenantId||a.memberId!==scope.memberId||a.state!=="connected"||a.lastError||
          a.snapshot?.sync?.riskVenueUserId!==a.venueUserId||!a.lastVerifiedAt||a.snapshot.lastVerifiedAt!==a.lastVerifiedAt)return null;
        return {generation:a.generation,stamp:a.lastVerifiedAt};
      }
    };
    const servers:Servers={
      "control.sock":createControlReadDispatcher(control,readStore,auth,origin,Date.now,watch),
      "command.sock":createCommandDispatcher(control,auth,origin),
      "retirement.sock":createRetirementDispatcher(control,auth,origin,Date.now,attester),
      "refresh.sock":createRefreshDispatcher(control,auth,origin),
      "admission.sock":createAdmissionDispatcher(control,auth,origin),
      "reveal.sock":createRevealDispatcher(control,auth,origin,()=>!signal.aborted&&controls.reveal),
      "enroll.sock":createEnrollDispatcher(control,auth,origin,()=>!signal.aborted&&controls.enroll),
      "disconnect.sock":createDisconnectDispatcher(control,auth,origin,()=>!signal.aborted&&controls.disconnect)
    };
    const authorize:AuthorizeScopeFn=async scope=>{
      await checkStorage();const allowed=await authority!.allowed(scope);active();return allowed;
    };
    loop=createExecutionKernelLoop({
      reconcileOnStartup:async a=>{await checkStorage();return execution!.reconcileOnStartup(a);},
      tickAll:async a=>{try{
        await checkStorage();const failures=execution!.metrics.failures;
        await execution!.tickAll(a);active();
        lastScan=execution!.metrics.failures===failures?Date.now():0;lastScanMono=lastScan?monotonicMs():0;
      }catch(error){lastScan=0;lastScanMono=0;throw error;}},
      metrics:execution.metrics
    },authorize,signal,wait);
    // All eight fixed endpoints must bind successfully before starting the
    // serial worker. While starting, the wrapper dispatches no request.
    for(const name of crossUidSocketNames){await checkOwner();listeners.push(await bind(name,guard(name,servers[name])));active();}
    await loop.start();await checkOwner();for(const listener of listeners)listener.check();stage="running";
  }
  async function cleanup(){
    await startup?.catch(()=>{});loop?.stop();let failed=false;
    for(const handle of [...listeners].reverse())try{await handle.close();}catch{failed=true;}
    await Promise.allSettled([...pending,...(readinessExchange?[readinessExchange]:[])]);
    for(const dispose of [()=>loop?.join(),()=>control?.close(),()=>execution?.close(),()=>store?store.close():pool?.end(),()=>attester?.close(),()=>session?.close(),()=>authority?.close()])try{await dispose();}catch{failed=true;}
    stage="closed";lastScan=0;lastScanMono=0;signal.removeEventListener("abort",onAbort);if(failed)throw unavailable();
  }
  function close(){if(closing)return closing;closing=Promise.resolve().then(cleanup);stop.abort();loop?.stop();return closing;}
  function onAbort(){void close().catch(()=>{});}
  signal.addEventListener("abort",onAbort,{once:true});
  async function respondToSupervisorChallenge(challenge:unknown):Promise<KernelScanAnswer|null>{
      try{
        if(fixtureBind||stage!=="running"||!validKernelScanChallenge(challenge))return null;
        const accepted={...challenge};await checkStorage();
        for(const listener of listeners)listener.check();active();
        const now=monotonicMs(),scan=lastScanMono;
        if(stage!=="running"||!loop?.scanned||listeners.length!==8||!scan||now<scan||now-scan>=scanMaxAge||
          now<accepted.issuedMonoMs||now-accepted.issuedMonoMs>=challengeMaxAge)return null;
        return Object.freeze({...accepted,scanMonoMs:scan,observedMonoMs:now});
      }catch{return null;}
    }
  return Object.freeze({
    async start(){if(stage!=="idle")throw unavailable();stage="starting";startup=initialize();try{await startup;}catch{await close().catch(()=>{});throw unavailable();}},
    close,
    // Local scan response only. An external root supervisor must bind the
    // response to the pinned physical process through its authenticated local
    // channel; this function cannot attest ownership or mint a PAPER receipt.
    respondToSupervisorChallenge,
    async answerRootSupervisorOnce(){
      if(fixtureBind||stage!=="running"||signal.aborted||readinessExchange)return false;
      const work=answerSupervisorOnce(custody,signal,respondToSupervisorChallenge);
      readinessExchange=work;
      try{return await work;}finally{if(readinessExchange===work)readinessExchange=undefined;}
    },
    async observeLocalReadiness(){
      // Nonsecret diagnostics only; never mint a PAPER worker physical owner
      // receipt. Fixture bindings cannot qualify as actual listeners.
      try{
        if(stage!=="running")throw unavailable();await checkStorage();
        for(const listener of listeners)listener.check();
        const age=Date.now()-lastScan,firstScan=lastScan>0&&age>=0&&age<15000&&loop?.scanned===true;
        return Object.freeze({stage,firstScan:firstScan?"completed":"pending",listeners:fixtureBind?"fixture":listeners.length===8?"bound":"unavailable",physicalOwner:"unverified"} as const);
      }catch{return Object.freeze({stage,firstScan:"pending",listeners:"unavailable",physicalOwner:"unverified"} as const);}
    }
  });
}
export function createDedicatedTestnetProcess(options:Options){return compose(options);}
// Explicitly unverified offline harness. No actual socket readiness can be
// claimed via a synthetic binder; production factory has no binder override.
export function createDedicatedTestnetProcessFixture(options:Options,fixtureBind:Bind){return compose(options,fixtureBind);}


// Explicit staged wrapper, not an active entrypoint. A supervisor read outage
// merely withholds PAPER readiness; actual owner loss remains independently
// enforced by the underlying kernel process, not inferred from the response.
export function createStagedDedicatedTestnetWithHeartbeat(options:Options){
 return withHeartbeat(options,(o)=>createDedicatedTestnetProcess(o));
}
function withHeartbeat(options:Options,construct:(o:Options)=>ReturnType<typeof createDedicatedTestnetProcess>,initial?:(signal:AbortSignal)=>Promise<boolean>){
 const stop=new AbortController(),signal=AbortSignal.any([options.shutdown,options.ownerLost,stop.signal]);
 const kernel=construct({...options,shutdown:signal});
 let heartbeat:Promise<void>|undefined;
 let started=false;
 return Object.freeze({
  async start(){
   if(started||signal.aborted)throw unavailable();started=true;
   if(initial&&!(await initial(signal)))throw unavailable();
   if(signal.aborted)throw unavailable();
   await kernel.start();
   if(!signal.aborted)heartbeat=runSupervisorReadinessHeartbeat(signal,()=>kernel.answerRootSupervisorOnce());
  },
  async close(){
   stop.abort();
   try{await heartbeat;}finally{await kernel.close();}
  },
  observeLocalReadiness:kernel.observeLocalReadiness
 });
}

// Separate staged factory, never called by the deployed API or worker. The
// pin is fixed host custody evidence, not a callback able to elect an owner.
// A fresh root receipt is necessary for startup; a retained proof may later
// sustain the same holder, only while it continues to pass local custody.
export function createStagedPhysicalDedicatedTestnet(options:Omit<Options,"verifyExternalOwner">,pin:RetainedKernelOwnerPin){
 const policy=createStagedKernelCustodyPolicy(pin);
 const owner=async():Promise<true>=>{
   if(!policy.observe().retainExistingOwner)throw unavailable();
   return true;
 };
 return withHeartbeat({...options,verifyExternalOwner:owner},o=>compose(o,undefined,policy),signal=>awaitStagedInitialPhysicalCustody(policy,signal));
}
