import {syntheticSpot} from "../../src/marketData/syntheticSpot.ts";
import {strategyDecisionId} from "../../src/strategy/runner.ts";
import {createHash} from "node:crypto";
export const stamp={availableAt:1_000,validUntil:10_000};
export const now=2_000;
export const uuid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
export const scope={tenantId:uuid(1),accountId:uuid(90),mode:"PAPER"};
export const botA=uuid(91),botB=uuid(92);
export const hash=key=>createHash("sha256").update(String(key)).digest("hex");
export function facts(overrides={}) {
    return {...{
        scope,version:"0",authorization:stamp,authorized:true,entryPaused:false,reconciled:true,
        specId:syntheticSpot.specId,specRevision:1,quantityUnit:"base",currency:"USD",
        position:stamp,quote:stamp,marketEligible:true,reduceBounded:true,confirmedLots:"0",
        legs:[{botId:botA,lots:"0",grossBudget:"1000"},{botId:botB,lots:"0",grossBudget:"1000"}],
        working:[],
        valuation:{...stamp,equity:"1000",sessionOpeningEquity:"1000",sessionNetFlows:"0",
            navUnits:"1000",peakUnitNav:"1",remainingLossBudget:"1000"},
        terms:{...stamp,entryCeiling:"10000",markCeiling:"10000",stressExit:"9000",
            buyCostPerLot:"0",roundTripCostPerLot:"0",gapLossPerLot:"0"},
    },...overrides};
}
export function policy(overrides={}) {
    return {id:uuid(93),revision:"1",stamp,maxGross:"1000",maxLots:"1000",concentration:"1",
        maxTradeLoss:"1000",maxTradeFraction:"1",dailyLossLimit:"50",drawdownLimit:"0.2",
        maxSignalAgeMs:10_000,allowProtectiveReduction:true,...overrides};
}
export function target(botId=botA,signedLots="8",key=1) {
    const run={...scope,botId,runId:uuid(97+key)};
    return {kind:"strategy",scope:run,
        decision:{id:strategyDecisionId(run,1_000),inputHash:hash("input"),configHash:hash("config"),closesAt:1_000,asOf:1_000,
            outcome:{kind:"TARGET",reason:signedLots==="0"?"reversal":"entry",signedLots,expiresAt:8_000,
                protect:{policy:"cr01.atr.1",specId:syntheticSpot.specId,specRevision:1,
                    tick:syntheticSpot.tick,priceBasis:"synthetic_spot_quote",atr:"500",initialATR:"2",trailingATR:"3"}}}};
}
export function protection(botId=botA,maxCloseLots="3") {
    return {kind:"protective",scope:{...scope,botId,runId:uuid(97)},id:hash("protection"),at:1_000,expiresAt:8_000,maxCloseLots};
}
