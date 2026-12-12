import {test} from "node:test";
import assert from "node:assert/strict";
import {cadence} from "../src/derivatives/continuous/config.ts";
import {continuousManifest} from "../src/derivatives/futuresRunner.ts";
import {syntheticEvent,recordingSandboxPort} from "../src/derivatives/continuous/runtime.ts";
import {futureFeatures,evaluateFutures} from "../src/derivatives/futuresSignals.ts";
import {resolveProfile,variants} from "../src/derivatives/futuresProfiles.ts";

test("all versioned futures variants use aligned causal windows and 24/7 annualization",()=>{
    for(const variant of variants)for(const [frame,perDay] of Object.entries({"1m":1440,"5m":288,"15m":96,"30m":48,"1h":24,"1d":1})){
        const config=cadence(variant,frame);
        assert.equal(config.annual,365*perDay);
        const m=continuousManifest(variant,"synthetic.crypto.1",frame);
        const vs=[];
        let last=0;
        for(let i=0;vs.length<100;i++){
            const event=syntheticEvent(m,i);
            assert.ok(event.at>last);
            assert.deepEqual(syntheticEvent(m,i),event);
            if(event.kind==="bar")vs.push({...event,availableAt:event.at});
            last=event.at;
        }
        const spec={...resolveProfile("synthetic.crypto.1"),annual:config.annual};
        assert.throws(()=>futureFeatures(variant,spec,vs,vs.at(-1).at-1,config.step));
        assert.equal(futureFeatures(variant,spec,vs,vs.at(-1).at,config.step).completed,100);
    }
});

test("SANDBOX candidate records events locally without an execution adapter",async()=>{
    const port=recordingSandboxPort();
    const event=syntheticEvent(continuousManifest(variants[0],"synthetic.crypto.1","1m"),0);
    assert.deepEqual(await port.advance(event),{state:"recorded_only"});
    assert.deepEqual(port.events,[event]);
});

test("continuous tape and reseeding window are pinned by cadence, independent of the strategy",()=>{
    const a=continuousManifest(variants[0],"synthetic.crypto.1","30m");
    const b=continuousManifest(variants[3],"synthetic.crypto.1","30m");
    assert.equal(a.cadence.window,192);
    for(let i=940;i<=990;i++)assert.deepEqual(syntheticEvent(a,i),syntheticEvent(b,i));
});

test("four versioned futures families emit deterministic targets from closed cuts",()=>{
    const cuts=[85,92,85,218], signs=[1,-1,1,1];
    for(const [i,variant] of variants.entries()){
        const m=continuousManifest(variant,"synthetic.crypto.1","5m");
        const bars=[];
        for(let cursor=0;bars.length<=cuts[i];cursor++){
            const event=syntheticEvent(m,cursor);
            if(event.kind==="bar")bars.push({...event,availableAt:event.at});
        }
        const spec={...resolveProfile(m.initialRevision),annual:m.cadence.annual};
        const f=futureFeatures(variant,spec,bars.slice(-m.cadence.window),bars.at(-1).at,m.cadence.step);
        const decision=evaluateFutures(variant,spec,f,{held:0,age:0,rearm:0},"100000");
        assert.equal(decision.target.kind,"target");
        assert.equal(Math.sign(decision.target.lots),signs[i]);
    }
});
