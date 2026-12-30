import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {once} from "node:events";
import express from "express";
import {discoveryBoard,discoveryRouter} from "../src/picks/discovery.ts";
import {discoveryFixture,discoveryFixtureCut,discoveryFixtureDigest} from "../src/picks/discoverySnapshot.generated.ts";
import {evaluateLab,labCuts,labDataAt} from "../src/picks/labSource.ts";
import {variants,variantLabels} from "../src/derivatives/futuresProfiles.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";

test("shared discovery uses exactly the pinned deterministic final causal fixture, not a live scan",()=>{
    assert.equal(discoveryFixtureCut,labCuts.at(-1));
    assert.deepEqual(discoveryFixture,evaluateLab(discoveryFixtureCut));
    assert.equal(createHash("sha256").update(JSON.stringify(discoveryFixture)).digest("hex"),discoveryFixtureDigest);
    const dataAt=labDataAt(discoveryFixtureCut);
    const board=discoveryBoard({});
    assert.ok(futuresValid("DiscoveryPickBoard",board));
    assert.equal(board.evaluation,"COMPLETE");
    assert.equal(board.source,"synthetic-fixture.1");
    assert.equal(board.origin,"SIMULATED");
    assert.equal(board.environment,"LAB");
    assert.equal(board.dataAsOf,new Date(dataAt).toISOString());
    assert.equal(board.replayCut,discoveryFixtureCut);
    assert.deepEqual(board.strategies,variants.map(id=>({id,label:variantLabels[id]})));
    assert.equal(board.count,discoveryFixture.filter(p=>p.status==="ACTIVE"&&Date.parse(p.expiresAt)>dataAt).length);
    assert.ok(board.items.length>0);
    assert.ok(Object.isFrozen(discoveryFixture)&&Object.isFrozen(discoveryFixture[0].score));
    assert.throws(()=>{discoveryFixture[0].score.points=0;},TypeError);
    assert.ok(board.items.every(p=>p.origin==="SIMULATED"&&p.previewAuthority==="NONE"&&p.status==="ACTIVE"));
    assert.ok(discoveryFixture.every(p=>Date.parse(p.effectiveAt)<=dataAt&&Date.parse(p.availableAt)<=dataAt&&Date.parse(p.asOf)<=dataAt&&
      p.revisions.every(r=>Date.parse(r.at)<=dataAt)&&p.historicalOutcomes.every(o=>Date.parse(o.observedAt)<=dataAt)));
    for(const key of ["notifications","subscribed","preview","tenantId","accountId","lastSuccess","checkedAt"])
        assert.ok(!(key in board));
});

test("complete shared history, filters, honest empty states and cursor tied to view/filters",()=>{
    const history=discoveryBoard({view:"history"}),all=[...history.items];
    let next=history.nextCursor;
    while(next){
        const page=discoveryBoard({view:"history",cursor:next});
        assert.equal(page.count,history.count);
        all.push(...page.items);next=page.nextCursor;
    }
    assert.equal(history.count,discoveryFixture.filter(p=>p.status!=="ACTIVE").length);
    assert.equal(all.length,history.count);
    assert.equal(new Set(all.map(p=>p.pickId)).size,all.length);
    assert.ok(all.every(p=>p.status!=="ACTIVE"));
    assert.ok(history.nextCursor);
    const filter=all[0];
    const subset=discoveryBoard({view:"history",strategyId:filter.strategyId,category:filter.category,direction:filter.direction});
    assert.equal(subset.count,all.filter(p=>p.strategyId===filter.strategyId&&p.category===filter.category&&p.direction===filter.direction).length);
    assert.ok(subset.items.every(p=>p.strategyId===filter.strategyId&&p.category===filter.category&&p.direction===filter.direction));
    const possible=variants.flatMap(strategyId=>history.categories.flatMap(category=>["BUY","SELL"].map(direction=>({strategyId,category,direction}))));
    const empty=possible.find(f=>!discoveryFixture.some(p=>p.status==="ACTIVE"&&p.strategyId===f.strategyId&&p.category===f.category&&p.direction===f.direction));
    assert.ok(empty);
    assert.deepEqual(discoveryBoard(empty).items,[]);
    assert.equal(discoveryBoard(empty).count,0);
    assert.equal(discoveryBoard(empty).nextCursor,null);
    for(const query of [{view:"real"},{strategyId:"fake"},{category:"stocks"},{direction:"LONG"},{tenantId:"other"},
        {id:"foreign"},{mode:"LIVE"},{view:["current","history"]},{cursor:"invalid"},{cursor:history.nextCursor.split(":")[0]+":21",view:"history"}])
      assert.throws(()=>discoveryBoard(query),e=>e.status===422);
    for(const query of [{cursor:history.nextCursor},{view:"history",cursor:history.nextCursor,category:filter.category}])
      assert.throws(()=>discoveryBoard(query),e=>e.status===410);
});

test("tampered generated fixture stays unavailable without retrying or using a fallback",()=>{
    // New process to exercise first-load integrity rather than already frozen
    // fixture. In-memory tampering cannot alter the checked-in bytes.
    execFileSync(process.execPath,["--import","tsx","--input-type=module","-e",`
      import assert from "node:assert/strict";
      import {discoveryFixture} from "./src/picks/discoverySnapshot.generated.ts";
      import {discoveryBoard} from "./src/picks/discovery.ts";
      const score=discoveryFixture[0].score,original=score.points;
      score.points=original+1;assert.throws(()=>discoveryBoard({}),e=>e.status===503);
      score.points=original;assert.throws(()=>discoveryBoard({}),e=>e.status===503);
    `]);
});

test("discovery HTTP requires CSRF and fresh active identity fence but no specific grant, wallet or writes",async t=>{
    let current={tenantId:"tenant-a",userId:"member-a",sessionRevision:"1",csrfToken:"fixture-csrf",permissions:["catalog.read"]},revoked=false,calls=0;
    const auth={async withSession(...args){
        calls++;assert.equal(args.length,3,"must not authorize a wallet");
        const [token,expected,work]=args;
        assert.equal(token,"fixture-token");assert.equal(expected,current);
        if(revoked)throw Error("unauthorized");
        return work();
    }};
    const app=express();
    app.use((req,res,next)=>{if(req.get("X-Fixture-Session")==="yes"){res.locals.session=current;res.locals.token="fixture-token";}next();});
    app.use("/expert-picks/discovery",discoveryRouter(auth));
    const server=app.listen(0,"127.0.0.1");await once(server,"listening");
    t.after(()=>server.close());
    const url="http://127.0.0.1:"+server.address().port+"/expert-picks/discovery";
    const call=(suffix="",headers={"X-Fixture-Session":"yes","X-CSRF-Token":"fixture-csrf"},method="GET")=>fetch(url+suffix,{method,headers});
    assert.equal((await call("",{})).status,401);
    assert.equal((await call("",{"X-Fixture-Session":"yes","X-CSRF-Token":"wrong"})).status,403);
    assert.equal((await call("",undefined,"POST")).status,405);assert.equal(calls,0);
    current={...current,permissions:[]};
    const first=await call();assert.equal(first.status,200);
    assert.equal(first.headers.get("cache-control"),"private, no-store");
    const board=await first.json();
    current={...current,tenantId:"tenant-b",userId:"member-b",sessionRevision:"2"};
    assert.deepEqual(await (await call()).json(),board);
    assert.equal((await call("?tenantId=tenant-a")).status,422);
    revoked=true;assert.equal((await call()).status,403);
});
