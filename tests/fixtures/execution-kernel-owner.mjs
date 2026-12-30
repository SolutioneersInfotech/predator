// Synthetic process fixture only. No runtime configuration, DB or broker.
// Replacing component versions does not reconstruct the existing owner.
import {createExecutionKernelLoop} from "../../src/runtime/executionKernel.ts";
const role=process.argv[2],version=process.argv[3];
if(role==="component"){
    process.send({kind:"component",version,pid:process.pid},()=>process.disconnect());
}else{
    let ticks=0,queued=0,wake;
    const signal=new AbortController(),metrics={failures:0};
    const authorize=async scope=>scope==="fixture";
    const service={metrics,reconcileOnStartup:async a=>{
        if(!await a("fixture"))throw Error("fixture denial");process.send({kind:"startup",pid:process.pid});
    },tickAll:async a=>{
        if(!await a("fixture"))throw Error("fixture denial");
        process.send({kind:"tick",pid:process.pid,ticks:++ticks});
    }};
    const wait=async s=>{
        if(s.aborted)return;
        if(queued){queued--;return;}
        await new Promise(resolve=>{
            const finish=()=>{wake=undefined;s.removeEventListener("abort",finish);resolve();};
            wake=finish;s.addEventListener("abort",finish,{once:true});
        });
    };
    const kernel=createExecutionKernelLoop(service,authorize,signal.signal,wait);
    process.on("message",async message=>{
        if(message==="step"){if(wake)wake();else queued++;}
        if(message==="stop"){kernel.stop();await kernel.join();process.send({kind:"stopped",pid:process.pid,ticks,failures:metrics.failures},()=>process.disconnect());}
    });
    await kernel.start();
}
