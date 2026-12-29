import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {EventEmitter} from "node:events";
import {randomBytes,createHash} from "node:crypto";
import express from "express";
import {sessionRouter} from "../src/session/router.ts";
import {brokerConnections} from "../src/brokers/upstox/router.ts";
import {listing} from "../src/brokers/india/master.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";
const date="2026-03-02",at=Date.parse(date+"T10:00:00+05:30"),account="XX1234";
const angelRow={exch_seg:"NSE",token:"123",symbol:"ABC-EQ",name:"ABC",instrumenttype:"",lotsize:"1",tick_size:"5.000000"};
const fyRow={token:"1010000000123",symbol:"NSE:ABC-EQ",exchangeToken:"123",name:"ABC",type:"0",lotsize:"1",tick_size:"0.05",isin:"INE669E01016"};
const secret=()=>randomBytes(32).toString("hex");
test("Indian linked contract metadata, paise, lot sizes, expiry and invalid segments",()=>{
 const angel=listing("angel-read",{...angelRow,exch_seg:"MCX",symbol:"GOLD29JAN27169000CE",name:"GOLD",expiry:"29JAN2027",
  instrumenttype:"OPTFUT",strike:"16900000.000000",lotsize:"10",tick_size:"50.000000"}).item;
 assert.equal(angel.classification.strike,"169000");assert.equal(angel.classification.lotSize,"10");
 assert.equal(angel.classification.assetClass,"metal");assert.equal(angel.expiryDate,"2027-01-29");assert.equal(angel.tickMinor,"50");
 const fy=listing("fyers-read",{...fyRow,token:"12112612311147517",exchangeToken:"1147517",symbol:"BSE:BANKEX26DECFUT",type:"11",
  expiry:"1798711200",underlying:"BANKEX",isin:""}).item;
 assert.equal(fy.expiryDate,"2026-12-31");assert.equal(fy.classification.assetClass,"index");
 assert.equal(fy.id,"BSE|12112612311147517");assert.equal(fy.tickMinor,"5");assert.equal(fy.executionEligible,false);
 assert.throws(()=>listing("fyers-read",{...fyRow,symbol:"BSE:ABC-EQ"}));
 assert.throws(()=>listing("angel-read",{...angelRow,exch_seg:"CDS"}));
});
for(const provider of ["angel","fyers"])test(provider+" authorization, quota, verified reads, expiry, isolation and invalidation",async t=>{
 const angel=provider==="angel",environment=provider+"-read",row=angel?angelRow:fyRow;
 const dir=mkdtempSync(tmpdir()+"/india-");t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=dir+"/daily.json";
 writeFileSync(file,JSON.stringify({environment,date,rows:[row],sessions:[{exchange:"NSE",segment:angel?"NSE":"NSE_CM",
  date,windows:[{start:at-1000,end:at+5000}]}]}));
 const token="demo."+Buffer.from(JSON.stringify({exp:at/1000+60})).toString("base64url")+"."+secret();
 const prefix="TA_"+provider.toUpperCase()+"_",feedToken=secret(),sessionId=secret();
 const env={[prefix+"READ"]:"1",[prefix+"CLIENT_ID"]:"app",[prefix+"CLIENT_SECRET"]:"mock",
  [prefix+"VAULT_KEY"]:secret(),[prefix+"MASTER"]:file,TA_ANGEL_LOCAL_IP:"127.0.0.1",TA_ANGEL_PUBLIC_IP:"192.0.2.1",
  TA_ANGEL_MAC:"00:00:00:00:00:01",TA_ANGEL_TOKENS:JSON.stringify({[account]:{token,feedToken,expires:at+90000}}),
  [prefix+"GRANTS"]:JSON.stringify([{tenantId:"org",memberId:"m",accountId:account,display:true,retention:true,expiresAt:at+120000}])};
 const origin="https://terminal.invalid",user={tenantId:"org",userId:"m",sessionRevision:"1",
  permissions:["catalog.read","account.read"],csrfToken:"csrf",expiresAt:new Date(at+3600000).toISOString()};
 let now=at,current=user,owner="other",quotes=0;
 const auth={read:async()=>current,readPassive:async()=>current,withSession:async(_,s,fn)=>{assert.equal(current,s);return fn()}};
 const sockets=[];
 const a={exchange:"NSE",symboltoken:"123",quantity:"4",netqty:"-2",producttype:"DELIVERY",orderid:"A",status:"cancelled",
  transactiontype:"BUY",filledshares:"2",fillsize:"2",fillprice:"10.25",fillid:"1"};
 const f={fyToken:fyRow.token,symbol:fyRow.symbol,quantity:4,qty:4,netQty:-2,productType:"CNC",id:"A",status:1,side:1,
  filledQty:2,tradeNumber:"1",orderNumber:"A",tradePrice:10.25,tradedQty:2};
 const broker=brokerConnections(env,origin,auth,async(input,init)=>{
  const url=new URL(input),p=url.pathname.split("/").pop();
  assert.equal(url.hostname,angel?"apiconnect.angelone.in":"api-t1.fyers.in");
  assert.equal(init.redirect,"error");
  if(init.method==="POST")assert.ok(["validate-authcode","quote","getCandleData"].includes(p));
  if(p==="validate-authcode"){
   assert.equal(JSON.parse(init.body).appIdHash,createHash("sha256").update("app:mock").digest("hex"));
   return Response.json({s:"ok",access_token:token});
  }
  assert.equal(init.headers.Authorization,(angel?"Bearer ":"app:")+token);
  if(angel)assert.equal(init.headers["X-PrivateKey"],"app");
  const reply=value=>Response.json(angel?{status:true,data:value}:{s:"ok",...value});
  if(p==="getProfile"||p==="profile")return reply(angel?{clientcode:owner}:{data:{fy_id:owner}});
  if(p==="quote"||p==="quotes"){
   quotes++;
   return reply(angel?{fetched:[{exchange:"NSE",symbolToken:"123",tradingSymbol:row.symbol,ltp:10.25,exchFeedTime:"02-Mar-2026 10:00:00"}]}:
    {d:[{s:"ok",n:row.symbol,v:{fyToken:row.token,tt:at/1000,lp:10.25}}]});
  }
  if(p==="getCandleData"||p==="history"){
   const rows=[-300,0].map(n=>[angel?date+(n?"T09:55":"T10:00")+":00+05:30":at/1000+n,10,11,9,10.25,500]);
   return reply(angel?rows:{candles:rows});
  }
  const balance="501.000000000000000001";
  const fixtures={getRMS:{availablecash:balance},getHolding:[a],getPosition:[a],getOrderBook:[a],getTradeBook:[a],
   funds:{fund_limit:[{title:"Available Balance",equityAmount:balance}]},holdings:{holdings:[f]},positions:{netPositions:[f]},
   orders:{orderBook:[f]},tradebook:{tradeBook:[f]}};
  assert.ok(p in fixtures);return reply(fixtures[p]);
 },()=>now,(url,headers)=>{
  const ws=new EventEmitter();sockets.push(ws);ws.out=[];ws.send=m=>ws.out.push(m);ws.terminate=()=>ws.dead=true;
  assert.ok(!url.includes(token));
  if(angel)assert.equal(headers["x-feed-token"],feedToken);
  queueMicrotask(()=>ws.emit("open"));return ws;
 });
 const app=express();app.get("/api/v1/broker-connections/fyers/callback",broker.fyersFinish);
 const extension=express.Router();extension.use("/broker-connections",broker.router);
 app.use("/api/v1",sessionRouter(origin,auth,{},undefined,extension));
 const srv=app.listen(0,"127.0.0.1");t.after(()=>{srv.close();broker.close()});
 await new Promise(r=>srv.once("listening",r));
 const root="http://127.0.0.1:"+srv.address().port+"/api/v1/broker-connections";
 const get=(path="",body,csrf="csrf")=>fetch(root+(path?"/"+provider+"/"+path:""),{method:body?"POST":"GET",redirect:"manual",
  headers:{origin,cookie:"__Host-ta_session="+sessionId,"X-CSRF-Token":csrf,"Content-Type":"application/json"},body:JSON.stringify(body)});
 assert.equal((await get("connect",{environment},"bad")).status,403);
 assert.equal((await get("connect",{environment:"LIVE"})).status,422);
 const directory=await (await get()).json();
 assert.ok(directory.items.every(r=>!r.execution));assert.equal(directory.items.find(r=>r.provider===provider).connection,"disconnected");
 async function connect(){
  const response=await get("connect",{environment});
  if(angel)return response.status;
  const url=new URL((await response.json()).authorizationUrl);
  assert.equal(url.origin,"https://api-t1.fyers.in");
  const callback="callback?auth_code=demo&state="+url.searchParams.get("state");
  assert.equal((await get(callback+"bad")).status,403);
  const status=(await get(callback)).status;
  assert.equal((await get(callback)).status,403);return status;
 }
 assert.equal(await connect(),403);owner=account;assert.equal(await connect(),angel?204:303);
 const search="read?resource=search&query=ABC";
 const item=(await (await get(search)).json()).data.items[0];
 assert.equal(item.classification.environment,environment);assert.equal(item.tickMinor,"5");
 for(const change of [{tenantId:"x"},{userId:"y"},{sessionRevision:"2"}]){
  current={...user,...change};assert.equal((await get(search)).status,403);
 }
 current=user;now+=1001;
 assert.equal((await get("read?resource=place")).status,422);
 const suffix="&instrumentId="+encodeURIComponent(item.id);
 const read=async resource=>{const res=await get("read?resource="+resource+(resource==="account"?"":suffix));
  assert.equal(res.status,200);const body=await res.json();assert.ok(futuresValid("BrokerObservation",body));
  assert.ok(!JSON.stringify(body).includes(token));return body;};
 assert.equal((await read("calendar")).data.state,"open");
 assert.equal((await read("history")).data.length,1);
 const q=await read("quote");assert.equal(q.data.price,"10.25");assert.equal(q.freshness,"fresh");
 const ws=sockets[0];
 if(angel)assert.deepEqual(JSON.parse(ws.out[0]).params.tokenList,[{exchangeType:1,tokens:["123"]}]);
 else{
  assert.equal(q.stream,false);assert.equal(ws.out[0][2],1);
  ws.emit("message",Buffer.from([0,13,1,2,1,0,1,75,2,0,4,0,0,0,1]));
  assert.equal(ws.out[2][2],4);
  ws.emit("message",Buffer.from([0,5,6,0,0,0,1]));assert.equal(ws.out[3][2],3);
 }
 ws.emit("message",angel?Buffer.of(1):Buffer.from([0,5,6,0,0,0,2]));
 assert.equal((await get("read?resource=quote"+suffix)).status,429);
 now+=1100;assert.equal((await read("quote")).stream,true);assert.equal(quotes,2);
 now+=1100;
 const inv=(await read("account")).data;
 assert.equal(inv.available,"501.000000000000000001");assert.equal(inv.positions[0].quantity,"-2");
 assert.equal(inv.orders[0].filled,"2");assert.equal(inv.fills[0].quantity,"2");
 sockets[1].emit("message",Buffer.of(1));now+=1100;await read("account");
 now+=16000;assert.equal((await read("quote")).freshness,"stale");
 now=at+60000;assert.equal((await get(search)).status,403);
 assert.ok(sockets.every(ws=>ws.dead));
});

test("FYERS transport open is not a valid subscription; negative acknowledgement releases socket",async t=>{
 const {hints}=await import("../src/brokers/upstox/hints.ts");
 const {fyFeed}=await import("../src/brokers/india/feeds.ts");
 const ws=new EventEmitter();ws.send=()=>{};ws.terminate=()=>ws.dead=true;
 const wire=hints(()=>ws,()=>at);t.after(()=>wire.close());
 const listingRow=listing("fyers-read",fyRow);
 wire.demand(async()=>fyFeed(secret(),listingRow),listingRow.item.id);
 await new Promise(setImmediate);ws.emit("open");
 assert.equal(wire.connected(),false);
 ws.emit("message",Buffer.from([0,13,1,2,1,0,1,75,2,0,4,0,0,0,1]));
 assert.equal(wire.connected(),false);
 ws.emit("message",Buffer.from([0,6,4,1,1,0,1,78]));
 assert.equal(ws.dead,true);assert.equal(wire.connected(),false);
});
