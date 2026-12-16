import {isolatedContinuousAnchor} from "./fixtures/continuous-anchor.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
import {continuousRuntime} from "../src/derivatives/continuous/runtime.ts";
import {createFuturesStore} from "../src/derivatives/store.ts";
import {createFuturesRunner} from "../src/derivatives/futuresRunner.ts";
import {decimal} from "../src/quantitative/decimal.ts";
import {syntheticEvent} from "../src/derivatives/continuous/runtime.ts";

const prefix="00000000-0000-4000-8000-00000000000";
const baseAnchor={tenantId:prefix+"1",memberId:prefix+"2",accountId:"b1100000-0000-4000-8000-000000000001"};
const baseForeign={tenantId:prefix+"5",memberId:prefix+"6",accountId:"b1100000-0000-4000-8000-000000000002"};
const ids=["b132b000-0000-4000-8000-000000000001","b132b000-0000-4000-8000-000000000002"];
const restarted="b132b000-0000-4000-8000-000000000003";

test("PostgreSQL continuous PAPER scopes jobs, fences expired authority and preserves protection while paused",async t=>{
 const anchor=await isolatedContinuousAnchor(baseAnchor);
 const foreign=await isolatedContinuousAnchor(baseForeign);
    const a=continuousRuntime(process.env),b=continuousRuntime(process.env);
    const store=createFuturesStore("PAPER",process.env);
    t.after(()=>Promise.all([a.close(),b.close(),store.close()]));
    await a.enroll(anchor,ids[0],"TA-003.futures@1","1m","100000");
    await a.enroll(anchor,ids[1],"TA-002.futures@1","30m","6000");
    assert.equal(await a.pass(anchor,ids[0]),0);
    assert.equal((await a.list(foreign)).length,0);
    await assert.rejects(a.status(foreign,ids[0]));
    for(const id of ids)await a.control(anchor,id,"start");
    const child={...anchor,accountId:ids[0]};
    const lease=await store.continuous(child,"claim",ids[0],restarted);
    assert.equal(await b.pass(anchor,ids[0]),0);
    await a.control(anchor,ids[0],"pause");
    const runner=createFuturesRunner("PAPER",process.env,undefined,store);
    const event=syntheticEvent(lease.manifest,0);
    await assert.rejects(runner.consume(child,event,0,{worker:restarted,epoch:lease.epoch}));
    await assert.rejects(runner.consume(child,event,0));
    assert.equal(await b.pass(anchor,ids[0],1),1);
    await a.control(anchor,ids[0],"resume");
    for(let i=0;i<37;i++){
        await Promise.all(ids.map(id=>b.pass(anchor,id,12)));
        await delay(110);
    }
    const before=(await a.status(anchor,ids[0])).projection;
    assert.ok(before.signedLots>0,"expected a strategy-generated long before the protective drop");
    await a.control(anchor,ids[0],"pause");
    for(let i=0;i<4;i++){await b.pass(anchor,ids[0],12);await delay(110);}
    const after=(await a.status(anchor,ids[0])).projection;
    assert.equal(after.signedLots,0);
    const metrics=await a.metrics(anchor,ids[0]);
    assert.ok(Number(metrics.feesUSD)>0);
    assert.ok(metrics.closedOrderCount>0);
    assert.equal(decimal(metrics.netPnlUSD),decimal(after.realizedUSD)-decimal(metrics.feesUSD)+decimal(metrics.fundingUSD));
    assert.ok((await a.status(anchor,ids[1])).cursor>100);
    await a.control(anchor,ids[0],"stop");
    const cursor=(await a.status(anchor,ids[0])).cursor;
    assert.equal(await b.pass(anchor,ids[0],1),1);
    assert.equal((await a.status(anchor,ids[0])).cursor,cursor+1);
    await delay(110);
    const next=await store.continuous(child,"claim",ids[0],restarted);
    const input=syntheticEvent(next.manifest,next.cursor);
    const fence={worker:restarted,epoch:next.epoch};
    await assert.rejects(runner.consume(child,{...input,bid:"101"},next.cursor,fence),/Unpinned continuous observation/);
    const first=await runner.consume(child,input,next.cursor,fence);
    assert.deepEqual(await runner.consume(child,input,next.cursor,fence),first);
    assert.equal((await a.status(anchor,ids[0])).cursor,next.cursor+1);
});
