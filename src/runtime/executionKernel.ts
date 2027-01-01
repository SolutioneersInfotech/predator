// C1: extract the existing serial TESTNET startup/tick life cycle. The
// production composition and supervised acquire remain exactly where they
// were in worker.ts; this object does not elect or promote an owner.
import {setTimeout as delay} from "node:timers/promises";
import type {AuthorizeScopeFn,TestnetExecutionService} from "../testnet/service.js";
import {mergeBindings,type Binding,type StoredBinding} from "./config.js";

type ScopeDirectory={list(issuer?:string,subject?:string,tenantId?:string,memberId?:string):Promise<StoredBinding[]>};
// Exact existing worker policy: current primary bindings, no profile or
// invitation overlay and no cached positive authority. Directory failures
// propagate to the existing fail-closed scheduler boundary.
export function executionScopeAuthority(bindings:Binding[],directory?:ScopeDirectory):AuthorizeScopeFn{
    return async scope=>{
        const active=mergeBindings(bindings,directory?await directory.list(undefined,undefined,scope.tenantId,scope.memberId):[]);
        const match=active.find(b=>b.tenantId===scope.tenantId&&b.memberId===scope.memberId);
        return Boolean(match&&["bot.manage","audit.read"].every(p=>match.permissions.includes(p)));
    };
}

type LoopService=Pick<TestnetExecutionService,"reconcileOnStartup"|"tickAll"|"metrics">;
type Wait=(signal:AbortSignal)=>Promise<unknown>;
const nextTick:Wait=signal=>delay(1000,undefined,{signal}).catch(()=>{});

export function createExecutionKernelLoop(service:LoopService,authorize:AuthorizeScopeFn,signal:AbortSignal,wait:Wait=nextTick){
    const stop=new AbortController();
    const shutdown=AbortSignal.any([signal,stop.signal]);
    let started=false,scanned=false,syncing:Promise<void>|undefined;
    async function synchronize(){
        while(!shutdown.aborted){
            try{await service.tickAll(authorize);scanned=true;}
            catch{service.metrics.failures++;}
            await wait(shutdown);
        }
    }
    return {
        get scanned(){return scanned;},
        // Match worker's original order: await existing startup
        // reconciliation, then begin one serial loop; no new GET/fallback.
        async start(){
            if(started)throw Error("TESTNET kernel already started");
            started=true;
            await service.reconcileOnStartup(authorize);
            syncing=synchronize();
        },
        stop(){stop.abort();},
        async join(){await syncing;}
    };
}
