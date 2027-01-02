import {futuresValid} from "../src/derivatives/api/validation.ts";
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {marketRouter} from "../src/runtime/market.ts";
test("authenticated public reads share requests and reject invalid bars and symbols",async t=>{
 const now=1798488289500;
 const ticker={symbol:"BTCUSD",contract_type:"perpetual_futures",close:48743};
 const rows=[
  {...ticker,underlying_asset_symbol:"BTC",time:"2026-12-27T20:00:52.553307Z",timestamp:1798488289178018},
  {...ticker,symbol:"ETHUSD",timestamp:"1798488273712892"},
  {...ticker,symbol:"XRPUSD",timestamp:1798401652553307},
  ...[undefined,null,"bad","1798488289178018x",1798488289178,1798488289501000].map(timestamp=>
   ({...ticker,time:new Date(now).toISOString(),timestamp}))
 ];
 let calls=0;
 const app=express();
 app.use((req,res,next)=>{res.locals.session={permissions:req.headers.allowed?["account.read"]:[]};next()});
 app.use(marketRouter(async(url,opts)=>{
  assert.equal(url.origin,"https://cdn-ind.testnet.deltaex.org");
  assert.equal(opts.headers,undefined);
  calls++;
  return Response.json({success:true,result:url.pathname.endsWith("tickers")?rows:[{time:0}]});
 },()=>now));
 const srv=app.listen(0,"127.0.0.1");t.after(()=>srv.close());
 await new Promise(r=>srv.once("listening",r));
 const root="http://127.0.0.1:"+srv.address().port+"/";
 const get=(q="")=>fetch(root+q,{headers:{allowed:"yes"}});
 assert.equal((await fetch(root)).status,403);
 const [a,b]=await Promise.all([get(),get()]);
 assert.equal(a.status,200);assert.equal(b.status,200);assert.equal(calls,1);
 const legacy=await a.json();
 assert.ok(legacy.quotes.every(q=>!("classification" in q)&&!("underlying" in q)));
 assert.equal((await fetch(root+"?classification=v1")).status,403);
 const classified=await (await get("?classification=v1")).json();
 assert.ok(futuresValid("MarketScreener",classified));
 assert.deepEqual(classified.quotes.map(q=>q.classification.assetClass),["crypto","unknown","unknown"]);
 assert.deepEqual(classified.quotes.map(({classification,...q})=>q),legacy.quotes);
 assert.equal(calls,1);
 assert.deepEqual(legacy.quotes.map(q=>[q.symbol,q.at]),[
  ["BTCUSD",1798488289178],["ETHUSD",1798488273712],["XRPUSD",1798401652553]
 ]);
 assert.equal((await get("?symbol=OTHER&frame=5m")).status,422);
 assert.equal((await get("?symbol=BTCUSD&frame=5m")).status,503);
});

test("exclusive chart pages are bounded, authorized, coalesced and independent of the latest window",async t=>{
 const cut=1800000000,step=300,windows=[];
 const app=express();
 app.use((req,res,next)=>{res.locals.session={permissions:req.headers.allowed?["account.read"]:[]};next()});
 app.use(marketRouter(async url=>{
  const {pathname,searchParams:p}=url;
  if(pathname.endsWith("tickers"))return Response.json({success:true,result:[{
   symbol:"ETHUSD",contract_type:"perpetual_futures",close:2000,timestamp:cut*1000000
  }]});
  const start=Number(p.get("start")),end=Number(p.get("end"));
  windows.push([start,end]);
  const row=time=>({time,open:100,low:99,high:102,close:101,volume:1});
  return Response.json({success:true,result:[row(end+1-step),row(start)]});
 },()=>cut*1000));
 const srv=app.listen(0,"127.0.0.1");t.after(()=>srv.close());
 await new Promise(r=>srv.once("listening",r));
 const url="http://127.0.0.1:"+srv.address().port+"/?symbol=ETHUSD&frame=5m";
 const get=(suffix="")=>fetch(url+suffix,{headers:{allowed:"yes"}});
 const first=cut-160*step,older="&before="+first;
 assert.equal((await fetch(url+older)).status,403);
 const pages=await Promise.all(["",older,older,""].map(async s=>(await (await get(s)).json()).bars.map(b=>b.time)));
 assert.deepEqual(pages[0],[first,cut-step]);
 assert.deepEqual(pages[1],[first-160*step,first-step]);
 assert.deepEqual(pages[2],pages[1]);assert.deepEqual(pages[3],pages[0]);
 for(const invalid of ["",first+1,cut+step,"0","-1","1e6",first+older])
  assert.equal((await get("&before="+invalid)).status,422);
 assert.deepEqual(windows.sort((a,b)=>b[0]-a[0]),[[first,cut-1],[first-160*step,first-1]]);
});

test("optional staged authority fences every quote and candle success, including cached values",async t=>{
 const cut=1800000000,clock=()=>cut*1000;
 for(const streaming of [false,true]){
  let authorized=true,checks=0,requests=0,release,enter;
  const entered=new Promise(resolve=>enter=resolve);
  const hold=new Promise(resolve=>release=resolve);
  const app=express();
  app.use((_req,res,next)=>{res.locals.token="fixture-current";res.locals.session={permissions:["account.read"]};next();});
  const stream=streaming?{watch(){},latest(){},status:()=>({connection:"connected",subscriptions:0,fresh:0})}:undefined;
  app.use(marketRouter(async url=>{
   requests++;
   if(url.pathname.endsWith("tickers"))return Response.json({success:true,result:[{symbol:"BTCUSD",contract_type:"perpetual_futures",underlying_asset_symbol:"BTC",close:100,timestamp:cut*1000000}]});
   assert.equal(url.pathname,"/v2/history/candles");enter();await hold;
   return Response.json({success:true,result:[{time:Number(url.searchParams.get("start")),open:100,high:101,low:99,close:100,volume:1}]});
  },clock,stream,async(token,session)=>{assert.equal(token,"fixture-current");assert.deepEqual(session.permissions,["account.read"]);checks++;return authorized;}));
  const srv=app.listen(0,"127.0.0.1");await new Promise(resolve=>srv.once("listening",resolve));
  t.after(()=>{release();srv.closeAllConnections();return new Promise(resolve=>srv.close(resolve));});
  const url="http://127.0.0.1:"+srv.address().port+"/";
  assert.equal((await fetch(url)).status,200);
  authorized=false;
  assert.equal((await fetch(url)).status,403);assert.equal(requests,1);
  authorized=true;
  const bars=url+"?symbol=BTCUSD&frame=5m",waiting=fetch(bars,{signal:AbortSignal.timeout(5000)});
  await Promise.race([entered,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error("candle checkpoint not reached")),4000);timer.unref();})]);
  authorized=false;release();
  assert.equal((await waiting).status,403);
  assert.equal((await fetch(bars)).status,403);assert.equal(requests,2);
  authorized=true;
  const ready=await fetch(bars);assert.equal(ready.status,200);assert.equal((await ready.json()).bars.length,1);
  assert.equal(requests,2);assert.equal(checks,5);
 }
});
