import test from "node:test";
import assert from "node:assert/strict";
import {summarize,repeated} from "./fixtures/b29-role-resource.mjs";
test("bounded role resource sample summaries use real median, nearest-rank p95 and max",()=>{
 assert.deepEqual(summarize([10,1,3,2]),{count:4,p50Ms:2.5,p95Ms:10,maxMs:10});
 assert.deepEqual(summarize([4]),{count:1,p50Ms:4,p95Ms:4,maxMs:4});
 for(const bad of [[],[NaN],[-1],Array(65).fill(1)])assert.throws(()=>summarize(bad));
});
test("fixed role workload joins all workers and refuses unbounded concurrency",async()=>{
 const values=[];let active=0,peak=0;await repeated(12,2,async()=>{
  active++;peak=Math.max(active,peak);await Promise.resolve();active--;
 },values);
 assert.equal(values.length,12);assert.equal(peak,2);assert.equal(active,0);
 await assert.rejects(repeated(1,3,async()=>{},[]));
 const failed=[];await assert.rejects(repeated(4,2,async()=>{throw Error("fixture failure");},failed),/fixture failure/);
});
