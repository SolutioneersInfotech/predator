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
