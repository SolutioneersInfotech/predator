import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Socket} from "node:net";
import {admin} from "../db/scripts/admin.mjs";
import {paperOperator,paperWorker} from "../src/paper/store.ts";
import {forwardEngine} from "../src/paper/engine.ts";
import {syntheticExperiment} from "../src/backtest/synthetic.ts";

test("PAPER supervises confirmed inventory across pause, stop, disconnect and fenced restart",async t=>{
    const connect=Socket.prototype.connect;
    let external=0;
    t.mock.method(Socket.prototype,"connect",function(...args){
        const opt=Array.isArray(args[0])?args[0][0]:args[0];
        if ((typeof opt==="object"?opt.host:args[1])!=="127.0.0.1"){external++;throw Error("External connection forbidden");}
        return connect.apply(this,args);
    });
    const env=new Proxy(process.env,{get(obj,key){
        assert.ok(["B10_FORWARD_PASSWORD","B10_OPERATOR_PASSWORD","B03_HOST","B03_PORT"].includes(key));return obj[key];
    }});
    const actor={tenantId:"00000000-0000-4000-8000-000000000001",memberId:"00000000-0000-4000-8000-000000000002",accountId:randomUUID()};
    const op=paperOperator(env),worker=paperWorker(env),audit=await admin("ta_paper"),back=await admin("ta_backtest");
    t.after(()=>Promise.all([op.close(),worker.close(),audit.end(),back.end()]));
    const {events}=await syntheticExperiment();
    let now=events[0].availableAt,seq=0,holder=randomUUID(),epoch;
    let engine=forwardEngine(worker,actor,()=>now);
    const status=()=>op.status(actor,now);
    const command=async cmd=>op.command(actor,cmd,(await status()).revision,now);
    await op.create(actor,actor.accountId);await op.create(actor,actor.accountId);
    assert.equal((await status()).lifecycle,"stopped");
    assert.equal((await status()).portfolio.cashUSD,"1000");
    assert.equal((await back.query("select 1 from ta.account where account_id=$1",[actor.accountId])).rowCount,0);
    await assert.rejects(op.command({...actor,memberId:randomUUID()},"start",1,now));
    await command("start");await assert.rejects(op.command(actor,"pause",1,now));
    epoch=await worker.claim(actor,holder);assert.ok(epoch);
    assert.equal(await worker.claim(actor,randomUUID()),null);
    let paused=false,resumed=false,stopped=false,restarted=false,seenExit=false,partial=false,ratchet=false,lastStop=null;
    for(const e of events){
        now=e.availableAt;
        await engine.advance(holder,epoch,++seq,e);
        let s=await status();
        if (s.gap&&s.lifecycle==="running"&&e.kind==="quote") await command("resume");
        if (e.kind==="quote"&&BigInt(s.portfolio.lots)>0n&&s.stop!==null) {
            if(lastStop!==null){assert.ok(Number(s.stop)>=Number(lastStop));ratchet||=Number(s.stop)>Number(lastStop);}
            lastStop=s.stop;
        }
        if (!paused&&BigInt(s.portfolio.lots)>=2n) {
            await command("pause");paused=true;
            assert.equal(await engine.advance(holder,epoch,seq,e),"duplicate");
            await assert.rejects(engine.advance(holder,epoch,seq,{...e,id:"conflict"}),/conflicting/);
            const off={kind:"disconnect",id:"feed-off",availableAt:now};
            await engine.advance(holder,epoch,++seq,off);
            assert.equal((await status()).coverage,"degraded");
            await assert.rejects(command("resume"),/fresh feed/);
            await audit.query("update ta.b10_wallet set lease_until=now()-interval '1 second' where account_id=$1",[actor.accountId]);
            const old=holder,oldEpoch=epoch;holder=randomUUID();epoch=await worker.claim(actor,holder);
            const nextWorker=paperWorker(env);t.after(()=>nextWorker.close());
            engine=forwardEngine(nextWorker,actor,()=>now);
            await assert.rejects(engine.advance(old,oldEpoch,seq,off),/STALE_PAPER_FENCE/);
            restarted=true;
        }
        if (paused&&!resumed&&s.lifecycle==="paused"&&e.kind==="quote"&&!e.id.includes(".")) {
            await command("resume");resumed=true;
        }
        if (resumed&&!stopped&&e.kind==="bar"&&s.lifecycle==="running") {
            const result=await audit.query("select document from ta.strategy_decision where account_id=$1 and bar_seq=$2",
                [actor.accountId,e.closesAt]);
            assert.equal(result.rowCount,1);assert.notEqual(result.rows[0].document.outcome.reason,"invalid");
            await command("stop");stopped=true;
        }
        if(BigInt(s.pendingExitLots)>0n) {
            if(seenExit&&BigInt(s.portfolio.lots)===1n) partial=true;
            if (!seenExit) {
                // Inject an unresolved durable execution in this disposable wallet.
                const sql="update ta.b08_work set discrepancy=$2 where account_id=$1 and lane<>'done'";
                await audit.query(sql,[actor.accountId,true]);
                assert.equal((await status()).coverage,"reconciliation_required");
                await assert.rejects(engine.advance(holder,epoch,seq+1,{kind:"timer",availableAt:now,id:"uncertain"}),/reconciliation/);
                await audit.query(sql,[actor.accountId,false]);
            }
            seenExit=true;
            assert.ok(BigInt(s.pendingExitLots)<=BigInt(s.portfolio.lots));
        }
        if(seenExit&&s.portfolio.lots==="0") break;
    }
    const final=await status();
    assert.ok(paused&&resumed&&stopped&&restarted&&seenExit&&partial&&ratchet,JSON.stringify({paused,stopped,restarted,seenExit,partial,ratchet}));
    assert.equal(final.portfolio.lots,"0");assert.equal(final.portfolio.reservedUSD,"0");assert.equal(final.lifecycle,"stopped");
    assert.equal(final.pendingExitLots,"0");assert.equal(external,0);
    const count=await audit.query("select count(distinct order_id)::int n from ta.fill where side=-1 and account_id=$1",[actor.accountId]);
    assert.equal(count.rows[0].n,1);
    const previous=now;now+=20000;
    assert.equal((await status()).coverage,"degraded");
    const old={...events[0],id:"expired",replenishment:"expired"};
    await engine.advance(holder,epoch,seq+=2,old);
    assert.equal((await status()).gap,true);
    now=previous;
    await assert.rejects(engine.advance(holder,epoch,seq+1,{kind:"timer",availableAt:now,id:"rewind"}),/clock/);
});

test("reauthorization after skipped closes, repeated stale intervals and missing bars never executes missed signals",async t=>{
    const op=paperOperator(process.env),worker=paperWorker(process.env),audit=await admin("ta_paper");
    t.after(()=>Promise.all([op.close(),worker.close(),audit.end()]));
    const actor={tenantId:"00000000-0000-4000-8000-000000000001",memberId:"00000000-0000-4000-8000-000000000002",accountId:randomUUID()};
    const {events}=await syntheticExperiment();
    const bars=events.filter(e=>e.kind==="bar"),quotes=events.filter(e=>e.kind==="quote"&&!e.id.includes("."));
    let now=quotes[0].availableAt,seq=0;
    await op.create(actor,actor.accountId);
    const holder=randomUUID(),epoch=await worker.claim(actor,holder),engine=forwardEngine(worker,actor,()=>now);
    const send=e=>{now=e.availableAt;return engine.advance(holder,epoch,++seq,e);};
    const command=async cmd=>op.command(actor,cmd,(await op.status(actor,now)).revision,now);
    await assert.rejects(op.command(actor,"start",1,99999999999999));
    await command("start");await send(quotes[0]);await send(bars[0]);await command("pause");
    await send(quotes[1]);await send(bars[1]);await command("resume");
    await send(quotes[2]);assert.equal((await op.status(actor,now)).gap,true);
    await command("resume");await send(bars[2]);
    await send(quotes[4]);await command("resume");await send(bars[4]); // actual missing day resets feature warmup
    await send(quotes[5]);await command("resume");await send(bars[5]);
    const decisions=await audit.query("select bar_seq,document from ta.strategy_decision where account_id=$1 order by bar_seq",[actor.accountId]);
    assert.equal(decisions.rowCount,6);
    assert.ok(decisions.rows.every(r=>r.document.outcome.kind==="NO_TRADE"));
    assert.equal((await op.status(actor,now)).portfolio.lots,"0");
});

test("a partially filled CR-01 reversal survives expiry and resubmits only the remaining authorized lots",async t=>{
    const op=paperOperator(process.env),worker=paperWorker(process.env),audit=await admin("ta_paper");
    t.after(()=>Promise.all([op.close(),worker.close(),audit.end()]));
    const actor={tenantId:"00000000-0000-4000-8000-000000000001",memberId:"00000000-0000-4000-8000-000000000002",accountId:randomUUID()};
    const {events}=await syntheticExperiment();
    let now=events[0].availableAt,seq=0;
    await op.create(actor,actor.accountId);await op.command(actor,"start",1,now);
    const holder=randomUUID(),epoch=await worker.claim(actor,holder),engine=forwardEngine(worker,actor,()=>now);
    const send=e=>{now=e.availableAt;return engine.advance(holder,epoch,++seq,e);};
    const status=()=>op.status(actor,now);
    let entry=false,market;
    for(const e of events) {
        // Publish one genuine synthetic reversal close. Triggering quotes remain
        // above the initial stop to distinguish the strategy exit from a stop.
        if(entry&&e.kind==="bar") {
            await send({...e,low:"9800",close:"9900"});
            const s=await status();
            assert.ok(BigInt(s.pendingExitLots)>=2n);
            const orders=await audit.query("select checkpoint->'orders' orders from ta.b10_wallet where account_id=$1",[actor.accountId]);
            assert.equal(orders.rows[0].orders[0].reason,"strategy");
            break;
        }
        await send(e);
        if(e.kind==="quote") {
            market=e;
            const s=await status();entry||=BigInt(s.portfolio.lots)>=2n;
            if(s.gap) await op.command(actor,"resume",s.revision,now);
        }
    }
    assert.ok(entry);
    const quote=(id,at,lots)=>({...market,id,replenishment:id,effectiveAt:at,availableAt:at,bidLots:lots});
    await send(quote("partial",now+100,"1"));
    const residual=(await status()).portfolio.lots;
    assert.ok(BigInt(residual)>0n);
    await send({kind:"timer",id:"expire",availableAt:now+11000});
    assert.equal((await status()).pendingExitLots,"0");
    await send(quote("renew",now+100,"8"));
    assert.equal((await status()).pendingExitLots,residual);
    await send(quote("finish",now+100,"8"));
    assert.equal((await status()).portfolio.lots,"0");
    const sells=await audit.query("select count(distinct order_id)::int n from ta.fill where account_id=$1 and side=-1",[actor.accountId]);
    assert.equal(sells.rows[0].n,2);
});
