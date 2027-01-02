import assert from "node:assert/strict";
import test from "node:test";
import {matchesKernelOwnerReceipt,createKernelOwnerReceiptReader,validKernelScanChallenge,matchesPhysicalKernelOwnerReceipt,createPhysicalKernelOwnerReader} from "../src/runtime/kernelOwnerReceipt.ts";
const pin={release:"a".repeat(40),closureDigest:"b".repeat(64),kernelPid:27,kernelStartTime:"111",lockDev:"5",lockInode:"13",paperUid:2104,paperGid:2104};
const bootId="a1b2c3d4-0123-4567-89ab-0123456789ab";
const base={revision:"b29-kernel-owner-receipt.1",release:pin.release,closureDigest:pin.closureDigest,kernelPid:27,kernelStartTime:"111",lockDev:"5",lockInode:"13",bootId,scanMonoMs:1000,issuedMonoMs:2000,expiresMonoMs:3500,nonce:"c".repeat(64)};
const wire=(patch={})=>{const o={...base,...patch};return Buffer.from(JSON.stringify(Object.fromEntries(Object.keys(o).sort().map(k=>[k,o[k]]))));};
test("exact root receipt data and finite monotonic expiry, no owner promotion",()=>{
 assert.equal(matchesKernelOwnerReceipt(wire(),pin,bootId,2000),true);
 assert.equal(matchesKernelOwnerReceipt(wire(),pin,bootId,3499),true);
 const nearlyStale={scanMonoMs:1000,issuedMonoMs:15999,expiresMonoMs:16000};
 assert.equal(matchesKernelOwnerReceipt(wire(nearlyStale),pin,bootId,15999),true);
 assert.equal(matchesKernelOwnerReceipt(wire(nearlyStale),pin,bootId,16000),false);
 assert.equal(matchesKernelOwnerReceipt(wire({...nearlyStale,expiresMonoMs:16001}),pin,bootId,15999),false);
 for(const now of [1999,3500,NaN,-1])assert.equal(matchesKernelOwnerReceipt(wire(),pin,bootId,now),false);
 for(const patch of [{kernelPid:28},{kernelStartTime:"112"},{lockInode:"14"},{lockDev:"6"},{release:"d".repeat(40)},{closureDigest:"d".repeat(64)},{bootId:"b1b2c3d4-0123-4567-89ab-0123456789ab"},{issuedMonoMs:2500},{expiresMonoMs:3501},{scanMonoMs:2001},{scanMonoMs:0,issuedMonoMs:14999,expiresMonoMs:16499},{nonce:"bad"},{owner:"verified"}])assert.equal(matchesKernelOwnerReceipt(wire(patch),pin,bootId,2000),false,JSON.stringify(patch));
 assert.equal(matchesKernelOwnerReceipt(Buffer.from(wire().toString().replace("{",'{"kernelPid":27,')),pin,bootId,2000),false);
 assert.equal(matchesKernelOwnerReceipt(Buffer.from(" ".repeat(2049)),pin,bootId,2000),false);
 // Pure bytes matching is not equivalent to actual supervisor filesystem proof.
 assert.equal(createKernelOwnerReceiptReader(pin).verified(),false);
});
test("challenge exact nonce, monotonic age and no caller claim",()=>{
 const q={revision:"b29-kernel-scan-challenge.1",nonce:"a".repeat(64),issuedMonoMs:100};
 assert.equal(validKernelScanChallenge(q,100),true);assert.equal(validKernelScanChallenge(q,3099),true);
 for(const x of [{...q,owner:"verified"},{...q,nonce:"x"},{...q,issuedMonoMs:101}])assert.equal(validKernelScanChallenge(x,100),false);
 assert.equal(validKernelScanChallenge(q,3100),false);
});

test("physical kernel owner proof is distinct from PAPER scan readiness and pinned to its own process",()=>{
 const {paperUid,paperGid,...common}=pin,physical={...common,kernelUid:2101,socketGid:2103};
 const {scanMonoMs,...body}=base;
 const proof=(patch={})=>{const o={...body,revision:"b29-kernel-physical-owner.1",...patch};return Buffer.from(JSON.stringify(Object.fromEntries(Object.keys(o).sort().map(k=>[k,o[k]]))));};
 assert.equal(matchesPhysicalKernelOwnerReceipt(proof(),physical,bootId,2000),true);
 assert.equal(matchesPhysicalKernelOwnerReceipt(proof(),physical,bootId,3499),true);
 for(const now of [1999,3500,NaN])assert.equal(matchesPhysicalKernelOwnerReceipt(proof(),physical,bootId,now),false);
 for(const patch of [{scanMonoMs:1000},{kernelPid:28},{kernelStartTime:"112"},{lockInode:"14"},{closureDigest:"d".repeat(64)},{expiresMonoMs:3501},{revision:base.revision},{apiPid:99},{nonce:"bad"}])
  assert.equal(matchesPhysicalKernelOwnerReceipt(proof(patch),physical,bootId,2000),false,JSON.stringify(patch));
 assert.equal(matchesPhysicalKernelOwnerReceipt(wire(),physical,bootId,2000),false);
 assert.equal(matchesKernelOwnerReceipt(proof(),pin,bootId,2000),false);
 assert.equal(createPhysicalKernelOwnerReader(physical).verified(),false);
});
