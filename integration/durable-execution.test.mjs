import {test} from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {admin} from "../db/scripts/admin.mjs";
import {createPaperFixture,createBacktestFixture,createFixtureAdmission,fencedDecisionStore} from "../src/execution/offline.ts";
import {createOperationalStore,createRiskStore} from "../src/storage/operationalStore.ts";
import {createStrategyRun} from "../src/strategy/runner.ts";
import {compile,fixture,vector} from "../tests/fixtures/cr01-evaluation.mjs";
import {facts,policy,uuid,hash,botA} from "../tests/fixtures/risk-slice.mjs";

let serial=200;
async function setup(t,mode="PAPER",reply="lost-ack") {
    const id=serial++;
    const principal={tenantId:uuid(1),accountId:uuid(id),memberId:uuid(2)};
    const scope={tenantId:principal.tenantId,accountId:principal.accountId,botId:botA,runId:uuid(297),mode};
    const root=mode==="PAPER"?createPaperFixture:createBacktestFixture;
    const accesses=[];
    const workerEnv=new Proxy(process.env,{get(values,key){
        accesses.push(key);
        if (!["B03_HOST","B03_PORT","B08_"+mode+"_PASSWORD"].includes(key)) throw Error("Unexpected credential lookup");
        return values[key];
    }});
    const runtime=root(workerEnv,"recording-fixture",reply);
    const admission=createFixtureAdmission(mode,process.env,"recording-fixture");
    const db=runtime.db,a=await admin("ta_"+mode.toLowerCase()),op=createOperationalStore(mode,process.env);
    const risk=createRiskStore(mode,process.env);
    const ledger=()=>risk.transaction(principal,tx=>tx.risk.ledger());
    t.after(()=>Promise.all([runtime.close(),admission.close(),risk.close(),a.end(),op.close()]));
    const work=fn=>db.transaction(principal,fn);
    const input=fixture(100),cut=input.cut.closesAt,run=createStrategyRun(compile(),scope);
    const {decision}=run.evaluate(input,null);
    const stamp={availableAt:cut,validUntil:cut+5000};
    const limits=policy({stamp,maxLots:"2"});
    const snapshot=facts({scope,version:"1",authorization:stamp,position:stamp,quote:stamp});
    Object.assign(snapshot.valuation,stamp);Object.assign(snapshot.terms,stamp,{stressExit:"6000"});
    const sql=(q,params=[])=>a.query(q,params);
    await sql("insert into ta.family values('b08-family','offline only') on conflict do nothing");
    await sql("insert into ta.strategy_version values($1,'b08-family','1',$2,'{}') on conflict do nothing",[uuid(289),hash("cr01")]);
    await sql("insert into ta.strategy_config values($1,$2,$3,'{}',$4) on conflict do nothing",[scope.tenantId,uuid(290),uuid(289),decision.configHash]);
    await sql("insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state) values($1,$2,$3,'fixture',$4,'netted','USD','ready')",
        [scope.tenantId,scope.accountId,mode,hash(id)]);
    await sql("insert into ta.account_grant values($1,$2,$3)",[scope.tenantId,scope.accountId,principal.memberId]);
    await sql("insert into ta.bot(tenant_id,account_id,bot_id,config_id,spec_id,desired,runtime,revision) values($1,$2,$3,$4,$5,'running','running',1)",
        [scope.tenantId,scope.accountId,botA,uuid(290),snapshot.specId]);
    await sql("insert into ta.risk_policy values($1,$2,$3,1,$4,to_timestamp(0),1000,1000,1)",
        [scope.tenantId,scope.accountId,limits.id,limits]);
    // Independent test files can cause PostgreSQL predicate-lock aborts even
    // on separate fixture accounts. Retry only a confirmed whole-transaction
    // abort, preserving the deposit key. Never replay an ambiguous COMMIT.
    for (let attempt=0;;attempt++) {
        try {
            await op.transaction(principal,tx=>tx.postJournal("seed",
                [{book:"available",ccy:"USD",delta:"100"},{book:"external",ccy:"USD",delta:"-100"}]));
            break;
        } catch (error) {
            if (attempt>=3 || !["40001","40P01"].includes(error.code)) throw error;
        }
    }
    const store=await fencedDecisionStore(db,principal,scope,uuid(250));
    const target={kind:"strategy",scope,decision};
    const admit=()=>admission.admit(principal,"entry",snapshot,limits,target,cut);
    const lease=()=>work(tx=>tx.claim(null,uuid(251)));
    const balances=async()=>{
        const {rows}=await sql("select book,trim_scale(sum(delta))::text qty from ta.posting where account_id=$1 group by book",[scope.accountId]);
        return Object.fromEntries(rows.map(r=>[r.book,r.qty]));
    };
    const expireLease=()=>sql("update ta.b08_work set lease_until=clock_timestamp()-interval '1 second' where account_id=$1",[scope.accountId]);
    return {principal,scope,mode,root,runtime,work,db,run,store,input,decision,cut,admit,lease,balances,sql,expireLease,snapshot,limits,target,ledger,risk,accesses};
}

test("atomic B06/B07 binding, CAS, D05 duplicate intent, stale fence and expiry",async t=>{
    const f=await setup(t);
    await assert.rejects(f.admit()); // Missing causal decision rolls back the risk journal too.
    assert.deepEqual(await f.balances(),{available:"100",external:"-100"});
    const other=createStrategyRun(compile({ttlMs:950}),f.scope);
    await assert.rejects(other.commit(f.input,f.store),/config mismatch/);
    assert.equal((await f.run.commit(f.input,f.store)).kind,"committed");
    assert.equal((await f.run.commit(f.input,f.store)).kind,"duplicate");
    const [first,concurrent]=await Promise.all([f.admit(),f.admit()]);
    assert.deepEqual(concurrent,first);
    assert.deepEqual(await f.admit(),first);
    const expected=vector("execution-dedup-decision-and-intent").expected;
    assert.equal(Number((await f.balances()).reserved),Number(expected.heldCash));
    const claims=await Promise.allSettled([f.lease(),f.lease()]);
    const leases=claims.filter(x=>x.status==="fulfilled" && x.value).map(x=>x.value);
    assert.equal(leases.length,1);
    await f.expireLease();
    const current=await f.lease();
    await assert.rejects(f.runtime.dispatch(f.principal,leases[0],f.cut),/STALE_EPOCH/);
    assert.equal(await f.runtime.dispatch(f.principal,current,f.cut+1000),vector("execution-expired-after-approval").expected.state);
    assert.equal(f.runtime.recordedSubmissions().length,0);
    assert.equal((await f.balances()).available,"100");
    assert.deepEqual((await f.ledger()).staged,[]);
    assert.equal(await f.lease(),null);
});

test("lost ACK, crash/takeover, reconciliation, immutable execution observations",async t=>{
    for (const crash of [false,true]) {
        const f=await setup(t,crash?"BACKTEST":"PAPER");
        await f.run.commit(f.input,f.store);
        const {orderId}=await f.admit(),lease=await f.lease();
        if (crash) assert.equal((await f.work(tx=>tx.prepare(lease,f.cut))).action,"send");
        else assert.equal(await f.runtime.dispatch(f.principal,lease,f.cut),"unknown");
        await f.expireLease();
        const restarted=f.root(process.env,"recording-fixture","ack");
        t.after(()=>restarted.close());
        const newLease=await restarted.db.transaction(f.principal,tx=>tx.claim(null,uuid(254)));
        assert.equal(await restarted.dispatch(f.principal,newLease,f.cut+30),vector("execution-lost-ack-restart").expected.state);
        assert.equal(restarted.recordedSubmissions().length,0);
        assert.equal(f.runtime.recordedSubmissions().length,crash?0:1);
        const base={clientId:"sim-"+orderId,mode:f.mode,specId:f.snapshot.specId};
        const observe=fact=>f.work(tx=>tx.observe(orderId,{...base,...fact}));
        await assert.rejects(observe({eventId:"x",kind:"ack",mode:"LIVE"}),/uncorrelated/);
        await assert.rejects(observe({eventId:"x",kind:"ack",extra:"fixture"}),/unexpected/);
        await observe({eventId:"ack",kind:"ack"});
        const fact={eventId:"execution-1",kind:"execution",executionId:"E1",occurredAt:f.cut+1,price:"9999.99",lots:"1"};
        await observe(fact);await observe(fact);await observe({...fact,eventId:"other-receipt"});
        assert.equal(await observe({...fact,price:"9999.98"}),"unknown");
        assert.equal(await observe({eventId:"contradiction",kind:"definitive_rejection"}),"unknown");
        const counts=await f.sql("select (select count(*)::int from ta.b08_execution_fact where account_id=$1) facts,(select count(*)::int from ta.fill where account_id=$1) fills",[f.scope.accountId]);
        assert.deepEqual(counts.rows[0],{facts:1,fills:0});
        assert.equal((await f.balances()).reserved,"20");
    }
});

test("pause/resume fences ready entries; paused reconciliation retains uncertain holds",async t=>{
    for (const sent of [false,true]) {
        const f=await setup(t);
        await f.run.commit(f.input,f.store);await f.admit();
        const lease=await f.lease();
        if (sent) await f.runtime.dispatch(f.principal,lease,f.cut);
        await f.sql("update ta.account set state='paused' where account_id=$1",[f.scope.accountId]);
        if (!sent) await f.sql("update ta.account set state='ready' where account_id=$1",[f.scope.accountId]);
        const status=await f.runtime.dispatch(f.principal,lease,f.cut);
        assert.equal(status,sent?vector("execution-pause-after-dispatch").expected.state:"canceled");
        assert.equal((await f.balances()).reserved,sent?"20":"0");
    }
});

test("definitive reject releases once; authority, decision-conflict and mode boundaries",async t=>{
    const f=await setup(t,"PAPER","reject");
    const old=f.store;
    await f.sql("update ta.risk_stream set expires_at=clock_timestamp() where account_id=$1",[f.scope.accountId]);
    const fresh=await fencedDecisionStore(f.db,f.principal,f.scope,uuid(257));
    await assert.rejects(f.run.commit(f.input,old),/STALE_EPOCH/);
    await f.run.commit(f.input,fresh);
    const {orderId}=await f.admit();
    await assert.rejects(f.db.transaction({...f.principal,memberId:uuid(6)},tx=>tx.claim(orderId,uuid(259))));
    const lease=await f.lease();
    assert.equal(await f.runtime.dispatch(f.principal,lease,f.cut),"rejected");
    assert.equal((await f.balances()).available,"100");
    const observed={mode:f.mode,clientId:"sim-"+orderId,specId:f.snapshot.specId,kind:"definitive_rejection",eventId:"submit"};
    assert.equal(await f.work(tx=>tx.observe(orderId,observed)),"rejected");
    assert.equal(await f.work(tx=>tx.observe(orderId,{...observed,eventId:"late",kind:"ack"})),"unknown");
    assert.ok((await f.ledger()).entryLatched);
    const changed=structuredClone(f.input);changed.entitled=false;
    assert.equal((await f.run.commit(changed,fresh)).kind,"conflict");
    const privilege=await f.sql("select has_function_privilege('ta_paper_execution','ta.b07_record(text,text,jsonb)','execute') as risk,has_function_privilege('ta_paper_risk','ta.b08_prepare(uuid,uuid,bigint,bigint)','execute') as dispatch");
    assert.deepEqual(privilege.rows[0],{risk:false,dispatch:false});
    const mismatch=new pg.Client({host:"127.0.0.1",port:Number(process.env.B03_PORT),database:"ta_backtest",
        user:"ta_paper_execution",password:process.env.B08_PAPER_PASSWORD});
    await assert.rejects(mismatch.connect(),{code:"42501"});await mismatch.end();
    assert.throws(()=>createPaperFixture(process.env,"LIVE","ack"),/Explicit recording/);
});

test("existing current hold binds once; stale or legacy approval stays staged",async t=>{
    const {stageRisk}=await import("../src/risk/admission.ts");
    for (const scenario of ["current","expired","superseded","legacy"]) {
        const f=await setup(t);
        await f.run.commit(f.input,f.store);
        const row=await stageRisk(f.risk,f.principal,"staged",f.snapshot,f.limits,[f.target],f.cut);
        if (scenario==="legacy") {
            // Recreate a pre-007 approval from its original B07 envelope in an
            // independent account transaction. Immutable records stay untouched.
            const old=await setup(t);
            const {evaluateRisk}=await import("../src/risk/guardian.ts");
            const r=await old.risk.transaction(old.principal,async tx=>{
                const res=evaluateRisk(old.snapshot,old.limits,await tx.risk.ledger(),[old.target],old.cut);
                return tx.risk.record("legacy",hash("legacy"),res);
            });
            await assert.rejects(old.risk.transaction(old.principal,tx=>tx.bind(r.riskDecisionId,old.cut)),/not dispatchable/);
            assert.equal((await old.balances()).reserved,"20");
            continue;
        }
        if (scenario==="superseded") await f.sql("update ta.bot set revision=revision+1 where account_id=$1",[f.scope.accountId]);
        const bind=()=>f.risk.transaction(f.principal,tx=>tx.bind(row.riskDecisionId,f.cut+(scenario==="expired"?1000:0)));
        if (scenario==="current") assert.equal(await bind(),await bind());
        else await assert.rejects(bind(),/not dispatchable/);
        assert.equal((await f.balances()).reserved,"20");
    }
});

test("positive PAPER ACK uses only loopback database sockets and fixture bindings",async t=>{
    const {Socket}=await import("node:net");
    const connect=Socket.prototype.connect;
    let externalCalls=0;
    t.mock.method(Socket.prototype,"connect",function(...args) {
        const options=Array.isArray(args[0])?args[0][0]:args[0];
        const host=typeof options==="object"?options.host:args[1];
        if (host!=="127.0.0.1") {externalCalls++;throw Error("Unexpected transport");}
        return connect.apply(this,args);
    });
    const f=await setup(t,"PAPER","ack");
    await f.run.commit(f.input,f.store);
    await f.admit();
    assert.equal(await f.runtime.dispatch(f.principal,await f.lease(),f.cut),"open");
    assert.equal(f.runtime.recordedSubmissions().length,1);
    assert.equal(externalCalls,vector("ENV-PAPER").expected.externalRequests);
    assert.deepEqual(new Set(f.accesses),new Set(["B03_HOST","B03_PORT","B08_PAPER_PASSWORD"]));
    assert.equal((await f.balances()).reserved,"20");
});
