import assert from "node:assert/strict";
import {test} from "node:test";
import { futuresValid } from "../src/derivatives/api/validation.ts";
import { scenario, supported } from "../src/derivatives/api/scenario.ts";
import { catalogue,variants } from "../src/derivatives/futuresProfiles.ts";
import { futureFeatures,evaluateFutures } from "../src/derivatives/futuresSignals.ts";

test("authenticated extension input rejects browser observations, leverage, and execution modes",()=>{
    const selection={contractId:"synthetic.gold.1",strategy:"TA-002.futures@1",scenario:"up"};
    assert.ok(futuresValid("Selection",selection));
    for(const addition of [{orders:[{}]},{leverage:100},{mode:"LIVE"},{events:[]}])
        assert.equal(futuresValid("Selection",{...selection,...addition}),false);
    assert.equal(futuresValid("Advance",{fromCursor:0,count:17}),false);
});
test("all advertised directional fixtures produce an actual strategy entry",()=>{
    let count=0;
    for(const spec of catalogue.filter(p=>p.revision.endsWith(".1"))) for(const strategy of variants) {
        if(!supported(strategy,spec)) continue;
        for(const direction of ["up","down"]) {
            const {events}=scenario("PAPER",{contractId:spec.revision,strategy,scenario:direction});
            const bars=events.filter(x=>x.kind==="bar").map(e=>({...e,availableAt:e.at}));
            const frame=futureFeatures(strategy,spec,bars,bars.at(-1).at);
            const {target}=evaluateFutures(strategy,spec,frame,{held:0,age:0,rearm:0},"3200");
            assert.equal(target.kind,"target",spec.revision+" "+strategy+" "+direction);
            assert.equal(Math.sign(target.lots),strategy==="TA-003.futures@1"||direction==="up"?1:-1);
            count++;
        }
    }
    assert.equal(count,52);
});
