import type {Decision} from "../strategy/runner.js";
import type {RunScope} from "../strategy/types.js";

export type RiskScope = Readonly<Pick<RunScope,"tenantId"|"accountId"|"mode">>;
export type Stamp = Readonly<{availableAt:number; validUntil:number}>;
export type Policy = Readonly<{
    id:string; revision:string; stamp:Stamp;
    maxGross:string; maxLots:string; concentration:string;
    maxTradeLoss:string; maxTradeFraction:string;
    dailyLossLimit:string; drawdownLimit:string; maxSignalAgeMs:number;
    allowProtectiveReduction:boolean;
}>;
export type Target = Readonly<{
    scope:RunScope; decision:Decision; kind:"strategy";
} | {
    scope:RunScope; id:string; at:number; expiresAt:number; maxCloseLots:string;
    kind:"protective";
}>;
export type Working = Readonly<{id:string; botId:string; signedLots:string; state:"open"|"unknown"}>;
export type Leg = Readonly<{botId:string; lots:string; grossBudget:string}>;
export type Facts = Readonly<{
    scope:RiskScope; version:string; authorization:Stamp; authorized:boolean; entryPaused:boolean;
    reconciled:boolean; specId:string; specRevision:number; quantityUnit:string; currency:string;
    position:Stamp; quote:Stamp; marketEligible:boolean; reduceBounded:boolean;
    confirmedLots:string; legs:readonly Leg[]; working:readonly Working[];
    valuation: (Stamp & {equity:string; sessionOpeningEquity:string; sessionNetFlows:string;
        navUnits:string; peakUnitNav:string; remainingLossBudget:string}) | null;
    terms: (Stamp & {entryCeiling:string; markCeiling:string; stressExit:string;
        buyCostPerLot:string; roundTripCostPerLot:string; gapLossPerLot:string}) | null;
}>;
export type Staged = Readonly<{botId:string; increaseLots:string; exitLots:string; lossUSD:string}>;
export type Ledger = Readonly<{version:string; cashUSD:string; entryLatched:boolean; staged:readonly Staged[]}>;
export type Status = "approved"|"reduced"|"denied"|"deferred";
export type Allocation = Readonly<{
    botId:string; targetId:string;
    status:Status; reason:string;
    requested:string; granted:string; cashUSD:string; lossUSD:string;
}>;
export type Result = Readonly<{
    algorithm:"spot-risk.1"; status:Status; reason:string;
    policyId:string|null; policyRevision:string|null; accountVersion:string;
    snapshotHash:string; at:number; latch:"DAILY_LOSS_LIMIT"|"DRAWDOWN_LIMIT"|null;
    allocations:readonly Allocation[];
}>;
