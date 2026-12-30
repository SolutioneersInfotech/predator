import {syntheticBars} from "./bars.js";
import type {PickPlan} from "./plans.js";
import {digest} from "../derivatives/futuresRunner.js";

/** Call only with a persisted, authorized revision. */
export function pickChartFrame(pick:PickPlan) {
    const asOf=Date.parse(pick.asOf);
    const series=syntheticBars(230).filter(bar=>bar.availableAt<=asOf).map(bar=>({
        closesAt:new Date(bar.closesAt).toISOString(),availableAt:new Date(bar.availableAt).toISOString(),
        high:bar.high,low:bar.low,close:bar.close,
    }));
    const frame={pickId:pick.pickId,revision:pick.revision,instrumentId:pick.instrumentId,timeframe:pick.timeframe,
        source:"expert-picks.synthetic.1" as const,asOf:pick.asOf,featureVersion:pick.featureVersion,
        series,levels:{entryRange:pick.entryRange,stop:pick.stop,targets:pick.targets}};
    return {...frame,dataHash:digest(frame)};
}
