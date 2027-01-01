import assert from "node:assert/strict";
import test from "node:test";
import {decodeSupervisorChallenge,answerSupervisorOnce,runSupervisorReadinessHeartbeat} from "../src/runtime/kernelSupervisorChannel.ts";
import {monotonicMs} from "../src/runtime/kernelOwnerReceipt.ts";
test("fixed root challenge parser rejects malformed, duplicate, stale and extra fields",()=>{
 const q={revision:"b29-kernel-scan-challenge.1",nonce:"a".repeat(64),issuedMonoMs:monotonicMs()};
 assert.deepEqual(decodeSupervisorChallenge(Buffer.from(JSON.stringify(q))),q);
 for(const wire of [Buffer.alloc(1025),Buffer.from("bad"),Buffer.from(JSON.stringify({...q,owner:"verified"})),Buffer.from(JSON.stringify({...q,issuedMonoMs:q.issuedMonoMs-3001})),Buffer.from(JSON.stringify(q).replace("{",'{"nonce":"'+q.nonce+'",'))])assert.throws(()=>decodeSupervisorChallenge(wire),/unavailable/);
});
test("mismatched process identity or preexisting abort cannot call responder",async()=>{
 const c={version:"testnet-cross-uid-path.1",kernelUid:0,apiUid:2102,socketGid:2103};
 const controller=new AbortController();
 assert.equal(await answerSupervisorOnce(c,controller.signal,async()=>assert.fail("unsafe responder")),false);
 controller.abort();assert.equal(await answerSupervisorOnce(c,controller.signal,async()=>assert.fail("unsafe responder")),false);
});

test("staged readiness heartbeat serializes attempts and does not treat unavailable supervisor as owner exit",async()=>{
 let count=0,release;
 const controller=new AbortController();
 const running=runSupervisorReadinessHeartbeat(controller.signal,async()=>{
  count++;
  if(count===1){await new Promise(r=>release=r);return false;}
  controller.abort();throw Error("supervisor unavailable");
 });
 for(let i=0;i<100&&count===0;i++)await new Promise(r=>setTimeout(r,5));
 assert.equal(count,1);
 await new Promise(r=>setTimeout(r,300));
 assert.equal(count,1);
 release();
 await running;
 assert.equal(count,2);
 let called=false;
 await runSupervisorReadinessHeartbeat(controller.signal,async()=>{called=true;return true});
 assert.equal(called,false);
});
