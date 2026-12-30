import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveProfile, references } from "../src/derivatives/futuresProfiles.ts";
import { evaluateFutures, futureFeatures } from "../src/derivatives/futuresSignals.ts";
import { manifest } from "../src/derivatives/futuresRunner.ts";
import { family, series } from "../integration/fixtures/futures-strategies.mjs";

const flat={held:0,age:0,rearm:0};
function frame(market,n,dir=1) {
    const spec=resolveProfile("synthetic."+market+".1"), variant=family(n);
    const inputs=series(spec.revision,variant,0,90,dir).filter(e=>e.kind==="bar")
        .map(e=>({opensAt:e.opensAt,closesAt:e.closesAt,availableAt:e.at,high:e.high,low:e.low,close:e.close}));
    return {spec,variant,inputs,frame:futureFeatures(variant,spec,inputs,inputs.at(-1).closesAt)};
}

test("signed Channel Breaker requires a strict crossing and never logs a signed price",()=>{
    const {spec,variant,frame:f}=frame("brent",2,-1);
    const evaluate=x=>evaluateFutures(variant,spec,x,flat,"3200").target;
    assert.equal(f.regimeInputs.rankBasis,"atr");
    assert.equal(evaluate(f).lots,-6);
    assert.equal(evaluate({...f,close:f.entry.low}).kind,"hold");
    assert.equal(evaluate({...f,previousClose:"-50"}).kind,"hold");
    assert.throws(()=>manifest("PAPER",family(1),spec.revision),/qualified price domain/);
});

test("Volatility Shield remains long/flat and respects lag, known equity, and holding time",()=>{
    const {spec,variant,frame:f,inputs}=frame("sp500",3);
    const x=evaluateFutures(variant,spec,f,flat,"3200").target;
    assert.ok(x.lots>0);
    assert.throws(()=>evaluateFutures(variant,spec,f,{...flat,held:-1},"3200"),/long\/flat/);
    assert.equal(evaluateFutures(variant,spec,{...f,laggedVol:"0"},flat,"3200").target.kind,"hold");
    assert.equal(evaluateFutures(variant,spec,f,flat,null).target.kind,"hold");
    assert.equal(evaluateFutures(variant,spec,f,{...flat,held:4,age:14},"3200").target.lots,0);
    const edited=structuredClone(inputs);
    edited.at(-1).availableAt++;
    assert.throws(()=>futureFeatures(variant,spec,edited,inputs.at(-1).closesAt),/unavailable/);
});

test("Range Master rejects zero variance, volatility invalidation and same-side rearm",()=>{
    const {spec,variant,frame:f}=frame("stock",4,-1);
    assert.ok(evaluateFutures(variant,spec,f,flat,"3200").target.lots>0);
    assert.equal(evaluateFutures(variant,spec,{...f,sd:"0"},flat,"3200").target.kind,"hold");
    assert.equal(evaluateFutures(variant,spec,{...f,regime:{...f.regime,volatility:"high"}},{...flat,held:3},"3200").target.lots,0);
    assert.equal(evaluateFutures(variant,spec,f,{...flat,rearm:1},"3200").target.kind,"hold");
    for(const id of references) assert.throws(()=>resolveProfile(id),/non-executable/);
});
