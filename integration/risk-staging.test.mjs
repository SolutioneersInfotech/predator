import {test} from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {admin} from "../db/scripts/admin.mjs";
import {createOperationalStore,createRiskStore} from "../src/storage/operationalStore.ts";
import {stageRisk} from "../src/risk/admission.ts";
import {evaluateRisk} from "../src/risk/guardian.ts";
import {scope,facts,policy,target,protection,botA,botB,now,hash,uuid} from "../tests/fixtures/risk-slice.mjs";

const principal={tenantId:scope.tenantId,accountId:scope.accountId,memberId:uuid(2)};
const spec="a0500000-0000-4000-8000-000000000002";
const strategy=uuid(93),config=uuid(94);

async function seed(auditor) {
    await auditor.query("insert into ta.family values('b07-fixture','B07 disposable fixture')");
    await auditor.query("insert into ta.strategy_version values($1,'b07-fixture','1',$2,'{}')",[strategy,hash("synthetic code")]);
    await auditor.query("insert into ta.strategy_config values($1,$2,$3,'{}',$4)",
        [scope.tenantId,config,strategy,hash("synthetic config")]);
    await auditor.query(`insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state)
        values($1,$2,'PAPER','fixture',$3,'netted','USD','ready')`,[scope.tenantId,scope.accountId,hash("B07 scope")]);
    await auditor.query("insert into ta.account_grant values($1,$2,$3)",[scope.tenantId,scope.accountId,principal.memberId]);
    for (const bot of [botA,botB]) await auditor.query(`insert into ta.bot
        (tenant_id,account_id,bot_id,config_id,spec_id,desired,runtime,revision)
        values($1,$2,$3,$4,$5,'stopped','stopped',1)`,[scope.tenantId,scope.accountId,bot,config,spec]);
}

test("concurrent PostgreSQL staging conserves settled cash, preserves holds and fences dispatch",async t=>{
    const auditor=await admin("ta_paper");
    const operational=createOperationalStore("PAPER",process.env);
    const db=createRiskStore("PAPER",process.env);
    t.after(()=>Promise.all([auditor.end(),operational.close(),db.close()]));
    await seed(auditor);
    const read=()=>db.transaction(principal,tx=>tx.risk.ledger());
    const fund=(key,amount)=>operational.transaction(principal,tx=>tx.postJournal(key,
        [{book:"available",ccy:"USD",delta:amount},{book:"external",ccy:"USD",delta:"-"+amount}]));
    await fund("b07-funding","100");
    const a=target(botA,"8"),b=target(botB,"8",2);
    const stage=(key,snapshot,demands,limits=policy())=>stageRisk(db,principal,key,snapshot,limits,demands,now);
    const start=facts({version:(await read()).version});
    const concurrent=await Promise.allSettled([stage("a",start,[a]),stage("b",start,[b])]);
    assert.equal(concurrent.filter(x=>x.status==="fulfilled").length,1,
        concurrent.filter(x=>x.status==="rejected").map(x=>`${x.reason.code}: ${x.reason.message}`).join(", "));
    assert.match(concurrent.find(x=>x.status==="rejected").reason.message,/version changed/);
    const wonA=concurrent[0].status==="fulfilled";
    const winner=concurrent[wonA?0:1].value;
    assert.equal(winner.allocations[0].granted,"8");
    const same=await Promise.all([stage(wonA?"a":"b",start,[wonA?a:b]),stage(wonA?"a":"b",start,[wonA?a:b])]);
    assert.deepEqual(same,[winner,winner]);
    assert.equal((await read()).cashUSD,"20");
    await assert.rejects(stage(wonA?"a":"b",start,[target(wonA?botA:botB,"9",3)]),/idempotency conflict/);
    const next=facts({version:(await read()).version});
    const second=await stage(wonA?"b":"a",next,[wonA?b:a]);
    assert.equal(second.allocations[0].granted,"2");
    assert.equal((await read()).cashUSD,"0");

    const check=async()=>{
        const {rows:[row]}=await auditor.query(`select
            (select count(*)::int from ta.b07_decision where account_id=$1) as decisions,
            (select count(*)::int from ta.b07_hold where account_id=$1) as holds,
            (select coalesce(sum(delta),0)::text from ta.posting where account_id=$1 and book='reserved') as reserved,
            (select count(*)::int from ta.venue_order where account_id=$1) as orders,
            (select count(*)::int from ta.job where account_id=$1) as jobs`,[scope.accountId]);
        return row;
    };
    assert.deepEqual(await check(),{decisions:2,holds:2,reserved:"100",orders:0,jobs:0});

    await fund("b07-later-funding","100");
    const funded=await read();
    const refreshed=facts({version:funded.version});
    await assert.rejects(stage("duplicate-target-other-key",refreshed,[wonA?b:a]),/unique constraint/);
    assert.deepEqual(await read(),funded);
    const candidate=target(botA,"14",4);
    await assert.rejects(db.transaction(principal,async tx=>{
        const result=evaluateRisk(refreshed,policy(),await tx.risk.ledger(),[candidate],now);
        await tx.risk.record("rollback",hash("rollback"),result);
        throw Error("abort fixture");
    }),/abort fixture/);
    assert.deepEqual(await read(),funded);
    assert.deepEqual(await check(),{decisions:2,holds:2,reserved:"100",orders:0,jobs:0});

    const oversized=evaluateRisk(refreshed,policy(),{...funded,cashUSD:"1000"},[target(botA,"80",8)],now);
    assert.ok(Number(oversized.allocations[0].cashUSD)>100);
    await assert.rejects(db.transaction(principal,tx=>tx.risk.record("unfunded",hash("unfunded"),oversized)),
        /insufficient settled USD/);
    assert.deepEqual(await read(),funded);

    // Only immutable stored fills could justify an exit hold. A caller-side
    // lot number without a fill allocation cannot create one.
    const exitFacts={...refreshed,confirmedLots:"7",legs:[{botId:botA,lots:"7",grossBudget:"1000"},
        {botId:botB,lots:"0",grossBudget:"1000"}]};
    const withoutHolds=evaluateRisk(exitFacts,policy(),{...await read(),staged:[]},[protection(botA,"3")],now);
    assert.equal(withoutHolds.allocations[0].granted,"-3");
    await assert.rejects(db.transaction(principal,tx=>tx.risk.record("unbacked-direct",hash("unbacked"),withoutHolds)),
        /confirmed exit lots unavailable/);
    assert.deepEqual(await read(),funded);

    const breached=facts({version:(await read()).version});
    breached.valuation={...breached.valuation,equity:"900"};
    assert.equal((await stage("daily-breach",breached,[target(botA,"50",6)])).latch,"DAILY_LOSS_LIMIT");
    const paused=await read();
    assert.equal(paused.entryLatched,true);
    assert.equal(paused.cashUSD,"100");
    assert.equal((await stage("latched",facts({version:paused.version}),[target(botA,"50",7)])).reason,"ENTRY_PAUSED");

    const wrong={...principal,memberId:uuid(6)};
    await assert.rejects(db.transaction(wrong,tx=>tx.risk.ledger()),/account unavailable/);
    await assert.rejects(stageRisk(db,principal,"foreign",facts({scope:{...scope,accountId:uuid(7)}}),policy(),[a],now),
        /Unscoped/);
    await assert.rejects(stageRisk(db,principal,"mode",facts({scope:{...scope,mode:"BACKTEST"}}),policy(),[a],now),
        /Unscoped/);

    for (const [user,database,env,statement] of [
        ["ta_paper_app","ta_paper","B03_PAPER_PASSWORD","select ta.b07_ledger()"],
        ["ta_paper_risk","ta_paper","B07_PAPER_PASSWORD","select * from ta.b07_hold"],
        ["ta_paper_risk","ta_paper","B07_PAPER_PASSWORD",`select ta.post_journal('scope','[]'::jsonb)`],
        ["ta_paper_risk","ta_backtest","B07_PAPER_PASSWORD",null],
    ]) {
        const client=new pg.Client({host:"127.0.0.1",port:Number(process.env.B03_PORT),database,user,password:process.env[env]});
        if (!statement) await assert.rejects(client.connect(),{code:"42501"});
        else {
            await client.connect();
            await assert.rejects(client.query(statement),{code:"42501"});
        }
        await client.end();
    }
});
