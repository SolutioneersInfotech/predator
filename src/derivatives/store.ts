import {privatePaperConnection} from "../staging/database.js";
import {setTimeout as delay} from "node:timers/promises";
import pg, { type PoolClient } from "pg";
import type { AccountScope } from "../storage/operationalStore.js";
import type { Side } from "./contract.js";

export type FuturesMode = "BACKTEST" | "PAPER";
type Pending = { orderId: string; epoch: string };
type PerpetualSource = "synthetic-perpetual.1";
type PerpetualCommand =
    | { op: "perpObserve"; payload: { source: PerpetualSource; effectiveCut: number; mark: string; index: string } }
    | { op: "perpFixing"; payload: { source: PerpetualSource; cutoff: number; index: string; rate: string } }
    | { op: "perpFund"; payload: { cutoff: number } }
    | { op: "perpLiquidate" | "perpMonitor"; payload: Record<string, never> };

export type Command = PerpetualCommand
    | { op: "deposit"; payload: { amount: string } }
    | { op: "mark" | "settle"; payload: { price: string } }
    | { op: "expire"; payload: { price: string; effectiveCut: number; confirmed: true } }
    | { op: "reserve"; payload: { attribution: string; side: Side; reduceOnly: boolean; lots: number;
          leverage: number; expires: number; limit: string } }
    | { op: "prepare" | "unknown" | "cancel"; payload: Pending }
    | { op: "fill"; payload: Pending & { lots: number; price: string; fee: string; effectiveCut: number } }
    | { op: "terminal"; payload: Pending & { state: "complete" | "canceled" | "rejected"; filled: number;
          quiesced: true; fills: readonly string[] } };

export type Receipt = { recorded?: true; orderId?: string; epoch?: string; state?: string; variationUSD?: string; fundingUSD?: string; signedLots?: number };
export type PerpetualRiskProjection = {
    policy: PerpetualSource;
    asOf: number;
    valuation: "fresh" | "stale" | "missing";
    mark: string | null;
    index: string | null;
    priceCut: number | null;
    equityUSD: string | null;
    unrealizedUSD: string | null;
    availableUSD: string;
    collateralUSD: string;
    reservedUSD: string;
    initialMarginUSD: string;
    maintenanceUSD: string | null;
    grossUSD: string | null;
    marginUtilization: string | null;
    effectiveLeverage: string | null;
    stressedHeadroomUSD: string;
    liquidationEstimateUSD: string | null;
    liquidationEstimateMethod: "linear-pre-quantization-synthetic";
    fundingUSD: string;
    fundingStatus: "scheduled" | "unsettled" | "missing_rate";
    nextFundingCut: number;
    liquidationState: "clear" | "cancel_opening" | "reduce" | "reconcile" | "resolved" | "deficit";
    breachCut: number | null;
    mandatoryOrderId: string | null;
    cancelOpeningOrderId: string | null;
    flatDeficitUSD: string | null;
};

type BaseProjection = {
    origin: "synthetic";
    mode: FuturesMode;
    revision: string;
    cut: number;
    valuation: "fresh" | "stale" | "missing";
    attributedLots: Record<string, number>;
    signedLots: number;
    longLots: number;
    shortLots: number;
    balance: Record<string, string>;
    grossStressExposureUSD: string;
    realizedUSD: string;
    unrealizedUSD: string | null;
    equityUSD: string | null;
    activeOrder: (Required<Pick<Receipt, "orderId" | "epoch" | "state">> &
        { filled: number; lots: number; reduceOnly: boolean }) | null;
};

export type Projection = BaseProjection & (
    | { expiry: number; maintenanceUSD: string; perpetualRisk?: never }
    | { expiry: null; maintenanceUSD: string | null; perpetualRisk: PerpetualRiskProjection }
);

export type RunOp = Command["op"] | "read" | "roll";
export type RunGate = <T>(op: RunOp, commandId: string, payload: object) => Promise<T>;
export type RunStart<S, M> = { duplicate: false; manifest: M; runId: string; attribution: string; checkpoint: S; projection: Projection; entriesEnabled?: boolean; cancelAuthorized?:boolean; cancelOpening?:boolean; syntheticFinal?:boolean };

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
type Query =
    | ["select ta.linear_read($1) as value", readonly [number]]
    | ["select ta.linear_apply($1,$2,$3,$4) as value", readonly [Command["op"], string, number, string]];

export function createFuturesStore(mode: FuturesMode, env: NodeJS.ProcessEnv, connections = 2) {
    if (mode !== "PAPER" && mode !== "BACKTEST") throw Error("Unsupported futures mode");
    const remote=privatePaperConnection(env);
    if(remote && mode!=="PAPER") throw Error("Unsupported staging mode");
    const port = Number(env.B03_PORT);
    const password = env["B12_LINEAR_" + mode + "_PASSWORD"];
    if ((!remote && env.B03_HOST !== "127.0.0.1") || !/^\d+$/.test(env.B03_PORT ?? "") ||
        port < 1 || port > 65535 || !password || !Number.isInteger(connections) || connections < 1 || connections > 4)
        throw Error("Invalid local futures binding");
    const database = "ta_" + mode.toLowerCase();
    const user = database + "_linear";
    const pool = new pg.Pool({ host: "127.0.0.1", port, database, user, password, ssl: false,...remote, max: connections,
        connectionTimeoutMillis: 4000, idleTimeoutMillis: 15000,
        options: "-c search_path=pg_catalog -c statement_timeout=10s -c idle_in_transaction_session_timeout=15s" });
    pool.on("error", () => console.error("Idle futures database connection lost"));
    return createFuturesStoreFromPool(mode,pool,user);
}

// Trusted fixed pool injection for staged split composition. The optional
// exact statement map is supplied by the dedicated role adapter, never
// request data. Legacy construction retains the original statements.
export function createFuturesStoreFromPool(mode:FuturesMode,pool:pg.Pool,user:string,statements?:Readonly<Record<string,string>>,verify?:()=>Promise<unknown>){
    const database="ta_"+mode.toLowerCase();
    async function attempt<T>(scope: AccountScope, cut: number, work: (client: PoolClient) => Promise<T>,continuous=false): Promise<T> {
        const context = [scope.tenantId, scope.accountId, scope.memberId];
        if (!context.every(value => UUID.test(value)) || !Number.isSafeInteger(cut) || cut < 1)
            throw Error("Invalid futures scope or clock");
        await verify?.();
        const client = await pool.connect();
        let discard = false;
        try {
            // Continuous operations explicitly lock the parent authorization,
            // child lease and wallet. Wallets share immutable terms, and using
            // SSI on each cut would make independent bots contend on FK pages.
            await client.query(continuous?"begin isolation level read committed":"begin isolation level serializable");
            const binding = await client.query(
                "select 1 from ta.environment where mode=$1 and current_database()=$2 and current_user=$3 and session_user=current_user",
                [mode, database, user]);
            if (binding.rowCount !== 1) throw Error("Futures binding mismatch");
            await client.query("select set_config('ta.tenant_id',$1,true),set_config('ta.account_id',$2,true),set_config('ta.member_id',$3,true)", context);
            const result = await work(client);
            if ((await client.query("commit")).command !== "COMMIT") throw Error("Futures transaction aborted");
            return result;
        } catch (error) {
            try { await client.query("rollback"); } catch { discard = true; }
            throw error;
        } finally {
            client.release(discard);
        }
    }
    async function transact<T>(scope: AccountScope, cut: number, work: (client: PoolClient) => Promise<T>, continuous=false): Promise<T> {
        for (let retries = 0; ; retries++) {
            try {
                return await attempt<T>(scope, cut, work,continuous);
            } catch (error) {
                // Only an explicit serialization failure establishes rollback.
                // Never retry transport loss or an ambiguous COMMIT automatically.
                if (error?.code !== "40001" || retries >= (continuous?5:2)) throw error;
                if(continuous)await delay(5*2**retries+Math.floor(Math.random()*17));
            }
        }
    }
    async function query<T>(client: PoolClient, statement: string, bind: readonly unknown[]): Promise<T> {
        const approved=statements?Object.hasOwn(statements,statement)?statements[statement]:undefined:statement;
        if(!approved)throw Object.assign(Error("API operation unavailable"),{code:"42501"});
        return (await client.query<{ value: T }>(approved, [...bind])).rows[0]!.value;
    }

    function execute<T>(scope: AccountScope, cut: number, [statement, bind]: Query) {
        return transact<T>(scope, cut, client => query<T>(client, statement, bind));
    }

    return {
        close: () => pool.end(),
        read: (scope: AccountScope, cut: number) => execute<Projection>(scope, cut, ["select ta.linear_read($1) as value", [cut]]),
        step<S, M, D, R>(scope: AccountScope, id: string, event: { at: number }, expected: number,
            work: (start: RunStart<S, M>, gate: RunGate) => Promise<{ next: S; decision: D | null; result: R }>,lease?:{worker:string;epoch:string}): Promise<R> {
            if (!UUID.test(id) || !Number.isSafeInteger(expected) || expected < 0) throw Error("Invalid strategy event identity");
            return transact(scope, event.at, async client => {
                const workerFence=statements?.["select ta.continuous_fence($1,$2)"];
                if(workerFence&&(!lease||workerFence!=="select ta.worker_continuous_fence($1,$2)"))throw Object.assign(Error("Worker lease unavailable"),{code:"42501"});
                if(lease){
                    if(statements&&workerFence!=="select ta.worker_continuous_fence($1,$2)")throw Object.assign(Error("API worker lease unavailable"),{code:"42501"});
                    await client.query(workerFence??"select ta.continuous_fence($1,$2)",[lease.worker,lease.epoch]);
                }
                const start = await query<RunStart<S, M> | { duplicate: true; result: R }>(client,
                    "select ta.linear_run_start($1,$2,$3) as value", [id, JSON.stringify(event), expected]);
                if (start.duplicate === true) return start.result;
                let live = true, outstanding = false, failed = false;
                const gate: RunGate = async <T>(op: RunOp, commandId: string, payload: object) => {
                    if (!live || outstanding || !UUID.test(commandId)) throw Error("Invalid strategy transaction use");
                    outstanding = true;
                    try {
                        return await query<T>(client, "select ta.linear_run_action($1,$2,$3,$4) as value",
                            [id, op, commandId, JSON.stringify(payload)]);
                    } catch (error) {
                        failed = true;
                        throw error;
                    } finally { outstanding = false; }
                };
                try {
                    const { next, decision, result } = await work(start as RunStart<S, M>, gate);
                    if (outstanding || failed) throw Error("Incomplete strategy transaction");
                    return await query<R>(client, "select ta.linear_run_finish($1,$2,$3,$4) as value",
                        [id, JSON.stringify(next), decision === null ? null : JSON.stringify(decision), JSON.stringify(result)]);
                } finally { live = false; }
            },Boolean(lease));
        },
        projectNotices(scope:AccountScope,sources:string[]){
            if(mode!=="PAPER")throw Error("PAPER required");
            return transact(scope,1,async client=>{
                await client.query("set local lock_timeout='200ms'");
                await client.query("set local statement_timeout='2s'");
                await client.query("select ta.notice_project($1)",[JSON.stringify(sources)]);
            },true);
        },
        inbox(scope:AccountScope,sources:string[],request:object){
            if(mode!=="PAPER")throw Error("PAPER required");
            return transact(scope,1,client=>query(client,"select ta.notification_inbox($1,$2) as value",
                [JSON.stringify(sources),JSON.stringify(request)]),true);
        },
        marketSettings<T>(scope:AccountScope,action:"list"|"enable"|"pause"|"disable",payload:object={}){
            if(mode!=="PAPER")throw Error("PAPER required");
            return transact<T>(scope,1,client=>query<T>(client,"select ta.market_scan_settings($1,$2) as value",[action,JSON.stringify(payload)]),true);
        },
        labReplay<T>(scope:AccountScope,op:"claim"|"commit"|"fail"|"read",payload:object={}){
            if(mode!=="PAPER")throw Error("PAPER required");
            return transact<T>(scope,1,async client=>{
                await client.query("set local lock_timeout='200ms'");
                await client.query("set local statement_timeout='4s'");
                return query<T>(client,"select ta.lab_pick_scan($1,$2) as value",[op,JSON.stringify(payload)]);
            },true);
        },
        marketPicks<T>(scope:AccountScope,op:"claim"|"commit"|"valid"|"read",payload:object={}){
            if(mode!=="PAPER")throw Error("PAPER required");
            return transact<T>(scope,1,client=>query<T>(client,"select ta.market_picks($1,$2) as value",[op,JSON.stringify(payload)]),true);
        },
        pickCommand<T>(scope:AccountScope,id:string,op:string,payload:unknown={}){
            if(mode!=="PAPER")throw Error("PAPER required");
            return transact<T>(scope,1,client=>query<T>(client,"select ta.expert_pick_command($1,$2,$3) as value",[id,op,JSON.stringify(payload)]),true);
        },
        picks<T>(scope:AccountScope,op:string,payload:unknown={}){
            if(mode!=="PAPER")throw Error("PAPER required");
            return transact<T>(scope,1,client=>query<T>(client,"select ta.expert_picks($1,$2) as value",[op,JSON.stringify(payload)]),true);
        },
        paperBroker<T>(scope:AccountScope){
            if(mode!=="PAPER")throw Error("PAPER required");
            return transact<T>(scope,1,client=>query<T>(client,"select ta.paper_broker_read() as value",[]),true);
        },
        workerBroker<T>(scope:AccountScope,lease:{worker:string;epoch:string}){
            if(mode!=="PAPER"||statements?.["select ta.worker_continuous_broker($1,$2) as value"]!=="select ta.worker_continuous_broker($1,$2) as value")
                throw Object.assign(Error("Worker broker proof unavailable"),{code:"42501"});
            return transact<T>(scope,1,client=>query<T>(client,"select ta.worker_continuous_broker($1,$2) as value",[lease.worker,lease.epoch]),true);
        },
        dashboard<T>(scope:AccountScope,op:"snapshot"|"command",id:string|null,payload:object={}) {
            if(mode!=="PAPER")throw Error("PAPER required");
            return transact<T>(scope,1,client=>query<T>(client,"select ta.bot_dashboard($1,$2,$3) as value",
                [op,id,JSON.stringify(payload)]),true);
        },
        continuous<T>(scope:AccountScope,op:string,id:string|null,worker:string|null,payload:object={}) {
            return transact<T>(scope,1,client=>query<T>(client,"select ta.continuous_control($1,$2,$3,$4) as value",
                [op,id,worker,JSON.stringify(payload)]),true);
        },
        api<T>(scope:AccountScope, op:string, id:string|null, payload:object={}) {
            return transact<T>(scope,1,client=>query<T>(client,"select ta.futures_api($1,$2,$3) as value",
                [op,id,JSON.stringify(payload)]));
        },
        apply(scope: AccountScope, id: string, cut: number, command: Command) {
            if (!UUID.test(id)) throw Error("Invalid futures operation identity");
            return execute<Receipt>(scope, cut, ["select ta.linear_apply($1,$2,$3,$4) as value",
                [command.op, id, cut, JSON.stringify(command.payload)]]);
        },
    };
}
