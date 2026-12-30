import test from "node:test";
import assert from "node:assert/strict";
import {scopedCache} from "../src/infrastructure/scopedCache.ts";
import {newsReader} from "../src/runtime/intelligence-news.ts";

test("memory deduplicates, expires, isolates scopes and enforces independent quotas",async t=>{
 let now=1000000,calls=0;
 const cache=scopedCache({},"test",()=>now);t.after(()=>cache.close());
 const get=(scope="a")=>cache.get([scope,"item"],now+900000,async()=>++calls);
 assert.deepEqual(await Promise.all([get(),get(),get()]),[1,1,1]);
 assert.equal(await get("b"),2);
 now+=899999;
 assert.equal(await get(),1);
 now++;
 assert.equal(await get(),3);
 assert.equal(cache.health().coalesced,2);
 assert.equal(cache.health().hits,1);
 assert.equal(await cache.allow(["ai"],1,60000),true);
 assert.equal(await cache.allow(["ai"],1,60000),false);
 now+=60000;
 assert.equal(await cache.allow(["ai"],1,60000),true);
});

test("news and Gemini reuse original observations for 900s and enforce grant cutoff",async()=>{
 let now=1800000000000,feeds=0,ai=0;
 const news=newsReader({NEWS_API_KEY:"mock",GEMINI_API_KEY:"mock",TA_INTELLIGENCE_AI_PER_HOUR:"5"},async url=>{
  if(url.hostname==="newsapi.org"){
   feeds++;
   return Response.json({status:"ok",articles:[{title:"Bitcoin outlook",description:"Published analysis",source:{name:"Source"},
    url:"https://example.invalid/news",publishedAt:new Date(now-100).toISOString()}]});
  }
  ai++;
  return Response.json({candidates:[{content:{parts:[{text:JSON.stringify([{index:0,theme:"Bitcoin",summary:"Published",impact:"low",sentiment:"neutral"}])}]}}]});
 },()=>now);
 const expiry=now+1000000;
 const get=()=>news("member","Bitcoin",true,expiry);
 const result=await get();
 assert.equal(result.overallSentiment,"neutral");
 now+=899999;
 assert.deepEqual(await get(),result);
 assert.deepEqual([feeds,ai],[1,1]);
 now++;
 assert.equal((await get()).observedAt,now);
 assert.deepEqual([feeds,ai],[2,2]);
 now=expiry;
 assert.equal((await get()).state,"unavailable");
 assert.deepEqual([feeds,ai],[2,2]);
});

test("invalid Redis configuration never falls back or echoes credentials",()=>{
 for(const env of [{CACHE_PROVIDER:"other"},{CACHE_PROVIDER:"redis"},{CACHE_PROVIDER:"redis",REDIS_URL:"redis://mock:private@example.invalid"}])
  assert.throws(()=>scopedCache(env,"test"),e=>/^Invalid (protected REDIS_URL configuration|CACHE_PROVIDER)$/.test(e.message));
});
