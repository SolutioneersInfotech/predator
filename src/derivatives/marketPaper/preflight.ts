import type {Variant} from "../futuresProfiles.js";
import {projectFuturesFeatures} from "../futuresSignals.js";
import {cadence} from "../continuous/config.js";
import {paperAdmission,grantActive,type DataGrant,type DeltaTerms} from "./qualification.js";
import {paperWarmup,type MarketPaperEventSource} from "./source.js";

type Report=ReturnType<typeof paperAdmission>&{
    warmupBars:number;latestFeatureCut:number|null;valuation:"unavailable";execution:"unavailable";
};

// Continuous signal preparation can run against a caller-authorized source.
// No order intents or booked values are produced on this unreleased profile.
export function prepareMarketPaper(source:MarketPaperEventSource,grant:DataGrant,terms:DeltaTerms,variant:Variant,
    now=Date.now,publish?:(report:Report)=>void){
    if(!grantActive(grant,now())||terms.product!==grant.productKey||terms.revision!==grant.productRevision||
        terms.environment!==grant.environment)throw Error("PAPER strategy source not qualified");
    const config=cadence(variant,grant.resolution);
    const state=paperWarmup(grant.resolution,grant,terms.tick,undefined,now);
    let latestFeatureCut:number|null=null;
    const status=():Report=>({...paperAdmission(terms,grant,now()),
        warmupBars:grantActive(grant,now())?state.checkpoint().bars.length:0,
        latestFeatureCut:grantActive(grant,now())?latestFeatureCut:null,
        valuation:"unavailable",execution:"unavailable"});
    const stop=source.subscribe(event=>{
        if(event.kind!=="bar"&&event.kind!=="market_unavailable")return;
        const phase=state.ingest(event,now());
        if(phase==="gap"||phase==="expired"||event.kind==="market_unavailable"&&event.lane==="bar")latestFeatureCut=null;
        if(phase==="ready"&&event.kind==="bar"){
            const {bars}=state.checkpoint();
            const features=projectFuturesFeatures(variant,{revision:terms.revision,annual:config.annual,
                priceDomain:"positive",tick:terms.tick},bars,now(),config.step);
            latestFeatureCut=features.regime.quality==="eligible"||features.regime.quality==="transition"
                ?event.bar.closesAt:null;
        }
        if(phase!=="duplicate")publish?.(status());
    });
    return {status,close:stop};
}
