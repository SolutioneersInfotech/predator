// C1: extract the existing serial TESTNET startup/tick life cycle. The
// production composition and supervised acquire remain exactly where they
// were in worker.ts; this object does not elect or promote an owner.
import {setTimeout as delay} from "node:timers/promises";
import type {AuthorizeScopeFn,TestnetExecutionService} from "../testnet/service.js";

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
