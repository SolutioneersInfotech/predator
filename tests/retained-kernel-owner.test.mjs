import assert from "node:assert/strict";
import test from "node:test";
import {matchesRetainedKernelLock,createRetainedKernelOwnerObserver} from "../src/runtime/retainedKernelOwner.ts";
const pin={release:"a".repeat(40),closureDigest:"b".repeat(64),kernelPid:101,kernelStartTime:"42",lockDev:"2058",lockInode:"123",kernelUid:2101,socketGid:2103,lockFd:7};
const record="1: FLOCK ADVISORY WRITE 101 08:0a:123 0 EOF";
const fd="pos:\t0\nlock:\t"+record+"\n";
test("exact same physical FLOCK record must be retained in FD and global table",()=>{
 assert.equal(matchesRetainedKernelLock(fd,record,pin),true);
 assert.equal(matchesRetainedKernelLock(fd,record+"\n2: -> FLOCK ADVISORY WRITE 102 08:0a:123 0 EOF",pin),true);
 for(const changed of [record.replace("WRITE","READ"),record.replace("101","102"),record.replace("123","124"),record.replace("08:0a","08:0b"),record.replace("EOF","1"),record+"\n"+record,""])
  assert.equal(matchesRetainedKernelLock(fd,changed,pin),false,changed);
 assert.equal(matchesRetainedKernelLock("pos: 0",record,pin),false);
 assert.equal(matchesRetainedKernelLock(fd,record,{...pin,lockDev:"0"}),false);
});
test("wrong local PID and forged pin cannot establish initial certification",()=>{
 assert.deepEqual(createRetainedKernelOwnerObserver(pin).observe(),{retained:"unverified",root:"unavailable"});
 assert.throws(()=>createRetainedKernelOwnerObserver({...pin,lockFd:2}),/unavailable/);
});
