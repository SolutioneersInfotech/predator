import {syntheticTransaction} from "../storage/syntheticTransaction.js";
import type {AccountScope} from "../storage/operationalStore.js";
import type {Checkpoint} from "../strategy/runner.js";
import type {Policy,Ledger} from "../risk/types.js";

export type RunRead = {run:{bot_id:string;cursor:number;checkpoint:Record<string,unknown>;manifest:string;cancel_requested:boolean};
    state:"queued"|"running"|"canceled"|"failed"|"complete";policy:Policy;ledger:Ledger;strategy:Checkpoint|null;
    opening:{id:string;filledAt:number}|null;lastExit:{id:string;occurredAt:number}|null};
export type Gate=<T>(op:string,payload?:unknown)=>Promise<T>;

export function replayStore(env:NodeJS.ProcessEnv,lockDemoGrant=false) {
    if (env.B03_HOST!=="127.0.0.1"||!env.B03_PORT||!/^\d+$/.test(env.B03_PORT)||Number(env.B03_PORT)<1||
        Number(env.B03_PORT)>65535||!env.B09_BACKTEST_PASSWORD||env.B09_BACKTEST_PASSWORD.length<32)
        throw Error("Explicit loopback BACKTEST configuration required");
    return replayStoreFromTransaction(syntheticTransaction(env.B03_HOST,Number(env.B03_PORT),env.B09_BACKTEST_PASSWORD,"BACKTEST","ta_backtest_replay"),lockDemoGrant);
}
export function replayStoreFromTransaction({transaction,close}:ReturnType<typeof syntheticTransaction>,lockDemoGrant=false){
    return {
        close,
        create:(principal:AccountScope,runId:string,botId:string,manifest:string,events:string,configHash:string,codeHash:string,policy:Policy)=>
            transaction(principal,q=>q<void>("select ta.b09_create($1,$2,$3,$4,$5,$6,$7) as value",
                [runId,botId,manifest,events,configHash,codeHash,policy])),
        claim:(principal:AccountScope,runId:string,holder:string)=>
            transaction(principal,async q=>{
                if(lockDemoGrant) await q("select ta.b11_fence() as value",[]);
                return q<string|null>("select ta.b09_claim($1,$2) as value",[runId,holder]);
            }),
        result:(principal:AccountScope,runId:string)=>transaction(principal,q=>q<{
            state:string;cursor:number;result:import("./engine.js").Result|null;resultHash:string|null
        }|null>("select ta.b09_result($1) as value",[runId])),
        cancel:(principal:AccountScope,runId:string)=>transaction(principal,q=>q<void>("select ta.b09_cancel($1) as value",[runId])),
        fail:(principal:AccountScope,runId:string,holder:string,epoch:string)=>
            transaction(principal,q=>q<boolean>("select ta.b09_call($1,$2,$3,'fail','{}') as value",[runId,holder,epoch])),
        step:<T>(principal:AccountScope,runId:string,holder:string,epoch:string,work:(gate:Gate)=>Promise<T>)=>
            transaction(principal,async q=>{
                if(lockDemoGrant) await q("select ta.b11_fence() as value",[]);
                const gate:Gate=(op,p={})=>q("select ta.b09_call($1,$2,$3,$4,$5) as value",[runId,holder,epoch,op,p]);
                await gate<RunRead>("read");
                return work(gate);
            }),
    };
}
export type ReplayStore=ReturnType<typeof replayStore>;
