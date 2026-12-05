import {validateContract} from "../contracts/validation.js";
import {decimal, format} from "../quantitative/decimal.js";
import type {ClosedBarStore, ClosedFact} from "./closedBars.js";
import type {SimulationMode} from "../storage/operationalStore.js";

export const day = 86_400_000;
export const syntheticSpot = Object.freeze({
    instrumentId: "a0500000-0000-4000-8000-000000000001",
    specId: "a0500000-0000-4000-8000-000000000002",
    calendarId: "a0500000-0000-4000-8000-000000000003",
    label: "Synthetic crypto spot / USD",
    market: "crypto", kind: "spot", quantityUnit: "base",
    lotStep: "0.001", tick: "0.01", multiplier: "1",
    settlementCurrency: "USD", allowNegativePrice: false,
});

type SpotInstrument = Readonly<{
    instrumentId: string; specId: string; calendarId: string; label: string;
    market: "crypto"; kind: "spot"; quantityUnit: "base";
    tick: string; lotStep: string; multiplier: string; settlementCurrency: string; allowNegativePrice: false;
}>;

export type Binding = Readonly<{
    instrument: SpotInstrument;
    revision: number;
    sourceId: string;
    origin: "simulated";
    quoteCurrency: string;
    timeframe: "1d";
    interval: number;
}>;

export function instrumentRegistry(entries: readonly Binding[]) {
    const bySpec = new Map<string, Binding>();
    for (const entry of entries) {
        const spec = Object.freeze({...entry.instrument});
        if (!validateContract("Instrument", spec) || !Number.isSafeInteger(entry.revision) || entry.revision < 1 ||
            spec.kind !== "spot" || spec.market !== "crypto" || spec.allowNegativePrice ||
            spec.quantityUnit !== "base" || entry.origin !== "simulated" || entry.timeframe !== "1d" ||
            entry.interval !== day || ![spec.tick, spec.lotStep, spec.multiplier].every(value => decimal(value) > 0n) ||
            !validateContract("ChartContext", {instrumentId: spec.instrumentId, specId: spec.specId,
                sourceId: entry.sourceId, quoteCurrency: entry.quoteCurrency, timeframe: entry.timeframe}) ||
            bySpec.has(spec.specId))
            throw new Error("Invalid synthetic feed binding");
        bySpec.set(spec.specId, Object.freeze({...entry, instrument: spec}));
    }
    return {
        resolve(specId: string, revision: number) {
            const result = bySpec.get(specId);
            if (!result || result.revision !== revision) throw new Error("Unknown instrument revision");
            return result;
        },
    };
}

export const syntheticRegistry = instrumentRegistry([{
    instrument: syntheticSpot, revision: 1, sourceId: "synthetic-spot.1", origin: "simulated",
    quoteCurrency: "USD", timeframe: "1d", interval: day,
}]);

export type Bar = {opensAt: string; closesAt: string; open: string; high: string; low: string;
    close: string; closed: boolean; volume?: string};
export type Observation = {
    specId: string; specRevision: number; revision: number;
    quoteCurrency: string; volumeUnit: string;
    availableAt: string; receivedAt: string;
    provenance: {origin: string; sourceId: string; revision: string; asOf: string; freshness: string};
    bar: Bar;
};
function instant(value: string): number {
    // Synthetic feed uses UTC milliseconds. Reject precision the slice cannot preserve.
    if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value))
        throw new Error("Expected UTC millisecond instant");
    const time = Date.parse(value);
    if (!Number.isSafeInteger(time) || new Date(time).toISOString() !== value)
        throw new Error("Invalid market data instant");
    return time;
}

type Entitled = (feed: Binding) => Promise<boolean>;
export function marketDataGateway(mode: SimulationMode, registry: ReturnType<typeof instrumentRegistry>,
    store: ClosedBarStore, entitled: Entitled) {
    if (mode !== "PAPER" && mode !== "BACKTEST") throw new Error("Unsupported market data mode");
    async function feed(spec: string, revision: number) {
        const binding = registry.resolve(spec, revision);
        if (await entitled(binding) !== true) throw new Error("Market data entitlement required");
        return binding;
    }

    return {
        async ingest(input: Observation) {
            const binding = await feed(input.specId, input.specRevision);
            const {bar, provenance} = input;
            if (!validateContract("Bar", bar) || !validateContract("Provenance", provenance) ||
                provenance.sourceId !== binding.sourceId || provenance.origin !== binding.origin ||
                provenance.freshness !== "fresh" || provenance.revision !== String(input.revision) ||
                !Number.isSafeInteger(input.revision) || input.revision < 1 || input.revision > 32 ||
                input.quoteCurrency !== binding.quoteCurrency || input.volumeUnit !== binding.instrument.quantityUnit)
                throw new Error("Invalid bar binding");
            const opensAt = instant(bar.opensAt);
            const closesAt = instant(bar.closesAt);
            const receivedAt = instant(input.receivedAt);
            const availableAt = instant(input.availableAt);
            const observedAt = instant(provenance.asOf);
            if (opensAt % binding.interval !== 0 || closesAt - opensAt !== binding.interval ||
                observedAt < opensAt || observedAt > receivedAt || availableAt < receivedAt ||
                (bar.closed && (observedAt < closesAt || availableAt < closesAt)) ||
                (!bar.closed && observedAt >= closesAt))
                throw new Error("Inconsistent bar timestamps");
            const [open, high, low, close] = [bar.open, bar.high, bar.low, bar.close].map(decimal);
            const tick = decimal(binding.instrument.tick);
            const volume = bar.volume === undefined ? null : decimal(bar.volume);
            if ([open, high, low, close].some(price => price <= 0n || price % tick !== 0n) ||
                low > open || open > high || low > close || close > high ||
                (volume !== null && (volume < 0n || volume % decimal(binding.instrument.lotStep) !== 0n)))
                throw new Error("Invalid spot price or volume units");

            if (!bar.closed) return "provisional";
            return store.append({specId: input.specId, sourceId: binding.sourceId, revision: input.revision,
                opensAt, closesAt, observedAt, receivedAt, availableAt, open: format(open), high: format(high),
                low: format(low), close: format(close), volume: volume === null ? null : format(volume)});
        },
        async replay(spec: string, revision: number, from: string, to: string, asOf: string) {
            const binding = await feed(spec, revision);
            const [start, end, cut] = [from, to, asOf].map(instant);
            if (end <= start || start % binding.interval || end % binding.interval ||
                (end - start) / binding.interval > 2000)
                throw new Error("Invalid replay range");
            const facts = await store.asOf(spec, binding.sourceId, start, end, cut);
            const byOpen = new Map(facts.map(fact => [fact.opensAt, fact]));
            const slots: ({kind: "closed"; fact: ClosedFact} | {kind: "gap"; closesAt: number})[] = [];
            for (let open = start; open < end && open + binding.interval <= cut; open += binding.interval) {
                const fact = byOpen.get(open);
                slots.push(fact ? {kind: "closed", fact} : {kind: "gap", closesAt: open + binding.interval});
            }
            return {binding, cut, slots};
        },
    };
}
