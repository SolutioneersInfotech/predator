import {test} from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {randomBytes} from "node:crypto";
import express from "express";
import {brokerConnections} from "../src/brokers/upstox/router.ts";
import {sessionRouter} from "../src/session/router.ts";
import {upstoxReads,expire} from "../src/brokers/upstox/read.ts";
import {hints} from "../src/brokers/upstox/hints.ts";
import {instrument,timing,candles,quote} from "../src/brokers/upstox/india.ts";
import {sandboxRequest} from "../src/brokers/upstox/sandbox.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";
const at=Date.parse("2026-03-02T10:00:00+05:30"),id="NSE_EQ|INE002A01018";
const equity={instrument_key:id,exchange:"NSE",segment:"NSE_EQ",isin:"INE002A01018",trading_symbol:"RELIANCE",instrument_type:"EQ",tick_size:"5.0",lot_size:"1"};
const ist="2026-03-02";
test("provider security master, contract units, exchange windows and holidays",()=>{
 const cash=instrument(equity);
 assert.equal(cash.executionEligible,false);
 assert.equal(cash.classification.assetClass,"equity");
 assert.equal(instrument({...equity,security_type:"ETF"}).classification.assetClass,"etf");
 const opt=instrument({instrument_key:"NSE_FO|52023",exchange:"NSE",segment:"NSE_FO",instrument_type:"CE",
  trading_symbol:"RELIANCE CE",underlying_type:"EQUITY",strike_price:"123.125",expiry:"2026-03-30",lot_size:"500"});
 assert.equal(opt.classification.strike,"123.125");assert.equal(opt.classification.lotSize,"500");
 assert.equal(opt.classification.optionType,"call");assert.equal(opt.classification.expiry,null);
 assert.equal(instrument({exchange:"MCX",segment:"MCX_FO",instrument_key:"MCX_FO|12",instrument_type:"FUT",
  trading_symbol:"TEST",underlying_symbol:"GOLD",expiry:"2026-03-30"}).classification.assetClass,"metal");
 assert.throws(()=>instrument({...equity,exchange:"BSE"}));
 const windows=[{exchange:"NFO",start_time:at-1000,end_time:at+1000}];
 assert.equal(timing("NSE_FO",ist,windows,[],at).state,"open");
 assert.equal(timing("NSE_FO",ist,windows,[],at+1000).state,"closed");
 assert.equal(timing("NSE_EQ",ist,windows,[],at).state,"unknown");
 assert.equal(timing("NSE_FO",ist,windows,[{date:ist,holiday_type:"TRADING_HOLIDAY",closed_exchanges:["NFO"]}],at).state,"closed");
 const bars=["09:55","10:00"].map(t=>[ist+"T"+t+":00+05:30","10","12","9","11","5","0"]);
 assert.equal(candles(bars,ist,5,at).length,1);
 assert.throws(()=>candles([...bars,bars[0]],ist,5,at));
 assert.throws(()=>quote({x:{instrument_token:"wrong"}},id,at));
});
test("sandbox wire plans are exact, gated by environment, units and tick, never transmitted",()=>{
 const terms={environment:"upstox-sandbox",id,tickINR:"0.05",lot:"10",maxQuantity:"100",products:["D"],orderTypes:["LIMIT","MARKET","SL","SL-M"]};
 const command={action:"place",quantity:"10",product:"D",side:"BUY",type:"LIMIT",price:"100.05",trigger:"0"};
 const plan=sandboxRequest(terms,command);
 assert.equal(plan.url,"https://api-sandbox.upstox.com/v3/order/place");
 assert.match(plan.body,/"price":100.05/);
 assert.equal(sandboxRequest(terms,{...command,action:"modify",orderId:"123"}).method,"PUT");
 assert.equal(sandboxRequest(terms,{action:"cancel",orderId:"123"}).method,"DELETE");
 for(const patch of [{price:"100.04"},{quantity:"9"},{quantity:"110"},{type:"SL",trigger:"101"},{product:"MTF"}])
  assert.throws(()=>sandboxRequest(terms,{...command,...patch}));
 assert.throws(()=>sandboxRequest({...terms,environment:"production"},command));
});
test("bounded hint reconnect, resubscription and cleanup",()=>{
 let time=at;
 const sockets=[];
 const h=hints(()=>{const ws=new EventEmitter();ws.send=b=>ws.sub=JSON.parse(b);ws.terminate=()=>ws.dead=true;sockets.push(ws);return ws},()=>time);
 const demand=()=>h.demand(async()=>"mock",id);
 demand();demand();
 return (async()=>{
  await new Promise(setImmediate);
  assert.equal(sockets.length,1);sockets[0].emit("open");
  assert.deepEqual(sockets[0].sub.data.instrumentKeys,[id]);
  const old=demand();sockets[0].emit("message");assert.ok(demand()>old);
  sockets[0].emit("close");assert.equal(h.connected(),false);demand();
  time+=3000;demand();await new Promise(setImmediate);
  sockets[1].emit("open");assert.equal(sockets[1].sub.method,"sub");
  h.close();assert.ok(sockets[1].dead);
 })();
});
test("rate limit, unauthenticated responses, redirect rejection and expiry",async()=>{
 let cooldown;
 const mock=status=>upstoxReads(async()=>new Response(null,{status,headers:{"Retry-After":"13"}}),()=>at,
  {take:async()=>{},block:n=>cooldown=n}).reader("fixture");
 await assert.rejects(mock(429).account(),{status:429});assert.equal(cooldown,13);
 await assert.rejects(mock(401).account(),{status:403});
 await assert.rejects(mock(302).account(),{status:503});
 assert.equal(expire(at),Date.parse("2026-03-03T03:30:00+05:30"));
});
test("TradeAstra session, CSRF, broker OAuth, isolated scoped reads and disconnect",async t=>{
 const origin="https://terminal.invalid",sessionId="a".repeat(40),user={tenantId:"org",userId:"m",sessionRevision:"1",
  permissions:["catalog.read","account.read"],csrfToken:"csrf",expiresAt:new Date(at+3600000).toISOString()};
 let now=at,current=user,active=true;
 const auth={read:async()=>current,readPassive:async()=>current,withSession:async(_,s,fn)=>{assert.equal(s,current);return fn()}};
 const env={TA_UPSTOX_READ:"1",TA_UPSTOX_VAULT_KEY:randomBytes(32).toString("hex"),TA_UPSTOX_CLIENT_ID:"demo",
  TA_UPSTOX_CLIENT_SECRET:"never-return",TA_UPSTOX_GRANTS:JSON.stringify([{tenantId:"org",memberId:"m",accountId:"U1",display:true,retention:true,expiresAt:at+600000}])};
 const calls=[],token=randomBytes(32).toString("hex");
 const routes={
  "/v2/instruments/search":{data:[equity],meta_data:{page:{page_number:1,total_pages:1}}},
  "/v2/market-quote/quotes":{data:{x:{instrument_token:id,last_price:12.35,timestamp:new Date(at).toISOString()}}},
  "/v3/user/get-funds-and-margin":{data:{available_to_trade:{total:1200.05}}},
  "/v2/portfolio/long-term-holdings":{data:[]},"/v2/portfolio/short-term-positions":{data:[]},
  "/v2/order/retrieve-all":{data:[]},"/v2/order/trades/get-trades-for-day":{data:[]}
 };
 const broker=brokerConnections(env,origin,auth,async(input,init)=>{
  const url=new URL(input);calls.push(url.pathname);
  assert.equal(url.origin,"https://api.upstox.com");assert.equal(init.redirect,"error");
  if(url.pathname==="/v2/login/authorization/token"){
   assert.equal(init.method,"POST");return Response.json({user_id:"U1",access_token:token});
  }
  assert.equal(init.method,"GET");assert.equal(init.headers.Authorization,"Bearer "+token);
  if(url.pathname==="/v2/user/profile")return Response.json({status:"success",data:{broker:"UPSTOX",user_id:active?"U1":"OTHER",is_active:true}});
  if(url.pathname.includes("/feed/"))return new Response(null,{status:503});
  return Response.json({status:"success",...routes[url.pathname]});
 },()=>now);
 const app=express();app.get(broker.callback,broker.finish);
 const extension=express.Router();extension.use("/broker-connections",broker.router);
 app.use("/api/v1",sessionRouter(origin,auth,{},undefined,extension));
 const srv=app.listen(0,"127.0.0.1");t.after(()=>{srv.close();broker.close()});
 await new Promise(r=>srv.once("listening",r));
 const root="http://127.0.0.1:"+srv.address().port+"/api/v1/broker-connections";
 const get=(path="",body,csrf="csrf")=>fetch(root+path,{method:body?"POST":"GET",redirect:"manual",
  headers:{origin,cookie:"__Host-ta_session="+sessionId,"X-CSRF-Token":csrf,"Content-Type":"application/json"},body:JSON.stringify(body)});
 const profile={environment:"upstox-read"};
 assert.equal((await get("/upstox/connect",profile,"wrong")).status,403);
 assert.equal((await get("/upstox/connect",{environment:"LIVE"})).status,422);
 const directory=await (await get()).json();assert.ok(futuresValid("BrokerDirectory",directory));
 assert.ok(directory.items.every(i=>!i.execution));assert.deepEqual(directory.items[1].enabled,[]);
 async function begin(){
  const result=await (await get("/upstox/connect",profile)).json();
  assert.ok(!JSON.stringify(result).includes(env.TA_UPSTOX_CLIENT_SECRET));
  return "/upstox/callback?code=test&state="+new URL(result.authorizationUrl).searchParams.get("state");
 }
 const callback=await begin();
 assert.equal((await get(callback+"bad")).status,403);assert.equal(calls.length,0);
 assert.equal((await get(callback)).status,303);assert.equal((await get(callback)).status,403);
 const read="/upstox/read?resource=";
 const search=read+"search&query=RELIANCE";
 const [a,b]=await Promise.all([get(search),get(search)]);
 assert.equal(a.status,200);assert.deepEqual(await a.json(),await b.json());
 assert.equal(calls.filter(p=>p.includes("search")).length,1);
 current={...user,tenantId:"other"};assert.equal((await get(search)).status,403);current=user;
 const path=read+"quote&instrumentId="+encodeURIComponent(id);
 assert.equal((await (await get(path)).json()).freshness,"fresh");
 now+=20000;
 assert.equal((await (await get(path)).json()).freshness,"stale");
 now+=2000;
 const account=await (await get(read+"account")).json();
 assert.equal(account.data.available,"1200.05");
 assert.ok(!JSON.stringify(account).includes(token));
 assert.equal((await get(read+"place")).status,422);
 assert.equal((await get("/upstox/disconnect",profile)).status,204);
 assert.equal((await get(search)).status,403);
 active=false;now+=2000;assert.equal((await get(await begin())).status,403);
 active=true;assert.equal((await get(await begin())).status,303);
 now+=600000;assert.equal((await get(search)).status,403);
});

test("account projects partial and externally cancelled orders without inferring fills",async()=>{
 const order={instrument_token:id,product:"D",quantity:"10",order_id:"A",transaction_type:"BUY",filled_quantity:"3",status:"cancelled"};
 const reader=upstoxReads(async input=>{
  const path=new URL(input).pathname;
  const data=path.includes("margin")?{available_to_trade:{total:"0.00000001"}}:
   path.endsWith("retrieve-all")?[order]:path.endsWith("for-day")?[{...order,quantity:"3",average_price:"1.025",trade_id:"T"}]:[];
  return Response.json({status:"success",data});
 },()=>at,{take:async()=>{},block:()=>{}}).reader("mock");
 const account=await reader.account();
 assert.equal(account.orders[0].state,"cancelled");
 assert.equal(account.orders[0].filled,"3");
 assert.equal(account.fills.length,1);assert.equal(account.fills[0].price,"1.025");
 assert.equal(account.available,"0.00000001");
});
test("stream authorization refuses non-Upstox hosts and unexpected paths",async()=>{
 for(const uri of ["wss://badupstox.com/upstox-developer-api/order-updates/feed","wss://feed.upstox.com/other"]){
  const reader=upstoxReads(async()=>Response.json({status:"success",data:{authorized_redirect_uri:uri}}),
    ()=>at,{take:async()=>{},block:()=>{}}).reader("mock");
  await assert.rejects(reader.feed("portfolio"));
 }
});

test("V3 selects intraday by IST day, filters unfinished bars and preserves dated history",async()=>{
 const paths=[];
 // Still March 1 in UTC.
 const now=Date.parse(ist+"T00:10:00+05:30");
 const reader=upstoxReads(async input=>{
  const path=new URL(input).pathname;
  paths.push(path);
  const stamps=path.includes("/intraday/")?[ist+"T00:05",ist+"T00:10"]:["2026-02-27T15:00"];
  return Response.json({status:"success",data:{candles:stamps.map(t=>[t+":00+05:30",10,12,9,11,5,0])}});
 },()=>now,{take:async()=>{},block:assert.fail}).reader("mock");
 const current=await reader.history(id,ist,5);
 assert.deepEqual(current.map(c=>c.at),[now-300000]);
 assert.equal((await reader.history(id,"2026-02-27",5)).length,1);
 await assert.rejects(reader.history(id,"2026-03-03",5));
 assert.deepEqual(paths,[
  "/v3/historical-candle/intraday/NSE_EQ%7CINE002A01018/minutes/5",
  "/v3/historical-candle/NSE_EQ%7CINE002A01018/minutes/5/2026-02-27/2026-02-27"]);
});

test("mixed search accepts currency segments, resolves venue calendars and rejects wrong exchanges and keys",async()=>{
 const future={instrument_key:"NCD_FO|11",segment:"NCD_FO",exchange:"NSE",instrument_type:"FUT",
  underlying_symbol:"USDINR",trading_symbol:"USDINR FUT",expiry:"2026-03-27"};
 const option={...future,instrument_key:"BCD_FO|22",segment:"BCD_FO",exchange:"BSE",instrument_type:"CE",
  trading_symbol:"USDINR CE",strike_price:"87.25"};
 const reader=upstoxReads(async()=>Response.json({status:"success",data:[equity,future,option],
  meta_data:{page:{page_number:1,total_pages:1}}}),()=>at,{take:async()=>{},block:assert.fail}).reader("mock");
 const {items}=await reader.search("IN",1);
 assert.deepEqual(items.map(i=>i.classification.assetClass),["equity","forex","forex"]);
 for(const [item,venue,calendar] of [[items[1],"NSE","CDS"],[items[2],"BSE","BCD"]]){
  assert.equal(item.classification.exchange,venue);
  assert.equal(item.executionEligible,false);
  for(const resource of ["quote","history","calendar"])
   assert.ok(futuresValid("BrokerRead",{resource,instrumentId:item.id}));
  const windows=[{exchange:calendar,start_time:at-1000,end_time:at+1000}];
  assert.equal(timing(item.segment,ist,windows,[],at).state,"open");
  assert.equal(timing(item.segment,ist,windows,[{date:ist,holiday_type:"TRADING_HOLIDAY",closed_exchanges:[calendar]}],at).state,"closed");
 }
 assert.throws(()=>instrument({...future,exchange:"BSE"}));
 assert.throws(()=>instrument({...option,exchange:"NSE"}));
 for(const segment of ["NSE_CD","BSE_CD"]){
  const instrumentId=segment+"|11";
  assert.equal(futuresValid("BrokerRead",{resource:"quote",instrumentId}),false);
  await assert.rejects(reader.quote(instrumentId),/invalid_broker_data/);
 }
});
