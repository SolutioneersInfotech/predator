import {compileStrategy} from "../strategy/registry.js";
import type {Policy} from "../risk/types.js";
import {profile as syntheticQuoteProfile} from "../backtest/synthetic.js";
import {hash,type Profile} from "../backtest/manifest.js";

export const strategy=compileStrategy("CR-01@1",{fast:10,slow:40,momentum:20,volatility:20,targetVol:"0.1",
    capWeight:"0.1",lossFraction:"0.02",initialATR:"2",trailingATR:"3",maxAgeBars:250,ttlMs:10000});
export const configHash=hash([strategy.key,strategy.params,strategy.featurePlan]);
export const profile:Profile=Object.freeze({...syntheticQuoteProfile});
export const openingUSD="1000";
export const policy:Policy={id:"b1000000-0000-4000-8000-000000000001",revision:"1",
    stamp:{availableAt:1,validUntil:99999999999999},maxGross:"500",maxLots:"10",concentration:"0.5",
    maxTradeLoss:"100",maxTradeFraction:"0.02",dailyLossLimit:"200",drawdownLimit:"0.5",
    maxSignalAgeMs:10000,allowProtectiveReduction:true};
