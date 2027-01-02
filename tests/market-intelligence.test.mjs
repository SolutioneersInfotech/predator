import assert from "node:assert/strict";
import {test} from "node:test";
import express from "express";
import {intelligenceRouter,technical} from "../src/runtime/intelligence.ts";
import {newsReader} from "../src/runtime/intelligence-news.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";
import {intervals} from "../src/marketData/public/provider.ts";

const cut=1800000000000,now=cut+5000;
const product={provider:"delta-india",environment:"india-testnet",symbol:"BTCUSD",market:"crypto",kind:"perpetual",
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
  analysis:true,retention:true,display:true,expiresAt:now+1800000,frames:["5m","1m"]};
 let listings=0,reads=0,missing=false,clock=now,revoked=false;
 const calls=[];
 const api=intelligenceRouter({...env,TA_INTELLIGENCE_GRANTS:JSON.stringify([grant])},async()=>revoked?null:{tenantId:"t",userId:"m",permissions:["account.read"]},{
  discover:async()=>{listings++;return [product];},resolve:(key,revision)=>{
   assert.equal(key,product.instrumentKey);assert.equal(revision,product.revision);return product;
  },history:async(_,frame,from,end)=>{
   reads++;
   if(missing)return {missing:[end],candles:[]};
   const rows=history(frame);
   for(const c of rows.candles){c.opensAt+=end-cut;c.closesAt+=end-cut;c.availableAt=clock;}
   return rows;
  },close(){}
 },newsTransport(calls),()=>clock);
 t.after(()=>api.close());
 const app=express();
 app.use((req,res,next)=>{res.locals.session={permissions:req.headers.ops?["audit.read","operation.read"]:req.headers.allowed?["account.read"]:[],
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
 clock+=1000;
 const cached=await (await get()).json();
 assert.equal(cached.asOf,clock);
 assert.deepEqual(cached.technical,result.technical);
 assert.deepEqual(cached.news,result.news);
 assert.equal(reads,1);
 const health=url.split("?")[0]+"/cache-health";
 assert.equal((await get({},health)).status,403);
 const metrics=await (await get({ops:"yes"},health)).json();
 assert.ok(futuresValid("IntelligenceCacheHealth",metrics));
 assert.equal(metrics.hits,2);
 assert.equal(metrics.misses,2);
 const minute=await (await get({},url.replace("5m","1m"))).json();
 assert.equal(minute.frame,"1m");
 assert.deepEqual(minute.news,result.news);
 assert.equal(reads,2);
 clock+=300000;
 const next=await (await get()).json();
 assert.equal(next.technical.observedAt,cut+300000);
 assert.equal(next.news.observedAt,now);
 assert.equal(reads,3);
 missing=true;
 clock+=300000;
 const incomplete=await (await get()).json();
 assert.equal(incomplete.technical,null);
 assert.equal(incomplete.technicalState,"unavailable");
 revoked=true;
 assert.equal((await get()).status,403);
 revoked=false;
 for(let i=2;i<20;i++)assert.equal((await get()).status,200);
 assert.equal((await get()).status,429);
 assert.equal(calls.length,2);
 clock=grant.expiresAt;
 assert.equal((await get()).status,403);
});

test("linked equity news requires matching grant, exact token and no technical history permission",async t=>{
 const linked={...product,symbol:"NVDAXUSD",underlying:"NVDAX",market:"unclassified",historyEligible:false};
 const grant={...linked,tenantId:"t",memberId:"m",newsName:"Nvidia",newsKind:"equity",newsDisplay:true,
  analysis:true,display:true,retention:true,expiresAt:now+600000,frames:["5m"]};
 const session={tenantId:"t",userId:"m",permissions:["account.read"]};
 const names=[];
 let actual=linked,historyReads=0;
 const api=intelligenceRouter({...env,TA_INTELLIGENCE_GRANTS:JSON.stringify([grant])},async()=>session,{
  discover:async()=>[actual],resolve:()=>actual,history:async()=>{historyReads++},close(){}
 },async url=>{names.push(url.searchParams.get("q"));return Response.json({status:"ok",articles:[]})},()=>now);
 t.after(()=>api.close());
 const app=express();
 app.use((req,res,next)=>{res.locals.session=session;next()});
 app.use(api.router);
 const server=app.listen(0,"127.0.0.1");t.after(()=>server.close());
 await new Promise(resolve=>server.once("listening",resolve));
 const get=()=>fetch("http://127.0.0.1:"+server.address().port+"/intelligence?provider=delta-india&environment=india-testnet&symbol=NVDAXUSD&frame=5m");
 const result=await (await get()).json();
 assert.equal(result.technicalState,"unavailable");
 assert.equal(result.news.state,"empty");
 for(const change of [{underlying:"NVDA"},{revision:"c".repeat(64)},{environment:"india-production"},{provider:"bybit"}]){
  actual={...linked,...change};
  assert.equal((await get()).status,403);
 }
 assert.deepEqual(names,['"Nvidia"']);
 assert.equal(historyReads,0);
});

const policy={tenantId:"t",provider:product.provider,environment:product.environment,assetClasses:["crypto"],
 frames:["1m","5m"],expiresAt:now+120000,display:true,retention:true,analysis:true,
 newsDisplay:true,aiProcessing:false,aiProviders:[]};

async function catalogueApi(t,policies,settings={},overrides={}){
 const calls={history:[],news:[]};
 const listings=["BTC","ETH"].map((underlying,i)=>({...product,segment:"products",quoteEligible:true,
  symbol:underlying+"USD",underlying,instrumentKey:String(i+1).repeat(64)}));
 const session=tenantId=>({tenantId,userId:"m",permissions:["account.read"]});
 const api=intelligenceRouter({TA_INTELLIGENCE_ENTITLEMENTS:JSON.stringify(policies),...settings},
  async token=>overrides.revoked?null:session(token),{discover:async()=>listings,resolve:(key,rev)=>listings.find(p=>p.instrumentKey===key&&p.revision===rev),
   history:async(p,frame)=>{
    calls.history.push(p.symbol);
    if(overrides.history==="failed")throw Error("upstream");
    if(overrides.history==="short")return {missing:[cut],candles:[]};
    return {missing:[],candles:history(frame).candles.map(c=>({...c,product:p}))};
   },close(){}},async url=>{
    calls.news.push(url.searchParams.get("q"));
    if(overrides.candidate)return Response.json({candidates:[overrides.candidate]});
    if(overrides.news)return new Response(null,{status:503});
    const name=JSON.parse(url.searchParams.get("q"));
    return Response.json({status:"ok",articles:[{...article,title:name+" movement",description:name+" update"}]});
   },()=>now);
 t.after(()=>api.close());
 const app=express();
 app.use((req,res,next)=>{res.locals.token=req.headers.tenant;res.locals.session=session(req.headers.tenant);next()});
 app.use(api.router);
 const server=app.listen(0,"127.0.0.1");t.after(()=>server.close());
 await new Promise(resolve=>server.once("listening",resolve));
 const get=(symbol="ETHUSD",tenant="t",frame="5m",display)=>fetch("http://127.0.0.1:"+server.address().port+
  "/intelligence?provider=delta-india&environment=india-testnet&availability="+(display===undefined?"v1":"v2")+
  "&frame="+frame+"&symbol="+symbol,{headers:{tenant,...(display?{"X-News-Display":typeof display==="string"?display:"google-search-v1"}:{})}});
 return {get,calls,listings};
}
test("tenant entitlement discovers BTC, ETH and new SOL without per-symbol grants; cache respects tenant and frame",async t=>{
 const {get,calls,listings}=await catalogueApi(t,[policy,{...policy,tenantId:"b"}],{NEWS_API_KEY:"mock"});
 for(const symbol of ["ETHUSD","BTCUSD"]){
  const body=await (await get(symbol)).json();
  assert.equal(body.technicalState,"fresh");assert.equal(body.news.state,"available");
  assert.equal(body.availability.ai,"permission_denied");assert.equal(body.news.overallSentiment,null);
 }
 listings.push({...listings[0],instrumentKey:"3".repeat(64),underlying:"SOL",symbol:"SOLUSD"});
 assert.equal((await get("SOLUSD")).status,200);
 await get();await get("ETHUSD","t","1m");await get("ETHUSD","b");
 assert.deepEqual(calls.news,['"Ethereum"','"Bitcoin"','"Solana"','"Ethereum"']);
 assert.equal(calls.history.length,5);
 assert.equal((await get("ETHUSD","other")).status,403);
 assert.equal((await get("ETHUSD","t","1d")).status,403);
 listings[1].quoteEligible=false;
 assert.equal((await get()).status,403);
});
test("pinned member restrictions shadow provider rights even after expiry",async t=>{
 const {get,calls}=await catalogueApi(t,[policy],{TA_INTELLIGENCE_GRANTS:JSON.stringify([
  {...policy,...product,memberId:"m",expiresAt:now-1}])});
 assert.equal((await get("BTCUSD")).status,403);
 assert.equal(calls.history.length,0);
});
test("technical and news failure or denial never discards the independently authorized panel",async t=>{
 for(const [grant,settings,overrides,technical,news] of [
  [policy,{}, {},null,"missing_configuration"],
  [policy,env,{news:true},null,"upstream_failure"],
  [policy,env,{history:"short"},"insufficient_candles",null],
  [policy,env,{history:"failed"},"upstream_failure",null],
  [{...policy,analysis:false},env,{},"permission_denied",null],
  [{...policy,newsDisplay:false},env,{},null,"permission_denied"]
 ]){
  const {get,calls}=await catalogueApi(t,[grant],settings,overrides);
  const data=await (await get()).json();
  assert.equal(data.availability.technical,technical);assert.equal(data.availability.news,news);
  assert.equal(!!data.technical,!technical);assert.equal(data.news.items.length,news?0:1);
  if(!grant.analysis)assert.deepEqual(calls.history,[]);
  if(!grant.newsDisplay)assert.deepEqual(calls.news,[]);
 }
});

test("invalid member restrictions cannot silently inherit broader tenant policy",()=>{
 assert.throws(()=>intelligenceRouter({TA_INTELLIGENCE_ENTITLEMENTS:JSON.stringify([policy]),
  TA_INTELLIGENCE_GRANTS:JSON.stringify([{...product,symbol:undefined,...policy,memberId:"m"}])},async()=>null,{}),/Invalid intelligence grants/);
 assert.throws(()=>intelligenceRouter({TA_INTELLIGENCE_ENTITLEMENTS:JSON.stringify([{...policy,memberId:"m"}])},async()=>null,{}),/Invalid intelligence entitlements/);
});
test("unknown symbols share a bounded discovery budget",async t=>{
 const {get,calls}=await catalogueApi(t,[policy]);
 for(let i=0;i<60;i++)assert.equal((await get("UNKNOWN"+i)).status,403);
 assert.equal((await get("UNKNOWN61")).status,429);
 assert.deepEqual(calls,{history:[],news:[]});
});

test("invalid publisher feed preserves technical votes and cached NewsAPI primary or fallback",async t=>{
 for(const provider of ["newsapi","openai"]){
  const {get,calls}=await catalogueApi(t,[{...policy,aiProcessing:true,aiProviders:["openai"]}],{
   TA_NEWS_DISCOVERY_PROVIDER:provider,TA_NEWS_FALLBACK:"newsapi",NEWS_API_KEY:"mock",
   OPENAI_API_KEY:"mock",TA_NEWS_DISCOVERY_MODEL:"gpt-5",TA_INTELLIGENCE_AI_PER_HOUR:"5",
   TA_NEWS_ANALYSIS_PROVIDER:"none",TA_NEWS_PUBLISHER_FEEDS:"https://publisher.invalid/feed.json,invalid"});
  for(let i=0;i<2;i++){
   const response=await get();
   assert.equal(response.status,200);
   const body=await response.json();
   assert.equal(body.technicalState,"fresh");
   assert.equal(body.news.source,"NewsAPI");
   assert.equal(body.news.items[0].title,"Ethereum movement");
  }
  assert.deepEqual(calls.news,['"Ethereum"']);
 }
});

test("generic 403 responses identify policy, catalogue and revalidation failures only in bounded diagnostics",async t=>{
 const logs=[];
 t.mock.method(console,"warn",(...args)=>logs.push(args));
 const pin={...product,...policy,memberId:"m"};
 for(const [policies,settings,reason] of [
  [[],{},"missing_policy"],[[{...policy,tenantId:"sensitive"}],{},"tenant_mismatch"],
  [[{...policy,expiresAt:now}],{},"expired_policy"],[[policy,policy],{},"duplicate_policy"],
  [[{...policy,frames:["1m"]}],{},"frame_not_covered"],[[{...policy,display:false}],{},"rights_missing"],
  [[{...policy,assetClasses:["equity"]}],{},"asset_not_covered"],
  [[policy],{TA_INTELLIGENCE_GRANTS:JSON.stringify([pin,pin])},"explicit_grant_conflict"],
  [[policy],{TA_INTELLIGENCE_GRANTS:JSON.stringify([pin])},"explicit_grant_conflict"],
  [[policy],{TA_INTELLIGENCE_GRANTS:JSON.stringify([{...pin,expiresAt:now}])},"explicit_grant_expired"],
  [[policy],{},"catalogue_mismatch"],[[policy],{},"session_revalidation_failed"]
 ]){
  const {get,listings}=await catalogueApi(t,policies,settings,{revoked:reason==="session_revalidation_failed"});
  if(reason==="catalogue_mismatch")listings[0].quoteEligible=false;
  for(let i=0;i<2;i++){
   const result=await get("BTCUSD");assert.equal(result.status,403);assert.equal(await result.text(),"Forbidden");
  }
  assert.deepEqual(logs.splice(0),[["intelligence_denied "+reason]]);
 }
});

test("5m crypto policy needs no AI keys and preserves authorized NewsAPI fallback at zero AI budget",async t=>{
 for(const configured of [false,true]){
  const {get,calls}=await catalogueApi(t,[{...policy,aiProcessing:true,aiProviders:["gemini"]}],configured?
    {TA_NEWS_DISCOVERY_PROVIDER:"gemini",TA_NEWS_ANALYSIS_PROVIDER:"gemini",TA_INTELLIGENCE_AI_PER_HOUR:"0",
     TA_NEWS_FALLBACK:"newsapi",NEWS_API_KEY:"mock"}:{});
  for(const symbol of ["ETHUSD","BTCUSD"]){
   const response=await get(symbol);assert.equal(response.status,200);
   const body=await response.json();assert.equal(body.technicalState,"fresh");
   if(configured){
    assert.equal(body.news.source,"NewsAPI");assert.equal(body.news.items.length,1);
    assert.equal(body.availability.ai,"budget_exhausted");assert.equal(body.news.overallSentiment,null);
   }else assert.equal(body.availability.news,"missing_configuration");
  }
  assert.equal((await get("ETHUSD","other")).status,403);assert.equal(calls.news.length,configured?2:0);
 }
});

const searchConfig={TA_NEWS_DISCOVERY_PROVIDER:"gemini",GEMINI_API_KEY:"mock",
 TA_NEWS_DISCOVERY_MODEL:"gemini-2.5-flash",TA_NEWS_GEMINI_DISPLAY:"google-search-v1",
 TA_INTELLIGENCE_AI_PER_HOUR:"2"};
const searchPolicy={...policy,aiProcessing:true,aiProviders:["gemini"]};
function grounded(){
 const text="Ethereum rises – market update.";
 return {finishReason:"STOP",content:{parts:[{text}]},groundingMetadata:{
  webSearchQueries:["Ethereum news"],
  searchEntryPoint:{renderedContent:'<div><a href="https://www.google.com/search?q=Ethereum">Ethereum</a></div>'},
  groundingChunks:[{web:{uri:"https://publisher.invalid/article",
   title:"Ethereum rises | Published: "+new Date(now-60000).toISOString()}}],
  groundingSupports:[{segment:{text,endIndex:Buffer.byteLength(text)},groundingChunkIndices:[0]}]
 }};
}
test("standalone search is user initiated, scoped, fully attributed and outside the 900s article cache",async t=>{
 const {get,calls}=await catalogueApi(t,[searchPolicy],searchConfig,{candidate:grounded()});
 assert.equal((await get("ETHUSD","other","5m",true)).status,403);
 assert.equal((await (await get()).json()).availability.news,"no_evidence");
 assert.equal((await (await get("ETHUSD","t","5m",false)).json()).availability.news,"grounding_display_required");
 assert.equal(calls.news.length,0);
 for(let i=0;i<3;i++){
  const response=await get("ETHUSD","t","5m",true);
  assert.equal(response.status,200);
  assert.match(response.headers.get("cache-control"),/no-store/);
  const result=await response.json();
  assert.equal(result.technicalState,"fresh");
  assert.ok(futuresValid("MarketIntelligence",result));
  if(i===2){
   assert.equal(result.availability.news,"budget_exhausted");
   assert.equal(result.news.grounding,undefined);
   continue;
  }
  assert.equal(result.news.grounding.text,grounded().content.parts[0].text);
  assert.equal(result.news.grounding.suggestionsHtml,grounded().groundingMetadata.searchEntryPoint.renderedContent);
  assert.equal(result.news.grounding.citations[0].publisher,"publisher.invalid");
  assert.deepEqual(result.news.items,[]);
  assert.equal(result.news.overallSentiment,null);
 }
 assert.equal(calls.news.length,2);
 assert.equal(calls.history.length,1);
});

test("missing, unverifiable or mismatched Gemini metadata never becomes ranked news",async()=>{
 for(const mutate of [
  c=>delete c.groundingMetadata.searchEntryPoint,
  c=>c.groundingMetadata.searchEntryPoint.renderedContent="unusable",
  ...["<script></script>","<svg/onload=alert(1)>",'<meta http-equiv="refresh">','<img src="https://example.invalid/">',
   '<a href="https://other.invalid/">unexpected</a>',"<style>@import 'https://other.invalid/';</style>"]
   .map(html=>c=>c.groundingMetadata.searchEntryPoint.renderedContent+=html),
  c=>c.groundingMetadata.groundingChunks[0].web.title="Ethereum rises",
  c=>c.groundingMetadata.groundingChunks[0].web.title="Ethereum | Published: "+new Date(now+100).toISOString(),
  c=>c.groundingMetadata.groundingChunks[0].web.title="Bitcoin | Published: "+new Date(now-500).toISOString(),
  c=>c.groundingMetadata.groundingChunks[0].web.uri="https://vertexaisearch.cloud.google.com/grounding-api-redirect/opaque",
  c=>c.groundingMetadata.groundingSupports[0].groundingChunkIndices=[1],
  c=>c.groundingMetadata.groundingSupports[0].segment.endIndex--,
  c=>c.content.parts[0].text+=" Unsupported.",
  c=>c.finishReason="MAX_TOKENS"
 ]){
  const candidate=grounded();mutate(candidate);
  const news=newsReader(searchConfig,async()=>Response.json({candidates:[candidate]}),()=>now);
  const result=await news("t/m","Ethereum",true,now+60000,{code:"ETH",kind:"crypto"},["gemini"],true);
  assert.equal(result.reason,"grounding_evidence_missing");
  assert.equal(result.grounding,undefined);
 }
});

test("Gemini display requires processor permission, and optional independent feeds can supply the date",async()=>{
 const calls=[];
 const candidate=grounded();
 candidate.groundingMetadata.groundingChunks[0].web.title="publisher.invalid";
 const news=newsReader({...searchConfig,TA_NEWS_PUBLISHER_FEEDS:"https://publisher.invalid/feed.json"},async url=>{
  calls.push(url.hostname);
  if(url.hostname==="publisher.invalid")return Response.json({version:"https://jsonfeed.org/version/1.1",items:[
   {url:"https://publisher.invalid/article",title:"Ethereum rises",date_published:new Date(now-100).toISOString()}]});
  return Response.json({candidates:[candidate]});
 },()=>now);
 const read=providers=>news("t/m","Ethereum",true,now+60000,{code:"ETH",kind:"crypto"},providers,true);
 assert.equal((await read([])).reason,"permission_denied");
 assert.equal(calls.length,0);
 assert.equal((await read(["gemini"])).grounding.citations.length,1);
 assert.deepEqual(calls,["generativelanguage.googleapis.com","publisher.invalid"]);
 candidate.groundingMetadata.groundingChunks[0].web.title="Bitcoin rises";
 assert.equal((await read(["gemini"])).reason,"grounding_evidence_missing");
});

test("native Google citations are opt-in display only, with no fabricated publication dates",async()=>{
 const candidate=grounded();
 const text="Ethereum rises – market update.\nContext.";
 candidate.content.parts=[{text}];
 candidate.groundingMetadata.groundingChunks=[{web:{
  uri:"https://vertexaisearch.cloud.google.com/grounding-api-redirect/opaque_123",title:"publisher.invalid"}}];
 const cited="Ethereum rises – market update.";
 candidate.groundingMetadata.groundingSupports=[{segment:{text:cited,endIndex:Buffer.byteLength(cited)},groundingChunkIndices:[0]}];
 const config={...searchConfig,TA_NEWS_DISCOVERY_MODEL:"gemini-3.5-flash-lite",TA_NEWS_GEMINI_DISPLAY:"google-search-v2",TA_INTELLIGENCE_AI_PER_HOUR:"5"};
 let calls=0;
 const reader=newsReader(config,async()=>{calls++;return Response.json({candidates:[candidate]});},()=>now);
 const read=display=>reader("t/m","Ethereum",true,now+60000,{code:"ETH",kind:"crypto"},["gemini"],display);
 assert.equal((await read(false)).reason,"grounding_display_required");
 assert.equal(calls,0);
 assert.equal((await read(true)).reason,"grounding_evidence_missing");
 const result=await read("google-search-v2");
 assert.equal(result.state,"available");
 assert.equal(result.grounding.mode,"native");
 assert.equal(result.grounding.text,text);
 assert.equal(result.grounding.citations[0].publishedAt,null);
 assert.equal(result.grounding.citations[0].url,candidate.groundingMetadata.groundingChunks[0].web.uri);
 assert.deepEqual(result.items,[]);
 assert.equal(result.overallSentiment,null);
 assert.equal((await read("google-search-v2")).state,"available");
 assert.equal(calls,3);
 for(const uri of ["https://vertexaisearch.cloud.google.com.evil.invalid/grounding-api-redirect/opaque","https://vertexaisearch.cloud.google.com/other/opaque","javascript:alert(1)"]){
   const bad=grounded();
   bad.groundingMetadata.groundingChunks[0].web.uri=uri;
   const r=newsReader(config,async()=>Response.json({candidates:[bad]}),()=>now);
   const answer=await r("t/m","Ethereum",true,now+60000,{code:"ETH",kind:"crypto"},["gemini"],"google-search-v2");
   assert.equal(answer.reason,"grounding_evidence_missing");
 }
});

test("native header is negotiated at HTTP boundary, legacy callers never see unverified date",async t=>{
 const candidate=grounded();
 candidate.groundingMetadata.groundingChunks[0].web={uri:"https://vertexaisearch.cloud.google.com/grounding-api-redirect/opaque",title:"publisher.invalid"};
 const {get,calls}=await catalogueApi(t,[searchPolicy],{...searchConfig,TA_NEWS_GEMINI_DISPLAY:"google-search-v2",TA_INTELLIGENCE_AI_PER_HOUR:"4"},{candidate});
 assert.equal((await get("ETHUSD","other","5m","google-search-v2")).status,403);
 assert.equal((await (await get()).json()).news.grounding,undefined);
 assert.equal(calls.news.length,0);
 assert.equal((await (await get("ETHUSD","t","5m",true)).json()).availability.news,"grounding_evidence_missing");
 const r=await get("ETHUSD","t","5m","google-search-v2");
 assert.equal(r.status,200);
 assert.match(r.headers.get("cache-control"),/no-store/);
 const body=await r.json();
 assert.ok(futuresValid("MarketIntelligence",body));
 assert.equal(body.news.grounding.mode,"native");
 assert.equal(body.news.grounding.citations[0].publishedAt,null);
 assert.deepEqual(body.news.items,[]);
});

test("native search retries once only if Google did not run Search, within original allowance",async()=>{
 const missing={finishReason:"STOP",content:{parts:[{text:"Ethereum: no verified search evidence."}]},groundingMetadata:{}};
 const good=grounded();
 good.groundingMetadata.groundingChunks[0].web={uri:"https://vertexaisearch.cloud.google.com/grounding-api-redirect/opaque",title:"publisher.invalid"};
 const config={...searchConfig,TA_NEWS_DISCOVERY_MODEL:"gemini-3.5-flash-lite",TA_NEWS_GEMINI_DISPLAY:"google-search-v2",TA_INTELLIGENCE_AI_PER_HOUR:"2"};
 const requests=[];
 const reader=newsReader(config,async(_url,options)=>{
  const body=JSON.parse(options.body);requests.push(body);
  return Response.json({candidates:[requests.length===1?missing:good]});
 },()=>now);
 const read=display=>reader("tenant/member","Ethereum",true,now+60000,{code:"ETH",kind:"crypto"},["gemini"],display);
 assert.equal((await read(false)).reason,"grounding_display_required");
 assert.equal(requests.length,0);
 const result=await read("google-search-v2");
 assert.equal(result.state,"available");
 assert.equal(result.grounding.mode,"native");
 assert.equal(result.grounding.citations[0].publishedAt,null);
 assert.deepEqual(result.items,[]);
 assert.equal(requests.length,2);
 assert.match(requests[0].contents[0].parts[0].text,/Call the Google Search tool before answering/);
 const prompt=requests[0].contents[0].parts[0].text;
 for(const level of ["Very High","High","Medium","Low","Unrated"])assert.ok(prompt.includes("["+level+"]"));
 assert.match(prompt,/no inline URLs/);
 assert.match(requests[1].contents[0].parts[0].text,/previous search response did not contain Google Search grounding/);
 assert.equal((await read("google-search-v2")).reason,"budget_exhausted");
 assert.equal(requests.length,2);

 for(const scenario of ["one-budget","two-missing","strict","invalid-attribution","malformed-meta","malformed-entry","near-expiry","upstream","expired"]){
  let calls=0,clock=now;
  const bad=grounded();bad.groundingMetadata.groundingChunks[0].web.uri="javascript:alert(1)";
  const exhausted=newsReader({...config,TA_INTELLIGENCE_AI_PER_HOUR:scenario==="one-budget"?"1":"5"},async()=>{
   calls++;
   if(scenario==="expired")clock+=61000;
   if(scenario==="near-expiry")clock+=59800;
   if(scenario==="upstream")return new Response(null,{status:503});
   const candidate=scenario==="invalid-attribution"?bad:
    scenario==="malformed-meta"?{...missing,groundingMetadata:"malformed"}:
    scenario==="malformed-entry"?{...missing,groundingMetadata:{searchEntryPoint:"malformed"}}:missing;
   return Response.json({candidates:[candidate]});
  },()=>clock);
  const answer=await exhausted("tenant/member","Ethereum",true,now+60000,{code:"ETH",kind:"crypto"},["gemini"],scenario==="strict"?true:"google-search-v2");
  assert.equal(answer.state,"unavailable");
  assert.equal(answer.grounding,undefined);
  assert.equal(calls,scenario==="two-missing"?2:1,scenario);
  assert.equal(answer.reason,scenario==="upstream"?"upstream_failure":scenario==="expired"?"permission_denied":"grounding_evidence_missing",scenario);
 }
});

test("native retry timeout cannot outlive the remaining grant window",async()=>{
 let clock=now,calls=0;
 const missing={finishReason:"STOP",content:{parts:[{text:"Ethereum update without search."}]}};
 const reader=newsReader({...searchConfig,TA_NEWS_GEMINI_DISPLAY:"google-search-v2",TA_INTELLIGENCE_AI_PER_HOUR:"2"},async(_url,options)=>{
  calls++;
  if(calls===1){clock=now+58900;return Response.json({candidates:[missing]});}
  // A grant with 1100 ms remaining must abort the retry, rather than
  // using the full residual search window. Mock the provider's abort response.
  await new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>reject(Error("retry exceeded grant lifetime")),2000);
   options.signal.addEventListener("abort",()=>{clearTimeout(timeout);resolve();},{once:true});
  });
  assert.equal(options.signal.aborted,true);
  return Response.json({candidates:[missing]});
 },()=>clock);
 const result=await reader("t/m","Ethereum",true,now+60000,{code:"ETH",kind:"crypto"},["gemini"],"google-search-v2");
 assert.equal(calls,2);
 assert.equal(result.reason,"grounding_evidence_missing");
 assert.equal(result.grounding,undefined);
});

test("native HTTP response preserves existing public reason while diagnostic remains server-only",async t=>{
 const logs=[];t.mock.method(console,"warn",(...args)=>logs.push(args));
 const candidate=grounded();delete candidate.groundingMetadata.groundingSupports;
 const {get,calls}=await catalogueApi(t,[searchPolicy],{
  ...searchConfig,TA_NEWS_GEMINI_DISPLAY:"google-search-v2",TA_INTELLIGENCE_AI_PER_HOUR:"2"
 },{candidate});
 const response=await get("ETHUSD","t","5m","google-search-v2");
 assert.equal(response.status,200);
 assert.match(response.headers.get("cache-control"),/no-store/);
 const body=await response.json();
 assert.equal(body.technicalState,"fresh");
 assert.equal(body.availability.news,"grounding_evidence_missing");
 assert.equal(body.news.grounding,undefined);
 assert.ok(futuresValid("MarketIntelligence",body));
 assert.ok(!JSON.stringify(body).includes("supports_missing"));
 assert.deepEqual(logs,[["news_grounding_rejected supports_missing"]]);
 assert.equal(calls.news.length,1);
});

test("Astra research shares licensed technical windows, never initiates news or AI and fences access",async t=>{
 const {technicalAnswer}=await import("../src/runtime/astra-research.ts");
 const session={tenantId:"t",userId:"m",permissions:["account.read"]};
 const grant={...product,tenantId:"t",memberId:"m",newsName:"Bitcoin",newsDisplay:true,aiProcessing:true,
  analysis:true,retention:true,display:true,expiresAt:now+1800000,frames:["5m","1m"]};
 let reads=0,calls=0,revoked=false;
 const api=intelligenceRouter({...env,TA_INTELLIGENCE_GRANTS:JSON.stringify([grant])},async()=>revoked?null:session,{
  discover:async()=>[product],resolve:()=>product,history:async(_,frame)=>{reads++;return history(frame,frame==="1m"?-1:1);},close(){}
 },async()=>{calls++;throw Error("unexpected news");},()=>now);
 t.after(()=>api.close());
 const ask=(question,actor=session)=>technicalAnswer({mode:"testnet",question},"BTCUSD",actor,"session",api.research,()=>now);
 const result=await ask("Analyse BTCUSD on 1m and 5m");
 assert.match(result.summary,/disagree/);
 assert.equal(result.rows.length,2);
 assert.equal(result.validUntil,cut+62000);
 assert.ok(futuresValid("AstraAnswer",{...result,mode:"testnet",source:"testnet",routing:"local",topic:"technical",subject:"BTCUSD"}));
 await ask("5 minutes");assert.equal(reads,2);
 assert.equal((await ask("4h")).rows.length,0);
 assert.equal((await ask("1m 5m 1h 1d")).rows.length,0);
 await assert.rejects(ask("5m",{...session,tenantId:"other"}),/forbidden/);
 revoked=true;await assert.rejects(ask("5m"),/forbidden/);
 assert.equal(calls,0);
});

test("staged read-only output preserves default denial and fences cached evidence after provider I/O",async t=>{
 const session={tenantId:"t",userId:"m",sessionRevision:"1",permissions:["account.read","audit.read","operation.read"]};
 const grant={...product,tenantId:"t",memberId:"m",analysis:true,retention:true,display:true,newsDisplay:false,
  expiresAt:now+120000,frames:["5m"]};
 let discovered=0,computed=0,checks=0,clock=now,fence="allow";
 const source={async discover(){discovered++;return [product];},resolve:(key,revision)=>{assert.equal(key,product.instrumentKey);assert.equal(revision,product.revision);return product;},
  async history(_,frame){computed++;return history(frame);},close(){}};
 const noNetwork=async()=>{throw Error("Unexpected provider request");};
 const read=async token=>{assert.equal(token,"fixture");return session;};
 const final=async(token,expected)=>{assert.equal(token,"fixture");assert.equal(expected,session);checks++;
  if(fence==="expire"){clock=grant.expiresAt;return true;}return fence==="allow";};
 const dormant=intelligenceRouter({},read,source,noNetwork,()=>clock,final);
 const qualified=intelligenceRouter({TA_INTELLIGENCE_GRANTS:JSON.stringify([grant])},read,source,noNetwork,()=>clock,final);
 const app=express();app.use((_req,res,next)=>{res.locals.token="fixture";res.locals.session=session;next();});
 app.use("/dormant",dormant.router);app.use("/qualified",qualified.router);
 const server=app.listen(0,"127.0.0.1");await new Promise(resolve=>server.once("listening",resolve));
 t.after(()=>{dormant.close();qualified.close();server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 const root="http://127.0.0.1:"+server.address().port,suffix="/intelligence?provider=delta-india&environment=india-testnet&symbol=BTCUSD&frame=5m&availability=v2";
 const get=()=>fetch(root+"/qualified"+suffix);
 assert.equal((await fetch(root+"/dormant"+suffix)).status,403);
 assert.deepEqual([discovered,computed,checks],[0,0,0]);
 const ready=await get();assert.equal(ready.status,200);assert.ok(futuresValid("MarketIntelligence",await ready.json()));assert.equal(computed,1);
 fence="deny";assert.equal((await get()).status,403);assert.equal(computed,1);
 assert.equal((await fetch(root+"/qualified/intelligence/cache-health")).status,403);
 fence="allow";assert.equal((await fetch(root+"/qualified/intelligence/cache-health")).status,200);
 fence="expire";assert.equal((await get()).status,403);assert.equal(computed,1);
 assert.equal(checks,5);
});
