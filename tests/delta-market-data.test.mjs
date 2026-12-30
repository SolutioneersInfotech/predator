import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {catalogue,discoveryProfiles} from "../src/marketData/public/catalogue.ts";
import {entitledMarketData} from "../src/marketData/public/access.ts";
import {deltaPublic} from "../src/marketData/delta/public.ts";
import {numeric,readJSON} from "../src/marketData/delta/wire.ts";

const fixture=JSON.parse(readFileSync(new URL("./fixtures/delta-public.json",import.meta.url),"utf8"));
const start=1796661060000;
function fake(spot=false){
    let current=start+250_000,next=0,dropSecond=false,throttle=false;
    const timers=new Map(),calls=[],sockets=[];
    const clock={now:()=>current,later(ms,run){
        const id=next++;timers.set(id,{at:current+ms,run});
        return ()=>timers.delete(id);
    }};
    const transport={clock,async fetch(url,options){
        calls.push([url,options]);
        assert.equal(options.method,"GET");
        assert.equal(options.credentials,"omit");
        assert.equal(options.redirect,"error");
        assert.deepEqual(options.headers,{accept:"application/json"});
        if(throttle){throttle=false;return new Response(null,{status:429,headers:{"x-rate-limit-reset":"2000"}});}
        const interval=url.searchParams.get("resolution")==="1d"?86400:60;
        const result=url.pathname==="/v2/products"?[fixture.product,...(spot?[{...fixture.product,id:99,symbol:"BTC_INR",contract_type:"spot",
            quoting_asset:{symbol:"INR"},settling_asset:null}]:[])]:url.pathname==="/v2/indices"?[fixture.index]:
            url.pathname==="/v2/history/candles"?Array.from({length:Math.round((Number(url.searchParams.get("end"))-
                Number(url.searchParams.get("start"))+1)/interval)},(_,index)=>({...fixture.bar,time:Number(url.searchParams.get("start"))+index*interval}))
                .filter((_,index)=>!dropSecond||index!==1).reverse():assert.fail("Forbidden public path");
        return Response.json({success:true,result,meta:{after:null}});
    },connect(url,events){
        const socket={url,sent:[],closed:false,events,open:()=>events.open(),message:value=>events.message(JSON.stringify(value))};
        sockets.push(socket);
        return {send:value=>socket.sent.push(JSON.parse(value)),close:()=>{socket.closed=true;}};
    }};
    return {transport,clock,calls,sockets,short:()=>{dropSecond=true;},throttle:()=>{throttle=true;},tick(ms){
        const ends=current+ms;
        for(;;){
            const timer=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
            if(!timer||timer[1].at>ends)break;
            current=timer[1].at;timers.delete(timer[0]);timer[1].run();
        }
        current=ends;
    }};
}
const drain=()=>new Promise(resolve=>setImmediate(resolve));

test("discovery preserves executable and reference distinctions without projecting execution capabilities",async t=>{
    assert.deepEqual(new Set(discoveryProfiles.entries.map(x=>x.market)),new Set(["crypto","metals","oil","sp500","sensex"]));
    assert.equal(discoveryProfiles.entries.find(x=>x.symbol==="SIM-WTI").priceDomain,"signed");
    assert.equal(discoveryProfiles.entries.find(x=>x.kind==="index").lotStep,null);
    assert.ok(discoveryProfiles.entries.every(x=>!x.executionEligible&&x.label.startsWith("Synthetic")));
    const f=fake(),prod=deltaPublic("india-production",f.transport),testnet=deltaPublic("india-testnet",f.transport);
    t.after(()=>{prod.close();testnet.close();});
    const [p,index]=await prod.discover(),[sandbox]=await testnet.discover();
    assert.equal(p.kind,"perpetual");assert.equal(p.tick,"0.5");assert.equal(p.multiplier,"0.001");
    assert.equal(index.kind,"index");assert.equal(index.multiplier,null);assert.equal(index.quoteCurrency,null);
    assert.equal(index.quoteEligible,false);assert.equal(p.executionEligible,false);
    assert.notEqual(p.instrumentKey,sandbox.instrumentKey);
    await assert.rejects(prod.history(sandbox,"1m",start,start+60_000),/discovery required/);
    assert.throws(()=>testnet.quotes(p,()=>{}),/discovery required/);
    assert.throws(()=>prod.quotes(index,()=>{}),/Unsupported/);
    assert.deepEqual(new Set(f.calls.map(([url])=>url.origin)),new Set(["https://api.india.delta.exchange","https://cdn-ind.testnet.deltaex.org"]));
    const a={...discoveryProfiles.entries[0],venueId:"a"},b={...a,venueId:"b"};
    assert.throws(()=>catalogue([a,b]),/Ambiguous/);
});

test("historical candles preserve precision, become available at receipt and report missing slots",async t=>{
    const f=fake(),api=deltaPublic("india-production",f.transport);t.after(()=>api.close());
    assert.equal(numeric(readJSON('{"n":0.000000000000000001}').n),"0.000000000000000001");
    assert.equal(numeric(readJSON('{"n":1.000000000000000001}').n),"1.000000000000000001");
    assert.equal(numeric("1.25e-6"),"0.00000125");
    assert.throws(()=>numeric("1e-19"));
    const [product]=await api.discover();
    const results=await Promise.all([api.history(product,"1m",start,start+120_000),api.history(product,"1m",start,start+120_000)]);
    assert.equal(results[0],results[1]);
    assert.deepEqual(results[0].candles.map(c=>c.opensAt),[start,start+60_000]);
    assert.equal(results[0].candles[0].volumeUnit,"provider_reported");
    assert.equal(results[0].candles[0].availableAt,f.clock.now());
    await api.history(product,"1m",start,start+120_000);
    assert.equal(f.calls.length,3);
    f.short();
    assert.deepEqual((await api.history(product,"1m",start,start+180_000)).missing,[start+60_000]);
    await assert.rejects(api.history(product,"1m",start,start+300_000),/historical range/);
    f.throttle();
    await assert.rejects(api.history(product,"1m",start,start+240_000),/unavailable/);
    await assert.rejects(api.history(product,"1m",start,start+240_000),/budget/);
    f.tick(2000);
    await api.history(product,"1m",start,start+240_000);
});

test("public quote multiplexing deduplicates, reports gaps and reconnects without crossing endpoints",async t=>{
    const f=fake(),api=deltaPublic("india-testnet",f.transport);t.after(()=>api.close());
    const [product]=await api.discover(),a=[],b=[];
    const first=api.quotes(product,x=>a.push(x)),second=api.quotes(product,x=>b.push(x));
    const socket=f.sockets[0];socket.open();
    assert.equal(socket.url,"wss://socket-ind-pub.testnet.deltaex.org");
    assert.deepEqual(socket.sent,[{type:"enable_heartbeat"},{type:"subscribe",payload:{channels:[{name:"ob_l1",symbols:["BTCUSD"]}]}}]);
    const q={...fixture.quote,ts:f.clock.now()*1000,lts:f.clock.now()*1000-5};
    socket.message(q);socket.message(q);
    assert.equal(a.length,1);assert.deepEqual(a,b);
    assert.ok(Object.isFrozen(a[0]) && Object.isFrozen(a[0].value));
    assert.equal(a[0].value.bid,"68518");assert.equal(a[0].value.askSize,"285");
    socket.message({...q,ap:"68520"});
    assert.equal(a.at(-1).reason,"conflicting_quote_identity");
    first();f.tick(8001);assert.equal(b.at(-1).kind,"stale");
    socket.events.disconnect();assert.equal(b.at(-1).kind,"gap");
    f.tick(999);assert.equal(f.sockets.length,1);f.tick(1);assert.equal(f.sockets.length,2);
    f.sockets[1].open();
    socket.message({...q,ts:f.clock.now()*1000,lts:f.clock.now()*1000});
    assert.equal(b.at(-1).kind,"gap");
    f.sockets[1].events.disconnect(true);f.tick(1000);assert.equal(f.sockets.length,2);
    second();f.tick(300_000);assert.equal(f.sockets.length,2);
});

test("streamed candle updates only prompt REST verification and missing bars stop the forward cursor",async t=>{
    const f=fake(),api=deltaPublic("india-production",f.transport);t.after(()=>api.close());
    const [product]=await api.discover(),a=[],b=[];
    api.closedBars(product,"1m",x=>a.push(x));api.closedBars(product,"1m",x=>b.push(x));
    const socket=f.sockets[0];socket.open();
    const hint=()=>socket.message({type:"candlestick_1m",sy:"BTCUSD",res:"1m",ts:f.clock.now()*1000,c:1});
    hint();await drain();
    assert.equal(a.length,1);assert.equal(a[0].value.close,"47487.5");assert.deepEqual(a,b);
    assert.equal(f.calls.length,3);
    hint();await drain();assert.equal(f.calls.length,3);
    f.tick(180_000);await drain();f.short();
    assert.equal(await api.discover().then(rows=>rows[0]),product);
    assert.equal(f.calls.filter(([url])=>url.pathname==="/v2/products").length,2);
    // Heartbeat watchdog already interrupted the first generation. Use the current socket.
    const current=f.sockets.at(-1);current.open();
    current.message({type:"candlestick_1m",sy:"BTCUSD",res:"1m",ts:f.clock.now()*1000,c:1});
    await drain();
    assert.ok(a.some(x=>x.reason==="public_socket_interrupted"));
    assert.ok(a.some(x=>x.reason==="bar_updates_timeout"));
    assert.equal(a.at(-1).reason,"missing_closed_bar");
});

test("data rights default deny, revocation stops delivery, and derivatives cannot feed the B05 spot path",async t=>{
    const f=fake(true),api=deltaPublic("india-production",f.transport);t.after(()=>api.close());
    const [product,spot]=await api.discover(),scope={tenant:"t",partition:"p"};
    const denied=entitledMarketData(api,scope,f.clock.now);
    assert.deepEqual(await denied.discover("display"),[]);
    await assert.rejects(denied.history(product,"1m",start,start+60_000,"display"),/rights/);
    let revoked=false;
    const access=entitledMarketData(api,scope,f.clock.now,(_scope,p,use)=>revoked?null:{
        ...scope,instrumentKey:p.instrumentKey,revision:p.revision,use,rightsEvidence:"fixture",qualificationEvidence:"test",
        validUntil:f.clock.now()+100_000
    });
    const events=[];access.quotes(product,"display",event=>events.push(event));
    const socket=f.sockets[0];socket.open();
    const q=()=>socket.message({...fixture.quote,ts:f.clock.now()*1000,lts:f.clock.now()*1000});
    q();revoked=true;f.tick(1000);q();q();
    assert.deepEqual(events.map(e=>e.kind),["data","stale"]);
    revoked=false;
    const day=86_400_000,open=Math.floor(start/day)*day-2*day;
    await assert.rejects(access.featureReplay(product,"1d",open,open+day),/Unqualified/);
    await assert.rejects(access.featureReplay({...product,kind:"spot"},"1d",open,open+day),/Unbound/);
    await assert.rejects(access.retainHistory(spot,"1d",open,open+day),/storage unavailable/);
    assert.throws(()=>entitledMarketData(api,{...scope,partition:"other"},f.clock.now),/partition mismatch/);
    const featuresOnly=entitledMarketData(api,scope,f.clock.now,(actor,p,use)=>use==="features"?{
        ...actor,instrumentKey:p.instrumentKey,revision:p.revision,use,rightsEvidence:"fixture",qualificationEvidence:"test",
        validUntil:f.clock.now()+100_000
    }:null);
    await assert.rejects(featuresOnly.history(spot,"1d",open,open+day,"features"),/output purpose denied/);
    assert.throws(()=>featuresOnly.closedBars(spot,"1d","features",()=>{}),/output purpose denied/);
    await assert.rejects(featuresOnly.history(spot,"1d",open,open+day,"display"),/rights/);
    const replay=await featuresOnly.featureReplay(spot,"1d",open,open+day);
    assert.equal(replay.outputs.length,1);
    await assert.rejects(featuresOnly.featureReplay(spot,"1d",open,open+day,f.clock.now()-1),/Invalid qualified feature cut/);
});

test("a subscription attached to an aged catalogue refreshes before losing its product binding",async t=>{
    const f=fake(),api=deltaPublic("india-production",f.transport);t.after(()=>api.close());
    const [product]=await api.discover(),events=[];
    f.tick(179_000);
    api.quotes(product,event=>events.push(event));
    f.tick(0);await drain();
    f.tick(2000);
    const socket=f.sockets[0];socket.open();
    socket.message({...fixture.quote,ts:f.clock.now()*1000,lts:f.clock.now()*1000});
    assert.equal(events.at(-1).kind,"data");
    assert.equal(events.at(-1).value.product,product);
    assert.equal(f.calls.filter(([url])=>url.pathname==="/v2/products").length,2);
});

test("continuous mark/index/funding use one public socket and retain funding indication provenance",async t=>{
    const f=fake(),api=deltaPublic("india-testnet",f.transport);t.after(()=>api.close());
    const [product,index]=await api.discover(),a=[],b=[];
    const stop=api.perpetualObservations(product,index,x=>a.push(x));
    api.perpetualObservations(product,index,x=>b.push(x));
    const socket=f.sockets[0];
    socket.open();
    assert.equal(socket.sent.filter(x=>x.type==="subscribe").length,3);
    const ts=f.clock.now()*1000;
    socket.message({type:"mark_price",sy:"MARK:"+product.symbol,p:"68500.15",ts});
    socket.message({type:"spot_price",sy:index.symbol,p:"68501.234",ts});
    const rate={type:"funding_rate",sy:product.symbol,ts,fi:28800,nfr:ts+1000000,fr:"0.001"};
    socket.message(rate);socket.message(rate);
    assert.deepEqual(a,b);
    assert.deepEqual(a.map(e=>e.value.kind),["mark","index","funding_indication"]);
    assert.equal(a[2].value.venueRate,"0.001");
    socket.events.disconnect();
    assert.equal(a.at(-1).kind,"gap");
    f.tick(1000);
    f.sockets[1].open();
    assert.equal(f.sockets[1].sent.filter(x=>x.type==="subscribe").length,3);
    stop();
});
