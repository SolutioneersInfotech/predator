import {validateContract} from "../src/contracts/validation.ts";
import {readFileSync} from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import WebSocket from "ws";
import express from "express";
import {marketRouter} from "../src/runtime/market.ts";
import {createStreamFoundation} from "../src/session/streams.ts";
import {openWatch,validWatch,withinBudget} from "../src/session/delivery.ts";

const scope={tenantId:randomUUID(),accountId:randomUUID(),mode:"PAPER"};
const request={type:"watch.v1",requestId:randomUUID(),scope,topic:"paper.account"};
const tickers={...request,topic:"market.tickers",symbols:["BTCUSD"]};

test("strict subscriptions and bounded outbound bytes",()=>{
 assert.ok(validWatch(request)&&validWatch(tickers));
 for(const w of [{...request,memberId:randomUUID()},{...request,scope:{...scope,mode:"LIVE"}},
  {...tickers,symbols:[]},{...tickers,symbols:["INVALID!"]},{...tickers,symbols:["BTCUSD","BTCUSD"]},
  {...tickers,symbols:Array.from({length:9},(_,i)=>"S"+i)}])assert.equal(validWatch(w),false);
 assert.ok(withinBudget(255*1024,1024));
 assert.ok(!withinBudget(255*1024,1025)&&!withinBudget(0,262145));
});

test("committed projections replace in order, deduplicate and resnapshot on reconnect",async()=>{
 const memberId=randomUUID();
 let persisted=[],failed=false;
 const source={async committed(actor){
  assert.deepEqual(actor,{...scope,memberId});
  if(failed)throw Error("unavailable");
  return persisted;
 }};
 const subscription=await openWatch(request,source,memberId);
 const initial=await subscription.next();
 assert.equal(initial.type,"snapshot.v1");
 assert.equal(initial.sequence,1);
 failed=true;await assert.rejects(subscription.next());failed=false;
 assert.equal(await subscription.next(),undefined);
 persisted=[{state:"running",cursor:4,fills:[{price:"-1.23"}]}];
 const frame=await subscription.next();
 assert.equal(frame.type,"update.v1");assert.equal(frame.sequence,2);
 assert.deepEqual(frame.data,persisted);
 const again=await (await openWatch(request,source,memberId)).next();
 assert.notEqual(again.subscriptionId,frame.subscriptionId);
 assert.equal(again.sequence,1);assert.deepEqual(again.data,frame.data);
});

test("selected symbols displace background demand, share REST budget and release by reference",async t=>{
 let now=1798488289500,calls=0,active=[];
 const result=Array.from({length:48},(_,i)=>({symbol:"S"+i,contract_type:"perpetual_futures",close:1,timestamp:"1798488289178018"}));
 const market=marketRouter(async()=>{calls++;return Response.json({success:true,result});},()=>now,{
  watch(symbols){active=symbols;},latest(){},status:()=>({connection:"backoff"})
 });
 const app=express();
 app.use((_,res,next)=>{res.locals.session={permissions:["account.read"]};next();});
 app.use(market);
 const server=app.listen(0,"127.0.0.1");t.after(()=>server.close());await once(server,"listening");
 const get=()=>fetch("http://127.0.0.1:"+server.address().port+"/").then(r=>r.json());
 await get();assert.equal(active.length,32);assert.ok(!active.includes("S47"));
 const a=await market.select(["S47"]),b=await market.select(["S47"]);
 await get();assert.equal(active[0],"S47");assert.equal(active.length,32);
 await assert.rejects(market.select(["NOPE"]));
 assert.equal((await a.read()).quotes[0].transport,"rest");assert.equal(calls,1);
 a.release();a.release();assert.equal(active[0],"S47");
 now+=16000;
 const stale=await b.read();assert.equal(stale.quotes[0].fresh,false);assert.equal(stale.connection,"backoff");
 b.release();assert.ok(!active.includes("S47"));
});

test("gateway denies foreign scopes and missing permissions, revokes in-flight subscriptions", {timeout:12000},async t=>{
 const origin="https://example.invalid",token=randomUUID();
 const user={tenantId:scope.tenantId,userId:randomUUID(),sessionRevision:"1",expiresAt:new Date(Date.now()+60000).toISOString(),csrfToken:"fixture",permissions:["stream.read","account.read"]};
 let granted=true,reads=0,releases=0;
 const streams=createStreamFoundation({origin,readSession:async()=>user,authorize:async(_,s)=>granted&&s.accountId===scope.accountId,
  delivery:{committed:async()=>{reads++;return [];},select:async()=>({release(){releases++;},read:async()=>{
   granted=false;return {connection:"connected",quotes:[]};
  }})}});
 const server=createServer();streams.attach(server);server.listen(0,"127.0.0.1");await once(server,"listening");
 t.after(()=>{streams.close();server.close();});
 for(const frame of [{...tickers,scope:{...scope,tenantId:randomUUID()}},{...tickers,scope:{...scope,accountId:randomUUID()}},request,tickers]){
  const {ticket}=await streams.issueTicket(token);
  const ws=new WebSocket("ws://127.0.0.1:"+server.address().port+"/ws/v1","tradeastra.v1",{origin,headers:{Cookie:"__Host-ta_session="+token}});
  await once(ws,"open");ws.send(JSON.stringify({type:"authenticate",ticket}));await once(ws,"message");
  const messages=[];ws.on("message",m=>messages.push(m));
  ws.send(JSON.stringify(frame));await once(ws,"close");assert.deepEqual(messages,[]);
 }
 assert.equal(reads,0);assert.equal(releases,1);
});

test("D03 PAPER payload stays identical to the validated futures projection",()=>{
 const schema=JSON.parse(readFileSync("contracts/v1/D03-contracts-v1.schema.json","utf8")).$defs;
 const futures=JSON.parse(readFileSync("contracts/futures-v1/openapi.json","utf8")).components.schemas;
 for(const name of ["BrokerBotReport","PaperBrokerSelection"]){
  assert.deepEqual(schema[name],JSON.parse(JSON.stringify(futures[name]).replaceAll("#/components/schemas/","#/$defs/")));
 }
});

test("published client and server variants enforce topic, sequence, scope and typed data",async()=>{
 for(const w of [request,tickers])assert.ok(validateContract("ClientFrame",w));
 for(const w of [{...request,symbols:[]},{...tickers,symbols:["BTCUSD","BTCUSD"]},
  {...request,scope:{...scope,mode:"BACKTEST"}},{...tickers,symbols:["BTC USD"]}])
  assert.equal(validateContract("ClientFrame",w),false);
 const paper=await openWatch(request,{committed:async()=>[]},randomUUID());
 const initial=await paper.next();
 assert.ok(validateContract("ServerFrame",initial));
 for(const patch of [{type:"update.v1"},{sequence:2},{observedAt:"invalid"},{data:[{state:"running"}]},
  {topic:"market.tickers"},{extra:true}])assert.equal(validateContract("ServerFrame",{...initial,...patch}),false);
});

test("wire validates replacements, unsubscribes, resnapshots and closes on malformed data",{timeout:15000},async t=>{
 const origin="https://example.invalid",token=randomUUID();
 const user={tenantId:scope.tenantId,userId:randomUUID(),sessionRevision:"1",expiresAt:new Date(Date.now()+60000).toISOString(),csrfToken:"fixture",permissions:["stream.read","account.read"]};
 let price="123.45",released=0;
 const streams=createStreamFoundation({origin,readSession:async()=>user,authorize:async()=>true,
  delivery:{select:async()=>({release(){released++;},read:async()=>({
   source:"DELTA_INDIA_TESTNET",displayOnly:true,connection:"connected",
   quotes:[{symbol:"BTCUSD",price,at:Date.now(),transport:"websocket",fresh:true}]
  })})}});
 const server=createServer();streams.attach(server);server.listen(0,"127.0.0.1");await once(server,"listening");
 t.after(()=>{streams.close();server.close();});
 async function read(ws){
  const frame=JSON.parse(String((await once(ws,"message"))[0]));
  assert.ok(validateContract("ServerFrame",frame));
  return frame;
 }
 async function connect(){
  const {ticket}=await streams.issueTicket(token);
  const ws=new WebSocket("ws://127.0.0.1:"+server.address().port+"/ws/v1","tradeastra.v1",{origin,headers:{Cookie:"__Host-ta_session="+token}});
  await once(ws,"open");ws.send(JSON.stringify({type:"authenticate",ticket}));
  assert.equal((await read(ws)).type,"authenticated");
  ws.send(JSON.stringify(tickers));return ws;
 }
 const ws=await connect(),first=await read(ws);
 assert.equal(first.type,"snapshot.v1");
 price="124.01";
 const next=await read(ws);
 assert.equal(next.type,"update.v1");assert.equal(next.sequence,2);
 assert.equal(next.data.quotes[0].price,price);
 ws.send(JSON.stringify({type:"unsubscribe",subscriptionId:first.subscriptionId}));
 assert.equal((await read(ws)).type,"unsubscribed");assert.equal(released,1);
 ws.close();await once(ws,"close");
 const resumed=await connect(),snapshot=await read(resumed);
 assert.notEqual(snapshot.subscriptionId,first.subscriptionId);assert.equal(snapshot.sequence,1);
 price=123;
 const leaked=[];resumed.on("message",data=>leaked.push(data));
 await once(resumed,"close");assert.deepEqual(leaked,[]);assert.equal(released,2);
});

test("TESTNET invalidations use authenticated member scope, deduplicate and snapshot on reconnect",async()=>{
 const w={...request,topic:"testnet.changed"},member=randomUUID();
 assert.ok(validWatch(w)&&validateContract("ClientFrame",w));
 assert.equal(validWatch({...w,memberId:randomUUID()}),false);
 let digest="a".repeat(64);
 const source={watermark:async key=>{assert.deepEqual(key,{tenantId:scope.tenantId,memberId:member});return digest;}};
 const watch=await openWatch(w,source,member);
 const first=await watch.next();
 assert.ok(validateContract("ServerFrame",first));
 assert.equal(await watch.next(),undefined);
 digest="b".repeat(64);
 assert.equal((await watch.next()).sequence,2);
 assert.equal((await (await openWatch(w,source,member)).next()).sequence,1);
});

test("notification watches are scoped invalidations with sequence reset on reconnect",async()=>{
 const w={...request,topic:"notifications.changed"},member=randomUUID(),rights=["picks.read"];
 assert.ok(validWatch(w)&&validateContract("ClientFrame",w));
 assert.equal(validWatch({...w,memberId:member}),false);
 let marker="1".repeat(64);
 const source={notifications:async(actor,permissions)=>{
  assert.deepEqual(actor,{...scope,memberId:member});assert.deepEqual(permissions,rights);return marker;
 }};
 const watch=await openWatch(w,source,member);
 const snap=await watch.next(rights);
 assert.ok(validateContract("ServerFrame",snap));
 assert.equal(snap.sequence,1);
 assert.equal(await watch.next(rights),undefined);
 marker="2".repeat(64);
 const update=await watch.next(rights);
 assert.equal(update.sequence,2);assert.equal(update.type,"update.v1");
 assert.ok(validateContract("ServerFrame",update));
 assert.equal(validateContract("ServerFrame",{...update,data:{memberId:member}}),false);
 const next=await (await openWatch(w,source,member)).next(rights);
 assert.equal(next.sequence,1);assert.notEqual(next.subscriptionId,snap.subscriptionId);
});

test("notification stream rechecks rights after reading and denies revoked delivery",{timeout:12000},async t=>{
 const origin="https://example.invalid",token=randomUUID();
 let rights=["stream.read","account.read","picks.read"];
 const user={tenantId:scope.tenantId,userId:randomUUID(),sessionRevision:"1",expiresAt:new Date(Date.now()+60000).toISOString(),csrfToken:"fixture"};
 let reads=0;
 const streams=createStreamFoundation({origin,readSession:async()=>({...user,permissions:rights}),authorize:async(_,s)=>s.accountId===scope.accountId,
  delivery:{notifications:async actor=>{
   assert.equal(actor.memberId,user.userId);
   if(++reads===2)rights=rights.slice(0,2);
   return String(reads).repeat(64);
  }}});
 const server=createServer();streams.attach(server);server.listen(0,"127.0.0.1");await once(server,"listening");
 t.after(()=>{streams.close();server.close();});
 const {ticket}=await streams.issueTicket(token);
 const ws=new WebSocket("ws://127.0.0.1:"+server.address().port+"/ws/v1","tradeastra.v1",{origin,headers:{Cookie:"__Host-ta_session="+token}});
 await once(ws,"open");ws.send(JSON.stringify({type:"authenticate",ticket}));await once(ws,"message");
 const frames=[];ws.on("message",m=>frames.push(JSON.parse(String(m))));
 ws.send(JSON.stringify({...request,topic:"notifications.changed"}));
 await once(ws,"close");
 assert.equal(reads,2);assert.deepEqual(frames.map(f=>f.type),["snapshot.v1"]);
});
