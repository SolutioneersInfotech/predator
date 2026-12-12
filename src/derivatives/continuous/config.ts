import { intervals,type Resolution } from "../../marketData/public/provider.js";
import type { Variant } from "../futuresProfiles.js";

export const cadenceRevision="continuous-futures.1";
export type Cadence=Readonly<{resolution:Resolution;step:number;annual:number;window:number;variantRevision:string}>;
export function cadence(variant:Variant,resolution:Resolution):Cadence {
    if(!Object.hasOwn(intervals,resolution)||!/^TA-00[1-4]\.futures@1$/.test(variant))
        throw Error("Unsupported futures cadence");
    const step=intervals[resolution];
    return Object.freeze({resolution,step,annual:365*86_400_000/step,window:192,
        variantRevision:variant.replace("@1",".continuous@1")+"/"+resolution});
}
