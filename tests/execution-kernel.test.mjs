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

test("shared current execution scope authority preserves primary binding and revocation policy",async()=>{
 const {executionScopeAuthority}=await import("../src/runtime/executionKernel.ts");
 const binding={issuer:"https://fixture.invalid",subject:"fixture",tenantId:"tenant",memberId:"member",
   accounts:{PAPER:"paper",BACKTEST:"backtest"},permissions:["bot.manage","audit.read"]};
 let current=[{...binding,state:"ready"}],error=false,reads=0;
 const directory={list:async(...args)=>{
   assert.deepEqual(args,[undefined,undefined,"tenant","member"]);reads++;
   if(error)throw Error("directory unavailable");
   return current;
 }};
 const scope={tenantId:"tenant",memberId:"member"};
 const authorize=executionScopeAuthority([],directory);
 assert.equal(await authorize(scope),true);
 current=[{...binding,state:"ready",permissions:["bot.manage","picks.read"]}];
 assert.equal(await authorize(scope),false);
 current=[{...binding,state:"revoked"}];
 assert.equal(await executionScopeAuthority([binding],directory)(scope),false);
 current=[];assert.equal(await authorize(scope),false);
 error=true;await assert.rejects(authorize(scope),/directory unavailable/);
 assert.equal(reads,5);
 assert.equal(await executionScopeAuthority([binding])(scope),true);
 assert.equal(await executionScopeAuthority([binding])({...scope,memberId:"other"}),false);
});

test("staged composition cannot start closed or owner-lost, fails configuration without transport and cannot restart",async()=>{
 const {createStableTestnetKernel}=await import("../src/runtime/stableTestnetKernel.ts");
 const owner=new AbortController(),shutdown=new AbortController();
 let calls=0;const transport=async()=>{calls++;throw Error("unexpected transport")};
 const closed=createStableTestnetKernel({env:{},ownerLost:owner.signal,shutdown:shutdown.signal,transport});
 await closed.close();assert.equal(closed.state,"closed");
 await assert.rejects(closed.start(),/already started or closed/);
 const unavailable=createStableTestnetKernel({env:{},ownerLost:owner.signal,shutdown:shutdown.signal,transport});
 await assert.rejects(unavailable.start(),/unavailable/);
 assert.equal(unavailable.state,"closed");assert.equal(unavailable.scanned,false);
 await assert.rejects(unavailable.start(),/already started or closed/);
 const lost=createStableTestnetKernel({env:{},ownerLost:owner.signal,shutdown:shutdown.signal,transport});
 owner.abort();await lost.close();assert.equal(lost.state,"closed");
 await assert.rejects(lost.start(),/already started or closed/);
 assert.equal(calls,0);
});
