import test from "node:test";
import assert from "node:assert/strict";
import {createOperationalStore} from "../src/storage/operationalStore.ts";
import {offlineMarketData} from "../src/marketData/offlineMarketData.ts";
import {day,syntheticSpot} from "../src/marketData/syntheticSpot.ts";
import {compileStrategy} from "../src/strategy/registry.ts";
import {createStrategyRun} from "../src/strategy/runner.ts";
import {bindB05Cut} from "../src/strategy/b05Cut.ts";

const uid=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const scope={tenantId:uid(1),accountId:uid(3),botId:uid(80),runId:uid(81),mode:"BACKTEST"};
const start=Date.UTC(2026,1,1);
const time=(i,delay=0)=>new Date(start+i*day+delay).toISOString();

test("CR-01 consumes the actual B05 PostgreSQL cut and does not backdate a revision",async t=>{
    const db=createOperationalStore("BACKTEST",process.env);
    t.after(()=>db.close());
    const gateway=offlineMarketData(db,{tenantId:scope.tenantId,accountId:scope.accountId,memberId:uid(2)},async()=>true);
    const strategy=compileStrategy("CR-01@1",{fast:10,slow:40,momentum:20,volatility:20,
        targetVol:"0.10",capWeight:"0.8",lossFraction:"0.01",initialATR:"2",trailingATR:"3",
        maxAgeBars:100,ttlMs:10_000});
    const run=createStrategyRun(strategy,scope);
    function sample(i,price,revision=1,receivedAt=time(i+1)) {
        return {specId:syntheticSpot.specId,specRevision:1,revision,quoteCurrency:"USD",volumeUnit:"base",
            availableAt:receivedAt,receivedAt,provenance:{origin:"simulated",sourceId:"synthetic-spot.1",
                freshness:"fresh",asOf:time(i+1),revision:String(revision)},
            bar:{opensAt:time(i),closesAt:time(i+1),open:String(price),close:String(price),
                low:String(price-1),high:String(price+1),closed:true,volume:"0.001"}};
    }
    for (let i=0;i<82;i++) assert.equal(await gateway.ingest(sample(i,100+i)),"inserted");
    async function evaluate(asOf) {
        const replay=await gateway.replay(syntheticSpot.specId,1,time(0),time(82),asOf);
        const cut=bindB05Cut(replay,"BACKTEST-CR01-fixture",strategy);
        const input={cut,entitled:true,signalAgeMs:10_000,
            attribution:{signedLots:"0",opening:null,lastExit:null,working:"none",
                availableAt:cut.asOf,validUntil:cut.asOf+10_000},
            capital:{availableAt:cut.asOf,validUntil:cut.asOf+10_000,
                policyCurrency:"USD",fx:"1",equity:"10000",botBudget:"3000",
                lotGross:"0.181",executableAsk:"181",roundTripLossAllowance:"0.001"}};
        return {cut,result:run.evaluate(input,null)};
    }
    const original=await evaluate(time(82));
    assert.equal(original.cut.output.regime.direction,"trend");
    assert.equal(original.result.decision.outcome.reason,"entry");

    assert.equal(await gateway.ingest(sample(80,180.11,2,time(82,200))),"inserted");
    assert.deepEqual(await evaluate(time(82)),original);
    const later=await evaluate(time(82,200));
    assert.notEqual(later.cut.featureKey,original.cut.featureKey);
    assert.equal(later.result.decision.id,original.result.decision.id);
    assert.notEqual(later.result.decision.inputHash,original.result.decision.inputHash);
});
