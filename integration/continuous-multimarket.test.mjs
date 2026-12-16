import {isolatedContinuousAnchor} from "./fixtures/continuous-anchor.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
import {continuousRuntime} from "../src/derivatives/continuous/runtime.ts";
const baseAnchor={tenantId:"00000000-0000-4000-8000-000000000001",memberId:"00000000-0000-4000-8000-000000000002",accountId:"b1100000-0000-4000-8000-000000000001"};
test("dated PAPER enrollment, restart and confirmed-flat rollover",{timeout:240000},async t=>{
 const anchor=await isolatedContinuousAnchor(baseAnchor);
 let runtime=continuousRuntime(process.env);
 t.after(()=>runtime.close());
 const revisions=["gold","silver","wti","brent","sp500","sensex","stock","crypto"];
 for(const [i,product] of revisions.entries()){
  await runtime.enroll(anchor,"f0300000-0000-4000-8000-"+String(i+1).padStart(12,"0"),"TA-002.futures@1","1d","3200","synthetic."+product+".1");
 }
 for(const [i] of revisions.entries()){
  const bot="f0300000-0000-4000-8000-"+String(i+1).padStart(12,"0");
  await runtime.control(anchor,bot,"start");
  assert.equal(await runtime.pass(anchor,bot,12),12);
 }
 await assert.rejects(async()=>runtime.enroll(anchor,"f0300000-0000-4000-8000-000000000099","TA-001.futures@1","1d","3200","synthetic.wti.1"));
 await assert.rejects(async()=>runtime.enroll(anchor,"f0300000-0000-4000-8000-000000000099","TA-002.futures@1","1d","3200","synthetic.sp500.reference"));
 await assert.rejects(runtime.enroll(anchor,"f0300000-0000-4000-8000-000000000098","TA-002.futures@1","1d","3200","synthetic.crypto.1"),/continuous enrollment denied/);
 const id="f0300000-0000-4000-8000-000000000001";

 while((await runtime.status(anchor,id)).cursor<525){await runtime.pass(anchor,id,12);await delay(105);}
 const cursor=(await runtime.status(anchor,id)).cursor;
 await runtime.close();runtime=continuousRuntime(process.env);
 assert.equal((await runtime.status(anchor,id)).cursor,cursor);
 while((await runtime.status(anchor,id)).cursor<1050){await runtime.pass(anchor,id,12);await delay(105);}
 const status=await runtime.status(anchor,id);
 assert.equal(status.projection.revision,"synthetic.gold.2");
 const metrics=await runtime.metrics(anchor,id);
 assert.ok(Number(metrics.feesUSD)>0,"strategy-generated confirmed fills required");
 assert.equal(metrics.fundingUSD,"0");
 const silver="f0300000-0000-4000-8000-000000000002";
 while((await runtime.status(anchor,silver)).cursor<1050){await runtime.pass(anchor,silver,12);await delay(105);}
 const silverStatus=await runtime.status(anchor,silver);
 assert.equal(silverStatus.projection.signedLots,0);
 assert.ok(Number((await runtime.metrics(anchor,silver)).feesUSD)>0);
 await delay(105);
 assert.equal(await runtime.pass(anchor,silver,12),12);
 assert.equal((await runtime.status(anchor,silver)).projection.signedLots,0);
 assert.equal((await runtime.status(anchor,silver)).projection.revision,"synthetic.silver.1");
});
