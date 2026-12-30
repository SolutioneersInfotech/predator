import assert from "node:assert/strict";
import test from "node:test";
import { candleSignal, candleStrategies } from "../src/strategy/candleSignals.ts";

const end=1_800_000_000, sec=300;
function bars(...tail){
  return [...Array(22-tail.length).fill(100),...tail].map((x,i)=>({
    close:String(x),high:String(x),low:String(x),time:end-(22-i)*sec
  }));
}
const decide=(name,candles,held=0,basis=null,unit=1,now=end)=>candleSignal(name+".futures@1",candles,sec,now,held,unit,basis,"0.000000000000000001").action;

test("Grid Bot crosses one rung per unit, never catches up a gap or doubles a partial fill",()=>{
  assert.equal(decide("grid",bars(99)),"buy");
  assert.equal(decide("grid",bars(101)),"sell");
  assert.equal(decide("grid",bars(99),1,"99"),"hold");
  assert.equal(decide("grid",bars(98)),"hold");
  assert.equal(decide("grid",bars(98),1,"99"),"buy");
  assert.equal(decide("grid",bars(98),1,"97"),"hold");
  assert.equal(decide("grid",bars(98),1,null),"hold");
  assert.equal(decide("grid",bars(98),1,"99",2),"hold");
  assert.equal(decide("grid",bars(103),-4,"101.5",2),"sell");
  assert.equal(decide("grid",bars(104),-6,"102",2),"hold");
  assert.equal(decide("grid",bars(100),-2,"102"),"exit");
  assert.equal(decide("grid",bars(101),1,"99"),"exit");
  assert.equal(decide("grid",bars("101.000000000000000001")),"sell");
  assert.equal(decide("grid",bars("100.999999999999999999")),"hold");
});

test("Donchian needs a new close outside the prior 20-bar channel and exits on a 10-bar break",()=>{
  assert.equal(decide("donchian",bars(102)),"buy");
  assert.equal(decide("donchian",bars(102,103)),"hold");
  assert.equal(decide("donchian",bars(98)),"sell");
  assert.equal(decide("donchian",bars(102),1),"hold");
  assert.equal(decide("donchian",bars(80,...Array(10).fill(100),98),1),"exit");
  assert.equal(decide("donchian",bars(102),-1),"exit");
});

test("Bollinger waits for re-entry on the same side of the mean and exits on convergence",()=>{
  assert.equal(decide("bands",bars(100)),"hold");
  assert.equal(decide("bands",bars(90)),"hold");
  assert.equal(decide("bands",bars(90,98)),"buy");
  assert.equal(decide("bands",bars(110,102)),"sell");
  assert.equal(decide("bands",bars(90,101)),"hold");
  assert.equal(decide("bands",bars(90,101),1),"exit");
  assert.equal(decide("bands",bars(110,99),-1),"exit");
});

test("unsupported, malformed, short, duplicate, gapped, unfinished and stale histories never trade",()=>{
  assert.equal(decide("missing",bars(99)),"hold");
  for (const {id} of candleStrategies) {
    const valid=bars(110,102);
    const run=(c,now=end)=>candleSignal(id,c,sec,now,0,1,null,"0.01");
    assert.match(run(valid.map(b=>({...b,time:b.time-1}))).reason,/22 consecutive/);
    for (const invalid of [{high:"100.001"},{time:valid[1].time},{time:1},{low:"0"},{close:"NaN"},{high:"1"}]) {
      const input=structuredClone(valid);
      Object.assign(input[0],invalid);
      assert.match(run(input).reason,/22 consecutive/);
    }
    assert.match(run(valid.slice(1)).reason,/22 consecutive/);
    assert.match(run(valid,end-1).reason,/22 consecutive/);
    assert.match(run(valid,end+sec).reason,/22 consecutive/);
  }
});
