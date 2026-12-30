import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {EventEmitter} from "node:events";
import {createHash,randomBytes} from "node:crypto";
import express from "express";
import {sessionRouter} from "../src/session/router.ts";
import {brokerConnections} from "../src/brokers/upstox/router.ts";
import {indiaReads} from "../src/brokers/india/read.ts";
import {listing,master} from "../src/brokers/india/master.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";

const date="2026-03-02",at=Date.parse(date+"T10:00:00+05:30"),account="1234";
const venues=["kite-read","dhan-read","dhan-sandbox"];
const kite={exchange:"NSE",segment:"NSE",instrument_token:"123",tradingsymbol:"IDEA",instrument_type:"EQ",lot_size:"1",tick_size:"0.05",isin:"INE669E01016"};
const dhan={EXCH_ID:"NSE",SEGMENT:"E",SECURITY_ID:"14366",SYMBOL_NAME:"IDEA",INSTRUMENT:"EQUITY",LOT_SIZE:"1",TICK_SIZE:"5.0000",ISIN:kite.isin};
const secret=()=>randomBytes(32).toString("hex");
function file(t,environment){
 const dir=mkdtempSync(tmpdir()+"/master-");t.after(()=>rmSync(dir,{recursive:true,force:true}));
 writeFileSync(dir+"/master.json",JSON.stringify({environment,date,rows:environment==="kite-read"?[kite]:[dhan],
  sessions:[{exchange:"NSE",segment:environment==="kite-read"?"NSE":"NSE_EQ",date,windows:[{start:at-1000,end:at+10000}]}]}));
 return dir+"/master.json";
}
test("verified security masters retain native identities, units and derivative dates",t=>{
 const option={...dhan,EXCH_ID:"BSE",SEGMENT:"D",ISIN:"NA",UNDERLYING_SYMBOL:"SENSEX",INSTRUMENT:"OPTIDX",
  SM_EXPIRY_DATE:"2026-03-12",STRIKE_PRICE:"75000.25",LOT_SIZE:"20",OPTION_TYPE:"CE"};
 const {item}=listing("dhan-read",option);
 assert.equal(item.classification.exchange,"BSE");assert.equal(item.classification.strike,"75000.25");
 assert.equal(item.classification.assetClass,"index");assert.equal(item.classification.optionType,"call");
 assert.equal(item.classification.lotSize,"20");assert.equal(item.tickMinor,"5");
 const future={...kite,isin:"",segment:"MCX-FUT",exchange:"MCX",name:"GOLD",instrument_type:"FUT",expiry:"2026-03-31"};
 assert.equal(listing("kite-read",future).item.classification.assetClass,"metal");
 const path=file(t,"kite-read");
 writeFileSync(path,JSON.stringify({environment:"kite-read",date,rows:[future],sessions:[]}));
 const snapshot=master("kite-read",path,()=>at);
 assert.throws(()=>snapshot.history("MCX|123","2026-02-27"),/unverified_contract_date/);
 assert.equal(snapshot.history("MCX|123",date).item.expiryDate,future.expiry);
 assert.equal(snapshot.calendar("MCX|123",date).state,"unknown");
 assert.throws(()=>master("dhan-sandbox",path,()=>at));
 assert.throws(()=>master("kite-read",path,()=>at+86400000).current(),/expired/);
});
for(const venue of venues)test(venue+" session, ownership, exact reads, isolation, stream invalidation and expiry",async t=>{
 const k=venue==="kite-read",sandbox=venue==="dhan-sandbox",route=k?"kite":sandbox?"dhan-sandbox":"dhan";
 const prefix="TA_"+route.toUpperCase().replace("-","_")+"_";
 const token=secret(),replacement=secret(),origin="https://terminal.invalid",sessionId=secret();
 const user={tenantId:"org",userId:"m",sessionRevision:"1",permissions:["catalog.read","account.read"],csrfToken:"csrf",
  expiresAt:new Date(at+3600000).toISOString()};
 let current=user,now=at,owner="other",active=token;
 const auth={read:async()=>current,readPassive:async()=>current,withSession:async(_,s,fn)=>{assert.equal(s,current);return fn()}};
 const env={[prefix+"READ"]:"1",[prefix+"CLIENT_ID"]:"app",[prefix+"CLIENT_SECRET"]:"test",
  [prefix+"MASTER"]:file(t,venue),[prefix+"VAULT_KEY"]:secret(),[prefix+"WEB_RENEWAL"]:"1",
  [prefix+"TOKENS"]:JSON.stringify({[account]:{token,expires:at+60000}}),
  [prefix+"GRANTS"]:JSON.stringify([{tenantId:"org",memberId:"m",accountId:account,display:true,retention:true,expiresAt:at+120000}])};
 const calls=[],sockets=[];
 const order=k?{exchange:"NSE",instrument_token:123,product:"CNC",quantity:4,order_id:"42",transaction_type:"BUY",status:"CANCELLED",filled_quantity:2}:
  {exchangeSegment:"NSE_EQ",securityId:"14366",productType:"CNC",quantity:4,orderId:"42",transactionType:"BUY",orderStatus:"CANCELLED",filledQty:2};
 const broker=brokerConnections(env,origin,auth,async(input,init)=>{
  const u=new URL(input),p=k?u.pathname:u.pathname.slice(3);calls.push(p);
  assert.equal(u.origin,k?"https://api.kite.trade":sandbox?"https://sandbox.dhan.co":"https://api.dhan.co");
  assert.equal(init.redirect,"error");
  const reply=data=>Response.json(k?{status:"success",data}:data);
  if(p==="/session/token"){
   assert.equal(init.body.get("checksum"),createHash("sha256").update("appcallbacktest").digest("hex"));
   return reply({user_id:account,access_token:active});
  }
  assert.equal(k?init.headers.Authorization:init.headers["access-token"],k?"token app:"+active:active);
  if(p==="/user/profile")return reply({user_id:owner});
  if(p==="/fundlimit")return reply({dhanClientId:owner,availabelBalance:"123.000000000000000001"});
  if(p==="/RenewToken"){active=replacement;return reply({accessToken:active,dhanClientId:account,expiryTime:"2026-03-03T10:00:00.000"});}
  if(p==="/user/margins/equity")return reply({net:"123.000000000000000001"});
  if(p==="/quote")return reply({"NSE:IDEA":{timestamp:date+" 10:00:00",instrument_token:123,last_price:12.35}});
  if(p==="/marketfeed/quote")return reply({status:"success",data:{NSE_EQ:{14366:{last_trade_time:"02/03/2026 10:00:00",last_price:12.35}}}});
  if(p==="/instruments/historical/123/5minute")return reply({candles:["09:55","10:00"].map(s=>[date+"T"+s+":00+0530",1,2,1,2,100])});
  if(p==="/charts/intraday")return reply({timestamp:[at/1000-300,at/1000],open:[1,1],high:[2,2],low:[1,1],close:[2,2],volume:[100,100]});
  assert.equal(init.method,"GET");
  if(p==="/orders")return reply([order]);
  if(p==="/trades")return reply([k?{...order,quantity:2,average_price:12.35,trade_id:"A"}:{...order,tradedQuantity:2,tradedPrice:12.35,exchangeTradeId:"A"}]);
  if(p==="/portfolio/holdings")return reply([{...order,quantity:3,average_price:12.35}]);
  if(p==="/holdings")return reply([{exchange:"NSE",securityId:"14366",totalQty:3,avgCostPrice:12.35}]);
  if(p==="/portfolio/positions")return reply({net:[{...order,quantity:-2}]});
  if(p==="/positions")return reply([{...order,netQty:-2}]);
  assert.fail(p);
 },()=>now,url=>{
  const ws=new EventEmitter();ws.host=new URL(url).hostname;ws.send=m=>ws.frame=JSON.parse(m);ws.terminate=()=>ws.dead=true;
  sockets.push(ws);queueMicrotask(()=>ws.emit("open"));return ws;
 });
 const app=express();app.get("/api/v1/broker-connections/kite/callback",broker.kiteFinish);
 const extension=express.Router();extension.use("/broker-connections",broker.router);
 app.use("/api/v1",sessionRouter(origin,auth,{},undefined,extension));
 const srv=app.listen(0,"127.0.0.1");t.after(()=>{srv.close();broker.close()});
 await new Promise(r=>srv.once("listening",r));
 const root="http://127.0.0.1:"+srv.address().port+"/api/v1/broker-connections";
 const get=(path="",body,csrf="csrf")=>fetch(root+(path?"/"+route+"/"+path:""),{method:body?"POST":"GET",redirect:"manual",
  headers:{origin,cookie:"__Host-ta_session="+sessionId,"X-CSRF-Token":csrf,"Content-Type":"application/json"},body:JSON.stringify(body)});
 const command={environment:venue};
 const directory=await (await get()).json();
 const entry=directory.items.find(i=>i.environment===venue);
 assert.equal(entry.execution,false);assert.equal(entry.enabled.includes("quotes"),!sandbox);
 assert.ok(directory.items.filter(i=>i.environment!==venue).every(i=>!i.enabled.length));
 assert.equal((await get("connect",command,"bad")).status,403);
 assert.equal((await get("connect",{environment:"LIVE"})).status,422);
 async function connect(){
  const response=await get("connect",command);
  if(!k)return response.status;
  const u=new URL((await response.json()).authorizationUrl);
  assert.equal(u.origin,"https://kite.zerodha.com");
  const callback="callback?request_token=callback&"+u.searchParams.get("redirect_params");
  assert.equal((await get(callback+"x")).status,403);
  const status=(await get(callback)).status;
  assert.equal((await get(callback)).status,403);
  return status;
 }
 assert.equal(await connect(),403);owner=account;assert.equal(await connect(),k?303:204);
 const search="read?resource=search&query=IDEA";
 const {data}=await (await get(search)).json();
 const item=data.items[0],suffix="&instrumentId="+encodeURIComponent(item.id);
 assert.equal(item.classification.isin,kite.isin);assert.equal(item.executionEligible,false);
 for(const change of [{tenantId:"x"},{userId:"other"},{sessionRevision:"2"},{permissions:["catalog.read"]}]){
  current={...user,...change};assert.equal((await get(search)).status,403);
 }
 current=user;
 assert.equal((await get(search)).status,403); // Restoring permissions does not revive a revoked connection.
 now+=1100;assert.equal(await connect(),k?303:204);
 assert.equal((await get("read?resource=place")).status,422);
 assert.equal((await (await get("read?resource=calendar"+suffix)).json()).data.state,"open");
 assert.equal((await (await get("read?resource=history"+suffix)).json()).data.length,1);
 const q="read?resource=quote"+suffix;
 if(sandbox)assert.equal((await get(q)).status,422);
 else{
  const result=await (await get(q)).json();
  assert.equal(result.freshness,"fresh");assert.equal(result.data.price,"12.35");
  assert.equal(sockets[0].host,k?"ws.kite.trade":"api-feed.dhan.co");
  sockets[0].emit("message");assert.equal((await get(q)).status,429);
  now+=16000;assert.equal((await (await get(q)).json()).freshness,"stale");
 }
 now+=1100;
 const inventory=await (await get("read?resource=account")).json();
 assert.ok(futuresValid("BrokerObservation",inventory));assert.ok(!JSON.stringify(inventory).includes(active));
 assert.equal(inventory.data.available,"123.000000000000000001");
 assert.equal(inventory.data.positions[0].quantity,"-2");assert.equal(inventory.data.holdings[0].instrumentId,item.id);
 assert.equal(inventory.data.orders[0].filled,"2");assert.equal(inventory.data.fills[0].quantity,"2");
 if(sandbox){assert.equal(sockets.length,0);assert.ok(!calls.includes("/user/profile"));}
 else{
  assert.equal(sockets[1].host,k?"ws.kite.trade":"api-order-update.dhan.co");
  sockets[1].emit("message");now+=1100;
  assert.equal((await get("read?resource=account")).status,200);
  assert.equal(calls.filter(p=>p==="/orders").length,2);
 }
 if(venue==="dhan-read"){
  now+=1100;assert.equal((await get("renew",command)).status,204);
  assert.equal((await get("disconnect",command)).status,204);assert.equal(await connect(),204);
 }
 now=at+60001;
 assert.equal((await get(search)).status,sandbox?403:200);
 now=at+120000;assert.equal((await get(search)).status,403);
 assert.ok(sockets.every(s=>s.dead));
});

test("Kite cutoff, Dhan expiry, provider throttling and sandbox constraints",async t=>{
 let now=Date.parse(date+"T05:59:59+05:30"),blocked=0,throttle=false;
 const token=secret(),app={clientId:"app",secret:secret()},calls=[];
 const request=async url=>{
  calls.push(url);
  if(throttle)return new Response(null,{status:429,headers:{"retry-after":"17"}});
  return Response.json({status:"success",data:{user_id:account,access_token:token}});
 };
 const api=venue=>indiaReads(venue,app,account,master(venue,file(t,venue),()=>now),request,()=>now,
  {take:async()=>{},block:seconds=>blocked=seconds});
 const kiteApi=api("kite-read");
 assert.equal((await kiteApi.exchange(app,"request",account)).expires,now+1000);
 const sandbox=api("dhan-sandbox");
 await assert.rejects(sandbox.renew({token,expires:now+1000}),/reauthorization/);
 await assert.rejects(sandbox.verify({token,expires:now}),/reauthorization/);
 await assert.rejects(sandbox.reader(token).feed("market"));
 await assert.rejects(sandbox.reader(token).quote("NSE_EQ|14366"),/unsupported_profile/);
 assert.equal(calls.length,2);
 throttle=true;
 await assert.rejects(kiteApi.reader(token).quote("NSE|123"),/broker_rate_limited/);
 assert.equal(blocked,17);
});

test("default-off directory and duplicate Dhan credential isolation",t=>{
 const disabled=brokerConnections({}, "https://terminal.invalid", {});
 disabled.close();
 const env={},token=secret();
 for(const venue of ["dhan-read","dhan-sandbox"]){
  const p=venue==="dhan-read"?"TA_DHAN_":"TA_DHAN_SANDBOX_";
  env[p+"READ"]="1";env[p+"MASTER"]=file(t,venue);env[p+"VAULT_KEY"]=secret();
  env[p+"GRANTS"]=JSON.stringify([{tenantId:"org",memberId:"m",accountId:account,display:true,retention:true,expiresAt:at+60000}]);
  env[p+"TOKENS"]=JSON.stringify({[account]:{token,expires:at+60000}});
 }
 assert.throws(()=>brokerConnections(env,"https://terminal.invalid",{}),/reused Dhan/);
});
