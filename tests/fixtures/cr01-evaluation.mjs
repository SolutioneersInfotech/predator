import {readFileSync} from "node:fs";
import {compileStrategy} from "../../src/strategy/registry.ts";
import {day,syntheticSpot} from "../../src/marketData/syntheticSpot.ts";
import {decimal,format,logRatio} from "../../src/quantitative/decimal.ts";

const {vectors} = JSON.parse(readFileSync(new URL(
    "../../docs/codex-evidence/03-design/D05-golden-vectors.json",import.meta.url)));
const vector = id => vectors.find(v => v.id === id);
const v = vector("candidate-CR-01").inputs;
const params = {
    fast:10,slow:40,momentum:20,volatility:20,targetVol:v.targetVol,capWeight:v.capWeight,
    lossFraction:v.lossFraction,initialATR:v.stopATR,trailingATR:v.trailingATR,maxAgeBars:v.maxAgeBars,ttlMs:1_000,
};
const compile = overrides => compileStrategy("CR-01@1",{...params,...overrides});
const uid = n => "00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const scope = {tenantId:uid(1),accountId:uid(2),botId:uid(3),runId:uid(4),mode:"PAPER"};
const quote = value => format(decimal(value)*1000n);
const known = value => ({kind:"known",value});
function fixture(i) {
    const opensAt = i*day, closesAt = opensAt+day;
    // Adapt the unit-lot design fixture to B05's .001 base lot while
    // preserving gross and loss per lot in policy currency.
    return {
        entitled:true,signalAgeMs:2_000,
        cut:{opensAt,closesAt,asOf:closesAt,kind:"closed",revision:1,availableAt:closesAt,
            specId:syntheticSpot.specId,specRevision:1,featureVersion:"TA.std.1",featureKey:"a".repeat(64),
            output:{
                features:{momentumLog:known(format(logRatio(decimal(v.close),decimal(v.laggedClose)))),
                    emaFast:known(quote(v.fastEMA)),emaSlow:known(quote(v.slowEMA)),
                    atr:known(quote(v.atr)),laggedVol:known(v.laggedAnnualVol)},
                regime:{direction:v.regime,volatility:v.volState,quality:"eligible"},
            }},
        capital:{availableAt:closesAt,validUntil:closesAt+5_000,policyCurrency:"USD",
            executableAsk:quote(v.price),equity:v.equity,botBudget:v.botBudget,
            lotGross:v.lotGross,roundTripLossAllowance:v.roundTripLossAllowance,fx:v.fx},
        attribution:{signedLots:String(v.confirmedLots),working:"none",opening:null,lastExit:null,
            availableAt:closesAt,validUntil:closesAt+5_000},
    };
}

export {vector,params,compile,fixture,scope,uid,known,quote};
