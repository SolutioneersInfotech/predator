import {test} from "node:test";
import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
import {continuousRuntime} from "../src/derivatives/continuous/runtime.ts";
const anchor={tenantId:"00000000-0000-4000-8000-000000000001",memberId:"00000000-0000-4000-8000-000000000002",accountId:"b1100000-0000-4000-8000-000000000001"};
test("dated PAPER enrollment, restart and confirmed-flat rollover",{timeout:120000},async t=>{
 let runtime=continuousRuntime(process.env);
 t.after(()=>runtime.close());
 const revisions=["gold","silver","wti","brent","sp500","sensex","stock","crypto"];
 for(const [i,product] of revisions.entries()){
  await runtime.enroll(anchor,"f0300000-0000-4000-8000-"+String(i+1).padStart(12,"0"),"TA-002.futures@1","1d","3200","synthetic."+product+".1");
 }
 const id="f0300000-0000-4000-8000-000000000001";
 await runtime.control(anchor,id,"start");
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
 await runtime.control(anchor,silver,"start");
 assert.equal(await runtime.pass(anchor,silver,12),12);
 assert.equal((await runtime.status(anchor,silver)).projection.revision,"synthetic.silver.1");
});
