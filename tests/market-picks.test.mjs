import {bars,job,now} from "./fixtures/market-window.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {advance,expire} from "../src/picks/market.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";

const run=(checkpoint,n)=>advance({...job,checkpoint},bars(n),now(n));
test("closed channel crossing requires a prior neutral cut, survives restart and never republishes",()=>{
 assert.deepEqual(run({},1).events,[]);
 const first=run({},0),entry=run(JSON.parse(JSON.stringify(first.checkpoint)),1);
 assert.equal(entry.events.length,1);
 const pick=entry.events[0];
 assert.equal(pick.event,"PICK_NEW");
 assert.ok(futuresValid("MarketPickChart",pick));
 assert.deepEqual(run(entry.checkpoint,1).events,[]);
 assert.throws(()=>run(entry.checkpoint,0));
 assert.equal(run(entry.checkpoint,3).events[0].event,"INVALIDATED");
 const expired=expire({...job,checkpoint:entry.checkpoint},pick.expiresAt);
 assert.equal(expired.events[0].event,"EXPIRED");
 assert.equal(expired.checkpoint.active,undefined);
 const seen=run(entry.checkpoint,2);
 assert.equal(seen.events[0].event,"ENTRY_ZONE");
 const disputed=bars(3);
 Object.assign(disputed.at(-1),{low:"1100",high:"1300"});
 assert.equal(advance({...job,checkpoint:seen.checkpoint},disputed,now(3)).events[0].event,"AMBIGUOUS");
});
test("reject missing rights, provisional, stale, incomplete, future and unqualified observations",()=>{
 for(const name of ["strategyUse","permanentRetention","publication"])
  assert.throws(()=>advance({...job,terms:{...job.terms,[name]:false}},bars(0),now(0)),/Unqualified scan/);
 assert.throws(()=>advance({...job,until:now(0)},bars(0),now(0)));
 assert.throws(()=>advance(job,bars(0),now(0)+30000));
 assert.throws(()=>advance(job,bars(0).slice(1),now(0)));
 for(const patch of [{availableAt:now(1)},{finality:"open"},{product:{...bars(0)[0].product,environment:"india-production"}}]){
  const invalid=bars(0);Object.assign(invalid.at(-1),patch);
  assert.throws(()=>advance(job,invalid,now(0)));
 }
});

import {closedWindow} from "../src/picks/scanner.ts";
test("resume uses a confirmed shared bar, unsubscribes and falls back to history on cold restart",async()=>{
 const previous=bars(0),current=bars(1),latest=current.at(-1);
 let releases=0,reads=0;
 const source={closedBars(_p,_r,emit){
   emit({kind:"data",value:previous.at(-1)});
   emit({kind:"data",value:latest});
   return ()=>releases++;
 },async history(){reads++;return {missing:[],candles:current};}};
 const window=prior=>closedWindow(source,latest.product,"1m",latest.closesAt,60000,192,prior);
 const prime=run({},0);
 const scan=async prior=>advance({...job,checkpoint:prime.checkpoint},await window(prior),now(1));
 const resumed=await scan(previous);
 assert.equal(releases,1);
 assert.equal(reads,0);
 const cold=await scan();
 assert.equal(reads,1);
 assert.equal(cold.events[0].pickId,resumed.events[0].pickId);
 assert.deepEqual(cold.events[0].targets,resumed.events[0].targets);
});

test("post-publication samples distinguish gap-over, confirmed entry and unordered extremes",()=>{
 const published=run(run({},0).checkpoint,1).checkpoint;
 const straddling={open:"1197",low:"1100",high:"1300",close:"1199"};
 const observe=(checkpoint,n,sample)=>{
  const window=bars(n);
  Object.assign(window.at(-1),sample);
  if(n===3)Object.assign(window.at(-2),straddling);
  return advance({...job,checkpoint},window,now(n));
 };
 // Neither the open inside the zone nor either extreme is known to follow publication.
 const waiting=observe(published,2,straddling);
 assert.deepEqual(waiting.events,[]);
 assert.equal(waiting.checkpoint.active.entered,false);
 const next=sample=>observe(waiting.checkpoint,3,sample).events;
 for(const sample of [
  {open:"1199",high:"1200",low:"1194",close:"1195"},
  {open:"1195",high:"1195",low:"1194",close:"1195"}
 ]){
  const [gap]=next(sample);
  assert.equal(gap.event,"AMBIGUOUS");
  assert.equal(gap.reason,"crossed_unconfirmed");
  assert.equal(gap.entered,false);
  assert.equal(gap.targetsSeen,0);
 }
 for(const sample of [
  {open:"1197",low:"1195",high:"1199",close:"1199"},
  {open:"1199",low:"1197.5",high:"1200",close:"1199"}
 ]){
  const [confirmed]=next(sample);
  assert.equal(confirmed.event,"ENTRY_ZONE");
  assert.equal(confirmed.entered,true);
 }
 const disputed=next({open:"1199",low:"1100",high:"1300",close:"1197"});
 assert.deepEqual(disputed.map(x=>x.event),["AMBIGUOUS"]);
 assert.equal(disputed[0].entered,false);
 assert.equal(disputed[0].targetsSeen,0);
});
