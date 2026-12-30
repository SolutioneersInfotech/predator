import {createHash} from "node:crypto";
import type {CompiledStrategy} from "./registry.js";
import type {TrendState} from "./trendRider.js";
import type {Evaluation, Outcome, RunScope} from "./types.js";

const stateVersion = "cr01-state.1";

function canonical(value: unknown): string {
    if (value === null || typeof value !== "object") {
        if (typeof value === "number" && !Number.isSafeInteger(value)) throw new Error("Invalid snapshot number");
        const encoded = JSON.stringify(value);
        if (encoded === undefined) throw new Error("Invalid snapshot value");
        return encoded;
    }
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    if (Object.getPrototypeOf(value) !== Object.prototype) throw new Error("Invalid snapshot object");
    const object = value as Record<string,unknown>;
    return "{" + Object.keys(object).sort().map(key => JSON.stringify(key) + ":" + canonical(object[key])).join(",") + "}";
}

function hash(value: unknown): string {
    return createHash("sha256").update(canonical(value)).digest("hex");
}

function verifyScope(scope: RunScope) {
    const {tenantId,accountId,botId,runId,mode} = scope;
    if ((mode !== "PAPER" && mode !== "BACKTEST") ||
        [tenantId,accountId,botId,runId].some(value => typeof value !== "string" ||
            !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)))
        throw new Error("Invalid strategy run scope");
    return Object.freeze({tenantId,accountId,botId,runId,mode});
}

export function strategyDecisionId(scope: RunScope, closesAt: number): string {
    return hash([verifyScope(scope),closesAt]);
}

export type Decision = Readonly<{
    id: string; inputHash: string; configHash: string;
    closesAt: number; asOf: number; outcome: Outcome;
}>;
export type Checkpoint = Readonly<{
    schema: typeof stateVersion; runKey: string; state: TrendState; lastDecisionId: string; digest: string;
}>;

function verifyCheckpoint(value: Checkpoint, runKey: string) {
    const {digest,...payload} = value;
    if (payload.schema !== stateVersion || payload.runKey !== runKey || hash(payload) !== digest)
        throw new Error("Incompatible strategy checkpoint");
    return payload.state;
}

// Implement with a scope-authorized atomic compare-and-set (or one scoped
// serializable transaction). An existing decision is immutable. On conflict
// no checkpoint may be written. Only the trusted caller can construct scope.
export interface DecisionStore {
    read(scope: RunScope, closesAt: number): Promise<Readonly<{
        prior: Checkpoint | null; committed: Decision | null;
    }>>;
    reportConflict?(scope:RunScope,cut:number,inputHash:string,configHash:string):Promise<void>;
    append(scope: RunScope, expectedDigest: string | null, decision: Decision, next: Checkpoint):
        Promise<"committed" | "conflict">;
}

export function createStrategyRun(strategy: CompiledStrategy, requestedScope: RunScope) {
    const scope = verifyScope(requestedScope);
    const configHash = hash([strategy.key,strategy.params,strategy.featurePlan]);
    const runKey = hash([scope,configHash]);
    function evaluate(input: Evaluation, prior: Checkpoint | null) {
        const inputHash = hash(input);
        const state = prior ? verifyCheckpoint(prior,runKey) : strategy.initialState();
        const {state:next,outcome} = strategy.evaluate(input,state);
        const {closesAt,asOf} = input.cut;
        const decision: Decision = {id:strategyDecisionId(scope,closesAt),inputHash,configHash,closesAt,asOf,outcome};
        const body = {schema:stateVersion,runKey,state:next,lastDecisionId:decision.id} as const;
        const checkpoint: Checkpoint = {...body,digest:hash(body)};
        return {decision,checkpoint};
    }

    return {
        evaluate,
        async commit(input: Evaluation, store: DecisionStore) {
            // Freeze the asynchronous boundary against caller-side mutation.
            const snapshot = structuredClone(input);
            const inputHash = hash(snapshot);
            const read = () => store.read(scope,snapshot.cut.closesAt);
            async function priorOutcome(committed: Decision) {
                if (committed.configHash !== configHash || committed.inputHash !== inputHash) {
                    await store.reportConflict?.(scope,snapshot.cut.closesAt,inputHash,configHash);
                    return {kind:"conflict",decision:committed} as const;
                }
                return {kind:"duplicate",decision:committed} as const;
            }
            const {prior,committed} = await read();
            if (committed) return priorOutcome(committed);
            const {decision,checkpoint} = evaluate(snapshot,prior);
            const status = await store.append(scope,prior?.digest ?? null,decision,checkpoint);
            if (status === "committed") return {kind:status,decision} as const;
            const winner = (await read()).committed;
            return winner ? priorOutcome(winner) : {kind:"retry"} as const;
        },
    };
}
