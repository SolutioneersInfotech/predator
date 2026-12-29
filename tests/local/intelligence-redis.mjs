// Explicit local integration check. Never use an existing REDIS_URL.
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createServer} from "node:net";
import {setTimeout as wait} from "node:timers/promises";
import {test} from "node:test";
import assert from "node:assert/strict";
import {scopedCache} from "../../src/infrastructure/scopedCache.ts";
import {newsReader} from "../../src/runtime/intelligence-news.ts";

test("two Redis clients share flights, expiry and atomic budgets; outage cannot enable inference",{timeout:20000},async t=>{
 const probe=createServer().listen(0,"127.0.0.1");
 await once(probe,"listening");
 const {port}=probe.address();
 await new Promise(resolve=>probe.close(resolve));
 const server=spawn("redis-server",["--bind","127.0.0.1","--port",String(port),"--save","","--appendonly","no","--loglevel","notice"],
  {stdio:["ignore","pipe","ignore"]});
 t.after(()=>{if(server.exitCode===null)server.kill();});
 await new Promise((resolve,reject)=>{
  server.once("error",reject);
  server.once("exit",()=>reject(Error("Disposable Redis exited")));
  server.stdout.on("data",chunk=>{if(chunk.toString().includes("Ready to accept connections"))resolve();});
 });
 const env={CACHE_PROVIDER:"redis",REDIS_URL:"redis://127.0.0.1:"+port,
    GEMINI_API_KEY:"mock",NEWS_API_KEY:"mock",TA_INTELLIGENCE_AI_PER_HOUR:"1"};
 const a=scopedCache(env,"test"),b=scopedCache(env,"test");
 t.after(()=>{a.close();b.close();});
 for(let i=0;i<100&&(!a.health().healthy||!b.health().healthy);i++)await wait(25);
 assert.ok(a.health().healthy&&b.health().healthy);
 let loads=0;
 const get=cache=>cache.get(["scoped"],Date.now()+500,async()=>{loads++;await wait(75);return "ok";});
 assert.deepEqual(await Promise.all([get(a),get(b)]),["ok","ok"]);
 assert.equal(loads,1);
 assert.equal(a.health().hits+b.health().hits,1);
 await wait(525);
 assert.equal(await get(b),"ok");
 assert.equal(loads,2);
 const checks=await Promise.all(Array.from({length:32},(_,i)=>(i%2?a:b).allow(["requests","member"],20,60000)));
 assert.equal(checks.filter(Boolean).length,20);
 let paid=0,feeds=0,interrupt=false;
 const mock=async url=>{
  if(url.hostname==="newsapi.org"){
   feeds++;
   if(interrupt){const done=once(server,"exit");server.kill();await done;}
   return Response.json({status:"ok",articles:[{title:"Bitcoin movement",source:{name:"Source"},
     url:"https://source.invalid/news",publishedAt:new Date().toISOString(),description:"Bitcoin movement"}]});
  }
  paid++;
  return Response.json({candidates:[{content:{parts:[{text:"[]"}]}}]});
 };
 const expiry=Date.now()+60000;
 const read=(cache,user)=>newsReader(env,mock,Date.now,cache)(user,"Bitcoin",true,expiry);
 await Promise.all([read(a,"one"),read(b,"one"),read(b,"two")]);
 assert.equal(feeds,2);
 assert.equal(paid,1);
 interrupt=true;
 const result=await newsReader({...env,TA_INTELLIGENCE_AI_PER_HOUR:"10"},mock,Date.now,a)("three","Bitcoin",true,expiry);
 assert.equal(result.state,"unavailable");
 assert.equal(paid,1);
 await assert.rejects(b.allow(["new"],1,10000),/coordination unavailable/);
 assert.equal(b.health().healthy,false);
});
