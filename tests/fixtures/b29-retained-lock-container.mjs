// Mounted only in the no-network disposable root custody fixture. Root
// publication here is explicitly synthetic; the inherited FLOCK is real.
import assert from "node:assert/strict";
import {closeSync,readSync,writeSync} from "node:fs";
import {createRetainedKernelOwnerObserver} from "/fixture/retainedKernelOwner.js";
assert.equal(process.env.B29_HOSTED_FIXTURE,"1");
const pin=JSON.parse(process.argv[2]),ready=Number(process.argv[3]),gate=Number(process.argv[4]);
assert.equal(process.pid,pin.kernelPid);
const observer=createRetainedKernelOwnerObserver(pin);
assert.deepEqual(observer.observe(),{retained:"verified",root:"verified"});
writeSync(ready,Buffer.from("R"));closeSync(ready);
const command=Buffer.alloc(1);
assert.equal(readSync(gate,command,0,1,null),1);assert.equal(command.toString(),"W");closeSync(gate);
assert.deepEqual(observer.observe(),{retained:"verified",root:"unavailable"});
closeSync(pin.lockFd);
assert.deepEqual(observer.observe(),{retained:"lost",root:"unavailable"});
assert.deepEqual(observer.observe(),{retained:"lost",root:"unavailable"});
