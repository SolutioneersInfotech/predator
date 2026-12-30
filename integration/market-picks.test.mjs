import {isolatedContinuousAnchor} from "./fixtures/continuous-anchor.mjs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createFuturesStore} from "../src/derivatives/store.ts";
import {admin} from "../db/scripts/admin.mjs";

const baseAnchor={mode:"PAPER",tenantId:"00000000-0000-4000-8000-000000000001",accountId:"b1100000-0000-4000-8000-000000000001",memberId:"00000000-0000-4000-8000-000000000002"};
const other={mode:"PAPER",tenantId:"00000000-0000-4000-8000-000000000005",accountId:"b1100000-0000-4000-8000-000000000002",memberId:"00000000-0000-4000-8000-000000000006"};
import {bars,job,now} from "../tests/fixtures/market-window.mjs";
import {advance,expire} from "../src/picks/market.ts";

test("market picks grant fencing, recovery, atomic revision/outbox, isolated reads and revocation",async t=>{
 const scope=await isolatedContinuousAnchor(baseAnchor),db=await admin("ta_paper");
 const api=createFuturesStore("PAPER",process.env);
 t.after(()=>Promise.all([api.close(),db.end()]));
 const id=randomUUID(),call=(op,payload)=>api.marketPicks(scope,op,payload);
 await db.query(`insert into ta.market_scan(id,tenant_id,account_id,member_id,terms,valid_from,valid_until)
 values($1,$2,$3,$4,$5,now(),now()+interval '1 hour')`,[id,scope.tenantId,scope.accountId,scope.memberId,job.terms]);
 assert.deepEqual(await call("claim"),{});
 await api.marketSettings(scope,"enable",{scanIds:[id]});
 const a=await call("claim");
 assert.equal(a.id,id);
 assert.deepEqual(await call("claim"),{});
 const prime=advance({...a,until:job.until},bars(0),now(0));
 const commit=(j,r)=>call("commit",{id,lease:j.lease,...r,next:Date.now(),health:"ready"});
 await commit(a,prime);
 const due=()=>db.query("update ta.market_scan set due=now() where id=$1",[id]);
 await due();
 const b=await call("claim");
 assert.deepEqual(b.checkpoint,prime.checkpoint);
 const outcome=advance({...b,until:job.until},bars(1),now(1));
 await assert.rejects(commit(a,outcome));
 await commit(b,outcome);
 await assert.rejects(commit(b,outcome));
 const query={view:"current",id:outcome.events[0].pickId,revision:1};
 const board=await call("read",query);
 assert.equal(board.items.length,1);
 assert.equal(board.chart,null);
 assert.equal(board.items[0].bars,undefined);
 assert.equal((await api.marketPicks(other,"read",query)).items.some(x=>x.scanId===id),false);
 assert.equal((await db.query("select count(*) from ta.outbox o where to_jsonb(o)::text like $1",["%"+id+"%"])).rows[0].count,"1");
 await due();
 const end=await call("claim");
 await commit(end,expire(end,end.checkpoint.active.expiresAt));
 const history=await call("read",{view:"history"});
 assert.equal(history.items.length,1);
 assert.equal(history.items[0].event,"EXPIRED");
 await api.projectNotices(scope,["market"]);await api.projectNotices(scope,["market"]);
 const inbox=await api.inbox(scope,["market"],{});
 assert.equal(inbox.unreadCount,2);
 assert.deepEqual(inbox.items.map(i=>i.type).sort(),["EXPIRED","PICK_NEW"]);
 assert.ok(inbox.items.every(i=>i.source==="market"&&i.hypothetical&&i.environment==="india-testnet"));
 assert.equal((await api.inbox(scope,["picks"],{})).unreadCount,0);
 const {at:before,pickId:key}=history.items[0];
 assert.deepEqual((await call("read",{view:"history",before,key})).items,[]);
 assert.deepEqual((await call("read",query)).items,[]);
 await due();
 const c=await call("claim");
 await db.query("update ta.market_scan set revoked=true where id=$1",[id]);
 assert.equal((await api.inbox(scope,["market"],{})).unreadCount,0);
 await assert.rejects(call("valid",{id,lease:c.lease}));
 await assert.rejects(commit(c,{events:[],checkpoint:c.checkpoint}));
 assert.deepEqual(await call("read",query),{scans:[],items:[],chart:null});
});

import express from "express";
import {marketScanner} from "../src/picks/scanner.ts";
import {picksRouter} from "../src/picks/router.ts";
import {bindSessionAccounts} from "../src/demo/profile.ts";
import {catalogue} from "../src/marketData/public/catalogue.ts";
import {listing} from "../src/marketData/delta/wire.ts";
import {systemClock} from "../src/marketData/delta/feed.ts";

test("worker resumes through the public adapter and serves only entitled publication evidence",{timeout:20000},async t=>{
 const scope=await isolatedContinuousAnchor(baseAnchor),db=await admin("ta_paper");
 t.after(()=>db.end());
 const raw={id:"84",symbol:"BTCUSD",contract_type:"perpetual_futures",state:"live",tick_size:"0.5",
  contract_value:"0.001",contract_unit_currency:"BTC",underlying_asset:{symbol:"BTC"},
  quoting_asset:{symbol:"USD"},settling_asset:{symbol:"USD"}};
 const [product]=catalogue([listing(raw,"india-testnet","products")]).entries;
 const terms={...job.terms,instrumentKey:product.instrumentKey,revision:product.revision};
 const id=randomUUID();
 await db.query(`insert into ta.market_scan(id,tenant_id,account_id,member_id,terms,valid_from,valid_until,chart)
 values($1,$2,$3,$4,$5,now()-interval '5 minutes',now()+interval '1 hour',true)`,[id,scope.tenantId,scope.accountId,scope.memberId,terms]);
 const config=createFuturesStore("PAPER",process.env);
 try{await config.marketSettings(scope,"enable",{scanIds:[id]});}finally{await config.close();}
 const cut=Math.floor((Date.now()-2000)/60000)*60000;
 for(const i of [0,1]){
  const end=cut-(1-i)*60000;
  let calls=0;
  const scanner=marketScanner(process.env,new AbortController().signal,async()=>true,async()=>true,{
   clock:{...systemClock,now:()=>end+2500},connect(){throw Error("No network");},
   async fetch(url,init){
    assert.equal(init.method,"GET");assert.equal(url.hostname,"cdn-ind.testnet.deltaex.org");calls++;
    const rows=bars(i).map(({open,high,low,close},j)=>({open,high,low,close,time:(end-(192-j)*60000)/1000}));
    return Response.json({success:true,result:url.pathname==="/v2/products"?[raw]:url.pathname==="/v2/indices"?[]:rows});
   }});
  try{await scanner.poll([scope]);}finally{await scanner.close();}
  assert.equal(calls,3);
  const {rows:[scan]}=await db.query("update ta.market_scan set due=now() where id=$1 returning checkpoint,health",[id]);
  assert.equal(scan.health,"ready");
  assert.equal(scan.checkpoint.cut,end);
  assert.equal(Boolean(scan.checkpoint.active),i===1);
 }
 const session={tenantId:scope.tenantId,userId:scope.memberId,permissions:["picks.read"],csrfToken:"test"};
 bindSessionAccounts(session,{PAPER:scope.accountId});
 const picks=picksRouter({...process.env,TA_MARKET_PICKS:"1"},{authorize:async()=>true,withSession:async(_t,_s,work)=>work()});
 const app=express();
 app.use((req,res,next)=>{res.locals.session=session;next();},picks.router);
 const server=app.listen(0,"127.0.0.1");
 await new Promise(resolve=>server.once("listening",resolve));
 t.after(async()=>{server.close();await picks.close();});
 const url="http://127.0.0.1:"+server.address().port+"/market-data";
 assert.equal((await fetch(url)).status,403);
 const get=async(q="")=>{
  const response=await fetch(url+q,{headers:{"X-CSRF-Token":"test"}});
  assert.equal(response.status,200);
  return response.json();
 };
 const board=await get();
 assert.equal(board.available,true);
 const pick=(await db.query("select checkpoint->'active' as doc from ta.market_scan where id=$1",[id])).rows[0].doc;
 const q="?id="+pick.pickId+"&revision=1";
 assert.equal((await get(q)).chart.bars.length,192);
 await db.query("update ta.market_scan set revoked=true where id=$1",[id]);
 const denied=await get(q);
 assert.equal(denied.available,false);
 assert.equal(denied.chart,null);
});
