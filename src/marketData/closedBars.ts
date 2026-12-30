export type ClosedFact = {
    specId: string; sourceId: string; revision: number;
    opensAt: number; closesAt: number; observedAt: number; receivedAt: number; availableAt: number;
    open: string; high: string; low: string; close: string; volume: string | null;
};
export interface ClosedBarStore {
    append(fact: ClosedFact): Promise<"inserted" | "duplicate">;
    asOf(specId: string, sourceId: string, from: number, to: number, cut: number): Promise<readonly ClosedFact[]>;
}

// Duplicate delivery can have a later receive timestamp. The first receipt wins.
// Any change to price/volume requires a new sequential revision and later availability.
export function classifyAppend(previous: ClosedFact | undefined, fact: ClosedFact) {
    if (previous?.revision === fact.revision &&
        previous.open === fact.open && previous.high === fact.high && previous.low === fact.low &&
        previous.close === fact.close && previous.volume === fact.volume && previous.observedAt === fact.observedAt)
        return "duplicate";
    if (fact.revision !== (previous?.revision ?? 0) + 1 ||
        (previous && (fact.availableAt <= previous.availableAt || fact.receivedAt < previous.receivedAt)))
        throw new Error("Conflicting or out-of-order bar revision");
    return "inserted";
}
