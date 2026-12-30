import {test} from "node:test";
import assert from "node:assert/strict";
import {evaluateLab,labCuts,labDataAt,pickSources} from "../src/picks/labSource.ts";
import {labBoard} from "../src/picks/labBoard.ts";
import {computeLab,labScanner} from "../src/picks/labScanner.ts";

test("LAB registry and causal board keep wall clock separate from synthetic source",()=>{
 assert.equal(pickSources.lab.origin,"SIMULATED");assert.equal(pickSources.lab.requiresBrokerConnection,false);
 assert.equal(pickSources.delta.requiresApprovedRights,true);assert.throws(()=>evaluateLab(62));
 const cut=91,plans=evaluateLab(cut),now=Date.parse("2026-01-01T00:00:00Z");
 assert.ok(plans.length);assert.ok(plans.every(p=>p.origin==="SIMULATED"&&p.previewAuthority==="NONE"&&Date.parse(p.asOf)<=labDataAt(cut)));
 assert.ok(plans.every(p=>p.revisions.every(r=>Date.parse(r.at)<=labDataAt(cut))&&p.historicalOutcomes.every(r=>Date.parse(r.observedAt)<=labDataAt(cut))));
 const checkpoint={cut,plans,health:"ready",lastAttempt:new Date(now-100).toISOString(),lastSuccess:new Date(now).toISOString()};
 const active=labBoard(true,checkpoint,"current",undefined,now),history=labBoard(true,checkpoint,"history",undefined,now);
 assert.equal(active.dataAsOf,new Date(labDataAt(cut)).toISOString());assert.notEqual(active.dataAsOf,active.checkedAt);
 assert.ok(active.items.every(p=>p.status==="ACTIVE"&&Date.parse(p.expiresAt)>labDataAt(cut)));
 assert.ok(history.items.every(p=>p.status!=="ACTIVE"));
 assert.equal(labBoard(false,checkpoint,"history").items.length,0);
 assert.equal(labBoard(true,undefined,"current").health,"warming");
 assert.throws(()=>labBoard(true,checkpoint,"history","61:20"),/lab_cursor_changed/);
 assert.throws(()=>labBoard(true,checkpoint,"history","91:501"),/invalid_lab_cursor/);
 assert.equal(labBoard(true,{...checkpoint,plans:[],health:"ready"},"current").count,0);
});
test("isolated LAB evaluation matches deterministic source and aborts",{timeout:20000},async()=>{
 const c=new AbortController();const plans=await computeLab(91,c.signal);
 assert.ok(plans.length);assert.deepEqual(plans,evaluateLab(91));c.abort();await assert.rejects(computeLab(61,c.signal),/LAB stopped/);
});
test("bounded LAB scheduler fences authorization, deduplicates concurrent polls, and records failure",async()=>{
 const scope={tenantId:"t",memberId:"m",accountId:"a"},c=new AbortController(),calls=[];
 let authorized=true,waiting,release;
 const store={async labReplay(s,op,p){assert.deepEqual(s,scope);calls.push([op,p]);return op==="claim"?{lease:"lease",nextCut:61}:true;},async close(){calls.push(["close"]);}};
 const evaluate=async()=>{waiting=true;await new Promise(r=>release=r);return evaluateLab(61);};
 const scanner=labScanner({},c.signal,async()=>authorized,evaluate,store);
 let running=scanner.poll([scope]);while(!waiting)await new Promise(r=>setTimeout(r,0));
 assert.equal(scanner.poll([scope]),undefined);authorized=false;release();await running;
 assert.deepEqual(calls.map(x=>x[0]),["claim"]);await scanner.poll([scope]);assert.equal(calls.length,1);await scanner.close();
 authorized=true;const broken=labScanner({},c.signal,async()=>true,async()=>{throw Error("synthetic error")},store);
 await broken.poll([scope]);assert.deepEqual(calls.slice(-2).map(x=>x[0]),["claim","fail"]);await broken.close();
 assert.deepEqual(labCuts,[61,91,110,151,191,218,219,220,230]);
});
