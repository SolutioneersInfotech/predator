import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {marketRouter} from "../src/runtime/market.ts";
test("authenticated public reads share requests and reject invalid bars and symbols",async t=>{
 let calls=0;
 const app=express();
 app.use((req,res,next)=>{res.locals.session={permissions:req.headers.allowed?["account.read"]:[]};next()});
 app.use(marketRouter(async(url,opts)=>{
  assert.equal(url.origin,"https://cdn-ind.testnet.deltaex.org");
  assert.equal(opts.headers,undefined);
  calls++;
  return Response.json({success:true,result:url.pathname.endsWith("tickers")?[{symbol:"BTCUSD",contract_type:"perpetual_futures",time:new Date().toISOString(),close:10}]:[{time:0}]});
 }));
 const srv=app.listen(0,"127.0.0.1");t.after(()=>srv.close());
 await new Promise(r=>srv.once("listening",r));
 const root="http://127.0.0.1:"+srv.address().port+"/";
 const get=(q="")=>fetch(root+q,{headers:{allowed:"yes"}});
 assert.equal((await fetch(root)).status,403);
 const [a,b]=await Promise.all([get(),get()]);
 assert.equal(a.status,200);assert.equal(b.status,200);assert.equal(calls,1);
 assert.equal((await get("?symbol=OTHER&frame=5m")).status,422);
 assert.equal((await get("?symbol=BTCUSD&frame=5m")).status,503);
});
