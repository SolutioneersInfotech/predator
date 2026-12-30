import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes,createHmac} from "node:crypto";
import {EventEmitter} from "node:events";
import express from "express";
import {sessionRouter} from "../src/session/router.ts";
import {brokerConnections} from "../src/brokers/upstox/router.ts";
import {transport} from "../src/brokers/crypto/transport.ts";
import {venues} from "../src/brokers/crypto/profiles.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";

const key=()=>randomBytes(32).toString("hex");
const symbol="BTCUSDT",origin="https://terminal.invalid",start=1800000004000;
const btc={symbol,symbolId:5,contractType:"LinearPerpetual",status:"Trading",symbolType:"",
    baseCoin:"BTC",quoteCoin:"USDT",settleCoin:"USDT",isPreListing:false,deliveryTime:"0",
    priceFilter:{minPrice:"0.10",maxPrice:"1999999.80",tickSize:"0.10"},
    lotSizeFilter:{minOrderQty:"0.001",maxOrderQty:"1190.000",qtyStep:"0.001"}};
for(const environment of Object.keys(venues))test(environment+" scoped account, market reads, stream recovery and expiry",async t=>{
    const bybit=environment==="bybit-testnet",spot=environment==="binance-spot-testnet";
    const accountId=bybit||spot?"123":"AbC9",apiKey=key(),secret=key(),listen=key(),sessionId=key();
    const prefix="TA_"+environment.toUpperCase().replaceAll("-","_")+"_";
    const user={tenantId:"org",userId:"m",sessionRevision:"1",permissions:["catalog.read","account.read"],
        csrfToken:"csrf",expiresAt:new Date(start+3600000).toISOString()};
    const env={[prefix+"READ"]:"1",[prefix+"VAULT_KEY"]:key(),
        [prefix+"TOKENS"]:JSON.stringify({[accountId]:{environment,apiKey,secret,expires:start+90000}}),
        [prefix+"GRANTS"]:JSON.stringify([{tenantId:"org",memberId:"m",accountId,display:true,retention:true,expiresAt:start+120000}])};
    let now=start,current=user,owner="other",trades=0,stale=false,invalid=false;
    const calls=[],sockets=[];
    const auth={read:async()=>current,withSession:async(_,s,fn)=>{assert.equal(current,s);return fn();}};
    const sign=s=>createHmac("sha256",secret).update(s).digest("hex");
    const broker=brokerConnections(env,origin,auth,async(input,init)=>{
        const url=new URL(input),route=url.pathname.split("/").pop(),headers=new Headers(init.headers);
        assert.equal(url.origin,venues[environment].origin);assert.equal(init.redirect,"error");
        calls.push(route);
        if(route==="listenKey"){
            assert.ok(!spot&&!bybit&&init.method==="POST"&&headers.get("X-MBX-APIKEY")===apiKey);
            return Response.json({listenKey:listen});
        }
        assert.equal(init.method,"GET");
        const isPublic=["exchangeInfo","24hr","klines","instruments-info","tickers","kline"].includes(route);
        if(isPublic)assert.ok(!headers.has("X-BAPI-API-KEY")&&!headers.has("X-MBX-APIKEY"));
        else if(bybit)assert.ok(headers.get("X-BAPI-API-KEY")===apiKey&&headers.get("X-BAPI-SIGN")===sign(now+apiKey+"5000"+url.search.slice(1)));
        else assert.ok(headers.get("X-MBX-APIKEY")===apiKey&&url.searchParams.get("signature")===sign(url.search.slice(1).split("&signature=")[0]));
        const reply=result=>Response.json(bybit?{retCode:0,time:now,result}:result);
        const list=items=>reply(bybit?{category:"linear",symbol,list:items,nextPageCursor:""}:items);
        const bar=[String(start-64000),"100.10","101.2","99","100.20","0.000000000000000001"];
        const order={symbol,orderId:"998877665544332211",side:"Buy",status:"PARTIALLY_FILLED",orderStatus:"PartiallyFilled",
            qty:"2",origQty:"2",executedQty:"1",cumExecQty:"1"};
        if(url.pathname==="/v5/execution/list"){
            trades++;return list([{...order,execType:"Trade",execId:"3",execQty:"1",execPrice:"10",execTime:invalid?0:now,execFee:"0.1"}]);
        }
        switch(route){
            case "account":return reply({accountType:"SPOT",uid:owner,balances:[{asset:"BTC",free:"0.1",locked:"0.2"}]});
            case "query-api":return reply({userID:owner,expiredAt:"1970-01-01T00:00:00Z",readOnly:1});
            case "balance":return reply([{accountAlias:owner,asset:"USDT",balance:"15",availableBalance:"13"}]);
            case "wallet-balance":return reply({list:[{accountType:"UNIFIED",coin:[{coin:"USDT",walletBalance:"15"}]}]});
            case "list":case "positionRisk":return list([{symbol,side:"Buy",positionSide:"BOTH",size:"1",positionAmt:"1",avgPrice:"10",entryPrice:"10"}]);
            case "allOrders":case "history":return list([order]);
            case "myTrades":case "userTrades":
                trades++;return list([{...order,isBuyer:true,id:3,qty:"1",price:"10",time:invalid?0:now,commission:"0.1",commissionAsset:"BTC"}]);
            case "exchangeInfo":return reply({symbols:[{symbol,status:"TRADING",baseAsset:"BTC",quoteAsset:"USDT",underlyingType:"COIN",
                marginAsset:"USDT",contractType:"PERPETUAL",isSpotTradingAllowed:true,
                filters:[{filterType:"PRICE_FILTER",tickSize:"0.10"},{filterType:"LOT_SIZE",stepSize:"0.001"}]}]});
            case "instruments-info":return list([btc]);
            case "tickers":return list([{symbol,lastPrice:"101.2"}]);
            case "24hr":return reply({symbol,lastPrice:"101.20",closeTime:now-(stale?16000:0)});
            case "kline":return list([[...bar,"3"]]);
            case "klines":return list([[...bar,start-4001]]);
            default:throw Error("unexpected route");
        }
    },()=>now,url=>{
        assert.equal(url,bybit?"wss://stream-testnet.bybit.com/v5/private":spot?"wss://ws-api.testnet.binance.vision/ws-api/v3":
            "wss://fstream.binancefuture.com/private/ws/"+listen);
        const ws=new EventEmitter();sockets.push(ws);
        ws.send=value=>{
            const m=JSON.parse(value);
            if(bybit&&m.op==="auth")assert.ok(m.args[2]===sign("GET/realtime"+m.args[1]));
            if(spot)assert.ok(m.method==="userDataStream.subscribe.signature"&&m.params.signature===sign("apiKey="+apiKey+"&timestamp="+now));
        };
        ws.terminate=()=>ws.dead=true;queueMicrotask(()=>ws.emit("open"));return ws;
    });
    const app=express(),extension=express.Router();extension.use("/broker-connections",broker.router);
    app.use("/api/v1",sessionRouter(origin,auth,{},undefined,extension));
    const srv=app.listen(0,"127.0.0.1");t.after(()=>{srv.close();broker.close()});
    await new Promise(r=>srv.once("listening",r));
    const base="http://127.0.0.1:"+srv.address().port+"/api/v1/broker-connections/";
    const get=(path,body,csrf="csrf")=>fetch(base+environment+"/"+path,{method:body?"POST":"GET",headers:{
        origin,cookie:"__Host-ta_session="+sessionId,"X-CSRF-Token":csrf,"Content-Type":"application/json"},body:JSON.stringify(body)});
    const read=async(resource,suffix="")=>{
        const res=await get("read?resource="+resource+"&"+(resource==="search"?"query":"instrumentId")+"="+symbol+suffix);
        const payload=await res.json();assert.equal(res.status,200,payload.code);assert.ok(futuresValid("CryptoObservation",payload));
        assert.ok(![apiKey,secret,listen].some(k=>JSON.stringify(payload).includes(k)));return payload;
    };
    assert.equal((await get("connect",{environment},"wrong")).status,403);
    assert.equal((await get("connect",{environment:"LIVE"})).status,422);
    assert.equal((await get("connect",{environment})).status,403);
    owner=accountId;now+=2000;
    assert.equal((await get("connect",{environment})).status,204);
    const directory=await (await fetch(base,{headers:{origin,cookie:"__Host-ta_session="+sessionId}})).json();
    const active=directory.items.filter(r=>r.enabled.length);
    assert.equal(active.length,1);assert.equal(active[0].environment,environment);
    assert.ok(!active[0].execution&&!active[0].enabled.includes("place"));
    assert.equal(active[0].enabled.includes("positions"),!spot);
    const evidence=await read("account");assert.equal(evidence.data.orders[0].filled,"1");
    assert.equal(evidence.data.positions.length,spot?0:1);assert.equal(evidence.data.fills[0].orderId,"998877665544332211");
    assert.equal(evidence.data.executionEligible,false);
    if(spot)assert.equal(evidence.data.balances[0].balance,"0.3");
    const ws=sockets[0],send=x=>ws.emit("message",JSON.stringify(x));
    if(bybit){send({op:"auth",success:true});send({op:"subscribe",success:true});}
    else if(spot)send({id:1,status:200,result:{subscriptionId:0}});
    else send({e:"ACCOUNT_UPDATE"});
    now+=1500;assert.ok((await read("account")).stream);await read("account");assert.equal(trades,2);
    ws.emit("close");now+=2500;await read("account");assert.equal(sockets.length,2);
    const count=calls.length;
    current={...user,tenantId:"elsewhere"};assert.equal((await get("read?resource=account&instrumentId="+symbol)).status,403);
    assert.equal(calls.length,count);current=user;
    assert.equal((await get("read?resource=submit")).status,422);
    const listing=(await read("search")).data[0];assert.equal(listing.classification.contractType,spot?"spot":"perpetual");
    assert.equal(listing.classification.environment,environment);
    now+=2000;assert.equal((await read("quote")).data.price,"101.2");
    assert.equal((await read("history","&minutes=1")).data.candles[0].volume,"0.000000000000000001");
    assert.equal(calls.filter(c=>c===(bybit?"instruments-info":"exchangeInfo")).length,1);
    now+=7000;stale=true;if(!bybit)assert.equal((await read("quote")).freshness,"stale");
    invalid=true;assert.equal((await get("read?resource=account&instrumentId="+symbol)).status,503);
    now+=90000;assert.equal((await get("read?resource=account&instrumentId="+symbol)).status,403);
    assert.ok(sockets[1].dead);
});
test("transport rejects paths outside the read allowlist and respects throttling",async()=>{
    let blocked=0,count=0;
    const {get}=transport("binance-spot-testnet",async()=>{count++;return new Response("",{status:429,headers:{"retry-after":"120"}})},
        Date.now,{take:async()=>{},block:n=>blocked=n}).signed(key(),key());
    for(const path of ["@malicious.invalid/account","/api/v3/order","/fapi/v3/balance"])await assert.rejects(get(path));
    assert.equal(count,0);await assert.rejects(get("/api/v3/account"),/broker_rate_limited/);assert.equal(blocked,120);
});
test("credentials cannot be moved between environments or enrolled twice",()=>{
    const env={},apiKey=key(),secret=key(),accountId="123";
    for(const environment of ["binance-spot-testnet","binance-usdm-demo"]){
        const prefix="TA_"+environment.toUpperCase().replaceAll("-","_")+"_";
        env[prefix+"READ"]="1";env[prefix+"VAULT_KEY"]=key();
        env[prefix+"TOKENS"]=JSON.stringify({[accountId]:{environment,apiKey,secret,expires:start}});
        env[prefix+"GRANTS"]=JSON.stringify([{tenantId:"tenant",memberId:"member",accountId,display:true,retention:true,expiresAt:start}]);
    }
    assert.throws(()=>brokerConnections(env,origin,{}),/Invalid or reused testnet keys/);
    env.TA_BINANCE_SPOT_TESTNET_READ="0";
    env.TA_BINANCE_USDM_DEMO_TOKENS=env.TA_BINANCE_SPOT_TESTNET_TOKENS;
    assert.throws(()=>brokerConnections(env,origin,{}),/Invalid or reused testnet keys/);
});
