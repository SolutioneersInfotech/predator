import test from "node:test";
import assert from "node:assert/strict";
import {fork} from "node:child_process";
import {fileURLToPath} from "node:url";
import {createExecutionKernelLoop} from "../src/runtime/executionKernel.ts";

test("kernel preserves startup then serial ticks, failure metrics and cooperative stop; no duplicate start",async()=>{
 const calls=[],metrics={failures:0},signal=new AbortController(),auth=async()=>true;
 let release,waiter,attempts=0;
 const service={metrics,reconcileOnStartup:async a=>{assert.equal(a,auth);calls.push("startup");},tickAll:async a=>{
   assert.equal(a,auth);calls.push("tick");if(++attempts===1)throw Error("fixture");}};
 const next=()=>new Promise(resolve=>{waiter=resolve;});
 const kernel=createExecutionKernelLoop(service,auth,signal.signal,async s=>{
   if(waiter){waiter();waiter=undefined;}
   if(s.aborted)return;
   await new Promise(resolve=>{
     const done=()=>{s.removeEventListener("abort",done);resolve();};
     release=done;s.addEventListener("abort",done,{once:true});
   });
 });
 const first=next();await kernel.start();await first;
 assert.deepEqual(calls,["startup","tick"]);assert.equal(kernel.scanned,false);assert.equal(metrics.failures,1);
 await assert.rejects(kernel.start(),/already started/);
 const second=next();release();await second;assert.equal(kernel.scanned,true);
 kernel.stop();await kernel.join();
 assert.deepEqual(calls,["startup","tick","tick"]);assert.equal(metrics.failures,1);
});

function fixture(role,version,t){
 const child=fork(fileURLToPath(new URL("./fixtures/execution-kernel-owner.mjs",import.meta.url)),[role,version],{
   execArgv:["--import","tsx"],stdio:["ignore","ignore","pipe","ipc"]});
 const pending=[],queued=[];let failure;
 child.on("message",m=>{if(pending.length)pending.shift().resolve(m);else queued.push(m);});
 child.on("error",error=>{failure=error;for(const p of pending.splice(0))p.reject(error);});
 child.on("exit",code=>{if(code!==0){failure=Error("fixture exit "+code);for(const p of pending.splice(0))p.reject(failure);}});
 t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();});
 return {child,next:()=>failure?Promise.reject(failure):queued.length?Promise.resolve(queued.shift()):new Promise((resolve,reject)=>pending.push({resolve,reject}))};
}
test("synthetic mixed-version replacement retains one stable owner process and cadence", {timeout:15000},async t=>{
 const owner=fixture("owner","v1",t),startup=await owner.next(),first=await owner.next();
 assert.equal(startup.kind,"startup");assert.equal(first.kind,"tick");assert.equal(first.ticks,1);
 const original=owner.child.pid;assert.equal(first.pid,original);
 const a=fixture("component","v1",t),prior=await a.next();assert.equal(prior.version,"v1");assert.notEqual(prior.pid,original);
 owner.child.send("step");const second=await owner.next();assert.equal(second.pid,original);assert.equal(second.ticks,2);
 const b=fixture("component","v2",t),replacement=await b.next();assert.equal(replacement.version,"v2");assert.notEqual(replacement.pid,original);
 owner.child.send("step");const third=await owner.next();assert.equal(third.kind,"tick");assert.equal(third.pid,original);assert.equal(third.ticks,3);
 owner.child.send("stop");const stopped=await owner.next();assert.deepEqual(stopped,{kind:"stopped",pid:original,ticks:3,failures:0});
});
