import {decimal, format, SCALE} from "../quantitative/decimal.js";
import {algorithm, dailyCrypto} from "../quantitative/trendFeatures.js";
import {day, syntheticSpot} from "../marketData/syntheticSpot.js";
import type {CapitalFacts, Evaluation, Outcome, StrategyCut} from "./types.js";

export const trendVersion = "CR-01@1";
const maxLots = 2n ** 63n - 1n;
const fields = ["fast", "slow", "momentum", "volatility", "targetVol", "capWeight", "lossFraction",
    "initialATR", "trailingATR", "maxAgeBars", "ttlMs"] as const;
type Parameter = typeof fields[number];
type Params = Readonly<Record<"fast" | "slow" | "momentum" | "volatility" | "maxAgeBars" | "ttlMs", number> &
    Record<"targetVol" | "capWeight" | "lossFraction" | "initialATR" | "trailingATR", string>>;

const min = (a: bigint, b: bigint) => a < b ? a : b;
const integer = (value: unknown, low: number, high: number): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= low && value <= high;
const positiveTime = (value: unknown): value is number => integer(value,0,8_000_000_000_000_000);
const id = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(value);

function boundedDecimal(value: unknown, lo: string, hi: string): string {
    if (typeof value !== "string") throw new Error("Strategy decimal required");
    const amount = decimal(value);
    if (amount < decimal(lo) || amount > decimal(hi)) throw new Error("Strategy parameter out of range");
    return format(amount);
}

export function parameters(value: unknown): Params {
    if (!value || typeof value !== "object" || Object.keys(value).length !== fields.length ||
        !fields.every(key => Object.hasOwn(value,key)))
        throw new Error("Unexpected strategy parameters");
    const input = value as Record<Parameter, unknown>;
    const {fast, slow, momentum, volatility, maxAgeBars, ttlMs} = input;
    if (!integer(fast,10,50) || !integer(slow,40,200) || fast >= slow ||
        !integer(momentum,20,120) || !integer(volatility,20,60) ||
        !integer(maxAgeBars,1,250) || !integer(ttlMs,1,day))
        throw new Error("Strategy parameter out of range");
    return Object.freeze({fast,slow,momentum,volatility,maxAgeBars,ttlMs,
        targetVol: boundedDecimal(input.targetVol,"0.05","0.15"),
        capWeight: boundedDecimal(input.capWeight,"0.000000000000000001","1"),
        lossFraction: boundedDecimal(input.lossFraction,"0.000000000000000001","0.02"),
        initialATR: boundedDecimal(input.initialATR,"1","5"),
        trailingATR: boundedDecimal(input.trailingATR,"1","8"),
    });
}

export type TrendState = Readonly<{
    closesAt: number | null;
    asOf: number | null;
    opening: Readonly<{id:string; filledAt:number; age:number; exitRequested:boolean}> | null;
    eligibleCloses: readonly number[];
    lastExitId: string | null;
    lastExitAt: number | null;
    rearm: boolean;
}>;

export function initialState(): TrendState {
    return {closesAt:null,asOf:null,opening:null,eligibleCloses:[],lastExitId:null,lastExitAt:null,rearm:false};
}

function factTimes(availableAt: number, asOf: number) {
    return positiveTime(availableAt) && availableAt <= asOf;
}

export function validateCut(cut: StrategyCut, previous: TrendState) {
    if (!positiveTime(cut.opensAt) || !positiveTime(cut.closesAt) || !positiveTime(cut.asOf) ||
        cut.opensAt % day !== 0 || cut.closesAt - cut.opensAt !== day || cut.asOf < cut.closesAt ||
        (previous.closesAt !== null && previous.closesAt !== cut.opensAt) ||
        (previous.asOf !== null && cut.asOf < previous.asOf) ||
        (cut.kind !== "closed" && cut.kind !== "gap"))
        throw new Error("Invalid closed-cut sequence");
    if (cut.kind === "closed" && (!integer(cut.revision,1,32) ||
        !factTimes(cut.availableAt,cut.asOf) || cut.availableAt < cut.closesAt))
        throw new Error("Cut revision unavailable");
}

// All operands are scaled integers. Both caps remain rational until the
// final BigInt quotients, which floor the positive whole-lot quantities.
function size(p: Params, f: CapitalFacts, atr: bigint, laggedVol: bigint) {
    const equity = decimal(f.equity), budget = decimal(f.botBudget), gross = decimal(f.lotGross);
    const cost = decimal(f.roundTripLossAllowance), fx = decimal(f.fx), ask = decimal(f.executableAsk);
    const tick = decimal(syntheticSpot.tick);
    const perPoint = decimal(syntheticSpot.lotStep) * decimal(syntheticSpot.multiplier) / SCALE;
    if (equity <= 0n || budget < 0n || gross <= 0n || cost < 0n || fx <= 0n || ask <= 0n ||
        ask % tick !== 0n || atr <= 0n || laggedVol <= 0n ||
        (f.policyCurrency === "USD" && fx !== SCALE) ||
        gross * SCALE ** 2n < ask * perPoint * fx)
        throw new Error("Invalid sizing facts");

    const cap = decimal(p.capWeight), target = decimal(p.targetVol);
    const [num, den] = cap * laggedVol <= target * SCALE ? [cap, SCALE] : [target, laggedVol];
    const allocation = min(budget * den, equity * num) / (gross * den);
    const modeledLoss = decimal(p.initialATR) * atr * perPoint * fx + cost * SCALE ** 3n;
    const loss = decimal(p.lossFraction) * equity * SCALE ** 2n / modeledLoss;
    const lots = min(allocation, loss);
    if (lots > maxLots) throw new Error("Whole-lot range exceeded");
    return lots;
}

export function definition(raw: unknown) {
    const params = parameters(raw);
    const featurePlan = Object.freeze({...dailyCrypto, fast:params.fast, slow:params.slow,
        momentum:params.momentum,volatility:params.volatility});
    return Object.freeze({key:trendVersion,params,featurePlan,initialState,
        evaluate(snapshot: Evaluation, previous: TrendState): Readonly<{state:TrendState; outcome:Outcome}> {
            const {cut,attribution,capital} = snapshot;
            validateCut(cut,previous);
            const state = {...previous,closesAt:cut.closesAt,asOf:cut.asOf};
            const no = (reason: Extract<Outcome,{kind:"NO_TRADE"}>["reason"]) =>
                ({state,outcome:{kind:"NO_TRADE",reason} as const});

            if (cut.specId !== syntheticSpot.specId || cut.specRevision !== 1 ||
                cut.featureVersion !== algorithm || !/^[0-9a-f]{64}$/.test(cut.featureKey))
                return no("unsupported");
            if (snapshot.entitled !== true) return no("unavailable");
            const ageAt = (filledAt: number) => state.eligibleCloses.filter(close => close > filledAt).length;
            if (cut.kind === "closed") {
                state.eligibleCloses = [...state.eligibleCloses,cut.closesAt].slice(-params.maxAgeBars);
                if (state.opening) state.opening = {...state.opening,age:ageAt(state.opening.filledAt)};
            }
            if (!attribution || !factTimes(attribution.availableAt,cut.asOf)) return no("unavailable");
            if (!positiveTime(attribution.validUntil) || attribution.validUntil <= attribution.availableAt)
                return no("invalid");
            if (cut.asOf >= attribution.validUntil) return no("stale");
            if (typeof attribution.signedLots !== "string" || !/^-?(0|[1-9][0-9]{0,18})$/.test(attribution.signedLots) ||
                !["none","pending","unknown"].includes(attribution.working))
                return no("invalid");
            const lots = BigInt(attribution.signedLots);
            if (lots < 0n) return no("unsupported");
            if (lots > maxLots) return no("invalid");

            const {opening,lastExit} = attribution;
            const old = state.opening;
            if (lastExit) {
                if (!id(lastExit.id) || !["protective_stop","expiry","strategy"].includes(lastExit.reason) ||
                    !factTimes(lastExit.availableAt,attribution.availableAt) ||
                    !factTimes(lastExit.occurredAt,lastExit.availableAt)) return no("invalid");
                if (state.lastExitAt !== null && (lastExit.id === state.lastExitId ?
                    lastExit.availableAt !== state.lastExitAt : lastExit.availableAt <= state.lastExitAt))
                    return no("invalid");
            }
            if (lots !== 0n) {
                if (!opening || !id(opening.id) || !factTimes(opening.filledAt,attribution.availableAt))
                    return no("invalid");
                if (old?.id === opening.id && old.filledAt !== opening.filledAt) return no("invalid");
                if (old && old.id !== opening.id && (!lastExit || lastExit.occurredAt <= old.filledAt ||
                    lastExit.occurredAt > opening.filledAt)) return no("invalid");
            } else if (opening !== null) return no("invalid");

            // Apply attribution changes only after all the facts pass validation.
            state.opening = opening ? {id:opening.id,filledAt:opening.filledAt,age:ageAt(opening.filledAt),
                exitRequested:old?.id === opening.id ? old.exitRequested : false} : null;
            if (lastExit && lastExit.id !== state.lastExitId) {
                state.lastExitId = lastExit.id;
                state.lastExitAt = lastExit.availableAt;
                if (lastExit.reason === "protective_stop" || lastExit.reason === "expiry") state.rearm = true;
            }
            if (cut.kind === "gap") return no("gap");
            if (attribution.working !== "none") return no("working_order");
            if (!integer(snapshot.signalAgeMs,1,day)) return no("unavailable");
            const deadline = Math.min(cut.closesAt + Math.min(params.ttlMs,snapshot.signalAgeMs),attribution.validUntil);
            if (cut.asOf >= deadline) return no("stale");

            function exit(reason: "age" | "reversal" | "regime_exit") {
                state.opening = {...state.opening!,exitRequested:true};
                return {state,outcome:{kind:"TARGET",signedLots:"0",reason,expiresAt:deadline} as const};
            }
            if (state.opening?.exitRequested) return no("exit_requested");
            if (state.opening && state.opening.age >= params.maxAgeBars) return exit("age");

            const {features,regime} = cut.output ?? {};
            if (!features || !regime || !["trend","range","uncertain"].includes(regime.direction) ||
                !["high","normal","low","uncertain"].includes(regime.volatility) ||
                !["eligible","warming","missing","transition"].includes(regime.quality))
                return no("invalid");
            const required = [features.momentumLog,features.emaFast,features.emaSlow,features.atr,features.laggedVol];
            if (required.some(x => !x || (x.kind !== "known" && x.kind !== "missing"))) return no("invalid");
            if (regime.quality === "missing" || required.some(x => x.kind === "missing" && x.reason === "gap"))
                return no("gap");
            if (regime.quality === "warming" || required.some(x => x.kind === "missing")) return no("warmup");
            let direction: number;
            let atr: bigint;
            let laggedVol: bigint;
            try {
                const [momentum,fast,slow,range,vol] = required.map(x => decimal("value" in x ? x.value : ""));
                if (fast <= 0n || slow <= 0n || range < 0n || vol < 0n) return no("invalid");
                direction = momentum > 0n && fast > slow ? 1 : momentum < 0n && fast < slow ? -1 : 0;
                atr = range;
                laggedVol = vol;
            } catch { return no("invalid"); }

            if (state.opening) {
                if (direction !== 1) return exit("reversal");
                return regime.direction !== "trend" ? exit("regime_exit") : no("hold");
            }
            if (state.rearm) {
                if (state.lastExitAt !== null && state.lastExitAt <= cut.opensAt &&
                    (direction !== 1 || regime.direction !== "trend")) state.rearm = false;
                return no("rearm");
            }
            if (direction === -1) return no("unsupported");
            if (!direction) return no("no_signal");
            if (regime.direction !== "trend" || regime.quality !== "eligible" || regime.volatility === "uncertain")
                return no("regime");
            if (!capital || !factTimes(capital.availableAt,cut.asOf) ||
                !positiveTime(capital.validUntil) || capital.validUntil <= capital.availableAt)
                return no("unavailable");
            const expiresAt = Math.min(deadline,capital.validUntil);
            if (cut.asOf >= expiresAt) return no("stale");
            try {
                if (typeof capital.policyCurrency !== "string" || !/^[A-Z]{3}$/.test(capital.policyCurrency))
                    return no("invalid");
                const requested = size(params,capital,atr,laggedVol);
                if (!requested) return no("below_lot");
                return {state,outcome:{kind:"TARGET",signedLots:requested.toString(),reason:"entry",expiresAt,
                    protect:{policy:"cr01.atr.1",specId:syntheticSpot.specId,specRevision:1,
                        priceBasis:"synthetic_spot_quote",tick:syntheticSpot.tick,atr:format(atr),
                        initialATR:params.initialATR,trailingATR:params.trailingATR}}};
            } catch { return no("invalid"); }
        },
    });
}
