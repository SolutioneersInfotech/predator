import {setTimeout as delay} from "node:timers/promises";
import {mergeBindings,applyProfiles,type Binding} from "./config.js";
import {validateSplitPaperProfile,type SplitConfigAttestation,type SplitPaperFlags} from "./splitConfigAttestation.js";
import {paperDispatcher} from "../derivatives/continuous/dispatch.js";
import type {continuousRuntime} from "../derivatives/continuous/runtime.js";
import type {identityDirectory} from "./directory.js";
import {configuredNoticeProjector,type NoticeStore} from "../picks/notifications.js";
import {createDedicatedPollBudget} from "../testnet/pollBudget.js";
import {createDedicatedSpotAdmission} from "../testnet/spotAdmission.js";
import {createKernelOwnerReceiptReader,monotonicMs,type KernelOwnerPin} from "./kernelOwnerReceipt.js";
import type {LabScope} from "../picks/labScanner.js";
type Scope=LabScope;
type Authorized=(scope:Scope)=>Promise<boolean>;
type Budget=(cooldown:number)=>Promise<boolean>;
type Close=()=>Promise<unknown>|void;
type Poll<T extends unknown[]=[]>={poll(...args:T):unknown;close:Close};
type Daily={run():Promise<unknown>;close:Close};
type Runtime=Pick<ReturnType<typeof continuousRuntime>,"list"|"status"|"pass">&{close:Close};
type Directory=Pick<ReturnType<typeof identityDirectory>,"list"|"profileGrants">&{close:Close};
type ScanReceipt=Readonly<{firstScan:"verified"|"pending";owner:"verified"|"unavailable"}>;
type Factories={market?:(signal:AbortSignal,authorized:Authorized,budget:Budget)=>Poll<[Scope[]]>;intelligence?:(signal:AbortSignal,budget:Budget)=>Poll;spot?:(signal:AbortSignal,admission:()=>Promise<boolean>)=>Poll;spotEvaluation?:(signal:AbortSignal)=>Poll;lab?:(signal:AbortSignal,authorized:Authorized)=>Poll<[Scope[]]>;strategy?:(signal:AbortSignal)=>Daily;};
export type SplitPaperPorts=Readonly<{verify():Promise<true>;directory:Directory;runtime:Runtime;notices:NoticeStore;factories:Factories;}>;
type BaseOptions={profile:unknown;expected:SplitConfigAttestation;shutdown:AbortSignal;openPorts:(flags:SplitPaperFlags,signal:AbortSignal)=>Promise<SplitPaperPorts>;makePoll?:typeof createDedicatedPollBudget;makeSpot?:typeof createDedicatedSpotAdmission;wait?:(ms:number,signal:AbortSignal)=>Promise<unknown>;};
type Stage="idle"|"starting"|"waiting_kernel"|"scanned"|"unavailable"|"closed";
type Options=BaseOptions&{kernelOwner:KernelOwnerPin};
type FixtureOptions=BaseOptions&{kernelScan:()=>Promise<ScanReceipt>};
export function createSplitPaperWorker(options:Options){
 if(Object.hasOwn(options,"kernelScan")||options.kernelOwner?.paperUid!==options.expected.services.find(s=>s.service==="paper")?.configuredUid)throw Error("Kernel ownership readiness unavailable");
 const reader=createKernelOwnerReceiptReader(options.kernelOwner);
 return composePaperWorker(options,async()=>reader.verified());
}
// Explicit fixture only; no claim that the supplied diagnostic is a real host receipt.
export function createSplitPaperWorkerFixture(options:FixtureOptions){
 return composePaperWorker(options,async()=>{const r=await options.kernelScan();return r.firstScan==="verified"&&r.owner==="verified";});
}
function composePaperWorker(options:BaseOptions,kernelVerifiedNow:()=>Promise<boolean>){
 const {env,flags}=validateSplitPaperProfile(options.profile,options.expected);
 const {openPorts,makePoll=createDedicatedPollBudget,makeSpot=createDedicatedSpotAdmission}=options;
 const stop=new AbortController(),signal=AbortSignal.any([options.shutdown,stop.signal]);
 const wait=options.wait??((ms,s)=>delay(ms,undefined,{signal:s}).catch(()=>{}));
 const capabilities=Object.freeze({marketPicks:flags.TA_MARKET_PICKS==="1",testnetConfigured:options.expected.testnet.configured});
 let stage:Stage="idle",portsReady=false,paperScanned=false,kernelVerified=false,lastVerifiedScanMonoMs=0;
 let work:Promise<void>|undefined,backgroundFailed=false;
 const closeAll:Close[]=[];
 const use=<T extends {close:Close}>(p:T)=>{closeAll.push(()=>p.close());return p;};
 const active=()=>!signal.aborted;
 const enabled=(key:keyof SplitPaperFlags)=>flags[key]==="1";
 const ready=async()=>{if(!active())return false;try{const verified=await kernelVerifiedNow();return active()&&verified===true;}catch{return false;}};
 function checkFactories(f:Factories){
  const wanted={market:enabled("TA_MARKET_PICKS"),intelligence:enabled("TA_INTELLIGENCE_PICKS"),spot:enabled("TA_ONCHAIN_SPOT_PICKS"),spotEvaluation:enabled("TA_ONCHAIN_SPOT_PICKS"),lab:enabled("TA_SYNTHETIC_PICKS"),strategy:enabled("TA_STRATEGY_SIMULATION")};
  if(Object.keys(f).some(key=>!Object.hasOwn(wanted,key)))throw Error("PAPER scheduler capability mismatch");
  for(const key of Object.keys(wanted) as (keyof Factories)[])if(wanted[key]?(typeof f[key]!=="function"):f[key]!==undefined)throw Error("PAPER scheduler capability mismatch");
 }
 async function run(){
  let labSync:Promise<void>|undefined,strategySync:Promise<unknown>|undefined,failed=false;
  try{
   if(!active())return;
   const p=await openPorts(flags,signal);
   use(p.directory);use(p.runtime);const notices=use(configuredNoticeProjector(p.notices,capabilities));
   if(!active()||await p.verify()!==true)throw Error("PAPER port readiness unavailable");
   checkFactories(p.factories);
   const poll=enabled("TA_MARKET_PICKS")||enabled("TA_INTELLIGENCE_PICKS")?use(await makePoll(env)):undefined;
   if(!active())return;
   const spotGate=enabled("TA_ONCHAIN_SPOT_PICKS")?use(await makeSpot(env)):undefined;
   if(!active())return;
   portsReady=true;
   const {directory,runtime,factories:f}=p;
   const permitted=(b:Binding)=>b.permissions.includes("bot.manage")&&b.permissions.includes("audit.read");
   const matches=(b:Binding,s:Scope)=>b.tenantId===s.tenantId&&b.memberId===s.memberId&&b.accounts.PAPER===s.accountId;
   const authorizedPaper=async(s:Scope)=>active()&&mergeBindings([],await directory.list(undefined,undefined,s.tenantId,s.memberId)).some(b=>matches(b,s)&&permitted(b))&&active();
   const authorizedResearch=async(s:Scope)=>active()&&applyProfiles(mergeBindings([],await directory.list(undefined,undefined,s.tenantId,s.memberId)),await directory.profileGrants(s.tenantId,s.memberId)).some(b=>matches(b,s)&&b.permissions.includes("picks.read"))&&active();
   const members=async()=>applyProfiles(mergeBindings([],await directory.list()),await directory.profileGrants());
   const dispatcher=use(paperDispatcher(runtime,async({scope})=>authorizedPaper(scope),signal));
   const budget:Budget=async cooldown=>{
    try{if(!poll||!Number.isInteger(cooldown)||cooldown<0||cooldown>86400)return false;
     // A 429 from already admitted work must still update shared cooldown during withdrawal/drain; it never admits another request.
     if(cooldown>0){await poll.admit(cooldown);return false;}
     return await ready()&&active()&&await poll.admit(0)===true&&await ready()&&active();
    }catch{return false;}
   };
   const admission=async()=>{try{return !!spotGate&&await ready()&&active()&&await spotGate.open()===true&&await ready()&&active();}catch{return false;}};
   const scanner=f.market?use(f.market(signal,async scope=>await ready()&&await authorizedResearch(scope)&&await ready(),budget)):undefined;
   const intelligence=f.intelligence?use(f.intelligence(signal,budget)):undefined;
   const spot=f.spot?use(f.spot(signal,admission)):undefined;
   const spotEvaluation=f.spotEvaluation?use(f.spotEvaluation(signal)):undefined;
   const lab=f.lab?use(f.lab(signal,authorizedResearch)):undefined;
   const strategy=f.strategy?use(f.strategy(signal)):undefined;
   if(lab)labSync=(async()=>{while(active()){
    try{const current=await members();if(active())await lab.poll(current.filter(b=>b.permissions.includes("picks.read")).map(b=>({tenantId:b.tenantId,memberId:b.memberId,accountId:b.accounts.PAPER})));}catch{/* Existing durable scanner retries on bounded pass. */}
    if(active())await wait(5000,signal);
   }})().catch(()=>{backgroundFailed=true;stop.abort();});
   while(active()){
    const current=await members(),discovered=[],scopes:Scope[]=[];
    for(const b of current){
     const scope={tenantId:b.tenantId,memberId:b.memberId,accountId:b.accounts.PAPER};
     if(scanner&&b.permissions.includes("picks.read"))scopes.push(scope);
     if(!active())break;
     if(!permitted(b))continue;
     const jobs=await runtime.list(scope);
     for(const job of jobs)if(job.started)discovered.push({scope,id:job.id,state:job.state});
    }
    if(!active())break;
    await dispatcher.reconcile(discovered);paperScanned=true;
    const verified=await ready();
    if(!active())break;
    if(kernelVerified&&!verified)throw Error("Kernel readiness withdrawn");
    kernelVerified=verified;
    lastVerifiedScanMonoMs=verified?monotonicMs():0;
    if(verified){scanner?.poll(scopes);intelligence?.poll();spot?.poll();spotEvaluation?.poll();if(strategy&&!strategySync&&active())strategySync=strategy.run().catch(()=>{backgroundFailed=true;stop.abort();});stage="scanned";}else stage="waiting_kernel";
    if(active())notices.poll(current);
    if(active())await wait(250,signal);
   }
  }catch{failed=true;lastVerifiedScanMonoMs=0;stage="unavailable";throw Error("Split PAPER worker unavailable");}
  finally{stop.abort();for(const pending of [labSync,strategySync])try{await pending;}catch{failed=true;}for(const dispose of closeAll.reverse())try{await dispose();}catch{failed=true;}failed ||= backgroundFailed;stage=failed?"unavailable":"closed";portsReady=false;kernelVerified=false;lastVerifiedScanMonoMs=0;if(failed)throw Error("Split PAPER worker unavailable");}
 }
 return Object.freeze({get status(){return Object.freeze({stage,portsReady,paperScanned,kernelFirstScanVerified:kernelVerified,testnetConfigured:capabilities.testnetConfigured,runtimeHealth:"unverified" as const});},get lastVerifiedScanMonoMs(){return active()&&stage==="scanned"&&kernelVerified?lastVerifiedScanMonoMs:0;},start(){if(stage!=="idle")throw Error("Split PAPER worker already started");stage="starting";return work=run();},async close(){stop.abort();if(!work){stage="closed";return;}await work;}});
}
