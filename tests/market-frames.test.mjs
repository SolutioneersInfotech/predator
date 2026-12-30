import {test} from "node:test";
import assert from "node:assert/strict";
import {fixtureGrant,fixtureTape} from "../src/derivatives/marketPaper/fixture.ts";
import {normalizePacket,advanceWindow} from "../src/derivatives/marketPaper/frames.ts";
import {baseCut} from "../src/derivatives/futuresProfiles.ts";
import {intervals} from "../src/marketData/public/provider.ts";

test("fixture requires 192 contiguous warmup bars and recovers only after a full repair",()=>{
    for(const frame of Object.keys(intervals)){
        const grant=fixtureGrant(frame), tape=fixtureTape(frame,"up");
        let prior=[];
        for(const packet of tape.slice(1,13)){
            const next=advanceWindow(packet,prior,grant,"0.5");
            assert.equal(next.ready,false);
            prior=next.bars;
        }
        assert.equal(prior.length,192);
        assert.equal(advanceWindow(tape[14],prior,grant,"0.5").ready,true);
        assert.equal(advanceWindow(tape[14],prior.slice(1),grant,"0.5").ready,false);
        assert.deepEqual(advanceWindow(tape[18],prior,grant,"0.5").bars,[]);
    }
});

test("stale, unqualified and indicative observations cannot produce matching or funding inputs",()=>{
    const grant=fixtureGrant("1m"),at=baseCut;
    const product={key:grant.productKey,revision:grant.productRevision,sourceMicros:String(at)+"000",receivedAt:at};
    const q={...product,kind:"quote",bid:"50000",ask:"50000",bidSize:"1",askSize:"2",sizeUnit:"contracts",bookMicros:product.sourceMicros};
    const mark={...product,kind:"mark",price:"50000"};
    const index={...mark,kind:"index",key:grant.indexKey,revision:grant.indexRevision};
    const frame=(observations,auth=grant)=>normalizePacket({at,observations},auth);
    assert.equal(frame([q,mark,index]).kind,"quote");
    for(const bad of [[q,mark,{...index,revision:grant.productRevision}],[q,mark],
        [{...q,bookMicros:String(at-5000)+"000"},mark,index],[{...q,sizeUnit:"provider_reported"},mark,index],
        [{...product,kind:"funding_indication"}],[{...product,kind:"confirmed_fixing",proof:"candle"}]]){
        assert.equal(frame(bad).reset,true);
    }
    assert.throws(()=>frame([q,mark,index],{...grant,retainUntil:at}),/expired/);
    assert.throws(()=>frame([q,mark,index],{...grant,validUntil:at}),/expired/);
});
