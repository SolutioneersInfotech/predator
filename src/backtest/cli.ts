import {randomUUID} from "node:crypto";
import {pathToFileURL} from "node:url";
import {replayStore} from "./store.js";
import {createBacktest} from "./engine.js";
import {hash} from "./manifest.js";
import {syntheticExperiment} from "./synthetic.js";

export async function demonstrate(env:NodeJS.ProcessEnv,log:(value:unknown)=>void=console.log) {
    const wallet=env.B09_WALLET_ID??randomUUID(),runId=env.B09_RUN_ID??wallet,botId=env.B09_BOT_ID??runId;
    const principal={tenantId:env.B09_TENANT_ID??"",memberId:env.B09_MEMBER_ID??"",accountId:wallet};
    const db=replayStore(env);
    try {
        const {manifest,events}=await syntheticExperiment();
        const engine=await createBacktest(db,principal,runId,botId,manifest,events);
        const existing=await db.result(principal,runId);
        if (existing?.result) {log(existing);return existing;}
        const holder=randomUUID(),epoch=await db.claim(principal,runId,holder);
        if (!epoch) throw Error("Replay lease unavailable");
        log({label:"synthetic / simulated",wallet,runId,botId,runHash:hash(manifest)});
        let retries=0;
        for (;;) {
            try {
                const value=await engine.advance(holder,epoch);
                retries=0;
                if (value.done) {log(value);return value;}
            } catch(error) {
                const code=(error as {code?:string}).code;
                if ((code==="40001"||code==="40P01")&&retries++<3) continue;
                if (error instanceof Error&&/^(replay (financial checkpoint mismatch|order reconciliation required)|Simulator .* discrepancy)$/.test(error.message))
                    await db.fail(principal,runId,holder,epoch);
                // Do not replay ambiguous commits or dispatches. A rerun reads
                // the durable cursor/result. Keep diagnostic text secret-safe.
                throw error;
            }
        }
    } finally {await db.close();}
}
if (process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
    demonstrate(process.env).catch(()=>{console.error("Synthetic BACKTEST failed; inspect scoped run evidence");process.exitCode=1;});
