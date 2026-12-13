import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {demonstrate} from "../src/backtest/cli.ts";
import {replayStore} from "../src/backtest/store.ts";
import {createBacktest} from "../src/backtest/engine.ts";
import {syntheticExperiment} from "../src/backtest/synthetic.ts";
import {hash,dataset} from "../src/backtest/manifest.ts";

const principal=()=>({tenantId:"00000000-0000-4000-8000-000000000001",memberId:"00000000-0000-4000-8000-000000000002",accountId:randomUUID()});
async function run(db,actor,id,fixture,options={}) {
    const holder=randomUUID();
    const engine=await createBacktest(db,actor,id,id,fixture.manifest,fixture.events);
    const epoch=await db.claim(actor,id,holder);
    assert.ok(epoch);
    let position=0,maxCutMs=0;
    for (;;) {
        const before=performance.now();
        const r=await engine.advance(holder,epoch);
        maxCutMs=Math.max(maxCutMs,performance.now()-before);
        if (r.done) return r;
        position=r.cursor;
        if (options.after) await options.after({engine,epoch,holder,position});
        if (options.stopAt===position||options.until&&await options.until(position)) return {engine,epoch,holder,position,maxCutMs};
    }
}

test("PostgreSQL CR-01 generates actual entry/protective exits and deterministic replay after rollback/restart",async t=>{
    const {Socket}=await import("node:net");
    const connect=Socket.prototype.connect;
    let externalCalls=0;
    t.mock.method(Socket.prototype,"connect",function(...args){
        const options=Array.isArray(args[0])?args[0][0]:args[0];
        const host=typeof options==="object"?options.host:args[1];
        if (host!=="127.0.0.1") {externalCalls++;throw Error("External transport forbidden");}
        return connect.apply(this,args);
    });
    const fixture=await syntheticExperiment();
    const lookups=[];
    const env=new Proxy(process.env,{get(values,key){
        lookups.push(key);
        if (!["B03_HOST","B03_PORT","B09_BACKTEST_PASSWORD"].includes(key)) throw Error("Unexpected credential lookup");
        return values[key];
    }});
    const db=replayStore(env),auditor=await admin("ta_backtest");
    t.after(()=>Promise.all([db.close(),auditor.end()]));
    const a=principal(),aid=randomUUID();
    const full=await demonstrate({...process.env,B09_TENANT_ID:a.tenantId,B09_MEMBER_ID:a.memberId,
        B09_WALLET_ID:a.accountId,B09_RUN_ID:aid,B09_BOT_ID:aid},()=>{});
    // Restore only the old build fingerprint to compare the complete B09 baseline result.
    // The manifest intentionally pins current implementation bytes and migrations.
    assert.equal(hash({...full.result,runHash:"2b904e8130ddf3655847ffad86529081fdfad071f947d34b204b06b0fac5996c"}),
        "2b356ae4db28103538fadb3c28832d724b8c351f0665e90a96378e49552d6e60");
    assert.ok(full.result.history.some(f=>f.reason==="entry"));
    assert.ok(full.result.history.some(f=>f.reason==="protective_stop"),JSON.stringify(full.result.metrics));
    assert.equal(full.result.metrics.remainingHoldsUSD,"0");
    assert.equal(full.result.origin,"synthetic");
    assert.equal((await db.result(a,aid)).resultHash,full.resultHash);
    assert.equal(await db.claim(a,aid,randomUUID()),null);
    const b=principal(),bid=randomUUID();
    const matchCursor=fixture.events.findIndex(e=>e.id===full.result.history[0].event);
    assert.ok(matchCursor>0);
    const prefix=await run(db,b,bid,fixture,{stopAt:matchCursor});
    const before=(await auditor.query("select checkpoint from ta.b09_run where account_id=$1",[b.accountId])).rows[0].checkpoint;
    const beforeFills=(await auditor.query("select count(*)::int n from ta.fill where account_id=$1",[b.accountId])).rows[0].n;
    // An injected application failure after a complete event but before COMMIT
    // must roll back its financial effects and liquidity/cursor together.
    const failing={...db,step:(actor,id,holder,epoch,work)=>db.step(actor,id,holder,epoch,async gate=>{
        await work(gate);throw Error("synthetic process crash");
    })};
    const crashed=await createBacktest(failing,b,bid,bid,fixture.manifest,fixture.events);
    await assert.rejects(crashed.advance(prefix.holder,prefix.epoch),/synthetic process crash/);
    assert.equal((await db.result(b,bid)).cursor,matchCursor);
    assert.deepEqual((await auditor.query("select checkpoint from ta.b09_run where account_id=$1",[b.accountId])).rows[0].checkpoint,before);
    assert.equal((await auditor.query("select count(*)::int n from ta.fill where account_id=$1",[b.accountId])).rows[0].n,beforeFills);
    await auditor.query("update ta.b09_run set lease_until=clock_timestamp()-interval '1 second' where account_id=$1",[b.accountId]);
    const restarted=replayStore(process.env);
    t.after(()=>restarted.close());
    const recovered=await run(restarted,b,bid,fixture);
    assert.equal(recovered.resultHash,full.resultHash);
    assert.deepEqual(recovered.result,full.result);
    await assert.rejects(prefix.engine.advance(prefix.holder,prefix.epoch),/STALE_REPLAY_FENCE/);
    const balances=await auditor.query("select account_id,sum(delta)::text net from ta.posting where account_id=any($1::uuid[]) group by account_id",[ [a.accountId,b.accountId] ]);
    assert.ok(balances.rows.every(r=>Number(r.net)===0));
    assert.equal(externalCalls,0);
    assert.deepEqual(new Set(lookups),new Set(["B03_HOST","B03_PORT","B09_BACKTEST_PASSWORD"]));
});

test("future perturbation preserves committed prefix; cancellation uses the last known cut; drift fails closed",async t=>{
    const original=await syntheticExperiment();
    const events=dataset(original.events.map(e=>e.kind==="quote"&&e.id.startsWith("q104")?
        {...e,bid:"30000",ask:"30001"}:e));
    const altered={events,manifest:{...original.manifest,datasetHash:hash(events)}};
    const db=replayStore(process.env),auditor=await admin("ta_backtest");
    t.after(()=>Promise.all([db.close(),auditor.end()]));
    const a=principal(),aid=randomUUID(),b=principal(),bid=randomUUID();
    const x=await run(db,a,aid,original,{until:async position=>{
        if (position%7!==3) return false;
        return (await auditor.query("select count(*)::int n from ta.fill where account_id=$1",[a.accountId])).rows[0].n>0;
    }});
    const idleStart=performance.now();
    const y=await run(db,b,bid,altered,{stopAt:x.position,after:async()=>{
        if(process.env.B09_TEST_IDLE_PROBE==="1") await new Promise(resolve=>setTimeout(resolve,100));
    }});
    const checkpoints=await auditor.query("select account_id,checkpoint from ta.b09_run where account_id=any($1::uuid[])",[[a.accountId,b.accountId]]);
    const c=checkpoints.rows.map(r=>r.checkpoint);
    assert.deepEqual(c[0].fills,c[1].fills);assert.deepEqual(c[0].decisions,c[1].decisions);
    await db.cancel(a,aid);await db.cancel(a,aid);
    const snapshot=(await auditor.query(`select cursor,epoch,holder=$2 as same_holder,
        extract(epoch from lease_until-clock_timestamp()) as remaining_seconds,
        (select count(*) from pg_stat_activity where datname=current_database() and wait_event_type='Lock') as lock_waiters
        from ta.b09_run where account_id=$1`,[a.accountId,x.holder])).rows[0];
    t.diagnostic(JSON.stringify({operation:"resume-after-prefix",idleMs:Math.round(performance.now()-idleStart),maxCutMs:Math.round(y.maxCutMs),...snapshot}));
    assert.equal(snapshot.same_holder,true);
    assert.equal(Number(snapshot.cursor),x.position);
    if(Number(snapshot.remaining_seconds)<=0) await assert.rejects(x.engine.advance(x.holder,x.epoch),/STALE_REPLAY_FENCE/);
    // Observe an actual blocked claimant and release the blocker before the SQL timeout.
    const locker=await admin("ta_backtest");
    let claim;
    try {
        await locker.query("begin");
        await locker.query("select 1 from ta.b09_run where account_id=$1 for update",[a.accountId]);
        claim=db.claim(a,aid,x.holder);
        claim.catch(()=>{});
        let blocked=false;
        for(let attempt=0;attempt<40&&!blocked;attempt++){
            const wait=await auditor.query("select exists(select from pg_stat_activity where $1=any(pg_blocking_pids(pid)) and wait_event_type='Lock') as blocked",[locker.processID]);
            blocked=wait.rows[0].blocked;
            if(!blocked)await new Promise(resolve=>setTimeout(resolve,10));
        }
        assert.ok(blocked,"expected bounded competing row-lock wait");
    } finally {await locker.query("rollback");await locker.end();}
    const epoch=await claim;
    assert.ok(epoch&&BigInt(epoch)>BigInt(x.epoch));
    assert.equal(await db.claim(a,aid,randomUUID()),null);
    await assert.rejects(x.engine.advance(x.holder,x.epoch),/STALE_REPLAY_FENCE/);
    const canceled=await x.engine.advance(x.holder,epoch);
    assert.equal(canceled.result.status,"canceled");
    assert.equal(canceled.result.curve.at(-1).asOf,c[0].curve.at(-1).asOf);
    assert.equal(canceled.result.metrics.remainingHoldsUSD,"0");
    const resultBefore=await db.result(a,aid);
    await db.cancel(a,aid);
    assert.deepEqual(await db.result(a,aid),resultBefore);
    await auditor.query("update ta.b09_run set checkpoint=jsonb_set(checkpoint,'{sequence}','999') where account_id=$1",[b.accountId]);
    const resumedB=await db.claim(b,bid,y.holder);
    assert.ok(resumedB);
    await assert.rejects(y.engine.advance(y.holder,resumedB),/checkpoint mismatch/);
    await db.fail(b,bid,y.holder,resumedB);
    assert.equal((await db.result(b,bid)).state,"failed");
    await assert.rejects(db.result({...b,memberId:"00000000-0000-4000-8000-000000000006"},bid),/account unavailable/);
});

test("an expired fence within one open replay cut rolls back and requires a fresh claim",{timeout:50000},async t=>{
    const fixture=await syntheticExperiment(),actor=principal(),id=randomUUID(),holder=randomUUID();
    const db=replayStore(process.env),auditor=await admin("ta_backtest");
    t.after(()=>Promise.all([db.close(),auditor.end()]));
    await createBacktest(db,actor,id,id,fixture.manifest,fixture.events);
    const epoch=await db.claim(actor,id,holder);
    assert.ok(epoch);
    // Shorten this disposable row only, leaving the database's lease policy intact.
    await auditor.query("update ta.b09_run set lease_until=clock_timestamp()+interval '2 seconds' where account_id=$1",[actor.accountId]);
    const before=await db.result(actor,id);
    let entered=false;
    await assert.rejects(db.step(actor,id,holder,epoch,async gate=>{
        entered=true;
        await new Promise(resolve=>setTimeout(resolve,2200));
        await gate("read");
    }),/STALE_REPLAY_FENCE/);
    assert.ok(entered);
    assert.deepEqual(await db.result(actor,id),before);
    const next=await db.claim(actor,id,randomUUID());
    assert.ok(BigInt(next)>BigInt(epoch));
});
