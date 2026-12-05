import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {compileStrategy} from "../src/strategy/registry.ts";
import {createStrategyRun} from "../src/strategy/runner.ts";
import {day,syntheticSpot} from "../src/marketData/syntheticSpot.ts";
import {decimal,format,logRatio} from "../src/quantitative/decimal.ts";

const {vectors} = JSON.parse(readFileSync(new URL(
    "../docs/codex-evidence/03-design/D05-golden-vectors.json",import.meta.url)));
const vector = id => vectors.find(v => v.id === id);
const v = vector("candidate-CR-01").inputs;
const params = {
    fast:10,slow:40,momentum:20,volatility:20,targetVol:v.targetVol,capWeight:v.capWeight,
    lossFraction:v.lossFraction,initialATR:v.stopATR,trailingATR:v.trailingATR,maxAgeBars:v.maxAgeBars,ttlMs:1_000,
};
const compile = overrides => compileStrategy("CR-01@1",{...params,...overrides});
const uid = n => "00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const scope = {tenantId:uid(1),accountId:uid(2),botId:uid(3),runId:uid(4),mode:"PAPER"};
const quote = value => format(decimal(value)*1000n);
const known = value => ({kind:"known",value});
function fixture(i) {
    const opensAt = i*day, closesAt = opensAt+day;
    // Adapt the unit-lot design fixture to B05's .001 base lot while
    // preserving gross and loss per lot in policy currency.
    return {
        entitled:true,signalAgeMs:2_000,
        cut:{opensAt,closesAt,asOf:closesAt,kind:"closed",revision:1,availableAt:closesAt,
            specId:syntheticSpot.specId,specRevision:1,featureVersion:"TA.std.1",featureKey:"a".repeat(64),
            output:{
                features:{momentumLog:known(format(logRatio(decimal(v.close),decimal(v.laggedClose)))),
                    emaFast:known(quote(v.fastEMA)),emaSlow:known(quote(v.slowEMA)),
                    atr:known(quote(v.atr)),laggedVol:known(v.laggedAnnualVol)},
                regime:{direction:v.regime,volatility:v.volState,quality:"eligible"},
            }},
        capital:{availableAt:closesAt,validUntil:closesAt+5_000,policyCurrency:"USD",
            executableAsk:quote(v.price),equity:v.equity,botBudget:v.botBudget,
            lotGross:v.lotGross,roundTripLossAllowance:v.roundTripLossAllowance,fx:v.fx},
        attribution:{signedLots:String(v.confirmedLots),working:"none",opening:null,lastExit:null,
            availableAt:closesAt,validUntil:closesAt+5_000},
    };
}
function run(overrides) { return createStrategyRun(compile(overrides),scope); }
function opening(sample,filledAt, signedLots="20") {
    sample.attribution.signedLots=signedLots;
    sample.attribution.opening={id:"initial-fill",filledAt};
    return sample;
}
function signal(sample,momentum,fast,slow) {
    Object.assign(sample.cut.output.features,{momentumLog:known(momentum),emaFast:known(fast),emaSlow:known(slow)});
    return sample;
}

test("CR-01 golden decision matches exact lot cap and emits pinned protective policy", () => {
    const input=fixture(100);
    const frozen=JSON.stringify(input);
    const {decision}=run().evaluate(input,null);
    assert.equal(decision.outcome.kind,vector("candidate-CR-01").expected.kind);
    assert.equal(decision.outcome.signedLots,vector("candidate-CR-01").expected.signedLots);
    assert.equal(decision.outcome.protect.atr,"2000");
    assert.equal(decision.outcome.protect.trailingATR,"3");
    assert.equal(decision.outcome.expiresAt,input.cut.closesAt+1000);
    assert.equal(JSON.stringify(input),frozen);
    assert.throws(() => compile({side:"short"}),/parameters/);
    assert.throws(() => compile({volatility:19}),/range/);
    assert.throws(() => compile({lossFraction:0.01}),/decimal/);
    assert.throws(() => compileStrategy("CR-01@2",params),/Unsupported/);
    assert.throws(() => createStrategyRun(compile(),{...scope,mode:"LIVE"}),/scope/);
});

test("entry blocks shorting, invalid and unavailable facts, stale cuts, gaps, and warmup", () => {
    const e=run();
    const one = input => e.evaluate(input,null).decision.outcome;
    assert.deepEqual(one(signal(fixture(10),"-0.1","93","94")),{kind:"NO_TRADE",reason:"unsupported"});
    assert.equal(one(opening(fixture(10),10*day,"-1")).reason,"unsupported");
    const gap=fixture(10);
    Object.assign(gap.cut,{kind:"gap"});
    assert.equal(one(gap).reason,"gap");
    const warming=fixture(10);
    warming.cut.output.features.laggedVol={kind:"missing",reason:"warmup"};
    assert.equal(one(warming).reason,"warmup");
    const stale=fixture(10);
    stale.cut.asOf+=1_000;
    assert.equal(one(stale).reason,"stale");
    const future=fixture(10);
    future.cut.availableAt++;
    assert.throws(() => one(future),/unavailable/);
    const invalid=fixture(10);
    invalid.capital.fx="0";
    assert.equal(one(invalid).reason,"invalid");
    const zeroVol=fixture(10);
    zeroVol.cut.output.features.laggedVol=known("0");
    assert.equal(one(zeroVol).reason,"invalid");
    assert.equal(one({...fixture(10),capital:null}).reason,"unavailable");
});

test("sizing floors whole lots around exact decimal and independent cap boundaries", () => {
    const e=run();
    const result = (terms) => {
        const input=fixture(10);
        Object.assign(input.capital,terms);
        return e.evaluate(input,null).decision.outcome;
    };
    assert.equal(result({botBudget:"1999.999999999999999999"}).signedLots,"19");
    assert.equal(result({botBudget:"2000"}).signedLots,"20");
    assert.equal(result({equity:"9999.999999999999999999"}).signedLots,"19");
    assert.equal(result({botBudget:"99.999999999999999999"}).reason,"below_lot");
    assert.equal(result({lotGross:"99.999999999999999999"}).reason,"invalid");
    assert.equal(result({roundTripLossAllowance:"0"}).signedLots,"25");
    assert.equal(result({equity:"99999999999999999999",botBudget:"99999999999999999999"}).signedLots,
        "199999999999999999");
});

test("holds the confirmed leg and emits one flat target through partial reduction", () => {
    const e=run();
    const anchor=100*day + 100;
    const first=e.evaluate(opening(fixture(100),anchor),null);
    assert.equal(first.decision.outcome.reason,"hold");
    const exit=signal(opening(fixture(101),anchor),"-0.1","93","94");
    exit.capital=null;
    const exiting=e.evaluate(exit,first.checkpoint);
    assert.equal(exiting.decision.outcome.signedLots,"0");
    assert.equal(exiting.decision.outcome.reason,"reversal");
    const partial=e.evaluate(opening(fixture(102),anchor,"9"),exiting.checkpoint);
    assert.equal(partial.decision.outcome.reason,"exit_requested");
    const transition=opening(fixture(101),anchor);
    Object.assign(transition.cut.output.regime,{direction:"uncertain",quality:"transition"});
    assert.equal(e.evaluate(transition,first.checkpoint).decision.outcome.reason,"regime_exit");
});

test("maximum age counts accepted closes through warmup and skips gaps and opening-close ties", () => {
    const e=run({maxAgeBars:2});
    const filledAt=11*day;
    const first=e.evaluate(opening(fixture(10),filledAt),null);
    assert.equal(first.checkpoint.state.opening.age,0);
    const gap=opening(fixture(11),filledAt);
    Object.assign(gap.cut,{kind:"gap"});
    const missed=e.evaluate(gap,first.checkpoint);
    assert.equal(missed.checkpoint.state.opening.age,0);
    const warm=opening(fixture(12),filledAt);
    warm.cut.output.regime.quality="warming";
    const then=e.evaluate(warm,missed.checkpoint);
    assert.equal(then.decision.outcome.reason,"warmup");
    assert.equal(then.checkpoint.state.opening.age,1);
    const warmAgain=opening(fixture(13),filledAt);
    warmAgain.cut.output.regime.quality="warming";
    assert.equal(e.evaluate(warmAgain,then.checkpoint).decision.outcome.reason,"age");
});

test("protective stop and expiry latch require a complete subsequent absent-signal bar", () => {
    for (const reason of ["protective_stop","expiry"]) {
        const e=run();
        const exit={id:"close-event",reason,occurredAt:day*10+500,availableAt:day*10+500};
        const withExit=i => {
            const input=fixture(i);
            input.attribution.lastExit=exit;
            return input;
        };
        const same=e.evaluate(signal(withExit(10),"0","94","94"),null);
        assert.equal(same.checkpoint.state.rearm,true);
        const sustained=e.evaluate(withExit(11),same.checkpoint);
        assert.equal(sustained.decision.outcome.reason,"rearm");
        const warm=withExit(12);
        warm.cut.output.regime.quality="warming";
        const waiting=e.evaluate(warm,sustained.checkpoint);
        assert.equal(waiting.checkpoint.state.rearm,true);
        const absent=e.evaluate(signal(withExit(13),"0","94","94"),waiting.checkpoint);
        assert.equal(absent.decision.outcome.reason,"rearm");
        assert.equal(absent.checkpoint.state.rearm,false);
        assert.equal(e.evaluate(withExit(14),absent.checkpoint).decision.outcome.reason,"entry");
    }
});

function recordingStore() {
    const states=new Map(), decisions=new Map();
    const key=scope => JSON.stringify(scope);
    return {
        decisions,
        async read(scope,closesAt) {
            const k=key(scope);
            return structuredClone({prior:states.get(k) ?? null,committed:decisions.get(k+closesAt) ?? null});
        },
        async append(scope,expected,decision,next) {
            const k=key(scope);
            if ((states.get(k)?.digest ?? null) !== expected || decisions.has(k+decision.closesAt)) return "conflict";
            decisions.set(k+decision.closesAt,structuredClone(decision));
            states.set(k,structuredClone(next));
            return "committed";
        },
    };
}

test("D05 decision dedup and conflicting-cut projections preserve the original and scoped checkpoint", async () => {
    const dedup=vector("execution-dedup-decision-and-intent");
    const conflict=vector("execution-conflicting-decision");
    const store=recordingStore();
    const e=run();
    const original=fixture(10);
    const replies=await Promise.all(dedup.inputs.events.filter(event=>event.event==="decide")
        .map(()=>e.commit(original,store)));
    assert.deepEqual(replies.map(x=>x.kind).sort(),["committed","duplicate"]);
    assert.equal(store.decisions.size,dedup.expected.decisions);
    assert.deepEqual(replies[0].decision,replies[1].decision);
    const next=fixture(11);
    const committedNext=await e.commit(next,store);
    const corrected=fixture(10);
    corrected.cut.revision=2;
    corrected.cut.featureKey="b".repeat(64);
    const result=await e.commit(corrected,store);
    assert.equal(result.kind,conflict.expected.discrepancy?"conflict":"duplicate");
    assert.deepEqual(result.decision,replies[0].decision);
    assert.equal(store.decisions.size,conflict.expected.decisions+1);
    assert.equal((await e.commit(next,store)).decision.id,committedNext.decision.id);
    const other=createStrategyRun(compile(),{...scope,mode:"BACKTEST"});
    assert.notEqual((await other.commit(original,store)).decision.id,result.decision.id);

    const first=e.evaluate(original,null);
    const checkpoint=JSON.parse(JSON.stringify(first.checkpoint));
    assert.deepEqual(run().evaluate(next,checkpoint),e.evaluate(next,first.checkpoint));
    assert.throws(()=>run({maxAgeBars:5}).evaluate(next,checkpoint),/checkpoint/);
    checkpoint.state.rearm=true;
    assert.throws(()=>run().evaluate(next,checkpoint),/checkpoint/);
});

test("a delayed fill reconciles age across closes with unavailable attribution", () => {
    const e=run({maxAgeBars:2});
    const first=fixture(10);
    first.attribution=null;
    const unavailable=e.evaluate(first,null);
    const second=opening(fixture(11),10*day+100);
    const known=e.evaluate(second,unavailable.checkpoint);
    assert.equal(known.checkpoint.state.opening.age,2);
    assert.equal(known.decision.outcome.reason,"age");

    const another=run({maxAgeBars:3});
    const initial=another.evaluate(opening(fixture(10),10*day+100),null);
    const missing=fixture(11);
    missing.attribution=null;
    const intervening=another.evaluate(missing,initial.checkpoint);
    assert.equal(intervening.checkpoint.state.opening.age,2);
    assert.equal(another.evaluate(opening(fixture(12),10*day+100),intervening.checkpoint).decision.outcome.reason,"age");
});

test("a checkpoint fences an attempted rewind of the injected decision clock", () => {
    const e=run();
    const late=fixture(10);
    late.cut.asOf=13*day;
    const finished=e.evaluate(late,null);
    assert.throws(() => e.evaluate(fixture(11),finished.checkpoint),/closed-cut sequence/);
});

test("invalid attribution cannot clear a pending flat-target latch", () => {
    const e=run();
    const anchor=10*day+100;
    const reversal=e.evaluate(signal(opening(fixture(10),anchor),"-0.1","93","94"),null);
    assert.equal(reversal.checkpoint.state.opening.exitRequested,true);
    const malformed=fixture(11);
    malformed.attribution.lastExit={id:"future-exit",reason:"expiry",occurredAt:13*day,availableAt:13*day};
    const rejected=e.evaluate(malformed,reversal.checkpoint);
    assert.equal(rejected.decision.outcome.reason,"invalid");
    assert.equal(rejected.checkpoint.state.opening.exitRequested,true);
    assert.equal(e.evaluate(opening(fixture(12),anchor),rejected.checkpoint).decision.outcome.reason,"exit_requested");
});
