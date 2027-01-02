import test from "node:test";
import assert from "node:assert/strict";
import {guardedHintTransport,deltaPrivateFeed} from "../src/brokers/deltaStream.ts";
const turn=()=>new Promise(r=>setImmediate(r));
const wait=async predicate=>{for(let i=0;i<40;i++){if(predicate())return;await turn();}assert.ok(predicate());};
function setup(){
 let current=true,allowed=true,opens=0,denials=0,closes=0,checks=0,cb,handle,pause;
 const sent=[];
 const gate={current:()=>current,allow:async()=>{checks++;if(pause)await pause;return allowed;},denied:()=>{denials++;handle?.close();}};
 const connect=(url,callbacks)=>{opens++;cb=callbacks;return {send:s=>sent.push(JSON.parse(s)),close:()=>closes++};};
 const feed=deltaPrivateFeed({connect:guardedHintTransport(connect,gate),url:"fixture",clock:()=>"1000000000",auth:()=>({type:"auth"}),decode:()=>null,now:Date.now,reconnectMs:1});
 handle={close:feed.stream(()=>{})};
 return {sent,get cb(){return cb;},get opens(){return opens;},get denials(){return denials;},get closes(){return closes;},get checks(){return checks;},
  allow:v=>{allowed=v;},owner:v=>{current=v;},pause:v=>{pause=v;},close:()=>handle.close()};
}
test("guarded hint checks open, auth and both post-auth frames",async()=>{
 const t=setup();try{
  await wait(()=>t.opens===1);t.cb.open();await wait(()=>t.sent.length===1);
  t.cb.message(JSON.stringify({type:"auth",success:true}));await wait(()=>t.sent.length===3);
  assert.deepEqual(t.sent.map(x=>x.type),["auth","enable_heartbeat","subscribe"]);assert.equal(t.checks,4);
 }finally{t.close();}
});
test("scope revocation before auth closes without sending credentials",async()=>{
 const t=setup();try{
  await wait(()=>t.opens===1);t.allow(false);t.cb.open();await wait(()=>t.denials===1);
  assert.equal(t.sent.length,0);assert.equal(t.closes,1);
 }finally{t.close();}
});
test("physical owner loss during async admission prevents actual open",async()=>{
 let release;const t=setup();try{
  t.pause(new Promise(r=>release=r));await wait(()=>t.checks===1);t.owner(false);release();
  await wait(()=>t.denials===1);assert.equal(t.opens,0);
 }finally{t.close();}
});
test("explicit close during async admission prevents actual open",async()=>{
 let release;const t=setup();t.pause(new Promise(r=>release=r));await wait(()=>t.checks===1);t.close();release();await turn();await turn();assert.equal(t.opens,0);
});
test("post-auth authority denied before subscription",async()=>{
 const t=setup();try{
  await wait(()=>t.opens===1);t.cb.open();await wait(()=>t.sent.length===1);t.allow(false);
  t.cb.message(JSON.stringify({type:"auth",success:true}));await wait(()=>t.denials===1);assert.equal(t.sent.length,1);assert.equal(t.closes,1);
 }finally{t.close();}
});
test("network reconnect rechecks scope before opening new socket",async()=>{
 const t=setup();try{
  await wait(()=>t.opens===1);t.allow(false);t.cb.gap();await new Promise(r=>setTimeout(r,20));
  assert.equal(t.opens,1);assert.equal(t.denials,1);assert.equal(t.closes,1);
 }finally{t.close();}
});
test("owner loss without incoming messages closes within watchdog interval",async()=>{
 const t=setup();try{
  await wait(()=>t.opens===1);t.owner(false);await new Promise(r=>setTimeout(r,1100));
  assert.equal(t.denials,1);assert.equal(t.closes,1);assert.equal(t.sent.length,0);
 }finally{t.close();}
});
test("hung authority check expires without opening network socket",async()=>{
 const t=setup();try{
  t.pause(new Promise(()=>{}));await wait(()=>t.checks===1);await new Promise(r=>setTimeout(r,1100));
  assert.equal(t.denials,1);assert.equal(t.opens,0);
 }finally{t.close();}
});
