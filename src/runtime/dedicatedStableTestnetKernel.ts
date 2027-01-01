// Staged distinct-role composition. The old stable/production factories are
// unchanged. No host process, ownership election, listener or activation.
import {createExecutionKernelLoop} from "./executionKernel.js";
import {createDedicatedTestnetKernelPool,validateDedicatedKernelCredentialEnvironment,validateDedicatedTestnetKernelPool} from "../testnet/dedicatedKernelStorage.js";
import {createTestnetScopeAuthority} from "../testnet/narrowIdentityPorts.js";
import {createPostgresTestnetStore} from "../testnet/store.js";
import {createTestnetExecutionService,type AuthorizeScopeFn} from "../testnet/service.js";
import type {Listen} from "../testnet/privateHints.js";
import type {Pool} from "pg";
type Wait=(signal:AbortSignal)=>Promise<unknown>;
type Options={env:NodeJS.ProcessEnv;ownerLost:AbortSignal;shutdown:AbortSignal;transport:typeof fetch;listen?:Listen;now?:()=>number;wait?:Wait};
export function createDedicatedStableTestnetKernel(options:Options){
  const {ownerLost,shutdown,transport,listen,now=Date.now,wait}=options;
  const env={...options.env};
  const stop=new AbortController(),signal=AbortSignal.any([ownerLost,shutdown,stop.signal]);
  let state:"idle"|"starting"|"running"|"closed"="idle";
  let pool:Pool|undefined,authority:Awaited<ReturnType<typeof createTestnetScopeAuthority>>|undefined;
  let store:ReturnType<typeof createPostgresTestnetStore>|undefined,service:ReturnType<typeof createTestnetExecutionService>|undefined;
  let loop:ReturnType<typeof createExecutionKernelLoop>|undefined,startup:Promise<void>|undefined,closing:Promise<void>|undefined;
  const requireOwner=()=>{if(signal.aborted)throw Error("Dedicated TESTNET owner inactive");};
  const checkStorage=async()=>{
    requireOwner();
    if(!pool)throw Error("Dedicated TESTNET kernel unavailable");
    await validateDedicatedTestnetKernelPool(pool);
    requireOwner();
  };
  const guardedTransport:typeof fetch=async(input,init)=>{
    // Revalidate before each new admission, not against an already sent
    // request. Catalog checks are not a physical owner/DBA mutation fence.
    await checkStorage();
    return transport(input,init);
  };
  const guardedListen:Listen|undefined=listen?(credential,notify)=>{
    requireOwner();return listen(credential,()=>{if(!signal.aborted)notify();});
  }:undefined;
  async function initialize(){
    requireOwner();
    validateDedicatedKernelCredentialEnvironment(env);
    if(env.TA_IDENTITY_STORE!=="database"||env.TA_EXECUTION_MODE&&env.TA_EXECUTION_MODE!=="PAPER"||
      env.TA_TESTNET_ARMED!==undefined&&!["0","1"].includes(env.TA_TESTNET_ARMED))throw Error("Dedicated TESTNET kernel unavailable");
    pool=createDedicatedTestnetKernelPool(env);
    await checkStorage();
    // Narrow Boolean authority only; no directory, B04, API identity, PAPER
    // or retirement witness constructed in this execution-only slice.
    authority=await createTestnetScopeAuthority(env);
    requireOwner();
    store=createPostgresTestnetStore(pool); // deliberately omit apiEnv
    service=createTestnetExecutionService(env,store,guardedTransport,now,guardedListen);
    const authorize:AuthorizeScopeFn=async scope=>{
      await checkStorage();
      const allowed=await authority!.allowed(scope);
      requireOwner();return allowed;
    };
    // Validate the same fixed kernel role before every serial startup/tick
    // even when there are no connected accounts. Storage unavailability
    // throws rather than reporting false member revocation.
    loop=createExecutionKernelLoop({
      reconcileOnStartup:async a=>{await checkStorage();return service!.reconcileOnStartup(a);},
      tickAll:async a=>{await checkStorage();return service!.tickAll(a);},
      metrics:service.metrics
    },authorize,signal,wait);
    requireOwner();await loop.start();requireOwner();state="running";
  }
  async function cleanup(){
    await startup?.catch(()=>{});loop?.stop();let failed=false;
    for(const dispose of [()=>loop?.join(),()=>service?.close(),()=>store?store.close():pool?.end(),()=>authority?.close()]){
      try{await dispose();}catch{failed=true;}
    }
    state="closed";signal.removeEventListener("abort",onAbort);
    if(failed)throw Error("Dedicated TESTNET kernel shutdown failed");
  }
  function close(){
    if(closing)return closing;
    closing=Promise.resolve().then(cleanup);stop.abort();loop?.stop();return closing;
  }
  function onAbort(){void close().catch(()=>{});}
  signal.addEventListener("abort",onAbort,{once:true});
  return Object.freeze({
    get state(){return state;},
    get scanned(){return state==="running"&&!!loop?.scanned&&!signal.aborted;},
    async start(){
      if(state!=="idle")throw Error("Dedicated TESTNET kernel already started or closed");
      state="starting";startup=initialize();
      try{await startup;}catch{await close().catch(()=>{});throw Error("Dedicated TESTNET kernel unavailable");}
    },
    close
  });
}
