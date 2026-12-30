import {test} from "node:test";
import assert from "node:assert/strict";
import {evaluateSnapshot,validSnapshot,periodStart,periodIds,syntheticBars,day,source} from "../src/strategyDaily/model.ts";
import {computeStrategyDaily,disabledBoard} from "../src/strategyDaily/schedule.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";

const cut="2026-12-30T00:00:00.000Z",end=Date.parse(cut);
test("calendar windows are exact UTC clamped months/years and fifteen days",()=>{
 assert.equal(periodStart("15d",end),end-15*day);
 assert.equal(periodStart("1m",Date.UTC(2024,2,31)),Date.UTC(2024,1,29));
 assert.equal(periodStart("1y",Date.UTC(2024,1,29)),Date.UTC(2023,1,28));
 assert.equal(periodStart("3y",Date.UTC(2024,1,29)),Date.UTC(2021,1,28));
 assert.equal(periodStart("5y",Date.UTC(2024,1,29)),Date.UTC(2019,1,28));
 const short=syntheticBars(end-(15+22)*day,end);
 assert.equal(short.length,37);assert.equal(short.at(-1).time,end/1000-86400);
});
test("exact seven TESTNET rules share causal windows; identical PAPER IDs are not false returns",async()=>{
 const a=await evaluateSnapshot(cut),b=await evaluateSnapshot(cut);
 assert.deepEqual(a,b);assert.ok(validSnapshot(a));assert.deepEqual(a.periods.map(p=>p.id),periodIds);
 assert.equal(a.periods[0].bars,15);assert.equal(a.periods[0].warmupBars,22);
 for(const p of a.periods){
  assert.equal(p.end,cut);assert.equal(p.start,new Date(periodStart(p.id,end)).toISOString());
  assert.equal(p.bars,(end-Date.parse(p.start))/day);assert.match(p.dataHash,/^[a-f0-9]{64}$/);
  assert.equal(p.results.length,11);
  assert.ok(p.results.slice(0,7).every(r=>r.mode==="TESTNET"&&(r.status==="ready"?r.reason===null&&typeof r.netPct==="string"&&r.fills<=p.bars+1:r.status==="unavailable"&&r.reason==="invalid_simulation"&&r.netPct===null&&r.drawdownPct===null&&r.fills===null)));
  assert.ok(p.results.slice(7).every(r=>r.mode==="PAPER"&&r.status==="unavailable"&&r.reason==="unsupported_strategy_mode"&&r.netPct===null&&r.drawdownPct===null&&r.fills===null));
 }
 assert.ok(a.periods.slice(0,5).every(p=>p.results.slice(0,7).every(r=>r.status==="ready")));
 assert.equal(a.periods.at(-1).results[0].reason,"invalid_simulation"); // insolvency is not a legitimate zero
 // Scenario observations are immutable when extending a future cut; result
 // values change only from a changed window, never from future observations.
 const earliest=periodStart("5y",end)-22*day;
 assert.deepEqual(syntheticBars(earliest,end+day).slice(0,-1),syntheticBars(earliest,end));
 const future=await evaluateSnapshot(cut,(start,end)=>syntheticBars(start,end+day));
 assert.deepEqual(a,future);
 assert.throws(()=>periodStart("7d",end));await assert.rejects(evaluateSnapshot("2026-12-30T00:01:00.000Z"));
});
test("missing and corrupt observations cannot appear as valid zero; affected windows only",async()=>{
 const missing=await evaluateSnapshot(cut,(start,end)=>syntheticBars(start+day,end));
 assert.ok(validSnapshot(missing));assert.equal(missing.periods.at(-1).dataHash,null);
 assert.ok(missing.periods.at(-1).results.slice(0,7).every(r=>r.reason==="insufficient_history"&&r.netPct===null));
 assert.ok(missing.periods[0].results.slice(0,7).every(r=>r.status==="ready"));
 const corrupt=await evaluateSnapshot(cut,(start,end)=>{const a=syntheticBars(start,end);a.at(-1).close="-1";return a;});
 assert.ok(validSnapshot(corrupt));assert.ok(corrupt.periods.every(p=>p.dataHash===null&&p.results.slice(0,7).every(r=>r.reason==="invalid_simulation"&&r.netPct===null)));
 const a=await evaluateSnapshot(cut);
 const changed=structuredClone(a);changed.periods[0].results[7]={...changed.periods[0].results[0],mode:"PAPER"};
 assert.equal(validSnapshot(changed),false);
 const board={...a,source,status:"ready",lastSuccess:cut,nextRefresh:new Date(end+day).toISOString(),marketHistory:{available:false,reason:"historical_source_rights_required"}};
 assert.ok(futuresValid("StrategyBacktestBoard",board));
 assert.ok(futuresValid("StrategyBacktestBoard",disabledBoard()));
 assert.equal(futuresValid("StrategyBacktestBoard",{...board,tenantId:"private"}),false);
});
test("isolated worker evaluates deterministic daily snapshot and aborts safely",{timeout:30000},async()=>{
 const t=performance.now();const actual=await computeStrategyDaily(cut,new AbortController().signal);
 console.info("strategy_lab_daily_compute_ms",Math.round(performance.now()-t));
 assert.deepEqual(actual,await evaluateSnapshot(cut));
 const controller=new AbortController();controller.abort();await assert.rejects(computeStrategyDaily(cut,controller.signal),/stopped/);
});
