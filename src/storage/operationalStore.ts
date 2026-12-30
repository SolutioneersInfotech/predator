import { Pool, type PoolClient } from "pg";
import type {ClosedBarStore} from "../marketData/closedBars.js";
import type {RiskTransaction} from "../risk/admission.js";
import type {ExecutionStore} from "../execution/types.js";
import {executionQueries} from "./executionQueries.js";
import {riskQueries} from "./riskQueries.js";
import {syntheticBarQueries} from "./syntheticBarQueries.js";

export type SimulationMode = "BACKTEST" | "PAPER";

// Only the verified server-side principal resolver may construct this scope.
export interface AccountScope {
    tenantId: string;
    accountId: string;
    memberId: string;
}

export interface PostingLine {
    book: "available" | "reserved" | "collateral" | "inventory" | "external" | "realized" |
          "fees" | "funding" | "financing" | "fx_clearing" | "rounding";
    ccy: string;
    delta: string;
}

export interface JobLease {
    jobId: string;
    holder: string;
    epoch: string; // PostgreSQL bigint, never converted to a JS number.
}

export interface AccountTransaction {
    syntheticBars: ClosedBarStore;
    postJournal(sourceKey: string, lines: readonly PostingLine[]): Promise<string>;
    enqueue(lane: string, workKey: string): Promise<string>;
    claim(lane: string, holder: string, ttlSeconds: number): Promise<JobLease | null>;
    complete(lease: JobLease): Promise<void>;
}

export interface OperationalStore {
    readonly mode: SimulationMode;
    transaction<T>(scope: AccountScope, work: (tx: AccountTransaction) => Promise<T>): Promise<T>;
    close(): Promise<void>;
}

function uuid(value: string): string {
    if (typeof value !== "string" || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) {
        throw new Error("Invalid operational identifier");
    }
    return value;
}

function decimal(value: string): string {
    if (typeof value !== "string" || !/^-?(0|[1-9]\d{0,19})(\.\d{1,18})?$/.test(value)) {
        throw new Error("Invalid posting amount");
    }
    const normalized = value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
    if (normalized === "0" || normalized === "-0") throw new Error("Empty posting amount");
    return normalized;
}

function checkKey(value: string): string {
    if (typeof value !== "string" || value.length < 1 || value.length > 256) {
        throw new Error("Invalid operational key");
    }
    return value;
}

function transactionHandle(client: PoolClient) {
    let active = true;
    let failed = false;
    const pending = new Set<Promise<unknown>>();
    function run<T>(action: () => Promise<T>): Promise<T> {
        if (!active) throw new Error("Transaction scope closed");
        const query = action();
        pending.add(query);
        // Observe failures even if a consumer forgets to await a query.
        void query.then(() => pending.delete(query), () => { failed = true; pending.delete(query); });
        return query;
    }
    const tx: AccountTransaction & {risk:RiskTransaction} = {
        syntheticBars: syntheticBarQueries(client, run),
        risk: riskQueries(client,run),
        postJournal: (key, lines) => run(async () => {
            if (!Array.isArray(lines) || lines.length < 2 || lines.length > 1000) throw new Error("Invalid journal size");
            const payload = lines.map(line => ({ book: line.book, ccy: line.ccy, delta: decimal(line.delta) }));
            const result = await client.query<{id:string}>("select ta.post_journal($1,$2::jsonb) as id",
                [checkKey(key), JSON.stringify(payload)]);
            return result.rows[0].id;
        }),
        enqueue: (lane, key) => run(async () => {
            const result = await client.query<{id:string}>("select ta.enqueue_job($1,$2) as id", [checkKey(lane), checkKey(key)]);
            return result.rows[0].id;
        }),
        claim: (lane, holder, ttl) => run(async () => {
            if (!Number.isInteger(ttl) || ttl < 1 || ttl > 300) throw new Error("Invalid lease interval");
            const result = await client.query<{job_id:string;epoch:string}>(
                "select job_id,epoch::text from ta.claim_job($1,$2,$3)", [checkKey(lane), uuid(holder), ttl]);
            const row = result.rows[0];
            return row ? { jobId: row.job_id, epoch: row.epoch, holder } : null;
        }),
        complete: lease => run(async () => {
            if (typeof lease.epoch !== "string" || !/^[1-9]\d{0,18}$/.test(lease.epoch)) throw new Error("Invalid job fence");
            await client.query("select ta.complete_job($1,$2,$3)", [uuid(lease.jobId), uuid(lease.holder), lease.epoch]);
        }),
    };
    async function seal() {
        active = false;
        const outstanding = [...pending];
        await Promise.allSettled(outstanding);
        if (outstanding.length || failed) throw new Error("Incomplete transaction work");
    }
    return {tx, seal,run};
}

type RiskHandle = {risk:RiskTransaction;bind(riskId:string,cut:number):Promise<string>;recover(riskId:string,reason:string):Promise<string>};
export interface RiskStore {
    readonly mode: SimulationMode;
    transaction<T>(scope:AccountScope,work:(tx:RiskHandle)=>Promise<T>):Promise<T>;
    close():Promise<void>;
}

export function createOperationalStore(mode:SimulationMode,env:NodeJS.ProcessEnv,maxConnections=4):OperationalStore {
    return createStore(mode,env,maxConnections,"app");
}

export function createRiskStore(mode:SimulationMode,env:NodeJS.ProcessEnv,maxConnections=4):RiskStore {
    return createStore(mode,env,maxConnections,"risk");
}

export function createExecutionStore(mode:SimulationMode,env:NodeJS.ProcessEnv,maxConnections=4):ExecutionStore {
    return createStore(mode,env,maxConnections,"execution");
}

function createStore(mode:SimulationMode,env:NodeJS.ProcessEnv,maxConnections:number,role:"app"|"risk"|"execution"):
    OperationalStore & RiskStore & ExecutionStore {
    if (mode !== "PAPER" && mode !== "BACKTEST") throw new Error("Unsupported operational mode");
    const host = env.B03_HOST;
    const port = Number(env.B03_PORT);
    const password = env[`${role==="app"?"B03":role==="risk"?"B07":"B08"}_${mode}_PASSWORD`];
    if (host !== "127.0.0.1" || !env.B03_PORT || !/^\d+$/.test(env.B03_PORT) ||
        !Number.isInteger(port) || port < 1 || port > 65535 || !password ||
        !Number.isInteger(maxConnections) || maxConnections < 1 || maxConnections > 8) {
        throw new Error("Invalid local operational database configuration");
    }
    const database = `ta_${mode.toLowerCase()}`;
    const user = database + "_" + role;
    const pool = new Pool({host, port, database, user, password, max: maxConnections,
        connectionTimeoutMillis: 4000, idleTimeoutMillis: 15000, ssl: false,
        options: "-c search_path=pg_catalog -c statement_timeout=10s -c idle_in_transaction_session_timeout=15s"});
    pool.on("error", () => console.error("Idle operational database connection lost"));

    return {
        mode,
        close: () => pool.end(),
        async transaction(scope, work) {
            const context = [uuid(scope.tenantId), uuid(scope.accountId), uuid(scope.memberId)];
            const client = await pool.connect();
            const {tx, seal,run} = transactionHandle(client);
            let discard = false;
            try {
                await client.query("begin isolation level serializable");
                const binding = await client.query(
                    "select 1 from ta.environment where mode=$1 and current_database()=$2 and current_user=$3 and session_user=current_user",
                    [mode, database, user]);
                if (binding.rowCount !== 1) throw new Error("Operational binding mismatch");
                await client.query("select set_config('ta.tenant_id',$1,true),set_config('ta.account_id',$2,true),set_config('ta.member_id',$3,true)", context);
                await client.query(role!=="app"?"select ta.b08_lock()":"select ta.lock_account()");
                const result = await work(role==="execution"?executionQueries(client,run,scope,mode):role==="app"?tx:{
                    risk:tx.risk,
                    recover:(id:string,reason:string)=>run(async()=>(await client.query<{value:string}>("select ta.b08b_recover($1,$2) as value",[id,reason])).rows[0]!.value),
                    bind:(id:string,cut:number)=>run(async()=>(await client.query<{id:string}>(
                        "select ta.b08_bind($1,$2) as id",[id,cut])).rows[0]!.id),
                });
                await seal();
                const end = await client.query("commit");
                if (end.command !== "COMMIT") throw new Error("Operational transaction aborted");
                return result;
            } catch (error) {
                // Never retry a caller's callback or ambiguous COMMIT on its behalf.
                await seal().catch(() => {});
                try { await client.query("rollback"); } catch { discard = true; }
                throw error;
            } finally {
                client.release(discard);
            }
        }
    };
}
