import assert from "node:assert/strict";
import {test} from "node:test";
import {newsReader} from "../src/runtime/intelligence-news.ts";

const now=Date.UTC(2026,1,20),origin="https://publisher.invalid";
const asset={code:"NVDA",kind:"equity"};
const models={openai:"gpt-5",anthropic:"claude-sonnet-4-5",gemini:"gemini-2.5-flash",perplexity:"openai/gpt-5"};
const config=id=>({TA_NEWS_GEMINI_LICENSE:"ranked-feed-v1",TA_NEWS_DISCOVERY_PROVIDER:id,TA_NEWS_DISCOVERY_MODEL:models[id],
 [id.toUpperCase()+"_API_KEY"]:"mock",TA_NEWS_PUBLISHER_FEEDS:origin+"/feed.json",
 TA_INTELLIGENCE_AI_PER_HOUR:"10",GEMINI_API_KEY:"mock"});
const story={title:"Nvidia reports earnings",url:origin+"/a",summary:"Revenue rose.",date_published:new Date(now-3600000).toISOString()};
const row={url:story.url,summary:story.summary,theme:"earnings",impact:"high",category:"earnings",sentiment:"positive"};
const feed=items=>Response.json({version:"https://jsonfeed.org/version/1.1",items});
function reply(id,urls,rows){
 const text=JSON.stringify(rows);
 if(id==="gemini")return Response.json({candidates:[{content:{parts:[{text}]},groundingMetadata:{
  groundingSupports:[{groundingChunkIndices:urls.map((_,i)=>i)}],groundingChunks:urls.map(uri=>({web:{uri}}))}}]});
 if(id==="anthropic")return Response.json({content:[{type:"text",text,citations:urls.map(url=>({type:"web_search_result_location",url}))}]});
 return Response.json({status:"completed",output:[{type:"search_results",results:urls.map((url,id)=>({url,id}))},
  {type:"message",content:[{type:"output_text",text,annotations:id==="openai"?urls.map(url=>({type:"url_citation",url})):[]}]}]});
}
const read=(reader,approved=Object.keys(models))=>reader("tenant","Nvidia",true,now+900000,asset,approved);
for(const id of Object.keys(models))test(id+" native search, exact publisher record, no redundant inference",async()=>{
 const calls=[];
 const reader=newsReader(config(id),async(url,opts)=>{
  calls.push({url,opts});
  if(url.origin===origin)return feed([story]);
  return reply(id,[story.url],[{...row,title:"Invented",publishedAt:"wrong"}]);
 },()=>now);
 const [a,b]=await Promise.all([read(reader),read(reader)]);
 assert.deepEqual(a,b);
 assert.equal(a.items[0].title,story.title);
 assert.equal(a.items[0].publishedAt,story.date_published);
 assert.equal(a.items[0].category,"earnings");
 assert.equal(a.items[0].analyzedBy,id+"/"+models[id]);
 assert.equal(calls.length,2);
 assert.equal(calls[1].opts.headers,undefined);
 assert.equal(calls[1].opts.redirect,"error");
 assert.match(calls[0].opts.body,/equity news on Nvidia \(NVDA\)/);
 assert.equal(JSON.parse(calls[0].opts.body).tools.length,1);
});
test("missing native evidence, opaque links, invalid publisher metadata and expired rights fail closed",async()=>{
 for(const [urls,record] of [[[],story],[["https://opaque.invalid/link"],story],[ [story.url],{...story,date_published:"2026-02-20"}],
  [[story.url],{...story,title:"Unrelated"}],[[story.url],{...story,url:origin+"/other"}]]){
  const reader=newsReader(config("openai"),async url=>url.origin===origin?feed([record]):reply("openai",urls,[row]),()=>now);
  assert.equal((await read(reader)).state,"unavailable");
 }
 let calls=0;
 const reader=newsReader(config("gemini"),async()=>{calls++},()=>now);
 assert.equal((await read(reader,[])).state,"unavailable");
 assert.equal((await reader("tenant","Nvidia",true,now,asset,["gemini"])).state,"unavailable");
 assert.equal(calls,0);
});
test("one NewsAPI fallback, independent analysis, syndicated duplicates and impact ordering",async()=>{
 const calls=[];
 const reader=newsReader({...config("openai"),TA_NEWS_FALLBACK:"newsapi",NEWS_API_KEY:"mock",
  TA_NEWS_ANALYSIS_PROVIDER:"anthropic",TA_NEWS_ANALYSIS_MODEL:models.anthropic,ANTHROPIC_API_KEY:"mock"},async(url,opts)=>{
  calls.push([url.hostname,opts.body]);
  if(url.hostname==="api.openai.com")return reply("openai",[],[row]);
  if(url.hostname==="newsapi.org"){
   const item={...story,publishedAt:story.date_published,source:{name:"Publisher"},description:story.summary};
   return Response.json({status:"ok",articles:[{...item,title:"Nvidia launches product",url:origin+"/b",publishedAt:new Date(now).toISOString()},
    item,{...item,url:"https://copy.invalid/a"}]});
  }
  return reply("anthropic",[],[{...row,index:0,impact:"low",theme:"product"},{...row,index:1}]);
 },()=>now);
 const n=await read(reader);
 assert.deepEqual(calls.map(c=>c[0]),["api.openai.com","newsapi.org","api.anthropic.com"]);
 assert.equal(JSON.parse(calls[2][1]).tools,undefined);
 assert.deepEqual(n.items.map(i=>i.impact),["high","low"]);
 assert.ok(n.items[0].score>n.items[1].score);
});

test("licensed fallback survives disabled, failed, unverified and exhausted discovery without fabricated AI labels",async()=>{
 for(const mode of ["disabled","failed","unverified","zero","exhausted"]){
  const calls=[];
  const reader=newsReader({...config("openai"),TA_NEWS_FALLBACK:"newsapi",NEWS_API_KEY:"mock",
   TA_INTELLIGENCE_AI_PER_HOUR:mode==="zero"?"0":mode==="exhausted"?"1":"5",
   OPENAI_API_KEY:mode==="disabled"?undefined:"mock"},async url=>{
   calls.push(url.hostname);
   if(url.hostname==="newsapi.org")return Response.json({status:"ok",articles:[{...story,
    publishedAt:story.date_published,source:{name:"Publisher"},description:story.summary}]});
   if(mode==="unverified"&&url.hostname==="api.openai.com")return reply("openai",[],[row]);
   return new Response(null,{status:503});
  },()=>now);
  const result=await read(reader);
  assert.equal(result.source,"NewsAPI");
  assert.equal(result.items[0].title,story.title);assert.equal(result.items[0].sentiment,null);
  assert.equal(result.items[0].source,"Publisher");assert.equal(result.items[0].publishedAt,story.date_published);
  assert.equal(result.aiReason,["zero","exhausted"].includes(mode)?"budget_exhausted":"upstream_failure");
  if(mode==="zero")assert.deepEqual(calls,["newsapi.org"]);
  if(mode==="exhausted")assert.deepEqual(calls,["api.openai.com","newsapi.org"]);
 }
});

test("unusable standalone grounding falls back only to licensed, cached news",async()=>{
 const calls=[];
 const reader=newsReader({...config("gemini"),TA_NEWS_PUBLISHER_FEEDS:undefined,
  TA_NEWS_GEMINI_DISPLAY:"google-search-v1",TA_NEWS_FALLBACK:"newsapi",NEWS_API_KEY:"mock",
  TA_NEWS_ANALYSIS_PROVIDER:"none"},async(url,opts)=>{
   calls.push(url.hostname);
   if(url.hostname==="newsapi.org")return Response.json({status:"ok",articles:[{...story,
    publishedAt:story.date_published,source:{name:"Publisher"},description:story.summary}]});
   assert.deepEqual(JSON.parse(opts.body).tools,[{google_search:{}}]);
   return reply("gemini",[story.url],[row]);
  },()=>now);
 const result=await reader("tenant","Nvidia",true,now+900000,asset,Object.keys(models),true);
 assert.equal(result.source,"NewsAPI");
 assert.equal(result.grounding,undefined);
 assert.deepEqual(await read(reader),result);
 assert.deepEqual(calls,["generativelanguage.googleapis.com","newsapi.org"]);
});
