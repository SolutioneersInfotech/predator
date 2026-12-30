import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import express from "express";
import {HistoryBusy,historyRequest,nonQueuedHistory,readHistory} from "../src/picks/intelligence/history.ts";
import {intelligenceRouter} from "../src/picks/intelligence/router.ts";
const flag={TA_INTELLIGENCE_PICKS:"1"},day=86400000,now=Date.UTC(2026,5,30,12);
const selector={provider:"delta-india",environment:"india-testnet",instrumentKey:"a".repeat(64),productRevision:"b".repeat(64),timeframe:"5m"};
const scopeToken="c".repeat(64),zero={success:0,failure:0,missing:0};
const request=historyRequest({period:"7d"},now);
const make=(r,patch={})=>{
 const asOf=r.asOf??now,anchor=Math.floor(asOf/day)*day,p=Number(r.period.slice(0,-1)),start=anchor-(Math.min(p,(r.page+1)*30)-1)*day,end=r.page?anchor-(r.page*30-1)*day:asOf+1;
 return {source:"tradeastra",status:"ready",reason:null,period:r.period,page:r.page,asOf,windowStart:start,windowEnd:end,
  nextPage:(r.page+1)*30<p?r.page+1:null,scopeToken,sourceCount:1,series:[{...selector,model:"tradeastra-consensus.1",horizonBars:5,
    days:Array.from({length:Math.ceil((end-start)/day)},(_,i)=>({dateUtc:new Date(start+i*day).toISOString().slice(0,10),partial:start+(i+1)*day>end,buy:zero,sell:zero}))}],...patch};
};
test("exact history query and pinned pagination input, no tenant IDs or unbounded windows",()=>{
 assert.deepEqual(request,{period:"7d",page:0,asOf:null,scopeToken:null,filter:null});
 assert.deepEqual(historyRequest({period:"90d",page:"2",asOf:String(now-300000),scopeToken,...selector},now),
  {period:"90d",page:2,asOf:now-300000,scopeToken,filter:selector});
 for(const q of [{},{period:"1y"},{period:["7d","30d"]},{period:"7d",page:"1"},{period:"90d",page:"01"},
  {period:"90d",page:"1",asOf:String(now),scopeToken:"bad"},{period:"90d",page:"1",asOf:String(now+1),scopeToken},
  {period:"90d",page:"2",asOf:String(now-300001),scopeToken},{period:"7d",asOf:String(now)},
  {period:"7d",scopeToken},{period:"7d",provider:"delta-india"},{period:"7d",...selector,timeframe:"2h"},{period:"7d",tenantId:"x"}])
  assert.throws(()=>historyRequest(q,now),/invalid_history_query/);
});
test("history is zero-count honest, pagination bounds, disabled no DB, and rejects raw or invalid projections",async()=>{
 let reads=0;const store={history:async r=>{reads++;return make(r);}};
 const first=await readHistory(flag,request,store,()=>now);assert.equal(first.series[0].days.length,7);
 assert.equal(first.series[0].days.at(-1).partial,true);assert.equal(first.series[0].days[0].buy.success,0);
 const next=await readHistory(flag,historyRequest({period:"90d",page:"2",asOf:String(now),scopeToken},now),store,()=>now);
 assert.equal(next.series[0].days.length,30);assert.equal(next.series[0].days.at(-1).partial,false);assert.equal(next.nextPage,null);
 assert.equal((await readHistory({},request,store,()=>now)).reason,"scanner_disabled");assert.equal(reads,2);
 for(const corrupt of [
  b=>({...b,rawEntry:"1"}),
  b=>({...b,sourceCount:2}),
  b=>({...b,scopeToken:null}),
  b=>({...b,windowEnd:b.windowEnd+1}),
  b=>({...b,series:[{...b.series[0],environment:"simulation"}]}),
  b=>{b.series[0].days[0]={...b.series[0].days[0],buy:{success:2000,failure:1,missing:0}};return b;},
  b=>{b.series[0].days[0]={...b.series[0].days[0],partial:true};return b;},
  b=>{b.series[0].days.pop();return b;}
 ]) await assert.rejects(readHistory(flag,request,{history:async r=>corrupt(make(r))},()=>now),/Invalid history/);
});
test("history admission is nonqueued, does not wait behind occupied pool, and releases after success/error",async()=>{
 let free=true,calls=0,resolve,reject;
 const read=nonQueuedHistory(()=>free,()=>{calls++;return new Promise((yes,no)=>{resolve=yes;reject=no;});});
 free=false;await assert.rejects(read(request),HistoryBusy);assert.equal(calls,0);
 free=true;const first=read(request);await assert.rejects(read(request),HistoryBusy);assert.equal(calls,1);
 resolve(make(request));assert.equal((await first).status,"ready");
 const second=read(request);reject(Error("disposable failure"));await assert.rejects(second,/disposable failure/);
 const third=read(request);resolve(make(request));assert.equal((await third).status,"ready");assert.equal(calls,3);
});
test("read-only HTTP history requires session and CSRF, has no broker/account requirement",async t=>{
 const session={csrfToken:"csrf",tenantId:"org",userId:"member",permissions:[]};let member=true,reads=0,busy=false;
 const auth={withSession:async(id,s,fn)=>{assert.equal(id,"token");assert.equal(s,session);if(!member)throw Error("unauthorized");return fn();}};
 // Rebase clock for an actual browser request while keeping deterministic bucket construction.
 const store={history:async r=>{if(busy)throw new HistoryBusy();reads++;const actual=Date.now(),anchor=Math.floor(actual/day)*day;
  return {source:"tradeastra",status:"ready",reason:null,period:r.period,page:r.page,asOf:actual,windowStart:anchor-6*day,windowEnd:actual+1,nextPage:null,
   scopeToken,sourceCount:1,series:[{...selector,model:"tradeastra-consensus.1",horizonBars:5,days:Array.from({length:7},(_,i)=>({dateUtc:new Date(anchor+(i-6)*day).toISOString().slice(0,10),partial:i===6,buy:zero,sell:zero}))}]};},close:async()=>{}};
 const app=express();app.use((req,res,next)=>{if(req.get("X-Test-Session")){res.locals.token="token";res.locals.session=session;}next();});
 app.use("/expert-picks/intelligence",intelligenceRouter(flag,auth,store).router);
 const server=app.listen(0,"127.0.0.1");t.after(()=>server.close());await once(server,"listening");
 const url="http://127.0.0.1:"+server.address().port+"/expert-picks/intelligence/history";
 const get=(q="?period=7d",headers={"X-Test-Session":"1","X-CSRF-Token":"csrf"},method="GET")=>fetch(url+q,{headers,method});
 assert.equal((await get("?period=7d",{})).status,401);assert.equal((await get("?period=7d",{"X-Test-Session":"1"})).status,403);
 assert.equal((await get("?period=7d",undefined,"POST")).status,405);assert.equal((await get("?period=7d&tenantId=x")).status,422);
 assert.equal((await get("?period=7d&provider=x")).status,422);assert.equal(reads,0);
 const res=await get();assert.equal(res.status,200);assert.equal(res.headers.get("cache-control"),"private, no-store");assert.equal((await res.json()).series.length,1);
 busy=true;const limited=await get();assert.equal(limited.status,503);assert.equal(limited.headers.get("retry-after"),"1");assert.deepEqual(await limited.json(),{code:"intelligence_history_busy",retryable:true});
 member=false;assert.equal((await get()).status,403);assert.equal(reads,1);
});
