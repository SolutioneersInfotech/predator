import {Pool} from "pg";
import type {AccountScope} from "../storage/operationalStore.js";

// Only the two isolated offline composition roots bind these roles.
export function syntheticTransaction(host:"127.0.0.1",port:number,password:string,
    mode:"BACKTEST"|"PAPER",user:"ta_backtest_replay"|"ta_paper_operator"|"ta_paper_forward") {
    const database="ta_"+mode.toLowerCase();
    const pool=new Pool({host:host,port:port,database,user,
        password:password,max:2,connectionTimeoutMillis:4000,idleTimeoutMillis:15000,ssl:false,
        options:"-c search_path=pg_catalog -c statement_timeout=10s -c idle_in_transaction_session_timeout=15s"});
    pool.on("error",()=>console.error("Replay storage connection unavailable"));
    return syntheticTransactionFromPool(mode,pool,user);
}
export function syntheticTransactionFromPool(mode:"BACKTEST"|"PAPER",pool:Pool,user:string,statements?:Readonly<Record<string,string>>,verify?:()=>Promise<unknown>){
    const database="ta_"+mode.toLowerCase();
    async function transaction<T>(principal:AccountScope,work:(query:<R>(sql:string,args:unknown[])=>Promise<R>)=>Promise<T>) {
        const actor={...principal};
        if ([actor.tenantId,actor.accountId,actor.memberId].some(v=>!/^([a-f0-9]{8}-)([a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v)))
            throw Error("Invalid replay principal");
        await verify?.();
        const client=await pool.connect();
        let active=true,failed=false,discard=false;
        const pending=new Set<Promise<unknown>>();
        const query=<R>(sql:string,args:unknown[]):Promise<R>=>{
            if (!active) throw Error("Replay transaction closed");
            const approved=statements?Object.hasOwn(statements,sql)?statements[sql]:undefined:sql;
            if(!approved)throw Object.assign(Error("API operation unavailable"),{code:"42501"});
            const promise=client.query<{value:R}>(approved,args).then(r=>r.rows[0]!.value);
            pending.add(promise);
            void promise.then(()=>pending.delete(promise),()=>{failed=true;pending.delete(promise);});
            return promise;
        };
        try {
            await client.query("begin isolation level serializable");
            const bind=await client.query("select 1 from ta.environment where mode::text=$1 and current_database()=$2 and current_user=$3 and session_user=current_user",[mode,database,user]);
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
    return {transaction,close:()=>pool.end()};
}
