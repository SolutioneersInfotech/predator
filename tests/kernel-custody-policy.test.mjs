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
