import type { EligibleContract } from "./contract.js";
import { interval } from "../strategy/research/features.js";

export type Variant = "TA-001.futures@1" | "TA-002.futures@1" | "TA-003.futures@1" | "TA-004.futures@1";
export const variants = ["TA-001.futures@1", "TA-002.futures@1", "TA-003.futures@1", "TA-004.futures@1"] as const;
// Canonical display labels shared by the existing futures catalogue, PAPER
// setup and unactionable synthetic discovery. Strategy IDs are unchanged.
export const variantLabels:Readonly<Record<Variant,string>>=Object.freeze({
    "TA-001.futures@1":"Trend Rider","TA-002.futures@1":"Channel Breaker",
    "TA-003.futures@1":"Volatility Shield","TA-004.futures@1":"Range Master"
});
export const catalogueVersion = "synthetic-futures-catalogue.1";
export const baseCut = 20000 * interval;
export type Profile = EligibleContract & Readonly<{
    product: string; annual: number; entryCutoff: number | null; successor: string | null;
    settlement: "synthetic-usd-cash.1"; qualification: typeof catalogueVersion;
}>;

function profile(product: string, market: Profile["market"], kind: "future" | "perpetual", multiplier: string,
    priceDomain: "signed" | "positive", serial = 1, successor = false): Profile {
    const revision = `synthetic.${product}.${serial}`;
    const expiry = baseCut + (serial === 1 ? 150 : 310) * interval;
    const common = {
        version: "linear-contract.1", positionEligibility: "synthetic-netted", payoff: "linear", settlementCurrency: "USD",
        product, market, revision, minPrice: priceDomain === "signed" ? "-200" : "1", maxPrice: "300",
        tick: "1", lot: "1", multiplier, qualification: catalogueVersion, settlement: "synthetic-usd-cash.1",
        annual: market === "crypto" ? 365 : 252,
        margin: Object.freeze({ model: "synthetic-stress.1", initialBps: 2500, maintenanceBps: 1000,
            maxLeverage: 4, feeCeilingPerLot: "1", maxLots: 6 }),
    } as const;
    return kind === "perpetual"
        ? Object.freeze({ ...common, kind, priceDomain: "positive", entryCutoff: null, successor: null,
            funding: Object.freeze({ model: "synthetic-perpetual.1", intervalMs: interval, maxRate: "0.25" }) })
        : Object.freeze({ ...common, kind, priceDomain, expiry, entryCutoff: expiry - interval,
            successor: successor ? `synthetic.${product}.2` : null });
}

export const catalogue = Object.freeze([
    profile("crypto", "crypto", "perpetual", "1", "positive"),
    profile("gold", "metals", "future", "2", "positive", 1, true),
    profile("gold", "metals", "future", "2", "positive", 2),
    profile("silver", "metals", "future", "1", "positive"),
    profile("wti", "oil", "future", "2", "signed"),
    profile("brent", "oil", "future", "1", "signed"),
    profile("sp500", "equity-index", "future", "2", "positive"),
    profile("sensex", "equity-index", "future", "1", "positive"),
    profile("stock", "equity", "future", "1", "positive"),
]);
export const references = Object.freeze(["synthetic.sp500.reference", "synthetic.sensex.reference"]);

export function resolveProfile(revision: string): Profile {
    const spec = catalogue.find(profile => profile.revision === revision);
    if (!spec) throw Error("Unqualified contract or non-executable reference");
    return spec;
}

export function requireVariant(variant: Variant, profile: Pick<Profile,"priceDomain">) {
    if (!variants.includes(variant) || (profile.priceDomain === "signed" && variant !== "TA-002.futures@1"))
        throw Error("Strategy requires a qualified price domain");
}
