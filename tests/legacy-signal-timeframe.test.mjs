import test from "node:test";
import assert from "node:assert/strict";
import yahoo from "yahoo-finance2";
import axios from "axios";
import {computeSignal,summarizeOverall} from "../src/services/signalEngine.ts";
import {clearCache,setCacheValue} from "../src/utils/cache.ts";

const hour=3600000;
function quotes(end,count,step=hour){
  return Array.from({length:count},(_,i)=>({
    date:new Date(end-(count-i)*step),open:100+i,high:102+i,low:99+i,close:101+i,
  }));
}
test.beforeEach(clearCache);
test.afterEach(clearCache);

test("Yahoo never substitutes hourly or daily data for unsupported timeframes",async t=>{
  const chart=t.mock.method(yahoo,"chart",async(_,options)=>({quotes:quotes(options.period2,60)}));
  const hourly=await computeSignal("ABC","1h",100,"stock");
  assert.equal(hourly.snapshot.price,160);
  assert.equal(chart.mock.calls[0].arguments[1].interval,"1h");
  setCacheValue("signal:ABC:4h:100:stock",{...hourly,tf:"4h",signal:"BUY"},45000);
  for(const tf of ["4h","2h","constructor"]){
    const unavailable=await computeSignal("ABC",tf,100,"stock");
    assert.equal(unavailable.tf,tf);
    assert.equal(unavailable.reason,"unsupported_timeframe");
    assert.equal(unavailable.signal,"WAIT");
    assert.ok(Object.values(unavailable.snapshot).every(x=>x===null));
    assert.deepEqual(summarizeOverall([unavailable]),{bias:"Neutral",confidence:0,bestTimeframe:""});
    assert.deepEqual(summarizeOverall([unavailable,hourly]),summarizeOverall([hourly]));
  }
  assert.equal(chart.mock.callCount(),1);
});

test("only complete Yahoo OHLC bars count towards the minimum history",async t=>{
  t.mock.method(yahoo,"chart",async(symbol,{period2})=>{
    const rows=quotes(period2,symbol==="SHORT"?60:61);
    rows.at(-2).close=null;
    const forming={...rows.at(-1),date:new Date(+period2-1),high:999,close:999};
    return {quotes:[...rows,forming]};
  });
  const short=await computeSignal("SHORT","1h",100,"stock");
  assert.equal(short.signal,"WAIT");
  assert.equal(short.snapshot.price,null);
  const complete=await computeSignal("FULL","1h",100,"stock");
  assert.equal(complete.snapshot.price,161);
  assert.equal(complete.keyLevels.resistance,162);
});

test("cache separates providers, native intervals and limits while retaining Binance 4h",async t=>{
  const chart=t.mock.method(yahoo,"chart",async(_,{interval,period2})=>({
    quotes:quotes(period2,60,interval==="1wk"?168*hour:hour)
  }));
  const get=t.mock.method(axios,"get",async url=>{
    const interval=new URL(url).searchParams.get("interval");
    const close=interval==="4h"?400:300;
    return {data:quotes(Date.now(),60,interval==="4h"?4*hour:hour)
      .map(q=>[+q.date,close,close+1,close-1,close,1])};
  });
  for(let i=0;i<2;i++){
    assert.equal((await computeSignal("BTCUSDT","1h",100,"stock")).snapshot.price,160);
    assert.equal((await computeSignal("BTCUSDT","1h",100)).snapshot.price,300);
    assert.equal((await computeSignal("BTCUSDT","4h",100,"crypto")).snapshot.price,400);
    assert.equal((await computeSignal("BTCUSDT","4h",100,"stock")).signal,"WAIT");
    await computeSignal("BTCUSDT","1w",100,"stock");
    await computeSignal("BTCUSDT","1h",101,"stock");
  }
  assert.deepEqual(chart.mock.calls.map(c=>c.arguments[1].interval),["1h","1wk","1h"]);
  assert.equal(get.mock.callCount(),2);
});
