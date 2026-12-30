import { createHash } from "node:crypto";
import { abs, decimal, format, logRatio, round, SCALE, sqrt } from "./decimal.js";

export const algorithm = "TA.std.1";
export const dailyCrypto = {
    fast: 10, slow: 40, momentum: 20, volatility: 20, annualObservations: "365",
    wilder: 14, efficiency: 10, channel: 20, rank: 60,
} as const;
export type FeatureParameters = { -readonly [K in keyof typeof dailyCrypto]:
    typeof dailyCrypto[K] extends number ? number : string };

type Price = { high: bigint; low: bigint; close: bigint };
export type ClosedInput = {
    opensAt: number; closesAt: number; availableAt: number;
    high: string; low: string; close: string;
};
type Smoother = { count: number; sum: bigint; value: bigint | null };
type Direction = "trend" | "range" | "uncertain";
type Volatility = "low" | "normal" | "high" | "uncertain";

function smoother(): Smoother {
    return { count: 0, sum: 0n, value: null };
}

function smooth(state: Smoother, input: bigint, period: number, ema = false): bigint | null {
    const n = BigInt(period);
    if (state.value === null) {
        state.sum += input;
        if (++state.count === period) state.value = round(state.sum, n);
    } else {
        state.value = round((n - 1n) * state.value + (ema ? 2n * input : input), ema ? n + 1n : n);
    }
    return state.value;
}

function windowPush<T>(values: T[], value: T, length: number): T | undefined {
    values.push(value);
    return values.length > length ? values.shift() : undefined;
}

export function midrank(prior: readonly bigint[], current: bigint): bigint {
    const score = prior.reduce((total, value) => total + (value < current ? 2n : value === current ? 1n : 0n), 0n);
    return round(score * SCALE, 2n * BigInt(prior.length));
}

function seed(lastEnd: number | null = null) {
    return {
        lastEnd, prices: [] as Price[], returns: [] as bigint[], total: 0n, squares: 0n,
        priorVol: [] as bigint[], laggedVol: null as bigint | null,
        fast: smoother(), slow: smoother(), atr: smoother(), plus: smoother(), minus: smoother(), adx: smoother(),
        direction: "uncertain" as Direction, vol: "uncertain" as Volatility,
        vote: "uncertain" as Direction, streak: 0,
    };
}

type State = ReturnType<typeof seed>;

function classify(state: State, adx: bigint | null, efficiency: bigint | null, rank: bigint | null, hasChannel: boolean) {
    if (!hasChannel || adx === null || efficiency === null || rank === null) {
        state.direction = state.vote = state.vol = "uncertain";
        state.streak = 0;
        return "warming";
    }
    const above = (a: string, e: string) => adx >= decimal(a) && efficiency >= decimal(e);
    const below = (a: string, e: string) => adx <= decimal(a) && efficiency <= decimal(e);
    const vote = above("25", "0.4") ? "trend" : below("20", "0.3") ? "range" : "uncertain";
    state.streak = vote === "uncertain" ? 0 : vote === state.vote ? Math.min(state.streak + 1, 2) : 1;
    state.vote = vote;
    const retain = state.direction === "trend" ? above("22", "0.35") :
        state.direction === "range" && below("23", "0.35");
    state.direction = state.streak === 2 ? vote : retain ? state.direction : "uncertain";

    if (rank >= decimal("0.8")) state.vol = "high";
    else if (rank <= decimal("0.2")) state.vol = "low";
    else if (!(state.vol === "high" && rank > decimal("0.7")) &&
             !(state.vol === "low" && rank < decimal("0.3"))) state.vol = "normal";
    return state.direction === "uncertain" ? "transition" : "eligible";
}

type Reason = "warmup" | "gap";
type Result = { kind: "known"; value: string } | { kind: "missing"; reason: Reason };
const names = ["emaFast", "emaSlow", "trueRange", "atr", "dx", "adx", "momentumLog",
    "barLog", "realizedVol", "laggedVol", "efficiency", "priorHigh", "priorLow", "volPercentile"] as const;
type Values = Record<typeof names[number], Result>;
function values(raw: readonly (bigint | null)[], missing: Reason): Values {
    return Object.fromEntries(names.map((name, index) => [name, raw[index] == null ?
        { kind: "missing", reason: missing } : { kind: "known", value: format(raw[index]!) }])) as Values;
}

function hash(text: string) {
    return createHash("sha256").update(text).digest("hex");
}

function encode(state: State): string {
    return JSON.stringify(state, (_, value) => typeof value === "bigint" ? [value.toString()] : value);
}

export function createTrendFeatures(inputKey: string, intervalMs: number, params: FeatureParameters = dailyCrypto) {
    const p = { ...dailyCrypto, ...params };
    const annual = decimal(p.annualObservations);
    const periods = [p.fast, p.slow, p.momentum, p.volatility, p.wilder, p.efficiency, p.channel, p.rank];
    if (!inputKey || !Number.isSafeInteger(intervalMs) || intervalMs <= 0 ||
        periods.some(n => !Number.isInteger(n) || n < 2 || n > 256) || p.fast >= p.slow || annual <= 0n)
        throw new Error("Invalid feature configuration");
    const key = hash(JSON.stringify([algorithm, inputKey, intervalMs, periods, format(annual)]));
    const historyLength = Math.max(p.momentum, p.efficiency, p.channel);
    let state = seed();

    return {
        key,
        gap(closesAt: number) {
            if (!Number.isSafeInteger(closesAt) || closesAt % intervalMs !== 0 ||
                (state.lastEnd !== null && closesAt !== state.lastEnd + intervalMs))
                throw new Error("Invalid gap cut");
            state = seed(closesAt);
            return {
                features: values([], "gap"),
                regime: { direction: state.direction, volatility: state.vol, breakout: null, streak: 0, quality: "missing" as const },
            };
        },
        advance(bar: ClosedInput, asOf: number) {
            const { opensAt, closesAt, availableAt } = bar;
            if (![opensAt, closesAt, availableAt, asOf].every(Number.isSafeInteger) ||
                opensAt % intervalMs !== 0 || closesAt - opensAt !== intervalMs ||
                availableAt < closesAt || availableAt > asOf ||
                (state.lastEnd !== null && opensAt !== state.lastEnd))
                throw new Error("Ineligible feature input");
            const current = { high: decimal(bar.high), low: decimal(bar.low), close: decimal(bar.close) };
            if (current.low <= 0n || current.close < current.low || current.close > current.high)
                throw new Error("Invalid spot price");
            const next = structuredClone(state);
            const previous = next.prices.at(-1);
            const priorMomentum = next.prices.at(-p.momentum);
            const priorEfficiency = next.prices.slice(-p.efficiency);
            const channel = next.prices.slice(-p.channel);
            let tr = current.high - current.low;
            let plus = 0n, minus = 0n;
            if (previous) {
                for (const distance of [abs(current.high - previous.close), abs(current.low - previous.close)])
                    if (distance > tr) tr = distance;
                const up = current.high - previous.high;
                const down = previous.low - current.low;
                if (up > 0n && up > down) plus = up;
                if (down > 0n && down > up) minus = down;
            }

            const atr = smooth(next.atr, tr, p.wilder);
            const up = smooth(next.plus, plus, p.wilder);
            const down = smooth(next.minus, minus, p.wilder);
            const dx = up === null || down === null ? null :
                up + down === 0n ? 0n : round(100n * SCALE * abs(up - down), up + down);
            const adx = dx === null ? null : smooth(next.adx, dx, p.wilder);
            const fast = smooth(next.fast, current.close, p.fast, true);
            const slow = smooth(next.slow, current.close, p.slow, true);
            const momentum = priorMomentum ? logRatio(current.close, priorMomentum.close) : null;
            const change = previous ? logRatio(current.close, previous.close) : null;
            let vol: bigint | null = null;
            if (change !== null) {
                const old = windowPush(next.returns, change, p.volatility) ?? 0n;
                next.total += change - old;
                next.squares += change * change - old * old;
                const n = BigInt(p.volatility);
                if (next.returns.length === p.volatility)
                    vol = sqrt(annual * (n * next.squares - next.total ** 2n), SCALE * n * (n - 1n));
            }

            const lagged = next.laggedVol;
            const rank = vol !== null && next.priorVol.length === p.rank ? midrank(next.priorVol, vol) : null;
            if (vol !== null) windowPush(next.priorVol, vol, p.rank);
            next.laggedVol = vol;
            let efficiency: bigint | null = null;
            if (priorEfficiency.length === p.efficiency) {
                let last = priorEfficiency[0].close;
                let path = 0n;
                for (const price of [...priorEfficiency.slice(1), current]) {
                    path += abs(price.close - last);
                    last = price.close;
                }
                efficiency = path === 0n ? 0n : round(abs(current.close - priorEfficiency[0].close) * SCALE, path);
            }
            const high = channel.length < p.channel ? null :
                channel.reduce((max, price) => price.high > max ? price.high : max, channel[0].high);
            const low = channel.length < p.channel ? null :
                channel.reduce((min, price) => price.low < min ? price.low : min, channel[0].low);
            const quality = classify(next, adx, efficiency, rank, high !== null && low !== null);
            const features = values([fast, slow, tr, atr, dx, adx, momentum, change, vol, lagged,
                efficiency, high, low, rank], "warmup");
            windowPush(next.prices, current, historyLength);
            next.lastEnd = closesAt;
            state = next;
            const breakout = high === null || low === null ? null : current.close > high ? 1 : current.close < low ? -1 : 0;
            return { features, regime: { direction: next.direction, volatility: next.vol, breakout, streak: next.streak, quality } };
        },
        snapshot() {
            const body = encode(state);
            return JSON.stringify({ key, digest: hash(body), body });
        },
        restore(checkpoint: string) {
            if (checkpoint.length > 256_000) throw new Error("Checkpoint too large");
            const envelope = JSON.parse(checkpoint);
            if (envelope.key !== key || typeof envelope.body !== "string" || envelope.digest !== hash(envelope.body))
                throw new Error("Incompatible feature checkpoint");
            // Checkpoints are internal records from a trusted, scoped store. The digest detects corruption.
            const decoded: State = JSON.parse(envelope.body, (_, value) =>
                Array.isArray(value) && value.length === 1 && typeof value[0] === "string" &&
                /^-?\d+$/.test(value[0]) ? BigInt(value[0]) : value);
            if (encode(decoded) !== envelope.body || Object.keys(decoded).join() !== Object.keys(seed()).join())
                throw new Error("Invalid feature checkpoint");
            state = decoded;
        },
    };
}
