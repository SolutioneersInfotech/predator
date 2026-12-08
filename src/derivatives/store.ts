import pg from "pg";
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

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
type Query =
    | ["select ta.linear_read($1) as value", readonly [number]]
    | ["select ta.linear_apply($1,$2,$3,$4) as value", readonly [Command["op"], string, number, string]];

export function createFuturesStore(mode: FuturesMode, env: NodeJS.ProcessEnv, connections = 2) {
    if (mode !== "PAPER" && mode !== "BACKTEST") throw Error("Unsupported futures mode");
    const port = Number(env.B03_PORT);
    const password = env["B12_LINEAR_" + mode + "_PASSWORD"];
    if (env.B03_HOST !== "127.0.0.1" || !/^\d+$/.test(env.B03_PORT ?? "") ||
        port < 1 || port > 65535 || !password || !Number.isInteger(connections) || connections < 1 || connections > 4)
        throw Error("Invalid local futures binding");
    const database = "ta_" + mode.toLowerCase();
    const user = database + "_linear";
    const pool = new pg.Pool({ host: "127.0.0.1", port, database, user, password, ssl: false, max: connections,
        connectionTimeoutMillis: 4000, idleTimeoutMillis: 15000,
        options: "-c search_path=pg_catalog -c statement_timeout=10s -c idle_in_transaction_session_timeout=15s" });
    pool.on("error", () => console.error("Idle futures database connection lost"));

    async function attempt<T>(scope: AccountScope, cut: number, [statement, parameters]: Query): Promise<T> {
        const context = [scope.tenantId, scope.accountId, scope.memberId];
        if (!context.every(value => UUID.test(value)) || !Number.isSafeInteger(cut) || cut < 1)
            throw Error("Invalid futures scope or clock");
        const client = await pool.connect();
        let discard = false;
        try {
            await client.query("begin isolation level serializable");
            const binding = await client.query(
                "select 1 from ta.environment where mode=$1 and current_database()=$2 and current_user=$3 and session_user=current_user",
                [mode, database, user]);
            if (binding.rowCount !== 1) throw Error("Futures binding mismatch");
            await client.query("select set_config('ta.tenant_id',$1,true),set_config('ta.account_id',$2,true),set_config('ta.member_id',$3,true)", context);
            const result = (await client.query<{ value: T }>(statement, [...parameters])).rows[0]!.value;
            if ((await client.query("commit")).command !== "COMMIT") throw Error("Futures transaction aborted");
            return result;
        } catch (error) {
            try { await client.query("rollback"); } catch { discard = true; }
            throw error;
        } finally {
            client.release(discard);
        }
    }
    async function transact<T>(scope: AccountScope, cut: number, query: Query): Promise<T> {
        for (let retries = 0; ; retries++) {
            try {
                return await attempt<T>(scope, cut, query);
            } catch (error) {
                // Only an explicit serialization failure establishes rollback.
                // Never retry transport loss or an ambiguous COMMIT automatically.
                if (error?.code !== "40001" || retries >= 2) throw error;
            }
        }
    }
    return {
        close: () => pool.end(),
        read: (scope: AccountScope, cut: number) => transact<Projection>(scope, cut, ["select ta.linear_read($1) as value", [cut]]),
        apply(scope: AccountScope, id: string, cut: number, command: Command) {
            if (!UUID.test(id)) throw Error("Invalid futures operation identity");
            return transact<Receipt>(scope, cut, ["select ta.linear_apply($1,$2,$3,$4) as value",
                [command.op, id, cut, JSON.stringify(command.payload)]]);
        },
    };
}
