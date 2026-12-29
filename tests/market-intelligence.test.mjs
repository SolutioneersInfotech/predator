import assert from "node:assert/strict";
import {test} from "node:test";
import express from "express";
import {intelligenceRouter,technical} from "../src/runtime/intelligence.ts";
import {newsReader} from "../src/runtime/intelligence-news.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";
import {intervals} from "../src/marketData/public/provider.ts";

const cut=1800000000000,now=cut+5000;
const product={provider:"delta-india",environment:"india-testnet",symbol:"BTCUSD",kind:"perpetual",
 instrumentKey:"a".repeat(64),revision:"b".repeat(64),underlying:"BTC",historyEligible:true};
function history(frame,trend=1){
 const step=intervals[frame];
 return {missing:[],candles:Array.from({length:80},(_,i)=>{
  const closesAt=cut-(79-i)*step,price=String(100+i*trend);
  return {product,resolution:frame,opensAt:closesAt-step,closesAt,availableAt:now,basis:"traded",
   finality:"closed_at_retrieval",low:price,high:price,close:price};
 })};
}
test("closed-window votes are deterministic, exact and reject noncausal or incomplete evidence",()=>{
 for(const frame of ["1m","5m","15m","30m","1h"]){
  for(const [trend,label] of [[1,"Strong Bullish"],[0,"Neutral"],[-1,"Strong Bearish"]]){
   const data=history(frame,trend),out=technical(data,product,frame,cut,now);
   assert.equal(out.classification,label);
   assert.equal(out.bullish+out.bearish+out.neutral,5);
   assert.deepEqual(technical(data,product,frame,cut,now),out);
  }
 }
 for(const patch of [{opensAt:0},{availableAt:now+1},{finality:"provisional"},{product:{...product,revision:"different"}}]){
  const data=history("5m");Object.assign(data.candles[10],patch);
  assert.throws(()=>technical(data,product,"5m",cut,now));
 }
 assert.throws(()=>technical({missing:[cut],candles:[]},product,"5m",cut,now));
});

const article={title:"Bitcoin market update",source:{name:"Publisher"},description:"Bitcoin prices advanced.",
 url:"https://publisher.invalid/story",publishedAt:new Date(cut).toISOString()};
const env={NEWS_API_KEY:"mock",GEMINI_API_KEY:"mock",TA_INTELLIGENCE_AI_PER_HOUR:"1"};
function newsTransport(calls,summary=article.description){
 return async(url,options)=>{
  calls.push([url.hostname,url.searchParams.get("q"),options.redirect]);
  if(url.hostname==="newsapi.org")return Response.json({status:"ok",articles:[article,article,
    {...article,url:"javascript:alert(1)"},{...article,url:"https://other.invalid/",title:"Unrelated"},
    {...article,url:"https://future.invalid/",publishedAt:new Date(now+1).toISOString()}]});
  assert.equal(url.hostname,"generativelanguage.googleapis.com");
  return Response.json({candidates:[{content:{parts:[{text:JSON.stringify([{index:0,summary,
    theme:"Bitcoin",sentiment:"positive",impact:"medium",url:"https://fake.invalid"}])}]}}]});
 };
}
test("grounded article identity, single flight, isolated caches, capped inference and no fabricated fallback",async()=>{
 const calls=[],read=newsReader(env,newsTransport(calls),()=>now);
 const [a,b]=await Promise.all([1,2].map(()=>read("one","Bitcoin",true,now+600000)));
 assert.deepEqual(a,b);
 assert.equal(a.items.length,1);
 assert.equal(a.items[0].url,article.url);
 assert.deepEqual(a.keyThemes,["Bitcoin"]);
 assert.equal(a.overallSentiment,"positive");
 assert.deepEqual(calls,[["newsapi.org",'"Bitcoin"',"error"],["generativelanguage.googleapis.com",null,"error"]]);
 const other=await read("two","Bitcoin",true,now+600000);
 assert.equal(calls.length,3);
 assert.equal(other.overallSentiment,null);
 assert.equal(other.items[0].impact,null);
 const ungrounded=await newsReader(env,newsTransport([],"Made up"),()=>now)("one","Bitcoin",true,now+1);
 assert.equal(ungrounded.analysis,null);
 assert.equal(ungrounded.items[0].summary,article.description);
});

test("session, exact instrument rights, no synthetic fallback, contract and budget",async t=>{
 const grant={...product,tenantId:"t",memberId:"m",newsName:"Bitcoin",newsDisplay:true,aiProcessing:true,
  analysis:true,retention:true,display:true,expiresAt:now+300000,frames:["5m"]};
 let listings=0,missing=false,clock=now,revoked=false;
 const calls=[];
 const api=intelligenceRouter({...env,TA_INTELLIGENCE_GRANTS:JSON.stringify([grant])},async()=>revoked?null:{tenantId:"t",userId:"m",permissions:["account.read"]},{
  discover:async()=>{listings++;},resolve:(key,revision)=>{
   assert.equal(key,product.instrumentKey);assert.equal(revision,product.revision);return product;
  },history:async()=>missing?{missing:[cut],candles:[]}:history("5m")
 },newsTransport(calls),()=>clock);
 const app=express();
 app.use((req,res,next)=>{res.locals.session={permissions:req.headers.allowed?["account.read"]:[],
   tenantId:req.headers.tenant??"t",userId:req.headers.member??"m"};next();});
 app.use("/market",api.router);
 const server=app.listen(0,"127.0.0.1");t.after(()=>server.close());
 await new Promise(resolve=>server.once("listening",resolve));
 const url="http://127.0.0.1:"+server.address().port+"/market/intelligence?provider=delta-india&environment=india-testnet&symbol=BTCUSD&frame=5m";
 const get=(headers={},target=url)=>fetch(target,{headers:{allowed:"yes",...headers}});
 for(const headers of [{tenant:"other"},{member:"other"},{allowed:""}])assert.equal((await get(headers)).status,403);
 assert.equal((await get({},url.replace("india-testnet","simulation"))).status,422);
 assert.equal((await get({},url.replace("BTCUSD","ETHUSD"))).status,403);
 assert.equal(listings,0);
 const response=await get();
 assert.equal(response.status,200);
 assert.match(response.headers.get("cache-control"),/no-store/);
 const result=await response.json();
 assert.ok(futuresValid("MarketIntelligence",result));
 assert.equal(result.technicalState,"fresh");
 assert.equal(result.news.items[0].title,article.title);
 assert.equal(calls[0][1],'"Bitcoin"');
 missing=true;
 const incomplete=await (await get()).json();
 assert.equal(incomplete.technical,null);
 assert.equal(incomplete.technicalState,"unavailable");
 revoked=true;
 assert.equal((await get()).status,403);
 revoked=false;
 for(let i=3;i<20;i++)assert.equal((await get()).status,200);
 assert.equal((await get()).status,429);
 assert.equal(calls.length,2);
 clock=grant.expiresAt;
 assert.equal((await get()).status,403);
});
