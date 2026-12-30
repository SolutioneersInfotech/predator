import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createOperationalStore} from "../src/storage/operationalStore.ts";
import {day, syntheticSpot} from "../src/marketData/gateway.ts";
import {offlineMarketData} from "../src/marketData/offlineMarketData.ts";
import {replayTrend} from "../src/marketData/replayTrend.ts";

const uid = n => "00000000-0000-4000-8000-" + String(n).padStart(12,"0");
const owner = {tenantId: uid(1), memberId: uid(2), accountId: uid(3)};
const other = {tenantId: uid(5), memberId: uid(6), accountId: uid(7)};
const spec = syntheticSpot.specId;
const time = (i, lag = 0) => new Date(Date.UTC(2025,1,1) + i*day + lag).toISOString();

function observation(i, price, revision = 1, lag = 0, closed = true) {
    const observed = closed ? time(i+1) : time(i,day/2);
    const received = closed ? time(i+1,lag) : observed;
    return {
        specId:spec, specRevision:1, revision, quoteCurrency:"USD", volumeUnit:"base",
        receivedAt:received, availableAt:received,
        provenance:{sourceId:"synthetic-spot.1",origin:"simulated",revision:String(revision),
            asOf:observed,freshness:"fresh"},
        bar:{opensAt:time(i),closesAt:time(i+1),open:price,high:price,low:price,close:price,closed,volume:"0.001"},
    };
}

test("PostgreSQL causal replay, correction, duplicate delivery, and account/mode isolation", async t => {
    const paper = createOperationalStore("PAPER",process.env);
    const backtest = createOperationalStore("BACKTEST",process.env);
    t.after(() => Promise.all([paper.close(), backtest.close()]));
    const permit = async () => true;
    const source = offlineMarketData(paper,owner,permit);
    const replay = (gateway,cut=time(3)) => gateway.replay(spec,1,time(0),time(4),cut);
    const v = JSON.parse(readFileSync(new URL("../docs/codex-evidence/03-design/D05-golden-vectors.json",import.meta.url)))
        .vectors.find(vector => vector.id === "feature-late-revision");
    const rows = v.inputs.rows;

    assert.equal(await source.ingest(observation(0,"4",1,0,false)),"provisional");
    assert.deepEqual((await replay(source,time(1))).slots,[{kind:"gap",closesAt:Date.parse(time(1))}]);
    const initial = observation(rows[0].i,rows[0].close);
    const pair = await Promise.all([source.ingest(initial), source.ingest(initial)]);
    assert.deepEqual(pair.sort(),["duplicate","inserted"]);
    await source.ingest(observation(rows[1].i,rows[1].close));
    assert.equal(await source.ingest(observation(rows[2].i,rows[2].close,2,3*day)),"inserted");
    assert.equal(await source.ingest(initial),"duplicate");
    await assert.rejects(source.ingest(observation(0,"5")),/Conflicting/);
    await assert.rejects(source.ingest(observation(0,"15",4,4*day)),/out-of-order/);

    const before = await replay(source, time(v.inputs.decideAt));
    assert.equal(before.slots.length,3,"future interval is excluded");
    assert.equal(before.slots[2].kind,"gap");
    const after = await replay(source,time(4));
    const params = {fast:2,slow:3,momentum:20,volatility:20,annualObservations:"365",wilder:14,efficiency:10,channel:20,rank:60};
    const original = replayTrend(before,"PAPER-fixture",params);
    const corrected = replayTrend(after,"PAPER-fixture",params);
    assert.equal(original.outputs[1].features.emaFast.value,v.expected.originalDecisionSma);
    assert.equal(corrected.outputs[1].features.emaFast.value,v.expected.revisedDisplaySma);
    assert.notEqual(original.key,corrected.key);
    assert.deepEqual(replayTrend(await replay(source), "PAPER-fixture",params),original);
    assert.equal((await replay(offlineMarketData(backtest,owner,permit))).slots[0].kind,"gap");
    assert.equal((await replay(offlineMarketData(paper,other,permit))).slots[0].kind,"gap");
    await assert.rejects(replay(offlineMarketData(paper,{...owner,accountId:uid(4)},permit)),/account unavailable/);
    await assert.rejects(replay(offlineMarketData(paper,owner,async()=>false)),/entitlement/);
});

test("runtime boundary rejects invalid units, precision, provenance, mode and revision", async t => {
    const paper = createOperationalStore("PAPER",process.env);
    t.after(() => paper.close());
    const input = observation(4,"10");
    const source = offlineMarketData(paper,owner,async()=>true);
    await assert.rejects(source.ingest({...input,specRevision:2}),/Unknown instrument revision/);
    await assert.rejects(source.ingest({...input,bar:{...input.bar,open:"10.001"}}),/units/);
    await assert.rejects(source.ingest({...input,bar:{...input.bar,volume:"0.0001"}}),/units/);
    await assert.rejects(source.ingest({...input,volumeUnit:"quote"}),/Invalid bar binding/);
    await assert.rejects(source.ingest({...input,availableAt:time(4)}),/timestamps/);
    await assert.rejects(source.ingest({...input,availableAt:time(5).replace(".000Z",".0001Z")}),/millisecond/);
    await assert.rejects(source.ingest({...input,provenance:{...input.provenance,origin:"verified"}}),/Invalid bar binding/);
    assert.throws(() => offlineMarketData({mode:"LIVE"},owner,async()=>true),/Unsupported market data mode/);
    const late = observation(4,"10",1,2_000);
    assert.equal(await source.ingest(late),"inserted");
    const cut = asOf => source.replay(spec,1,time(4),time(5),asOf);
    assert.equal((await cut(time(5,1_999))).slots[0].kind,"gap");
    assert.equal((await cut(time(5,2_000))).slots[0].kind,"closed");
});
