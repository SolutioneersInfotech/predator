import {algorithm} from "../quantitative/trendFeatures.js";
import {replayTrend} from "../marketData/replayTrend.js";
import type {CompiledStrategy} from "./registry.js";
import type {StrategyCut} from "./types.js";

type Replay = Parameters<typeof replayTrend>[0];

// Consume the latest eligible slot at the caller's original decision clock.
// A restated cut will have a different feature key, while its decision slot
// retains the same identity in the scoped commit protocol.
export function bindB05Cut(replay: Replay, partition: string, strategy: CompiledStrategy): StrategyCut {
    const slot = replay.slots.at(-1);
    if (!slot) throw new Error("No elapsed market slot");
    const {key,outputs} = replayTrend(replay,partition,strategy.featurePlan);
    const closesAt = slot.kind === "gap" ? slot.closesAt : slot.fact.closesAt;
    const common = {specId:replay.binding.instrument.specId,specRevision:replay.binding.revision,
        featureVersion:algorithm,featureKey:key,opensAt:closesAt-replay.binding.interval,
        closesAt,asOf:replay.cut};
    return slot.kind === "gap" ? {...common,kind:"gap"} :
        {...common,kind:"closed",revision:slot.fact.revision,availableAt:slot.fact.availableAt,output:outputs.at(-1)!};
}
