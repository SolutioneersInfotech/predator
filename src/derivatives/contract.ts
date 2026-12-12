import { abs, decimal, format, round, SCALE } from "../quantitative/decimal.js";

export type Side = "long" | "short";
export type Market = "crypto" | "metals" | "oil" | "equity-index" | "equity";
type Identity = { version: "linear-contract.1"; revision: string; market: Market };
type Linear = Identity & {
    usdPolicy?: "usd-cent.1" | "usd-18.1";
    payoff: "linear";
    settlementCurrency: "USD";
    tick: string;
    lot: string;
    multiplier: string;
    priceDomain: "signed" | "positive";
    minPrice: string;
    maxPrice: string;
    margin: {
        model: "synthetic-stress.1";
        initialBps: number;
        maintenanceBps: number;
        maxLeverage: number;
        feeCeilingPerLot: string;
        maxLots: number;
    };
};
export type Contract =
    | (Identity & { kind: "index"; positionEligibility: "reference-only" })
    | (Linear & { kind: "perpetual"; positionEligibility: "unsupported-funding" })
    | (Linear & { kind: "perpetual"; positionEligibility: "synthetic-netted"; priceDomain: "positive";
          funding: { model: "synthetic-perpetual.1"; intervalMs: number; maxRate: string } })
    | (Linear & { kind: "future"; positionEligibility: "synthetic-netted"; expiry: number });
export type EligibleContract = Extract<Contract, { kind: "future" | "perpetual"; positionEligibility: "synthetic-netted" }>;

function validateLinear(contract: Contract) {
    if (contract.kind === "future") return validateFuture(contract);
    if (contract.kind !== "perpetual" || contract.positionEligibility !== "synthetic-netted" ||
        contract.priceDomain !== "positive" || contract.funding?.model !== "synthetic-perpetual.1" ||
        !Number.isSafeInteger(contract.funding.intervalMs) || contract.funding.intervalMs < 100 ||
        contract.funding.intervalMs > 86400000) throw Error("Unsupported perpetual profile");
    const maximumRate = decimal(contract.funding.maxRate);
    if (maximumRate <= 0n || maximumRate > SCALE / 4n) throw Error("Unsupported perpetual funding limit");
    return validateFuture({ ...contract, kind: "future", expiry: Number.MAX_SAFE_INTEGER });
}

const CENT = SCALE / 100n;
const ceilAmount = (numerator: bigint, denominator: bigint, quantum: bigint) =>
    ((numerator + denominator * quantum - 1n) / (denominator * quantum)) * quantum;

export function validateFuture(contract: Contract) {
    if (contract.kind !== "future" || contract.version !== "linear-contract.1" ||
        contract.positionEligibility !== "synthetic-netted" || contract.payoff !== "linear" ||
        contract.settlementCurrency !== "USD" || contract.margin?.model !== "synthetic-stress.1" ||
        typeof contract.revision !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(contract.revision) ||
        !["crypto", "metals", "oil", "equity-index", "equity"].includes(contract.market) ||
        !["signed", "positive"].includes(contract.priceDomain) ||
        !Number.isSafeInteger(contract.expiry) || contract.expiry <= 0) throw Error("Unsupported futures contract");
    const { initialBps, maintenanceBps, maxLeverage, maxLots, feeCeilingPerLot } = contract.margin;
    if (![initialBps, maintenanceBps, maxLeverage, maxLots].every(Number.isSafeInteger) ||
        maintenanceBps <= 0 || initialBps < maintenanceBps || initialBps > 10000 ||
        maxLeverage < 1 || maxLeverage > 100 || maxLots < 1 || maxLots > 10000)
        throw Error("Unsupported futures margin terms");
    const policy = contract.usdPolicy === undefined ? "usd-cent.1" : contract.usdPolicy;
    if (policy !== "usd-cent.1" && policy !== "usd-18.1") throw Error("Unsupported USD policy");
    if (policy === "usd-18.1" && /^synthetic[.][a-z0-9]+[.]1$/.test(contract.revision))
        throw Error("Legacy revision requires cent accounting");
    const quantum = policy === "usd-18.1" ? 1n : CENT;
    const tick = decimal(contract.tick), lot = decimal(contract.lot), multiplier = decimal(contract.multiplier);
    const min = decimal(contract.minPrice), max = decimal(contract.maxPrice), fee = decimal(feeCeilingPerLot);
    if (tick <= 0n || lot <= 0n || multiplier <= 0n || min >= max || min % tick || max % tick ||
        (contract.priceDomain === "positive" && min <= 0n) ||
        fee < 0n || fee % quantum || (lot * multiplier * tick) % (SCALE * SCALE * quantum) ||
        fee * BigInt(maxLots) >= 10n ** 19n * SCALE ||
        (abs(min) > abs(max) ? abs(min) : abs(max)) * lot * multiplier * BigInt(maxLots) >= 10n ** 19n * SCALE ** 3n)
        throw Error("Unsupported futures price or settlement quantum");
    return { quantum, tick, min, max, units: lot * multiplier, margin: contract.margin };
}

export function linearEconomics(contract: Contract, side: Side, lots: number, basis: string, mark: string, leverage: number) {
    const { quantum, tick, min, max, units, margin } = validateLinear(contract);
    if (!Number.isSafeInteger(lots) || lots < 1 || lots > margin.maxLots ||
        !Number.isSafeInteger(leverage) || leverage < 1 || leverage > margin.maxLeverage ||
        (side !== "long" && side !== "short")) throw Error("Unsupported futures quantity, side or leverage");
    const entry = decimal(basis), price = decimal(mark);
    if ([entry, price].some(p => p < min || p > max || p % tick)) throw Error("Invalid futures price");
    const direction = side === "long" ? 1n : -1n;
    const count = BigInt(lots);
    const exactScale = SCALE * SCALE;
    const adverseAbs = abs(min) > abs(max) ? abs(min) : abs(max);
    const stressedNotional = units * adverseAbs;
    const initial = ceilAmount(stressedNotional * BigInt(margin.initialBps), exactScale * 10000n, quantum);
    const leverageFloor = ceilAmount(stressedNotional, exactScale * BigInt(leverage), quantum);
    const maintenance = ceilAmount(stressedNotional * BigInt(margin.maintenanceBps), exactScale * 10000n, quantum);
    return {
        signedExposure: format(direction * units * abs(price) * count / exactScale),
        grossStressExposure: format(stressedNotional * count / exactScale),
        pnl: format(direction * units * (price - entry) * count / exactScale),
        initialMargin: format((initial > leverageFloor ? initial : leverageFloor) * count),
        maintenanceMargin: format(maintenance * count),
    };
}


export function perpetualFunding(contract: Contract, signedLots: number, index: string, rate: string) {
    const terms = validateLinear(contract);
    if (contract.kind !== "perpetual" || contract.positionEligibility !== "synthetic-netted" ||
        !Number.isSafeInteger(signedLots) || Math.abs(signedLots) > terms.margin.maxLots)
        throw Error("Invalid perpetual funding position");
    const price = decimal(index), factor = decimal(rate);
    if (price < terms.min || price > terms.max || price % terms.tick || abs(factor) > decimal(contract.funding.maxRate))
        throw Error("Unqualified perpetual funding fixing");
    return format(round(-BigInt(signedLots) * terms.units * price * factor, SCALE ** 3n * terms.quantum) * terms.quantum);
}
