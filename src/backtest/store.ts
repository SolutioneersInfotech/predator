import {Pool} from "pg";
import type {AccountScope} from "../storage/operationalStore.js";
import type {Checkpoint} from "../strategy/runner.js";
import type {Policy,Ledger} from "../risk/types.js";

export type RunRead = {run:{bot_id:string;cursor:number;checkpoint:Record<string,unknown>;manifest:string;cancel_requested:boolean};
    state:"queued"|"running"|"canceled"|"failed"|"complete";policy:Policy;ledger:Ledger;strategy:Checkpoint|null;
    opening:{id:string;filledAt:number}|null;lastExit:{id:string;occurredAt:number}|null};
export type Gate=<T>(op:string,payload?:unknown)=>Promise<T>;

export function replayStore(env:NodeJS.ProcessEnv) {
    if (env.B03_HOST!=="127.0.0.1"||!env.B03_PORT||!/^\d+$/.test(env.B03_PORT)||Number(env.B03_PORT)<1||
        Number(env.B03_PORT)>65535||!env.B09_BACKTEST_PASSWORD||env.B09_BACKTEST_PASSWORD.length<32)
        throw Error("Explicit loopback BACKTEST configuration required");
    const pool=new Pool({host:env.B03_HOST,port:Number(env.B03_PORT),database:"ta_backtest",user:"ta_backtest_replay",
        password:env.B09_BACKTEST_PASSWORD,max:2,connectionTimeoutMillis:4000,idleTimeoutMillis:15000,ssl:false,
        options:"-c search_path=pg_catalog -c statement_timeout=10s -c idle_in_transaction_session_timeout=15s"});
    pool.on("error",()=>console.error("Replay storage connection unavailable"));
    async function transaction<T>(principal:AccountScope,work:(query:<R>(sql:string,args:unknown[])=>Promise<R>)=>Promise<T>) {
        const actor={...principal};
        if ([actor.tenantId,actor.accountId,actor.memberId].some(v=>!/^([a-f0-9]{8}-)([a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v)))
            throw Error("Invalid replay principal");
        const client=await pool.connect();
        let active=true,failed=false,discard=false;
        const pending=new Set<Promise<unknown>>();
        const query=<R>(sql:string,args:unknown[]):Promise<R>=>{
            if (!active) throw Error("Replay transaction closed");
            const promise=client.query<{value:R}>(sql,args).then(r=>r.rows[0]!.value);
            pending.add(promise);
            void promise.then(()=>pending.delete(promise),()=>{failed=true;pending.delete(promise);});
            return promise;
        };
        try {
            await client.query("begin isolation level serializable");
            const bind=await client.query("select 1 from ta.environment where mode='BACKTEST' and current_database()='ta_backtest' and current_user='ta_backtest_replay' and session_user=current_user");
            if (bind.rowCount!==1) throw Error("Replay identity binding mismatch");
            await client.query("select set_config('ta.tenant_id',$1,true),set_config('ta.account_id',$2,true),set_config('ta.member_id',$3,true)",
                [actor.tenantId,actor.accountId,actor.memberId]);
            const value=await work(query);
            active=false;
            if (pending.size||failed) {await Promise.allSettled([...pending]);throw Error("Incomplete replay transaction");}
            const end=await client.query("commit");
            if (end.command!=="COMMIT") throw Error("Replay commit failed");
            return value;
        } catch(error) {
            active=false;
            await Promise.allSettled([...pending]);
            try {await client.query("rollback");} catch {discard=true;}
            throw error;
        } finally {client.release(discard);}
    }
    return {
        close:()=>pool.end(),
        create:(principal:AccountScope,runId:string,botId:string,manifest:string,events:string,configHash:string,codeHash:string,policy:Policy)=>
            transaction(principal,q=>q<void>("select ta.b09_create($1,$2,$3,$4,$5,$6,$7) as value",
                [runId,botId,manifest,events,configHash,codeHash,policy])),
        claim:(principal:AccountScope,runId:string,holder:string)=>
            transaction(principal,q=>q<string|null>("select ta.b09_claim($1,$2) as value",[runId,holder])),
        result:(principal:AccountScope,runId:string)=>transaction(principal,q=>q<{
            state:string;cursor:number;result:import("./engine.js").Result|null;resultHash:string|null
        }|null>("select ta.b09_result($1) as value",[runId])),
        cancel:(principal:AccountScope,runId:string)=>transaction(principal,q=>q<void>("select ta.b09_cancel($1) as value",[runId])),
        fail:(principal:AccountScope,runId:string,holder:string,epoch:string)=>
            transaction(principal,q=>q<boolean>("select ta.b09_call($1,$2,$3,'fail','{}') as value",[runId,holder,epoch])),
        step:<T>(principal:AccountScope,runId:string,holder:string,epoch:string,work:(gate:Gate)=>Promise<T>)=>
            transaction(principal,async q=>{
                const gate:Gate=(op,p={})=>q("select ta.b09_call($1,$2,$3,$4,$5) as value",[runId,holder,epoch,op,p]);
                await gate<RunRead>("read");
                return work(gate);
            }),
    };
}
export type ReplayStore=ReturnType<typeof replayStore>;
