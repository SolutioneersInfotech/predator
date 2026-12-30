import {readFileSync} from "node:fs";
import {test} from "node:test";
import assert from "node:assert/strict";
import {catalogue} from "../src/marketData/public/catalogue.ts";
import {listing} from "../src/marketData/delta/wire.ts";
import {deltaPublic} from "../src/marketData/delta/public.ts";
import {deltaMarketPaperSource} from "../src/marketData/delta/paperSource.ts";
import {intervals} from "../src/marketData/public/provider.ts";
import {discoverDeltaTerms,paperAdmission} from "../src/derivatives/marketPaper/qualification.ts";
import {paperWarmup} from "../src/derivatives/marketPaper/source.ts";
import {prepareMarketPaper} from "../src/derivatives/marketPaper/preflight.ts";
import {matchObservedQuote} from "../src/derivatives/marketPaper/matcher.ts";
import {variants} from "../src/derivatives/futuresProfiles.ts";
import {deltaIndiaTradingFeePolicy} from "../src/marketData/delta/feePolicy.ts";

const wire=JSON.parse(readFileSync(new URL("./fixtures/delta-public.json",import.meta.url),"utf8"));
const environment="india-testnet",now=1_800_000_000_000;
const entries=catalogue([listing({...wire.product,id:"27"},environment,"products"),listing({...wire.index,id:"423"},environment,"indices")]).entries;
const [product,index]=entries;
const raw={...wire.product,id:"27",notional_type:"vanilla",lot_size:"1",min_order_size:"1",
    maker_commission_rate:"0.0002",taker_commission_rate:"0.0005",initial_margin:"0.5",maintenance_margin:"0.25",
    funding_method:"mark_price",product_specs:{rate_exchange_interval:"28800"}};
const terms=discoverDeltaTerms(product,raw);
const grant=(resolution="1m")=>({productKey:product.instrumentKey,productRevision:product.revision,indexKey:index.instrumentKey,
    indexRevision:index.revision,environment,resolution,strategyUse:true,validFrom:now-10000,
    validUntil:now+5000,retainUntil:now+7000,reference:"fixture-rights"});
function event(resolution,i,warmup=true,at=now){
    const step=intervals[resolution],closesAt=Math.floor((now-3000)/step)*step+step*(i-193);
    const close=45000+i*3+(i%4===0?1:0);
    return {kind:"bar",bar:{key:product.instrumentKey,revision:product.revision,finalized:true,resolution,
        opensAt:closesAt-step,closesAt,availableAt:at,low:String(close-1),high:String(close+1),close:String(close),warmup}};
}

test("public Delta discovery pins raw fee, margin and funding terms without granting order eligibility",async t=>{
    const requests=[];
    const provider=deltaPublic(environment,{clock:{now:()=>now,later:()=>()=>{}},
        connect(){assert.fail("unexpected external socket");},async fetch(url,options){
            requests.push(url.pathname);
            assert.equal(url.origin,"https://cdn-ind.testnet.deltaex.org");
            assert.equal(options.method,"GET");
            assert.equal(options.credentials,"omit");
            assert.deepEqual(options.headers,{accept:"application/json"});
            const result=url.pathname==="/v2/products"?[wire.product]:url.pathname==="/v2/indices"?[wire.index]:raw;
            return Response.json({success:true,result});
        }});
    t.after(()=>provider.close());
    const [listed]=await provider.discover();
    const pinned=discoverDeltaTerms(listed,await provider.productTerms(listed));
    assert.equal(pinned.fundingSeconds,"28800");
    assert.equal(pinned.initial,"0.5");
    assert.equal(pinned.feePolicy,deltaIndiaTradingFeePolicy);
    assert.deepEqual(requests,["/v2/products","/v2/indices","/v2/products/27"]);
    const blocked=paperAdmission(pinned,grant(),now);
    assert.equal(blocked.tickNotional,"0.0005");
    const unsupported=paperAdmission({...pinned,multiplier:"0.000000000000000001"},grant(),now);
    assert.equal(unsupported.tickNotional,null);
    assert.ok(unsupported.reasons.includes("subcent_ledger_incompatible"));
    assert.deepEqual(blocked.reasons,["funding_fixing_unqualified","execution_profile_unreleased"]);
    assert.ok(paperAdmission(pinned,null,now).reasons.includes("rights_unverified"));
    assert.ok(paperAdmission({...pinned,lot:null},grant(),now).reasons.includes("terms_incomplete"));
    assert.throws(()=>discoverDeltaTerms(listed,{...raw,tick_size:"1"}),/changed/);
});

test("all six cadences require 192 complete cuts, pin replay availability and clear expired retention",()=>{
    for(const resolution of Object.keys(intervals)){
        const scope=grant(resolution);
        let current=now;
        const state=paperWarmup(resolution,scope,"0.5",undefined,()=>current);
        for(let i=0;i<192;i++)assert.equal(state.ingest(event(resolution,i),now),"warming");
        const snapshot=state.checkpoint();
        const restarted=paperWarmup(resolution,scope,"0.5",snapshot,()=>now);
        assert.equal(restarted.ingest(event(resolution,191,false,now+1),now+1),"duplicate");
        assert.equal(restarted.ingest(event(resolution,192,false,now+1),now+1),"ready");
        assert.equal(restarted.ingest(event(resolution,192,false,now+1),now+1),"duplicate");
        assert.equal(restarted.ingest(event(resolution,194,false,now+2),now+2),"gap");
        assert.equal(restarted.checkpoint().bars.length,0);
        assert.throws(()=>paperWarmup(resolution,scope,"0.5",snapshot,()=>now-1),/checkpoint/);
        current=scope.retainUntil;
        assert.throws(()=>state.checkpoint(),/retention/);
    }
});

test("normalized Delta source feeds all four feature families and public funding never posts",async()=>{
    const ended=Math.floor((now-2000)/60000)*60000;
    const history=Array.from({length:192},(_,i)=>({...event("1m",i).bar,product,opensAt:ended-(192-i)*60000,closesAt:ended-(191-i)*60000}));
    let receiveBar,receivePerp,receiveQuote,clock=now;
    const scope={...grant(),validUntil:now+180000,retainUntil:now+200000};
    const gateway={environment,async discover(){return entries;},resolve(key){return key===product.instrumentKey?product:index;},
        async history(_product,resolution,from,to){
            assert.equal(resolution,"1m");assert.equal((to-from)/60000,192);
            return {candles:history,missing:[]};
        },closedBars(_product,_resolution,receive){receiveBar=receive;return ()=>{};},
        quotes(_product,receive){receiveQuote=receive;return ()=>{};},perpetualObservations(_product,_index,receive){receivePerp=receive;return ()=>{};}};
    const source=deltaMarketPaperSource(gateway,scope,()=>clock);
    const observed=[];
    source.subscribe(x=>observed.push(x));
    const workers=variants.map(variant=>prepareMarketPaper(source,scope,terms,variant,()=>clock));
    await source.start();
    assert.ok(workers.every(w=>w.status().warmupBars===192&&w.status().latestFeatureCut===null));
    const rate={kind:"funding_indication",product,venueRate:"0.0002",intervalSeconds:28800,nextMicros:"1800000001000000",
        receivedAt:now,sourceMicros:"1800000000000000"};
    receivePerp({kind:"data",value:rate});
    assert.equal(observed.at(-1).kind,"funding_indication");
    receivePerp({kind:"data",value:{kind:"index",product,price:"45000",receivedAt:now,sourceMicros:rate.sourceMicros}});
    assert.equal(observed.at(-1).key,index.instrumentKey);
    receiveQuote({kind:"data",value:{product,sourceMicros:rate.sourceMicros,bookMicros:"1799999999999000",receivedAt:now,
        bid:"45000",ask:"45000.5",bidSize:"1",askSize:"2",sizeUnit:"contracts"}});
    assert.equal(observed.at(-1).bookMicros,"1799999999999000");
    clock=ended+60003;
    const next={...history.at(-1),opensAt:ended,closesAt:ended+60000,availableAt:clock,
        low:"45570",high:"45574",close:"45572"};
    receiveBar({kind:"data",value:next});
    assert.ok(workers.every(w=>w.status().latestFeatureCut===next.closesAt));
    receiveBar({kind:"gap",reason:"closed_bar_missing",at:clock});
    assert.ok(workers.every(w=>w.status().warmupBars===0&&w.status().execution==="unavailable"));
    await Promise.resolve();
    receiveBar({kind:"data",value:{...history.at(-1),opensAt:ended+60000,closesAt:ended+120000}});
    await Promise.resolve();
    assert.ok(workers.every(w=>w.status().valuation==="unavailable"));
    source.close();
});

test("subsequent-only PAPER matching bounds both sides, GST and delayed duplicates",()=>{
    const base={remaining:2,activatedAt:1000,expiresAt:9000,lastSequence:7};
    const quote={sequence:8,effectiveAt:2000,bookAt:2000,receivedAt:2100,bid:"99.5",ask:"100",bidLots:1,askLots:1};
    const cost={...terms,taker:"0.0005",lot:"1"};
    const buy={...base,side:"buy",limit:"101"},sell={...base,side:"sell",limit:"98.5"};
    assert.deepEqual(matchObservedQuote(buy,quote,cost,2100),{lots:1,price:"100.5",fee:"0.000059295",remaining:1,sequence:8});
    assert.deepEqual(matchObservedQuote(sell,quote,cost,2100),{lots:1,price:"99",fee:"0.00005841",remaining:1,sequence:8});
    assert.equal(matchObservedQuote({...buy,lastSequence:8},quote,cost,2100),null);
    assert.equal(matchObservedQuote(buy,{...quote,effectiveAt:1000},cost,2100),null);
    assert.equal(matchObservedQuote(buy,{...quote,bookAt:1000},cost,2100),null);
    assert.equal(matchObservedQuote(buy,quote,cost,2099),null);
    assert.equal(matchObservedQuote(buy,quote,cost,7000),null);
    assert.equal(matchObservedQuote({...buy,limit:"100"},quote,cost,2100),null);
    assert.equal(matchObservedQuote(buy,{...quote,askLots:0},cost,2100),null);
});
