// Explicit local integration check. Never use an existing REDIS_URL.
import express from "express";
import {Redis} from "ioredis";
import {randomUUID} from "node:crypto";
import {astraRouter} from "../../src/runtime/astra.ts";
import {sessionRouter} from "../../src/session/router.ts";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createServer} from "node:net";
import {setTimeout as wait} from "node:timers/promises";
import {test} from "node:test";
import assert from "node:assert/strict";
import {scopedCache} from "../../src/infrastructure/scopedCache.ts";
import {newsReader} from "../../src/runtime/intelligence-news.ts";

async function disposableRedis(t){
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
 return {server,config:{CACHE_PROVIDER:"redis",REDIS_URL:"redis://127.0.0.1:"+port}};
}

test("two Redis clients share flights, expiry and atomic budgets; outage cannot enable inference",{timeout:20000},async t=>{
 const {server,config}=await disposableRedis(t);
 const env={...config,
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

test("Astra replicas enforce member and global admission before evidence reads, including loss of Redis",{timeout:20000},async t=>{
 const {server,config}=await disposableRedis(t);
 const origin="https://workspace.invalid",csrfToken=randomUUID(),tenantId=randomUUID();
 const userId=randomUUID(),otherTenant=randomUUID();
 const {promise:hold,resolve:release}=Promise.withResolvers();
 const started=[];
 let reads=0;
 async function replica(){
  let session;
  const auth={read:async()=>session,withSession:async(_,s,work)=>{
   const signal=started[reads++];
   if(signal){signal.resolve();await hold;}
   return work();
  }};
  const astra=astraRouter(config,auth,async()=>[]);
  const app=express();
  app.use("/api/v1",sessionRouter(origin,auth,{},undefined,express.Router().use("/copilot",astra.router)));
  const http=app.listen(0,"127.0.0.1");
  await once(http,"listening");
  t.after(()=>{release();astra.close();http.close();});
  return async(tenant=tenantId,user=userId)=>{
   session={userId:user,tenantId:tenant,csrfToken,permissions:["account.read","bot.manage","audit.read"]};
   const result=await fetch("http://127.0.0.1:"+http.address().port+"/api/v1/copilot/ask",{
    method:"POST",headers:{origin,cookie:"__Host-ta_session="+"z".repeat(43),"X-CSRF-Token":csrfToken,"Content-Type":"application/json"},
    body:JSON.stringify({mode:"testnet",question:"Show my positions"})
   });
   await result.text();
   return result.status;
  };
 }
 const [a,b]=await Promise.all([replica(),replica()]);
 // Await the Redis handshake through the public route before holding any requests.
 const probe=async ask=>{
  for(let n=0;n<100;n++){
   const status=await ask(randomUUID(),randomUUID());
   if(status===200)return;
   assert.equal(status,503);await wait(25);
  }
  assert.fail("Redis connection unavailable");
 };
 await probe(a);await probe(b);
 reads=0;started.push(Promise.withResolvers(),Promise.withResolvers());
 const first=a();
 await started[0].promise;
 assert.equal(await b(),429);
 const second=b(otherTenant);
 await started[1].promise;
 assert.equal(await a(tenantId,randomUUID()),429);
 assert.equal(reads,2);
 release();
 assert.deepEqual(await Promise.all([first,second]),[200,200]);
 for(let i=0;i<14;i++)assert.equal(await (i%2?a:b)(),200);
 assert.equal(await b(),429);
 assert.equal(await a(),429);
 assert.equal(reads,16);
 const exited=once(server,"exit");
 server.kill();await exited;
 assert.equal(await b(otherTenant),503);
 assert.equal(reads,16);
});

test("a superseded Astra lease cannot return evidence or release the new owner's slot",{timeout:10000},async t=>{
 const {config}=await disposableRedis(t);
 const cache=scopedCache(config,"astra");
 const control=new Redis(config.REDIS_URL);
 t.after(()=>{control.disconnect();cache.close();});
 await control.ping();
 for(let i=0;i<100&&!cache.health().healthy;i++)await wait(25);
 const member=randomUUID(),replacement=randomUUID();
 let slot;
 await assert.rejects(cache.admitted([member],2,async()=>{
  [slot]=await control.keys("ta:astra:v1:slots:*");
  const ttl=await control.pttl(slot);
  assert.ok(ttl>0&&ttl<=30000);
  assert.ok(!(await control.get(slot)).includes(member));
  await control.set(slot,replacement,"PX",30000);
  return "evidence";
 }),/Admission lost/);
 assert.equal(await control.get(slot),replacement);
});
