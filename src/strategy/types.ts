import type {createTrendFeatures} from "../quantitative/trendFeatures.js";

export type RunScope = Readonly<{
    tenantId: string; accountId: string; botId: string; runId: string; mode: "PAPER" | "BACKTEST";
}>;

export type FeatureOutput = ReturnType<ReturnType<typeof createTrendFeatures>["advance"]>;

export type StrategyCut = Readonly<{
    specId: string; specRevision: number; featureVersion: string; featureKey: string;
    opensAt: number; closesAt: number; asOf: number;
} & ({kind: "closed"; revision: number; availableAt: number; output: FeatureOutput} | {kind: "gap"})>;

export type Attribution = Readonly<{
    signedLots: string;
    working: "none" | "pending" | "unknown";
    opening: Readonly<{id: string; filledAt: number}> | null;
    lastExit: Readonly<{id: string; reason: "protective_stop" | "expiry" | "strategy";
        occurredAt: number; availableAt: number}> | null;
    availableAt: number;
    validUntil: number;
}>;

export type CapitalFacts = Readonly<{
    availableAt: number; validUntil: number;
    equity: string; botBudget: string; lotGross: string; roundTripLossAllowance: string;
    fx: string; policyCurrency: string; executableAsk: string;
}>;

export type Evaluation = Readonly<{
    cut: StrategyCut;
    attribution: Attribution | null;
    capital: CapitalFacts | null;
    entitled: boolean;
    signalAgeMs: number;
}>;

type Reason = "warmup" | "gap" | "unavailable" | "stale" | "unsupported" | "invalid" |
    "hold" | "working_order" | "no_signal" | "regime" | "rearm" | "below_lot" | "exit_requested";

export type Protection = Readonly<{
    policy: "cr01.atr.1"; specId: string; specRevision: 1; priceBasis: "synthetic_spot_quote";
    tick: string; atr: string; initialATR: string; trailingATR: string;
}>;
export type Outcome =
    | Readonly<{kind: "TARGET"; signedLots: string; reason: "entry"; protect: Protection; expiresAt: number}>
    | Readonly<{kind: "TARGET"; signedLots: "0"; reason: "age" | "reversal" | "regime_exit";
        expiresAt: number}>
    | Readonly<{kind: "NO_TRADE"; reason: Reason}>;
