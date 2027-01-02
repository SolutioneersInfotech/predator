import test from "node:test";
import assert from "node:assert/strict";
import {createKernelCustodyPolicyFixture} from "../src/runtime/kernelCustodyPolicy.ts";
test("fresh initial root and retained holder, later publisher outage only closes new admission evidence",()=>{
 let sample={retained:"verified",root:"unavailable"};
 const policy=createKernelCustodyPolicyFixture(()=>sample);
 assert.deepEqual(policy.observe(),{state:"waiting",retainExistingOwner:false,freshAdmissionEvidence:false});
 sample={retained:"verified",root:"verified"};
 assert.deepEqual(policy.observe(),{state:"certified",retainExistingOwner:true,freshAdmissionEvidence:true});
 sample={retained:"verified",root:"unavailable"};
 assert.deepEqual(policy.observe(),{state:"certified",retainExistingOwner:true,freshAdmissionEvidence:false});
 sample={retained:"verified",root:"verified"};
 assert.deepEqual(policy.observe(),{state:"certified",retainExistingOwner:true,freshAdmissionEvidence:true});
});
test("missing or uncertain actual local holder is sticky after certification, root never promotes it",()=>{
 for(const bad of [{retained:"lost",root:"unavailable"},{retained:"unverified",root:"verified"},null]){
  let sample={retained:"verified",root:"verified"};
  const policy=createKernelCustodyPolicyFixture(()=>{if(!sample)throw Error("unavailable");return sample;});
  assert.equal(policy.observe().freshAdmissionEvidence,true);
  sample=bad;
  assert.deepEqual(policy.observe(),{state:"lost",retainExistingOwner:false,freshAdmissionEvidence:false});
  sample={retained:"verified",root:"verified"};
  assert.deepEqual(policy.observe(),{state:"lost",retainExistingOwner:false,freshAdmissionEvidence:false});
 }
});
test("initial physical publication waits only a bounded interval and never promotes after loss or abort",async()=>{
 const {waitForInitialCustodyFixture}=await import("../src/runtime/kernelCustodyPolicy.ts");
 let now=0,checks=0;
 const waiting={state:"waiting",retainExistingOwner:false,freshAdmissionEvidence:false};
 const ready={state:"certified",retainExistingOwner:true,freshAdmissionEvidence:true};
 const lost={state:"lost",retainExistingOwner:false,freshAdmissionEvidence:false};
 const signal=new AbortController().signal;
 assert.equal(await waitForInitialCustodyFixture(()=>++checks<3?waiting:ready,signal,()=>now,async()=>{now+=100}),true);
 assert.equal(checks,3);
 now=0;checks=0;
 assert.equal(await waitForInitialCustodyFixture(()=>{checks++;return waiting},signal,()=>now,async()=>{now+=100}),false);
 assert.equal(now,4000);assert.equal(checks,40);
 assert.equal(await waitForInitialCustodyFixture(()=>lost,signal,()=>0,async()=>assert.fail("lost must not wait")),false);
 const ctl=new AbortController();ctl.abort();
 assert.equal(await waitForInitialCustodyFixture(()=>assert.fail("aborted must not read"),ctl.signal,()=>0,async()=>assert.fail("aborted must not wait")),false);
});
