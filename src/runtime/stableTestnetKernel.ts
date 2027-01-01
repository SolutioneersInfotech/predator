// Staged composition only. No CLI, service, listener, activation flag or
// ownership election. The caller MUST first obtain sole physical execution
// ownership outside this module; an AbortSignal alone is not that proof.
import {identityDirectory} from "./directory.js";
import {createExecutionKernelLoop,executionScopeAuthority} from "./executionKernel.js";
import {createTestnetPool,createPostgresTestnetStore} from "../testnet/store.js";
import {createTestnetExecutionService,type AuthorizeScopeFn} from "../testnet/service.js";
import {validateTestnetStorage} from "../testnet/readiness.js";
import type {Listen} from "../testnet/privateHints.js";

type Wait=(signal:AbortSignal)=>Promise<unknown>;
type Options={
    env:NodeJS.ProcessEnv;
    // Revocation of a trusted, externally acquired physical owner. This
    // input is only a cooperative cancellation fence, never a lease/election.
    ownerLost:AbortSignal;
    shutdown:AbortSignal;
    // Explicit existing transport/hint adapters; no implicit live fallback.
    transport:typeof fetch;
    listen?:Listen;
    now?:()=>number;
    wait?:Wait;
    // Dependency seam for an isolated synthetic fixture using the real store
    // with only its own scope enumerated. Readiness remains mandatory.
    makeStore?:(env:NodeJS.ProcessEnv)=>ReturnType<typeof createPostgresTestnetStore>;
};
function validateConfiguration(env:NodeJS.ProcessEnv){
    const port=env.B03_PORT;
    if(env.B03_HOST!=="127.0.0.1"||!port||! /^[1-9]\d{0,4}$/.test(port)||Number(port)>65535||
       env.TA_IDENTITY_STORE!=="database"||env.TA_BINDINGS||env.B03_ADMIN_PASSWORD||env.B03_ADMIN_USER||
       env.TA_EXECUTION_MODE&&env.TA_EXECUTION_MODE!=="PAPER"||
       env.TA_TESTNET_ARMED!==undefined&&!["0","1"].includes(env.TA_TESTNET_ARMED)||
       !env.TA_TESTNET_SECRET_KEY||env.TA_TESTNET_SECRET_KEY.length<32||
       !env.B10_OPERATOR_PASSWORD||env.B10_OPERATOR_PASSWORD.length<32||
       !env.B04_PAPER_PASSWORD||env.B04_PAPER_PASSWORD.length<32)
        throw Error("Stable TESTNET kernel restricted configuration required");
}

export function createStableTestnetKernel(options:Options){
    const {ownerLost,shutdown,transport,listen,now=Date.now,wait,makeStore}=options;
    // Snapshot configuration so a caller cannot mutate roles, key, or armed
    // state after validation. No PAPER/research services are constructed.
    const env={...options.env};
    const stop=new AbortController();
    const signal=AbortSignal.any([ownerLost,shutdown,stop.signal]);
    let state:"idle"|"starting"|"running"|"closed"="idle";
    let directory:ReturnType<typeof identityDirectory>|undefined;
    let store:ReturnType<typeof createPostgresTestnetStore>|undefined;
    let service:ReturnType<typeof createTestnetExecutionService>|undefined;
    let loop:ReturnType<typeof createExecutionKernelLoop>|undefined;
    let startup:Promise<void>|undefined,closing:Promise<void>|undefined;
    const requireOwner=()=>{
        // Do not report owner loss as a member revocation: the existing
        // engine interprets a false grant as authority to pause a bot.
        if(signal.aborted)throw Error("Stable TESTNET kernel owner inactive");
    };
    const guardedTransport:typeof fetch=(input,init)=>{
        requireOwner();
        // Do not abort a request already admitted/sent: the existing
        // journal, timeouts and reconciliation determine its outcome.
        return transport(input,init);
    };
    const guardedListen:Listen|undefined=listen?(credential,notify)=>{
        requireOwner();return listen(credential,()=>{if(!signal.aborted)notify();});
    }:undefined;
    async function initialize(){
        requireOwner();
        validateConfiguration(env);
        // Restricted identity directory and TESTNET operator readiness
        // only; no PAPER/research account entitlement or extra market read.
        directory=identityDirectory(env);
        await directory.health(false);
        requireOwner();
        await validateTestnetStorage(env);
        requireOwner();
        store=makeStore?makeStore(env):createPostgresTestnetStore(createTestnetPool(env));
        service=createTestnetExecutionService(env,store,guardedTransport,now,guardedListen);
        const current=executionScopeAuthority([],directory);
        const authorize:AuthorizeScopeFn=async scope=>{
            requireOwner();
            const allowed=await current(scope);
            requireOwner();
            return allowed;
        };
        loop=createExecutionKernelLoop(service,authorize,signal,wait);
        requireOwner();
        await loop.start();
        requireOwner();
        state="running";
    }
    async function cleanup(){
        await startup?.catch(()=>{});
        loop?.stop();
        let failed=false;
        for(const dispose of [()=>loop?.join(),()=>service?.close(),()=>store?.close(),()=>directory?.close()]){
            try{await dispose();}catch{failed=true;}
        }
        state="closed";
        signal.removeEventListener("abort",onAbort);
        if(failed)throw Error("Stable TESTNET kernel shutdown failed");
    }
    function close(){
        if(closing)return closing;
        // Assign the promise before abort can invoke onAbort synchronously.
        closing=Promise.resolve().then(cleanup);
        stop.abort();loop?.stop();
        return closing;
    }
    function onAbort(){void close().catch(()=>{});}
    signal.addEventListener("abort",onAbort,{once:true});
    return Object.freeze({
        get state(){return state;},
        get scanned(){return state==="running"&&!!loop?.scanned&&!signal.aborted;},
        async start(){
            if(state!=="idle")throw Error("Stable TESTNET kernel already started or closed");
            state="starting";
            startup=initialize();
            try{await startup;}
            catch{await close().catch(()=>{});throw Error("Stable TESTNET kernel unavailable");}
        },
        close,
    });
}
