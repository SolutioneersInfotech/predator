import {createHash} from "node:crypto";
import {createTrendFeatures, dailyCrypto, type FeatureParameters} from "../quantitative/trendFeatures.js";
import type {marketDataGateway} from "./gateway.js";

type Cut = Awaited<ReturnType<ReturnType<typeof marketDataGateway>["replay"]>>;

// Shared output for consumers of the identical immutable cut. The partition is
// a trusted scope/entitlement identity, never a symbol or browser-supplied key.
export function replayTrend(cut: Cut, partition: string, params: FeatureParameters = dailyCrypto) {
    if (!partition) throw new Error("Replay entitlement partition required");
    const generation = createHash("sha256").update(JSON.stringify([
        partition, cut.binding, cut.cut, cut.slots,
    ])).digest("hex");
    const engine = createTrendFeatures(generation, cut.binding.interval, params);
    const outputs = cut.slots.map(slot => slot.kind === "gap" ?
        engine.gap(slot.closesAt) : engine.advance(slot.fact, cut.cut));
    return {key: engine.key, outputs, checkpoint: engine.snapshot()};
}
