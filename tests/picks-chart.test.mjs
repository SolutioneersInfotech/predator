import {test} from "node:test";
import assert from "node:assert/strict";
import {simulatedPlans} from "../src/picks/plans.ts";
import {pickChartFrame} from "../src/picks/chart.ts";
import {digest} from "../src/derivatives/futuresRunner.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";
test("revision chart is causal, deterministic and contains only available HLC",()=>{
 const p=simulatedPlans(91)[0],frame=pickChartFrame(p);
 assert.ok(futuresValid("ExpertPickChartFrame",frame));
 assert.deepEqual(frame,pickChartFrame(p));
 assert.ok(frame.series.every(b=>b.availableAt<=p.asOf));
 assert.equal(frame.series.at(-1).availableAt,p.asOf);
 assert.equal("open" in frame.series[0],false);
 const {dataHash,...content}=frame;
 assert.equal(dataHash,digest(content));
 assert.notEqual(pickChartFrame({...p,revision:"2"}).dataHash,dataHash);
});
