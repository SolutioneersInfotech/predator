import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {match} from "../src/backtest/simulator.ts";
import {dataset,hash,validate} from "../src/backtest/manifest.ts";
import {profile,syntheticExperiment} from "../src/backtest/synthetic.ts";
import {decimal,format} from "../src/quantitative/decimal.ts";
const {vectors}=JSON.parse(readFileSync(new URL("../docs/codex-evidence/03-design/D05-golden-vectors.json",import.meta.url)));
const vector=id=>vectors.find(v=>v.id===id);
const order=(overrides={})=>({id:"fixture",logicalId:"order-0",side:"buy",lots:"1",filled:"0",
    acceptedAt:100,until:10000,limit:null,executions:[],reason:"entry",...overrides});
function quote(key,effective,available,ask,askLots="1",replenishment=key) {
    return {kind:"quote",id:key,replenishment,effectiveAt:effective,availableAt:available,bid:ask,ask,askLots,bidLots:askLots};
}
test("D05 causal activation permits only a subsequent independently available match event",()=>{
    const v=vector("sim-causal-activation"),used={};
    const p={...profile,latencyMs:v.inputs.latency,slippageTicks:0};
    const matches=v.inputs.events.map(e=>[e.key,match(order(),quote(e.key,e.effective,e.available,e.ask),p,used)]).filter(([,r])=>r);
    assert.equal(matches[0][0],v.expected.eligibleFirstKey);
    assert.equal(matches[0][1].price,v.expected.confirmedFills[0].price);
});
test("D05 participation/impact/limit vector suppresses repeated liquidity budgets",()=>{
    const v=vector("sim-partial-limit");
    const p={...profile,latencyMs:0,participation:"0.5",impactTicks:2,slippageTicks:1};
    const scaled=s=>format(decimal(s)/5n);
    const o=order({lots:"5",limit:scaled(v.inputs.limit)}),fills=[],prices=[];
    let used={};
    for (const e of v.inputs.eventsAfterActivation) {
        const r=match(o,quote(e.key,200,200,scaled(e.ask),String(e.displayLots),e.replenishment),p,used);
        fills.push(r?Number(r.lots):0);
        if (r) {o.filled=String(BigInt(o.filled)+BigInt(r.lots));used=r.used;prices.push(r.price);}
    }
    assert.deepEqual(fills,v.expected.filledLotsByEvent);
    assert.deepEqual(prices,v.expected.pricesByFilledEvent.map(scaled));
});
test("fees retain fractional lot notional and half-even cents, with explicit zero liquidity",()=>{
    const p={...profile,latencyMs:0,slippageTicks:0,feeRate:"0.01"};
    assert.equal(match(order({lots:"2"}),quote("fee",200,200,"10000","2"),p,{}).fee,"0.2");
    assert.ok(match(order(),quote("prototype",200,200,"10000","1","constructor"),p,{}));
    assert.equal(match(order(),quote("none",200,200,"10000","0"),p,{}),null);
    assert.equal(match(order(),quote("stale",200,10200,"10000"),p,{}),null);
});
test("immutable manifests reject mode/profile drift and liquidity time aliasing",async()=>{
    const {manifest,events}=await syntheticExperiment();
    assert.equal(dataset([...events,...events]).length,events.length);
    assert.throws(()=>validate({...manifest,mode:"LIVE"},events,manifest.codeHash),/unpinned/);
    assert.throws(()=>validate({...manifest,profile:{...profile,feeRate:null}},events,manifest.codeHash));
    assert.throws(()=>validate({...manifest,datasetHash:hash([])},events,manifest.codeHash),/unpinned/);
    assert.throws(()=>dataset([quote("one",200,200,"10"),quote("alias",201,201,"10","1","one")]),/liquidity identity/);
});
