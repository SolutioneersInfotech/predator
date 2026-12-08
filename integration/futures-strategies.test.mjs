import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { admin } from "../db/scripts/admin.mjs";
import { createFuturesStore } from "../src/derivatives/store.ts";
import { resolveProfile, references } from "../src/derivatives/futuresProfiles.ts";
import { at, control, economics, enroll, event, family, funding, play, quote, runner, series } from "./fixtures/futures-strategies.mjs";

export const markets=[
    ["crypto",1,1],["gold",2,1],["silver",4,-1],["wti",2,1],["brent",2,-1],["sp500",3,1],["sensex",2,-1],["stock",4,1],
];

test("eight synthetic futures profiles execute four actual families with signed whole lots and no same-bar fill",async t=>{
    const db=await admin("ta_backtest");
    t.after(()=>db.end());
    for (const [market,n,side] of markets) {
        const rev=`synthetic.${market}.1`, variant=family(n);
        const events=series(rev,variant,0,90,n===4?-side:side);
        const scope=await enroll("BACKTEST",variant,rev,events);
        const r=runner("BACKTEST",events);
        try {
            const all=await play(r,scope,events);
            const [decision,prepared,partial,complete]=all.slice(-4);
            assert.equal(decision.decision.kind,"target",market);
            assert.equal(Math.sign(decision.decision.lots),side,market);
            assert.equal(decision.projection.signedLots,0);
            assert.equal(prepared.projection.signedLots,0);
            assert.equal(partial.projection.signedLots,side);
            assert.equal(complete.projection.signedLots,decision.decision.lots);
            assert.equal(complete.projection.activeOrder,null);
            assert.equal(complete.projection.balance.reserved,"0");
            assert.equal((await db.query(`select count(*)::int n from (
              select journal_id from ta.posting where account_id=$1 group by journal_id,ccy having sum(delta)<>0
            ) bad`,[scope.accountId])).rows[0].n,0);
            assert.ok(await r.consume(scope,events.at(-1),events.length-1)); // Same financial result on delivery retry.
        } finally { await r.close(); }
    }
    for(const reference of references) assert.throws(()=>resolveProfile(reference),/non-executable/);
});

test("dated strategy replay resumes identically, cannot cross tenant/mode, and closes before rolling to raw successor",async t=>{
    const rev="synthetic.gold.1", next="synthetic.gold.2", variant=family(2);
    const expiry=resolveProfile(rev).expiry;
    const events=[...series(rev,variant,0,90),
        event(rev,"expiry",expiry,{kind:"expiry",settle:"110"}),
        event(rev,"roll",expiry+1,{kind:"roll",successor:next}),
        ...series(next,variant,150,240,-1)];
    const a=await enroll("BACKTEST",variant,rev,events), b=await enroll("BACKTEST",variant,rev,events);
    const main=runner("BACKTEST",events), first=runner("BACKTEST",events), resumed=runner("BACKTEST",events);
    t.after(()=>Promise.all([main.close(),resumed.close()]));
    const uninterrupted=await play(main,a,events);
    const stop=events.findIndex(x=>x.kind==="quote"&&x.id==="partial-90")+1;
    const prefix=await play(first,b,events,0,stop);
    await first.close();
    const stale=events[stop+1];
    await assert.rejects(resumed.consume(b,stale,stop+1),{code:"P0412"});
    await assert.rejects(resumed.consume({...b,tenantId:randomUUID()},events[stop],stop),{code:"42501"});
    const paper=runner("PAPER");
    t.after(paper.close);
    await assert.rejects(paper.read(b,expiry),{code:"42501"});
    const tail=await play(resumed,b,events,stop);
    assert.equal(economics([...prefix,...tail]),economics(uninterrupted));
    assert.equal(uninterrupted[stop+1].projection.signedLots,0);
    assert.equal(uninterrupted[stop+2].projection.revision,next);
    assert.ok(uninterrupted.at(-1).projection.signedLots<0);
    const db=await admin("ta_backtest");
    t.after(()=>db.end());
    const {rows}=await db.query(`select distinct o.strategy_revision,f.price::text from ta.linear_fill f
      join ta.linear_order o using(tenant_id,account_id,order_id) where f.account_id=$1 order by 1,2`,[b.accountId]);
    assert.deepEqual(rows,[{strategy_revision:rev,price:"108"},{strategy_revision:next,price:"122"}]);
});

test("database fill boundary fails closed on omitted side liquidity and leaves the valid retry untouched",async t=>{
    const rev="synthetic.stock.1", variant=family(4), events=series(rev,variant,0,90,-1);
    const scope=await enroll("PAPER",variant,rev);
    const r=runner("PAPER"), direct=createFuturesStore("PAPER",process.env);
    t.after(()=>Promise.all([direct.close(),r.close()]));
    const cutoff=events.length-2;
    const prefix=await play(r,scope,events,0,cutoff);
    const bounded=prefix.at(-1).projection.activeOrder;
    const {askLots,...malformed}=events[cutoff];
    await assert.rejects(direct.step(scope,randomUUID(),malformed,cutoff,async(_,gate)=>{
        await gate("fill",randomUUID(),{orderId:bounded.orderId,epoch:bounded.epoch,price:malformed.ask,
            effectiveCut:malformed.effectiveAt,fee:"0.25",lots:1});
        return {next:{},decision:null,result:{}};
    }),/declared raw event liquidity/);
    const [valid]=await play(r,scope,events,cutoff,cutoff+1);
    assert.equal(valid.projection.signedLots,1);
});

test("paused PAPER still triggers confirmed-fill protection and fences old effective quotes",async t=>{
    const rev="synthetic.stock.1", variant=family(4);
    const prefix=series(rev,variant,0,90,-1);
    const scope=await enroll("PAPER",variant,rev);
    const r=runner("PAPER");
    t.after(r.close);
    const all=await play(r,scope,prefix);
    assert.ok(all.at(-1).projection.signedLots>0);
    let cursor=prefix.length;
    await r.consume(scope,control(rev,"pause",at(90,4),"pause"),cursor++);
    const backdated=quote(rev,"late",at(90,5),99,6,{effectiveAt:at(90,3)});
    await assert.rejects(r.consume(scope,backdated,cursor),{code:"P0412"});
    const trigger=await r.consume(scope,quote(rev,"stop",at(90,5),80),cursor++);
    assert.equal(trigger.projection.activeOrder.reduceOnly,true);
    assert.ok(trigger.projection.signedLots>0);
    const closed=await r.consume(scope,quote(rev,"exit",at(90,6),80),cursor++);
    assert.equal(closed.projection.signedLots,0);
    const bypass=createFuturesStore("PAPER",process.env);
    t.after(bypass.close);
    await assert.rejects(bypass.apply(scope,randomUUID(),at(90,7),{op:"mark",payload:{price:"100"}}),{code:"42501"});
});

test("strategy-created perpetual position settles funding, then gives liquidation priority and retains residual fills",async t=>{
    const rev="synthetic.crypto.1", variant=family(1);
    const prefix=series(rev,variant,0,90);
    const scope=await enroll("PAPER",variant,rev,undefined,{fundingStart:at(100)});
    const r=runner("PAPER");
    t.after(r.close);
    assert.equal((await play(r,scope,prefix)).at(-1).projection.signedLots,6);
    let cursor=prefix.length;
    await r.consume(scope,control(rev,"pause",at(90,4),"pause"),cursor++);
    for(let day=100;day<=106;day++){
        await r.consume(scope,quote(rev,"fund-mark-"+day,at(day,-1),122,0),cursor++);
        await r.consume(scope,funding(rev,day,"300","0.25"),cursor++);
    }
    const trigger=await r.consume(scope,quote(rev,"liquidation-submit",at(106,3),110),cursor++);
    assert.ok(trigger.actions.includes("perpLiquidate"));
    const partial=await r.consume(scope,quote(rev,"liquidation-partial",at(106,4),110,1),cursor++);
    assert.equal(partial.projection.signedLots,5);
    assert.equal(partial.projection.perpetualRisk.liquidationState,"reconcile");
    const final=await r.consume(scope,quote(rev,"liquidation-fill",at(106,5),110),cursor++);
    assert.equal(final.projection.signedLots,0);
    assert.equal(final.projection.perpetualRisk.liquidationState,"deficit");
    assert.equal(final.projection.perpetualRisk.fundingUSD,"-3150");
    assert.equal(final.projection.balance.collateral,"0");
});

test("opposing Channel Breaker closes the held leg before a later closed-bar short",async t=>{
    const rev="synthetic.gold.1", variant=family(2);
    const start=series(rev,variant,0,90);
    const bar=(session,c)=>event(rev,"reversal-bar-"+session,at(session),{
        kind:"bar",opensAt:at(session-1),closesAt:at(session),low:String(c-1),high:String(c+1),close:String(c)});
    const events=[...start,quote(rev,"exit-mark",at(91,-1),107,0),bar(91,97),
        quote(rev,"exit-activate",at(91,1),106,0),quote(rev,"exit-fill",at(91,2),106),
        bar(92,98),quote(rev,"short-mark",at(93,-1),90,0),bar(93,90),
        quote(rev,"short-activate",at(93,1),90,0),quote(rev,"short-fill",at(93,2),90)];
    const scope=await enroll("BACKTEST",variant,rev,events);
    const r=runner("BACKTEST",events);
    t.after(r.close);
    const results=await play(r,scope,events);
    const flat=results.findIndex(row=>row.decision?.reason==="exit_channel");
    const short=results.findIndex(row=>row.decision?.lots<0);
    assert.ok(flat>=0&&short>flat);
    assert.equal(results[flat].decision.lots,0);
    assert.ok(results[flat].projection.signedLots>0);
    assert.equal(results[flat+2].projection.signedLots,0);
    assert.equal(results[short].projection.signedLots,0);
    assert.ok(results.at(-1).projection.signedLots<0);
});
