import {classify} from "../src/marketData/public/classification.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {bybitTestnet,snapshotFresh} from "../src/marketData/bybit/public.ts";
import {deltaPublic} from "../src/marketData/delta/public.ts";

const end=1800000000000,minute=60000;
const btc={symbol:"BTCUSDT",symbolId:5,contractType:"LinearPerpetual",status:"Trading",symbolType:"",
    baseCoin:"BTC",quoteCoin:"USDT",settleCoin:"USDT",isPreListing:false,deliveryTime:"0",
    priceFilter:{minPrice:"0.10",maxPrice:"1999999.80",tickSize:"0.10"},
    lotSizeFilter:{minOrderQty:"0.001",maxOrderQty:"1190.000",qtyStep:"0.001"}};
const eth={...btc,baseCoin:"ETH",symbol:"ETHUSDT",symbolId:6};
const page=(list=[btc],nextPageCursor="")=>({category:"linear",list,nextPageCursor});
const ticker={symbol:btc.symbol,lastPrice:"12345.60"};
const bar=(at)=>[String(at),"100.10","101.2","99","100.20","0.000000000000000001","0.001"];
function fixture(){
    let now=end+4000;
    const calls=[],responses=[];
    const transport={now:()=>now,async fetch(url,init){
        calls.push({url,init});
        const response=responses.shift();
        if(typeof response==="function")return response(init);
        if(!response)throw Error("Unexpected request");
        return response;
    }};
    return {api:bybitTestnet(transport),calls,responses,advance(ms){now+=ms;},
        push(result,time=now){responses.push(Response.json({retCode:0,result,time}));}};
}
async function setup(){
    const f=fixture();
    f.push(page());
    const [product]=await f.api.discover();
    return {...f,product};
}

test("fixed TESTNET GETs, shared paged discovery, stable deduplication and environment isolation",async()=>{
    const f=fixture();
    f.push(page([eth,{...btc,contractType:"LinearFutures"},{...btc,status:"PreLaunch"},
        {...btc,symbolType:"stock"},{...btc,deliveryTime:"1800000001000"},{...btc,quoteCoin:"USDC"}],"x+&="));
    f.push(page([btc,eth]));
    const [entries,same]=await Promise.all([f.api.discover(),f.api.discover()]);
    assert.equal(entries,same);
    assert.deepEqual(entries.map(x=>x.symbol),["BTCUSDT","ETHUSDT"]);
    assert.equal(f.calls.length,2);
    assert.equal(f.calls[1].url.searchParams.get("cursor"),"x+&=");
    const p=entries[0];
    assert.equal(p.tick,"0.1");assert.equal(p.lotStep,"0.001");
    assert.equal(p.executionEligible,false);assert.equal(p.multiplier,null);
    assert.equal(p.environment,"bybit-testnet");assert.equal(p.provider,"bybit");
    assert.deepEqual([classify(p).exchange,classify(p).assetClass,classify(p).underlying],["Bybit","crypto","BTC"]);
    assert.throws(()=>deltaPublic("bybit-testnet"));
    await assert.rejects(f.api.ticker({...p,environment:"india-testnet"}),/Unbound/);
    await assert.rejects(f.api.ticker({...p,provider:"delta-india"}),/Unbound/);
    assert.equal(f.calls.length,2);
    f.push(page([ticker]));await f.api.ticker(p);
    f.push({...page([bar(end-minute)]),symbol:p.symbol});await f.api.history(p,"1m",end-minute,end);
    assert.deepEqual(f.calls.map(c=>c.url.pathname),["instruments-info","instruments-info","tickers","kline"].map(r=>"/v5/market/"+r));
    for(const {url,init} of f.calls){
        assert.equal(url.origin,"https://api-testnet.bybit.com");
        assert.equal(url.searchParams.get("category"),"linear");
        assert.equal(init.method,"GET");assert.equal(init.redirect,"error");assert.equal(init.credentials,"omit");
        assert.deepEqual(init.headers,{accept:"application/json"});
        assert.equal(init.body,undefined);
    }
    f.advance(180000);
    await assert.rejects(f.api.ticker(p),/discovery/);
});

test("discovery fails atomically on malformed metadata, incomplete pagination, cycles or excessive pages",async()=>{
    for(const result of [{category:"linear",list:[btc]},page([btc],123),page([btc,{...eth,symbolId:5}]),
        page([{...btc,symbolId:undefined}]),page([{...btc,symbolType:undefined}]),page([btc,{...btc,symbolId:66}]),
        page([{...btc,settleCoin:"BTC"}]),page([{...btc,priceFilter:{...btc.priceFilter,tickSize:"0"}}]),
        page([{...btc,lotSizeFilter:{...btc.lotSizeFilter,qtyStep:"0.0000000000000000001"}}])]){
        const f=fixture();f.push(result);
        await assert.rejects(f.api.discover());
    }
    const f=fixture();
    f.push(page([btc],"loop"));f.push(page([eth],"loop"));
    await assert.rejects(f.api.discover());
    assert.equal(f.calls.length,2);
    for(let n=0;n<8;n++)f.push(page([btc],String(n)));
    await assert.rejects(f.api.discover(),/page limit/);
    assert.equal(f.calls.length,10);
});

test("ticker snapshot ages independently of unknown trade time and rejects stale, skewed and malformed data",async()=>{
    const f=await setup();
    f.push(page([ticker]));
    const value=await f.api.ticker(f.product);
    assert.equal(value.price,"12345.6");assert.equal(value.tradeAt,null);
    assert.ok(snapshotFresh(value,value.snapshotAt+14999));
    assert.ok(!snapshotFresh(value,value.snapshotAt+15000));
    for(const time of [end-11000,end+4001]) {
        f.push(page([ticker]),time);await assert.rejects(f.api.ticker(f.product),/stale/);
    }
    for(const row of [{...ticker,symbol:"ETHUSDT"},{lastPrice:12345.6,symbol:btc.symbol},{...ticker,lastPrice:"12345.61"}]){
        f.push(page([row]));await assert.rejects(f.api.ticker(f.product));
    }
    f.responses.push(new Response("sensitive upstream text"));
    await assert.rejects(f.api.ticker(f.product),{message:"Bybit public request failed"});
});

test("reverse klines normalize exact base volume, half-open time range, gaps and finalized cuts",async()=>{
    const f=await setup(),from=end-3*minute,load=()=>f.api.history(f.product,"1m",from,end);
    f.push({...page([bar(end-minute),bar(from)]),symbol:btc.symbol});
    const result=await load();
    assert.equal(f.calls[1].url.searchParams.get("end"),String(end-1));
    assert.deepEqual(result.missing,[from+minute]);
    assert.deepEqual(result.candles.map(c=>c.opensAt),[from,end-minute]);
    const c=result.candles[0];
    assert.equal(c.close,"100.2");assert.equal(c.volume,"0.000000000000000001");assert.equal(c.volumeUnit,"base");
    assert.equal(c.finality,"closed_at_retrieval");assert.equal(c.availableAt,end+4000);
    await assert.rejects(f.api.history(f.product,"1m",from,end+minute));
    await assert.rejects(f.api.history(f.product,"1m",end-1001*minute,end));
    assert.equal(f.calls.length,2);
    f.push({...page([bar(from)]),symbol:btc.symbol},end-1);
    await assert.rejects(load());
    for(const rows of [[bar(from),bar(from)],[bar(end)],[bar(from+1)],[bar(from).slice(0,5)],
        [[String(from),"100","99","98","98","0","0"]]]){
        f.push({...page(rows),symbol:btc.symbol});await assert.rejects(load());
    }
});

test("429, IP bans and V5 throttling impose cooldown without automatic retries",async()=>{
    for(const [response,delay] of [[new Response(null,{status:429,headers:{"Retry-After":"9"}}),9000],
        [new Response(null,{status:403}),600000],
        [Response.json({retCode:10006},{headers:{"X-Bapi-Limit-Reset-Timestamp":String(end+14000)}}),10000]]){
        const f=fixture();f.responses.push(response);
        await assert.rejects(f.api.discover(),/throttled/);
        f.advance(delay-1);
        await assert.rejects(f.api.discover(),/budget/);
        assert.equal(f.calls.length,1);
        f.advance(1);f.push(page());assert.equal((await f.api.discover()).length,1);
    }
    const f=await setup();
    for(let i=1;i<20;i++){f.push(page([ticker]));await f.api.ticker(f.product);}
    await assert.rejects(f.api.ticker(f.product),/budget/);
    assert.equal(f.calls.length,20);
});

test("timeout aborts the transport, concurrency is bounded and shutdown cancels pending reads",async t=>{
    t.mock.timers.enable({apis:["setTimeout"]});
    const f=await setup();
    const hang=({signal})=>new Promise((_,reject)=>signal.addEventListener("abort",()=>reject(signal.reason)));
    f.responses.push(hang,hang,hang);
    const timed=assert.rejects(f.api.ticker(f.product),/timeout/);
    t.mock.timers.tick(5000);await timed;
    const pending=[1,2].map(()=>assert.rejects(f.api.ticker(f.product),/closed/));
    await assert.rejects(f.api.ticker(f.product),/budget/);
    f.api.close();await Promise.all(pending);
    await assert.rejects(f.api.discover(),/closed/);
});
