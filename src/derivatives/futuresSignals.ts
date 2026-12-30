import { abs, decimal, format, round, SCALE } from "../quantitative/decimal.js";
import { createTrendFeatures, dailyCrypto, type ClosedInput } from "../quantitative/trendFeatures.js";
import { researchFeatures, interval } from "../strategy/research/features.js";
import type { Params } from "../strategy/research/profiles.js";
import { requireVariant, type Profile, type Variant } from "./futuresProfiles.js";

export const policy = Object.freeze({
    version: "futures-policy.1", featureVersion: "TA.std.1", signalTTL: 4000, quoteTTL: 5000, latency: 1, feePerLot: "0.25",
    entryWindow: 20, exitWindow: 10, atrPeriod: 14, initialATR: "2", trailingATR: "3",
    maxAgeBars: 14, capWeight: "0.8", targetVol: "0.1", lossFraction: "0.02",
    entryZ: "1.5", convergenceZ: "0.25",
});

export type SignalFrame = ReturnType<ReturnType<typeof researchFeatures>["project"]> & {
    trend: number; trendVol: string | null;
};
export type Target =
    | { kind: "hold"; reason: string }
    | { kind: "target"; lots: number; reason: string; atr: string | null };
export type SignalState = { held: number; age: number; rearm: number };
const min = (a: bigint, b: bigint) => a < b ? a : b;
const hold = (reason: string): Target => ({kind: "hold", reason});
const flat = (reason: string): Target => ({kind: "target", lots: 0, reason, atr: null});

export function futureFeatures(variant: Variant, spec: Profile, bars: readonly ClosedInput[], at: number, step=interval): SignalFrame {
    requireVariant(variant, spec);
    return projectFuturesFeatures(variant,spec,bars,at,step);
}

export function projectFuturesFeatures(variant:Variant,spec:Pick<Profile,"revision"|"annual"|"priceDomain"|"tick">,
    bars:readonly ClosedInput[],at:number,step:number):SignalFrame{
    const base = { ...policy, ttlMs: policy.signalTTL };
    const family = variant === "TA-004.futures@1" ? "TA-004" : variant === "TA-002.futures@1" ? "TA-002" : "TA-003";
    const frame = researchFeatures(spec.revision, family, base satisfies Params, spec.annual, spec.priceDomain, spec.tick,step)
        .project(bars, at);
    let trend = 0, trendVol: string | null = null;
    if (variant === "TA-001.futures@1") {
        const engine = createTrendFeatures(spec.revision,step, {...dailyCrypto, annualObservations: String(spec.annual)});
        const { features } = bars.reduce<ReturnType<typeof engine.advance>>((_, bar) => engine.advance(bar, at), null);
        const { momentumLog, emaFast, emaSlow, laggedVol } = features;
        if (momentumLog.kind === "known" && emaFast.kind === "known" && emaSlow.kind === "known" && laggedVol.kind === "known") {
            const momentum = decimal(momentumLog.value), fast = decimal(emaFast.value), slow = decimal(emaSlow.value);
            trend = momentum > 0n && fast > slow ? 1 : momentum < 0n && fast < slow ? -1 : 0;
            trendVol = laggedVol.value;
        }
    }
    return { ...frame, trend, trendVol };
}

export type SignalTerms=Pick<Profile,"priceDomain"|"minPrice"|"maxPrice"|"tick"|"lot"|"multiplier"|"usdPolicy"> & {margin:Pick<Profile["margin"],"maxLots"|"feeCeilingPerLot">};
export function evaluateFutures(variant: Variant, spec: SignalTerms, f: SignalFrame, state: SignalState,
    equityUSD: string | null): { target: Target; rearm: number } {
    requireVariant(variant, spec);
    const { held, age, rearm } = state, side = Math.sign(held);
    const result = (target: Target, next = rearm) => ({ target, rearm: next });
    if (held && age >= policy.maxAgeBars) return result(flat("holding_limit"));
    if (variant === "TA-002.futures@1" && held && f.exit)
        return result((side === 1 ? decimal(f.close) < decimal(f.exit.low) : decimal(f.close) > decimal(f.exit.high))
            ? flat("exit_channel") : hold("hold"));
    if (!["eligible", "transition"].includes(f.regime.quality) || f.regime.volatility === "uncertain")
        return result(hold("warming_or_gap"));
    let desired = 0, vol: bigint | null = null, neutral = false;
    switch (variant) {
        case "TA-001.futures@1":
            if (held && (f.trend !== side || f.regime.direction !== "trend")) return result(flat("trend_exit"));
            if (held) return result(hold("hold"));
            desired = f.regime.direction === "trend" ? f.trend : 0;
            neutral = desired !== rearm;
            vol = f.trendVol === null ? null : decimal(f.trendVol);
            break;
        case "TA-002.futures@1": {
            if (held || !f.entry || !f.previousEntry || f.previousClose === null) return result(hold("channel_warmup"));
            const close = decimal(f.close), before = decimal(f.previousClose);
            const cross = close > decimal(f.entry.high) && before <= decimal(f.previousEntry.high) ? 1
                : close < decimal(f.entry.low) && before >= decimal(f.previousEntry.low) ? -1 : 0;
            desired = f.regime.direction === "trend" || f.regime.breakout === cross ? cross : 0;
            neutral = true;
            break;
        }
        case "TA-003.futures@1":
            if (held < 0) throw Error("Volatility Shield requires long/flat inventory");
            if (f.completed < 60 || f.regime.quality !== "eligible" || f.laggedVol === null) return result(hold("volatility_warmup"));
            desired = 1;
            vol = decimal(f.laggedVol);
            neutral = vol > 0n;
            break;
        case "TA-004.futures@1": {
            const eligible = f.regime.direction === "range" && f.regime.volatility !== "high" && f.regime.breakout === 0;
            if (held && !eligible) return result(flat("range_invalidated"));
            if (!eligible || f.mean === null || f.sd === null || decimal(f.sd) <= 0n) return result(hold("range_warmup"));
            const z = round((decimal(f.close) - decimal(f.mean)) * SCALE, decimal(f.sd));
            const threshold = decimal(policy.entryZ), converge = decimal(policy.convergenceZ);
            if (held) return result((side === 1 ? z >= -converge : z <= converge) ? flat("convergence") : hold("hold"));
            desired = z <= -threshold ? 1 : z >= threshold ? -1 : 0;
            neutral = abs(z) < threshold;
            break;
        }
    }
    if (rearm) return result(hold("rearm"), neutral ? 0 : rearm);
    if (desired === 0 || equityUSD === null || f.atr === null || decimal(f.atr) <= 0n) return result(hold("unavailable"));
    if ((variant === "TA-001.futures@1" || variant === "TA-003.futures@1") && (vol === null || vol <= 0n))
        return result(hold("volatility_unavailable"));
    const equity = decimal(equityUSD);
    if (equity <= 0n) return result(hold("no_equity"));
    const point = decimal(spec.multiplier) * decimal(spec.lot) / SCALE;
    const gross = point * (abs(decimal(spec.minPrice)) > abs(decimal(spec.maxPrice)) ? abs(decimal(spec.minPrice)) : abs(decimal(spec.maxPrice))) / SCALE;
    const weight = decimal(policy.capWeight), targetVol = decimal(policy.targetVol);
    const [numerator, denominator] = vol !== null && targetVol * SCALE < weight * vol ? [targetVol, vol] : [weight, SCALE];
    const byGross = equity * numerator / (gross * denominator);
    // Quote is matched at the bid or ask. Include the bounded one-tick
    // round-trip spread and both fee ceilings once in loss sizing.
    // The observed PAPER matcher also charges one adverse tick on each side.
    const ticks = spec.usdPolicy === "usd-18.1" ? 3n : 1n;
    const cost = 2n * decimal(spec.margin.feeCeilingPerLot) + ticks * decimal(spec.tick) * point / SCALE;
    const loss = decimal(policy.initialATR) * decimal(f.atr) * point + cost * SCALE ** 2n;
    const byLoss = decimal(policy.lossFraction) * equity * SCALE / loss;
    const lots = Number(min(BigInt(spec.margin.maxLots), min(byGross, byLoss))) * desired || 0;
    return result(lots === held ? hold("unchanged") : {kind: "target", lots,
        reason: held ? "rebalance" : "entry", atr: format(decimal(f.atr))});
}
