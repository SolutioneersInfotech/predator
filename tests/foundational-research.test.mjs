import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {candidate} from "../src/strategy/research/profiles.ts";
import {compileResearch} from "../src/strategy/research/registry.ts";
import {featureVersion,interval as day} from "../src/strategy/research/features.ts";
import {compileStrategy} from "../src/strategy/registry.ts";
import {decimal} from "../src/quantitative/decimal.ts";
import {discoveryProfiles} from "../src/marketData/public/catalogue.ts";
const scope={tenantId:"a0000000-0000-4000-8000-000000000001",accountId:"a0000000-0000-4000-8000-000000000002",
    botId:"a0000000-0000-4000-8000-000000000003",runId:"a0000000-0000-4000-8000-000000000004",mode:"BACKTEST"};
const good={direction:"trend",volatility:"normal",quality:"eligible",breakout:0,streak:2};
const flatFrame={close:"100",previousClose:"98",entry:{high:"99",low:"80"},previousEntry:{high:"99",low:"80"},
    exit:{high:"102",low:"90"},mean:"104",sd:"2",atr:"2",laggedVol:"0.2",regime:good,completed:90};
const docs=JSON.parse(readFileSync(new URL("../docs/codex-evidence/03-design/D05-golden-vectors.json",import.meta.url),"utf8"));
function config(name,overrides={},spec={},runScope=scope) {
    const version=name+"@1",meta=candidate(version);
    const params={capWeight:"0.8",lossFraction:"0.01",initialATR:"2",trailingATR:"3",maxAgeBars:100,ttlMs:60_000,
        atrPeriod:14,entryWindow:20,...(meta.family==="TA-002"?{exitWindow:10}:meta.family==="TA-003"?
            {targetVol:"0.10"}:{entryZ:"2",exitZ:"0"}),...overrides};
    const contract=meta.kind==="future",discovery=discoveryProfiles.entries.find(x=>x.market===meta.market&&x.kind===meta.kind);
    const fixture={origin:"synthetic",qualification:"research_fixture.1",executionEligible:false,specId:"synthetic."+name,revision:1,
        market:meta.market,kind:meta.kind,unit:meta.unit,domain:meta.domain,tick:discovery?.tick??"0.01",lotStep:"1",multiplier:"1",quoteCurrency:"SIMUSD",
        payoff:"linear",calendar:"synthetic_utc_daily",shortEligible:false,validFrom:day,entryCutoff:contract?1000*day:null,expiresAt:contract?1001*day:null,
        evidence:Object.fromEntries(meta.requirements.map(k=>[k,"fixture."+k])),...spec};
    return compileResearch(version,params,fixture,runScope);
}
function input(engine,index=100,out={},other={}){
    const opensAt=index*day,closesAt=opensAt+day,at=closesAt,completed=out.completed??index-10;
    const ancestry={start:closesAt-completed*day,prior:completed===1?null:(index-1).toString(16).padStart(64,"0"),
        current:index.toString(16).padStart(64,"0")};
    return {cut:{kind:"closed",opensAt,closesAt,asOf:at,availableAt:at,revision:1,specId:engine.spec.specId,
            specRevision:engine.spec.revision,featureKey:engine.features.key,featureVersion,output:{...flatFrame,...out,ancestry,completed}},
        attribution:{signedLots:"0",working:"none",opening:null,lastExit:null,availableAt:at,validUntil:at+day},
        capital:{availableAt:at,validUntil:at+day,equity:"10000",botBudget:"10000",lotGross:"100",roundTripLossAllowance:"1",fx:"1",
            quoteCurrency:"SIMUSD",policyCurrency:"SIMUSD",bid:"100",ask:"100"},entitled:true,signalAgeMs:60_000,...other};
}
const outcome=(engine,value,prior=null)=>engine.evaluate(value,prior).decision.outcome;
function held(value,lots="1",filledAt=value.cut.opensAt){return {...value,attribution:{...value.attribution,signedLots:lots,opening:{id:"fill.1",filledAt}}};}
function bars(n,price){
    return Array.from({length:n},(_,i)=>{
        const close=price(i);
        return {opensAt:(100+i)*day,closesAt:(101+i)*day,availableAt:(101+i)*day,high:String(close+1),low:String(close-1),close:String(close)};
    });
}

for(const vector of docs.vectors.filter(v=>/^candidate-(CR-04|CR-08|MT-02|MT-09|OI-05|SP-02|IN-05)$/.test(v.id))){
    test(vector.id+" evaluator matches D05",()=>{
        const v=vector.inputs;
        const engine=config(v.candidate,{capWeight:v.capWeight,lossFraction:v.lossFraction,initialATR:v.stopATR,
            trailingATR:v.trailingATR,maxAgeBars:v.maxAgeBars,...(v.family==="TA-003"?{targetVol:v.targetVol}:{}),
            ...(v.family==="TA-004"?{entryZ:v.entryZ}:{})},{tick:"0.01",multiplier:v.perPoint});
        const value=input(engine,100,{atr:v.atr,laggedVol:v.laggedAnnualVol,close:v.price,mean:v.priorMean??null,
            sd:v.priorPopulationSD??null,previousClose:v.previousClose??null,
            entry:v.priorHigh?{high:v.priorHigh,low:"80"}:null,previousEntry:v.previousPriorHigh?{high:v.previousPriorHigh,low:"80"}:null,
            regime:{...good,direction:v.regime,volatility:v.volState}});
        Object.assign(value.capital,{equity:v.equity,botBudget:v.botBudget,lotGross:v.lotGross,fx:v.fx,
            roundTripLossAllowance:v.roundTripLossAllowance,bid:v.price,ask:v.price});
        const got=outcome(engine,value);
        for(const [key,wanted] of Object.entries(vector.expected))assert.equal(got[key],wanted,key);
    });
}

test("channel excludes each current bar, honors equality and exits on the separate channel",()=>{
    const engine=config("CR-04");
    const data=bars(100,i=>100+i);
    const projected=engine.closedCut(data,data.at(-1).closesAt,1);
    assert.equal(projected.output.entry.high,"199");
    assert.equal(projected.output.previousEntry.high,"198");
    assert.equal(projected.output.exit.low,"188");
    assert.equal(projected.output.previousClose,"198");
    assert.equal(outcome(engine,input(engine,100,{entry:{high:"100",low:"80"}})).reason,"no_entry");
    assert.equal(outcome(engine,input(engine,100,{previousClose:"100"})).reason,"no_entry");
    assert.equal(outcome(engine,input(engine,100,{previousClose:"99"})).reason,"entry");
    assert.equal(outcome(engine,input(engine,100,{completed:21})).reason,"warmup");
    const value=held(input(engine,100,{close:"89"}));
    const result=engine.evaluate(value,null);
    assert.equal(result.decision.outcome.reason,"channel_exit");
    const later=held(input(engine,101,{close:"89"}),"1",value.attribution.opening.filledAt);
    assert.equal(outcome(engine,later,result.checkpoint).reason,"exit_requested");
    assert.equal(outcome(engine,input(engine,100,{regime:{...good,direction:"uncertain",quality:"transition",breakout:1}})).reason,"entry");
});

test("volatility target uses lagged values, keeps zero variance off-line and rebalances in whole share lots",()=>{
    const engine=config("SP-02");
    const data=bars(100,i=>100+i+(i%2)*7);
    const a=engine.closedCut(data,data.at(-1).closesAt,1);
    const alternate=structuredClone(data);
    Object.assign(alternate.at(-1),{close:"400",high:"401",low:"399"});
    const b=engine.closedCut(alternate,alternate.at(-1).closesAt,1);
    assert.equal(a.output.laggedVol,b.output.laggedVol);
    assert.equal(outcome(engine,input(engine,100,{completed:59})).reason,"warmup");
    assert.equal(outcome(engine,input(engine,100,{laggedVol:"0"})).reason,"warmup");
    assert.equal(outcome(engine,input(engine,100,{laggedVol:"0.25"})).signedLots,"20");
    const less=held(input(engine,100,{laggedVol:"0.25"}),"30");
    assert.equal(outcome(engine,less).reason,"rebalance");
    assert.equal(outcome(engine,less).protect,null);
    const noBudget=structuredClone(less);noBudget.capital.botBudget="0";
    assert.equal(outcome(engine,noBudget).signedLots,"0");
});

test("range uses prior population deviation, rejects zero variance and exits on convergence or regime loss",()=>{
    const engine=config("CR-08"),range={...good,direction:"range"};
    const raw=bars(21,i=>i===20?10:i%2?6:2);
    const frame=engine.closedCut(raw,raw.at(-1).closesAt,1).output;
    assert.equal(frame.mean,"4");assert.equal(frame.sd,"2");
    assert.equal(outcome(engine,input(engine,100,{regime:range,sd:"0"})).reason,"warmup");
    assert.equal(outcome(engine,input(engine,100,{regime:range})).reason,"entry");
    assert.equal(outcome(engine,held(input(engine,100,{regime:range,close:"104"}))).reason,"convergence");
    assert.equal(outcome(engine,held(input(engine))).reason,"regime_exit");
    const short=config("MT-09",{}, {shortEligible:true});
    assert.equal(outcome(short,input(short,100,{regime:range,close:"110"})).signedLots,"-20");
});

test("signed oil uses a raw ATR regime and positive stress gross across zero",()=>{
    const engine=config("OI-05");
    const data=bars(100,i=>-120+i);
    const projected=engine.closedCut(data,data.at(-1).closesAt,1).output;
    assert.equal(projected.atr,"2");
    assert.equal(projected.laggedVol,null);
    assert.equal(projected.regime.direction,"trend");
    assert.equal(projected.regime.volatility,"normal");
    const value=input(engine,100,{close:"-20",previousClose:"-24",entry:{high:"-21",low:"-40"},previousEntry:{high:"-22",low:"-41"}});
    Object.assign(value.capital,{bid:"-21",ask:"-20",lotGross:"100"});
    assert.equal(outcome(engine,value).signedLots,"20");
    assert.equal(outcome(engine,value).protect.trailingATR,"3");
});

test("protective exits require a fresh eligible rearm cut across serialized restart",()=>{
    for(const [name,frame,clear] of [
        ["SP-02",{},{}],["CR-08",{regime:{...good,direction:"range"}},{regime:{...good,direction:"range"},close:"104"}],
    ]){
        const engine=config(name);
        const first=input(engine,100,frame);
        const exit={id:"stop.1",reason:"protective_stop",occurredAt:first.cut.opensAt+1,availableAt:first.cut.closesAt};
        first.attribution.lastExit=exit;
        const saved=engine.evaluate(first,null);
        assert.equal(saved.decision.outcome.reason,"rearm");
        const next=input(engine,101,clear);next.attribution.lastExit=exit;
        const resumed=engine.evaluate(next,JSON.parse(JSON.stringify(saved.checkpoint)));
        assert.equal(resumed.decision.outcome.reason,"rearm");
        const ready=input(engine,102,frame);ready.attribution.lastExit=exit;
        assert.equal(outcome(engine,ready,resumed.checkpoint).reason,"entry");
        assert.deepEqual(engine.evaluate(ready,resumed.checkpoint),engine.evaluate(ready,JSON.parse(JSON.stringify(resumed.checkpoint))));
        assert.throws(()=>engine.evaluate(ready,saved.checkpoint),/next cut/);
        assert.throws(()=>engine.evaluate(next,{...saved.checkpoint,digest:"changed"}),/checkpoint/);
    }
});

test("reject reference indices, real origin, unsupported payoff, terms, working orders and expired cuts",()=>{
    assert.throws(()=>config("SP-02",{},{kind:"index"}),/Unqualified/);
    assert.throws(()=>config("SP-02",{},{origin:"real"}),/Unqualified/);
    assert.throws(()=>config("OI-05",{},{payoff:"inverse"}),/Unqualified/);
    assert.throws(()=>config("OI-05",{},{evidence:{BAR:"some"}}),/Unqualified/);
    assert.throws(()=>config("CR-04",{exitWindow:20}),/period/);
    assert.throws(()=>config("CR-04",{},{}, {...scope,mode:"PAPER"}),/scope/);
    const engine=config("OI-05",{}, {entryCutoff:101*day,expiresAt:102*day,tick:"0.01"});
    assert.equal(outcome(engine,held(input(engine))).reason,"expiry");
    assert.equal(outcome(engine,input(engine,101)).kind,"NO_TRADE");
    const spot=config("CR-04",{}, {tick:"0.01"}),v=input(spot);
    const working=structuredClone(v);working.attribution.working="unknown";
    assert.equal(outcome(spot,working).reason,"working_order");
    for(const key of ["fx","roundTripLossAllowance","lotGross","quoteCurrency"]){
        const bad=structuredClone(v);delete bad.capital[key];
        assert.equal(outcome(spot,bad).kind,"NO_TRADE",key);
    }
    const age=config("CR-04",{maxAgeBars:1},{tick:"0.01"});
    assert.equal(outcome(age,held(input(age))).reason,"age");
    assert.throws(()=>compileStrategy("CR-04@1",{}),/Unsupported/);
    const discontinuous=bars(3,i=>100+i);discontinuous.splice(1,1);
    assert.throws(()=>spot.closedCut(discontinuous,discontinuous.at(-1).closesAt,1),/Discontinuous/);
    const late=bars(2,i=>100+i);late[1].availableAt++;
    assert.throws(()=>spot.closedCut(late,late.at(-1).closesAt,1),/unavailable/);
    assert.equal(decimal("1"),10n**18n);
});


test("D05 Wilder ATR vector agrees in positive and signed-linear price domains",()=>{
    const {inputs,expected}=docs.vectors.find(v=>v.id==="feature-wilder-adx-atr");
    for(const [name,shift] of [["CR-04",0],["OI-05",-20]]){
        const e=config(name,{atrPeriod:inputs.period},{tick:"0.01"});
        const data=bars(inputs.close.length,i=>Number(inputs.close[i])+shift);
        for(const [i,bar] of data.entries()){
            bar.high=String(Number(inputs.high[i])+shift);
            bar.low=String(Number(inputs.low[i])+shift);
            assert.equal(e.closedCut(data.slice(0,i+1),bar.closesAt,1).output.atr,expected.atr[i]);
        }
        const bad=structuredClone(data);bad[0].high="7.001";
        assert.throws(()=>e.closedCut(bad,bad.at(-1).closesAt,1),/OHLC/);
    }
});

test("Shield never increases residual inventory during a protective exit and rearms after a confirmed age exit",()=>{
    const shield=config("SP-02",{maxAgeBars:1}),first=held(input(shield,100),"4");
    const age=shield.evaluate(first,null);
    assert.equal(age.decision.outcome.reason,"age");
    const residual=held(input(shield,101),"2",first.attribution.opening.filledAt);
    const fill={id:"age.fill",reason:"strategy",occurredAt:residual.cut.opensAt+1,availableAt:residual.cut.closesAt};
    residual.attribution.lastExit=fill;
    const reducing=shield.evaluate(residual,age.checkpoint);
    assert.equal(reducing.decision.outcome.reason,"exit_requested");
    const flat=input(shield,102);flat.attribution.lastExit={...fill,id:"age.final",occurredAt:flat.cut.opensAt+1,availableAt:flat.cut.opensAt+1};
    assert.equal(outcome(shield,flat,reducing.checkpoint).reason,"rearm");

    const active=config("SP-02"),stopped=held(input(active,100),"2");
    stopped.attribution.lastExit={...fill,occurredAt:stopped.cut.opensAt+1,availableAt:stopped.cut.closesAt,reason:"protective_stop"};
    assert.equal(outcome(active,stopped).reason,"rearm");
});

test("research checkpoints bind feature ancestry and require a fresh warmup after a declared gap",()=>{
    const engine=config("CR-04");
    const data=bars(100,i=>100+i);
    const first=input(engine,199);first.cut=engine.closedCut(data,200*day,1);
    const initial=engine.evaluate(first,null);
    const gap=input(engine,200);
    gap.cut={...gap.cut,kind:"gap"};
    const cleared=engine.evaluate(gap,initial.checkpoint);
    const bridged=input(engine,201);
    const bridgedData=bars(102,i=>100+i);
    bridged.cut=engine.closedCut(bridgedData,202*day,1);
    assert.throws(()=>engine.evaluate(bridged,cleared.checkpoint),/ancestry/);
    const fresh=input(engine,201);
    fresh.cut=engine.closedCut(bridgedData.slice(-1),202*day,1);
    const started=engine.evaluate(fresh,cleared.checkpoint);
    assert.equal(started.decision.outcome.reason,"warmup");
    const continuance=input(engine,202);
    const tail=bars(103,i=>100+i);
    continuance.cut=engine.closedCut(tail.slice(-2),203*day,1);
    assert.equal(outcome(engine,continuance,started.checkpoint).reason,"warmup");
    tail[101].high="900";
    continuance.cut=engine.closedCut(tail.slice(-2),203*day,1);
    assert.throws(()=>engine.evaluate(continuance,started.checkpoint),/ancestry/);
});

test("exit channels remain eligible during regime warmup and holding age advances without attribution",()=>{
    const engine=config("CR-04",{maxAgeBars:2});
    const first=held(input(engine,100),"1",100*day+1),seed=engine.evaluate(first,null);
    assert.equal(seed.decision.outcome.reason,"hold");
    const lost=input(engine,101,{}, {attribution:null});
    const missed=engine.evaluate(lost,seed.checkpoint);
    assert.equal(missed.decision.outcome.reason,"unavailable");
    const next=held(input(engine,102),"1",first.attribution.opening.filledAt);
    assert.equal(outcome(engine,next,missed.checkpoint).reason,"age");
    assert.equal(outcome(engine,input(engine,101),seed.checkpoint).reason,"invalid");
    const below=held(input(engine,101,{close:"89",regime:{...good,quality:"warming",direction:"uncertain",volatility:"uncertain"}}),
        "1",101*day+1);
    assert.equal(outcome(engine,below).reason,"channel_exit");
});

test("mid-bar confirmation and invalid capital cannot clear Volatility Shield rearm",()=>{
    const e=config("SP-02");
    const first=input(e,100);
    const exit={id:"protective.1",reason:"protective_stop",occurredAt:101*day,availableAt:101*day+1};
    // Decision clock may be later than the closed cut, but within its TTL.
    first.cut.asOf+=2;
    first.attribution.availableAt=first.cut.asOf;
    first.attribution.lastExit=exit;
    let cp=e.evaluate(first,null).checkpoint;
    for(const [index,valid] of [[101,true],[102,false],[103,true]]){
        const cut=input(e,index);
        cut.attribution.lastExit=exit;
        if(!valid) cut.capital=null;
        const result=e.evaluate(cut,cp);cp=result.checkpoint;
        assert.equal(result.decision.outcome.reason,"rearm");
        assert.equal(cp.state.rearm,index!==103);
    }
    const ready=input(e,104);
    ready.attribution.lastExit=exit;
    assert.equal(outcome(e,ready,cp).reason,"entry");
});

test("decisions resume over linked market cuts after entitlement or signal-age gating",()=>{
    const e=config("CR-04");
    const pause=e.evaluate(input(e,100,{},{entitled:false}),null);
    assert.equal(pause.decision.outcome.reason,"unsupported");
    const stale=e.evaluate(input(e,101,{},{signalAgeMs:0}),pause.checkpoint);
    assert.equal(stale.decision.outcome.reason,"invalid");
    assert.equal(outcome(e,input(e,102),stale.checkpoint).reason,"entry");
});

test("Range Master waits for a post-confirmation close before changing sides",()=>{
    const e=config("MT-09",{},{shortEligible:true});
    const range={...good,direction:"range"};
    const first=held(input(e,100,{regime:range}),"1",100*day+1);
    const active=e.evaluate(first,null);
    const stop=input(e,101,{regime:range,close:"110"});
    stop.cut.asOf+=5;
    const exit={id:"protective.2",reason:"protective_stop",occurredAt:stop.cut.closesAt,availableAt:stop.cut.asOf};
    stop.attribution.availableAt=stop.cut.asOf;
    stop.attribution.lastExit=exit;
    const guarded=e.evaluate(stop,active.checkpoint);
    assert.equal(guarded.decision.outcome.reason,"rearm");
    const opposite=input(e,102,{regime:range,close:"110"});
    opposite.attribution.lastExit=exit;
    assert.equal(outcome(e,opposite,guarded.checkpoint).signedLots,"-20");
    const same=input(e,102,{regime:range});
    same.attribution.lastExit=exit;
    assert.equal(outcome(e,same,guarded.checkpoint).reason,"rearm");
});
