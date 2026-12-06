import {randomUUID} from "node:crypto";
import {pathToFileURL} from "node:url";
import {syntheticObservations} from "../backtest/synthetic.js";
import {paperOperator,paperWorker} from "./store.js";
import {forwardEngine} from "./engine.js";

// The offline fixture operator explicitly acknowledges each synthetic day gap.
// Nothing in the worker starts or resumes a bot automatically.
export async function demonstratePaper(env:NodeJS.ProcessEnv) {
    const actor={tenantId:env.B10_TENANT_ID??"",memberId:env.B10_MEMBER_ID??"",accountId:env.B10_WALLET_ID??randomUUID()};
    const operator=paperOperator(env),worker=paperWorker(env);
    try {
        const events=syntheticObservations();
        let now=events[0]!.availableAt;
        await operator.create(actor,actor.accountId);
        let status=await operator.status(actor,now);
        if(status.cursor||status.lifecycle!=="stopped") throw Error("Demo requires a fresh PAPER wallet");
        const holder=randomUUID(),epoch=await worker.claim(actor,holder);
        if (!epoch) throw Error("PAPER worker busy");
        const engine=forwardEngine(worker,actor,()=>now);
        await operator.command(actor,"start",status.revision,now);
        let entered=false,paused=false;
        for (const [index,event] of events.entries()) {
            now=event.availableAt;
            await engine.advance(holder,epoch,index+1,event);
            status=await operator.status(actor,now);
            if (status.lifecycle==="running"&&status.gap&&event.kind==="quote")
                await operator.command(actor,"resume",status.revision,now);
            if (BigInt(status.portfolio.lots)>0n) entered=true;
            // Pause only after several lots have been confirmed, exercising partial exits.
            if (!paused&&BigInt(status.portfolio.lots)>=2n) {
                await operator.command(actor,"pause",status.revision,now);paused=true;
            }
            if (entered&&status.portfolio.lots==="0") return {account:actor.accountId,entered,paused,status};
        }
        throw Error("Synthetic PAPER scenario ended without protective exit");
    } finally {await Promise.all([worker.close(),operator.close()]);}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
    demonstratePaper(process.env).then(value=>process.stdout.write(JSON.stringify(value)+"\n")).catch(()=>{
        console.error("Offline PAPER demonstration failed");process.exitCode=1;
    });
