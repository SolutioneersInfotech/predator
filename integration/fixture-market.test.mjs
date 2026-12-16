import {isolatedContinuousAnchor} from "./fixtures/continuous-anchor.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {continuousRuntime} from "../src/derivatives/continuous/runtime.ts";
import {variants} from "../src/derivatives/futuresProfiles.ts";
import {createFuturesRunner} from "../src/derivatives/futuresRunner.ts";
import {fixtureTape} from "../src/derivatives/marketPaper/fixture.ts";
import {createFuturesStore} from "../src/derivatives/store.ts";
import {decimal} from "../src/quantitative/decimal.ts";
import {admin} from "../db/scripts/admin.mjs";

const baseAnchor={tenantId:"00000000-0000-4000-8000-000000000005",memberId:"00000000-0000-4000-8000-000000000006",
    accountId:"b1100000-0000-4000-8000-000000000002"};
test("normalized market fixtures: four isolated strategies recover partial executions, fund and protect while paused",async t=>{
 const anchor=await isolatedContinuousAnchor(baseAnchor);
    let rt=continuousRuntime(process.env);
    const db=await admin("ta_paper");
    t.after(()=>Promise.all([rt.close(),db.end()]));
    const ids=variants.map(()=>randomUUID());
    const all=fn=>Promise.all(ids.map(fn));
    await all((id,i)=>rt.enrollFixture(anchor,id,variants[i],["1m","5m","15m","30m"][i],["up","down","up","rangeHigh"][i]));
    assert.equal(await rt.pass(anchor,ids[0]),0);
    await all(id=>rt.control(anchor,id,"start"));
    assert.deepEqual(await all(id=>rt.pass(anchor,id,12)),[12,12,12,12]);
    await delay(140);
    await all(id=>rt.pass(anchor,id,5));
    const partial=await all(id=>rt.compare(anchor,id));
    assert.deepEqual(partial.map(x=>x.projection.signedLots),[2,-2,2,-2]);
    for(const x of partial){
        assert.equal(x.simulatedFills,1);
        assert.equal(x.projection.activeOrder.filled,2);
        assert.equal(x.projection.perpetualRisk.reservedUSD,"200.118");
    }
    await rt.close();
    rt=continuousRuntime(process.env);
    await delay(140);
    await all(id=>rt.pass(anchor,id,1));
    await all(id=>rt.control(anchor,id,"pause"));
    await all(id=>rt.pass(anchor,id,1));
    for(const x of await all(id=>rt.compare(anchor,id))){
        assert.equal(x.feed,"unavailable");
        assert.ok(x.protection);
    }
    await delay(140);
    await all(id=>rt.pass(anchor,id,8));
    for(const [i,x] of (await all(id=>rt.compare(anchor,id))).entries()){
        assert.equal(x.state,"paused");
        assert.equal(x.orders,2);
        assert.equal(x.signals,1);
        assert.equal(x.simulatedFills,4);
        assert.equal(x.projection.signedLots,0);
        assert.equal(x.projection.activeOrder,null);
        assert.equal(x.projection.perpetualRisk.reservedUSD,"0");
        assert.equal(x.projection.perpetualRisk.collateralUSD,"0");
        assert.equal(x.metrics.winRate,"0");
        assert.ok(decimal(x.metrics.drawdown)>0n);
        assert.ok(decimal(x.metrics.fundingUSD)*(i%2?1n:-1n)>0n);
        assert.equal(decimal(x.metrics.netPnlUSD),decimal(x.projection.realizedUSD)+decimal(x.metrics.fundingUSD)-decimal(x.metrics.feesUSD));
        assert.deepEqual((await db.query("select journal_id from ta.posting where account_id=$1 group by journal_id having sum(delta)<>0",[ids[i]])).rows,[]);
    }
    await all(id=>rt.control(anchor,id,"resume"));
    await all(id=>rt.control(anchor,id,"stop"));
});
test("fenced market event replay and missing funding block fresh exposure while preserving exits",async t=>{
 const anchor=await isolatedContinuousAnchor(baseAnchor);
    const rt=continuousRuntime(process.env),store=createFuturesStore("PAPER",process.env);
    t.after(()=>Promise.all([rt.close(),store.close()]));
    const runner=createFuturesRunner("PAPER",process.env,undefined,store);
    const id=randomUUID(),worker=randomUUID(),child={...anchor,accountId:id};
    await rt.enrollFixture(anchor,id,variants[0],"1h","missing");
    await rt.control(anchor,id,"start");
    const lease=await store.continuous(child,"claim",id,worker);
    const tape=fixtureTape("1h","missing"),fence={worker,epoch:lease.epoch};
    const step=i=>runner.consume(child,tape[i],i,fence);
    for(let i=0;i<=16;i++)await step(i);
    assert.deepEqual(await step(16),await step(16));
    assert.equal((await rt.compare(anchor,id)).simulatedFills,1);
    const order=(await rt.compare(anchor,id)).projection.activeOrder;
    await assert.rejects(store.step(child,randomUUID(),tape[17],17,async (_,gate)=>{
        await gate("fill",randomUUID(),{orderId:order.orderId,epoch:order.epoch,price:"50974.5",lots:2,
            effectiveCut:tape[17].effectiveAt,fee:"0.06014991"});
        throw Error("unobserved match accepted");
    },fence),/invalid fixture match/);
    await assert.rejects(runner.consume(child,{...tape[17],askLots:999},17,fence),/Unpinned/);
    await rt.control(anchor,id,"pause");
    await assert.rejects(step(17),/lease/);
    await rt.pass(anchor,id,10);
    const x=await rt.compare(anchor,id);
    assert.equal(x.projection.perpetualRisk.fundingStatus,"missing_rate");
    assert.equal(x.metrics.fundingUSD,"0");
    assert.equal(x.projection.signedLots,0);
});
test("fixture liquidation reconciles mandatory reductions after margin breach",async t=>{
 const anchor=await isolatedContinuousAnchor(baseAnchor);
    const rt=continuousRuntime(process.env),id=randomUUID();
    t.after(rt.close);
    await rt.enrollFixture(anchor,id,variants[1],"1d","liquidation");
    await rt.control(anchor,id,"start");
    for(let i=0;i<5;i++){await rt.pass(anchor,id,12);await delay(130);}
    const x=await rt.compare(anchor,id);
    assert.equal(x.projection.perpetualRisk.liquidationState,"deficit");
    assert.equal(x.projection.signedLots,0);
    assert.ok(decimal(x.projection.perpetualRisk.flatDeficitUSD)>0n);
});
