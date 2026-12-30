import {test} from "node:test";
import assert from "node:assert/strict";
import {setup} from "./fixtures/ledger-account.mjs";
import {uuid,hash,facts,policy} from "../tests/fixtures/risk-slice.mjs";
import {createFixtureAdmission} from "../src/execution/offline.ts";

async function buy(f) {
    await f.run.commit(f.input,f.store);
    const {orderId}=await f.admit();
    const lease=await f.lease();
    await f.work(tx=>tx.prepare(lease,f.cut));
    return orderId;
}
function observation(f,orderId,key,lots,price,fee,at=f.cut+1) {
    return {mode:f.mode,clientId:"sim-"+orderId,specId:f.snapshot.specId,eventId:key,kind:"execution",
        executionId:key,lots:String(lots),price,occurredAt:at,feesComplete:true,fees:[{ccy:"USD",charge:fee}]};
}
const observe=(f,id,fact)=>f.work(tx=>tx.observe(id,fact));
const terminal=(f,id,ids,lots,state="filled")=>observe(f,id,{mode:f.mode,clientId:"sim-"+id,
    specId:f.snapshot.specId,eventId:"terminal-"+id,kind:"terminal",state,cumulativeLots:String(lots),
    executionIds:ids,feesComplete:true,quiesced:true});
function mark(f,price="12000") {return {specId:f.snapshot.specId,price,availableAt:f.cut,validUntil:f.cut+5000,provenance:"synthetic"};}
const project=(f,m=mark(f),at=f.cut+200)=>f.work(tx=>tx.projection(m,at));
async function exit(f,lots,key="exit") {
    const current=await project(f);
    const stamp={availableAt:f.cut,validUntil:f.cut+5000};
    const snapshot=structuredClone(f.snapshot);
    snapshot.version=current.accountVersion;snapshot.confirmedLots=current.lots;snapshot.entryPaused=true;
    snapshot.legs=[{botId:f.scope.botId,lots:current.lots,grossBudget:"1000"}];
    snapshot.valuation.equity="1000";
    const target={kind:"protective",scope:f.scope,id:hash(key),at:f.cut,expiresAt:f.cut+4000,maxCloseLots:String(lots)};
    const admission=createFixtureAdmission(f.mode,process.env,"recording-fixture");
    try {return await admission.admit(f.principal,key,snapshot,f.limits,target,f.cut+100);}
    finally {await admission.close();}
}

test("D05 PAPER recovery books confirmed fills, native fees, FIFO exit and equity exactly",async t=>{
    const f=await setup(t,"PAPER","ack",{maxLots:"3",entryCeiling:"12000"});
    const id=await buy(f);
    const first=observation(f,id,"p1",2,"10000","0.20");
    assert.equal(await observe(f,id,first),"accounted");
    const second=observation(f,id,"p2",1,"11000","0.11",f.cut+2);
    assert.equal(await observe(f,id,second),"accounted");
    assert.equal(await observe(f,id,{...second,fees:[{ccy:"USD",charge:"0.11"}],eventId:"p2-repeat"}),"duplicate");
    assert.equal((await project(f)).reservedUSD,"4.69");
    await terminal(f,id,["p1","p2"],3);
    const reduction=await exit(f,2);
    assert.ok(reduction.orderId);
    const lease=await f.lease();
    assert.equal((await f.work(tx=>tx.prepare(lease,f.cut+100))).action,"send");
    assert.equal(await observe(f,reduction.orderId,observation(f,reduction.orderId,"p3",2,"12000","0.24",f.cut+101)),"accounted");
    await terminal(f,reduction.orderId,["p3"],2);
    const p=await project(f);
    assert.deepEqual([p.cashUSD,p.reservedUSD,p.lots,p.basisUSD,p.realizedGrossUSD,p.feesUSD,p.unrealizedUSD,p.equityUSD],
        ["92.45","0","1","11","4","0.55","1","104.45"]);
    assert.equal((await project(f,null)).equityUSD,null);
    assert.equal((await project(f,mark(f),f.cut+5000)).valuation,"stale");
    const rows=await f.sql("select sum(delta)::text n from ta.posting where account_id=$1",[f.scope.accountId]);
    assert.equal(Number(rows.rows[0].n),0);
    const invalid=await f.sql(`select 'journal' defect from ta.posting where account_id=$1
        group by journal_id,ccy having sum(delta)<>0
        union all select 'allocation' from ta.fill f where account_id=$1
        and f.lots<>(select coalesce(sum(lots),0) from ta.fill_alloc a where (a.tenant_id,a.account_id,a.fill_id)=(f.tenant_id,f.account_id,f.fill_id))
        union all select 'fee' from ta.fill_fee f where account_id=$1
        and f.charge<>(select coalesce(sum(charge),0) from ta.fee_alloc a where (a.tenant_id,a.account_id,a.fill_id,a.ccy)=(f.tenant_id,f.account_id,f.fill_id,f.ccy))`,[f.scope.accountId]);
    assert.deepEqual(invalid.rows,[]);
    const matches=await f.sql("select trim_scale(sum(realized))::text n from ta.lot_match where account_id=$1",[f.scope.accountId]);
    assert.equal(matches.rows[0].n,"4");
});

test("transaction rollback, duplicate fills, cancel uncertainty and raw incomplete fees conserve holds",async t=>{
    const f=await setup(t,"BACKTEST","ack");
    const id=await buy(f),fact=observation(f,id,"partial",1,"9000","0");
    await assert.rejects(f.work(async tx=>{await tx.observe(id,fact);throw Error("rollback");}),/rollback/);
    assert.equal((await project(f)).lots,"0");
    const results=await Promise.allSettled([observe(f,id,fact),observe(f,id,fact)]);
    assert.ok(results.some(x=>x.status==="fulfilled"&&x.value==="accounted"));
    assert.equal(await observe(f,id,fact),"duplicate");
    await observe(f,id,{mode:f.mode,clientId:"sim-"+id,specId:f.snapshot.specId,eventId:"late-ack",kind:"ack"});
    assert.equal((await project(f)).lots,"1");
    await terminal(f,id,["partial"],1,"canceled");
    assert.equal((await project(f)).cashUSD,"91");
    assert.equal((await project(f)).reservedUSD,"0");
    await assert.rejects(f.risk.transaction(f.principal,tx=>tx.recover((results[0].value??"none"),"fixture only")));
    assert.equal(await observe(f,id,observation(f,id,"late",1,"9000","0",f.cut+3)),"quarantined");
    assert.equal((await project(f)).valuation,"incomplete");
});

test("concurrent protective exits cannot encumber more than owned free lots",async t=>{
    const f=await setup(t);
    const id=await buy(f);
    await observe(f,id,observation(f,id,"inventory",2,"10000","0"));
    await terminal(f,id,["inventory"],2);
    const requests=await Promise.allSettled([exit(f,2,"close-A"),exit(f,2,"close-B")]);
    assert.equal(requests.filter(x=>x.status==="fulfilled"&&x.value.orderId).length,1);
    const held=await f.sql("select sum(remaining)::text n from ta.reservation where account_id=$1 and kind='exit_lots'",[f.scope.accountId]);
    assert.equal(Number(held.rows[0].n),2);
});

test("restricted legacy stage recovery releases only unbound local obligations once",async t=>{
    const {stageRisk}=await import("../src/risk/admission.ts");
    const f=await setup(t);
    const row=await stageRisk(f.risk,f.principal,"orphan",f.snapshot,f.limits,[f.target],f.cut);
    assert.equal((await project(f)).reservedUSD,"20");
    await f.risk.transaction(f.principal,tx=>tx.recover(row.riskDecisionId,"verified no local intent"));
    const before=await project(f);
    await f.risk.transaction(f.principal,tx=>tx.recover(row.riskDecisionId,"verified no local intent"));
    assert.deepEqual(await project(f),before);
    assert.equal(before.reservedUSD,"0");
    await assert.rejects(f.risk.transaction(f.principal,tx=>tx.bind(row.riskDecisionId,f.cut)),/recovered/);
    await assert.rejects(f.db.transaction({...f.principal,memberId:uuid(6)},tx=>tx.projection(null,f.cut)));
});

test("pending fee/terminal evidence retains obligations until complete matched executions arrive",async t=>{
    const f=await setup(t);
    const id=await buy(f);
    const pending=observation(f,id,"pending",1,"10000","0");
    pending.feesComplete=false;delete pending.fees;
    assert.equal(await observe(f,id,pending),"quarantined");
    assert.equal(await terminal(f,id,[],0,"canceled"),"quarantined");
    assert.equal((await project(f)).reservedUSD,"20");
    assert.equal(await observe(f,id,observation(f,id,"pending",1,"10000","0")),"accounted");
    assert.equal(await terminal(f,id,["pending"],1,"canceled"),"canceled");
    assert.equal((await project(f)).cashUSD,"90");
    assert.equal((await project(f)).valuation,"fresh");
});

test("stale fees, chronology, price violations and event contradictions never spend or release holds",async t=>{
    for (const scenario of ["price","foreign-fee","changed-economic","event-reuse"]) {
        const f=await setup(t);
        const id=await buy(f),base=observation(f,id,"bad",1,"10000","0");
        if (scenario==="price") base.price="11000";
        if (scenario==="foreign-fee") base.fees=[{ccy:"BTC",charge:"0.01"}];
        if (scenario==="changed-economic") {
            const pending={...base,feesComplete:false};delete pending.fees;
            await observe(f,id,pending);base.lots="2";
        }
        if (scenario==="event-reuse") {
            await observe(f,id,{mode:f.mode,clientId:"sim-"+id,specId:f.snapshot.specId,eventId:"bad",kind:"inconclusive"});
            delete base.executionId;base.kind="definitive_rejection";delete base.feesComplete;delete base.fees;
            delete base.lots;delete base.price;delete base.occurredAt;
        }
        assert.equal(await observe(f,id,base),"quarantined");
        const before=await project(f);
        assert.equal(before.reservedUSD,"20");
        assert.equal(before.lots,"0");
        assert.equal(await observe(f,id,base),"quarantined");
        assert.deepEqual(await project(f),before);
    }
});

test("paused account allows policy-authorized bounded reduction and definitive rejection releases exit only",async t=>{
    const f=await setup(t);
    const id=await buy(f);
    await observe(f,id,observation(f,id,"owned",2,"10000","0"));
    await terminal(f,id,["owned"],2);
    await f.sql("update ta.account set state='paused' where account_id=$1",[f.scope.accountId]);
    const admitted=await exit(f,1);
    const l=await f.lease();
    assert.equal((await f.work(tx=>tx.prepare(l,f.cut+100))).action,"send");
    assert.equal(await observe(f,admitted.orderId,{mode:f.mode,clientId:"sim-"+admitted.orderId,specId:f.snapshot.specId,eventId:"reject",kind:"definitive_rejection"}),"rejected");
    assert.equal((await project(f)).lots,"2");
    assert.equal((await project(f)).cashUSD,"80");
    await assert.rejects(f.work(tx=>tx.prepare(l,f.cut+101)),/terminal work/);
});

test("D02 cumulative allocation and half-even settlement handle exact ties and bounded large integers",async t=>{
    const f=await setup(t);
    const calc=async(plan,awarded,n)=>(await f.sql("select ta.b08b_awards($1,$2,$3) v",[plan,awarded,n])).rows[0].v;
    assert.deepEqual(await calc({A:"2",B:"1"},{},3),{A:2,B:1});
    const first=await calc({A:"2",B:"1"},{},1);
    const second=await calc({A:"2",B:"1"},first,1);
    assert.deepEqual(first,{A:1});assert.deepEqual(second,{B:1});
    assert.deepEqual(await calc({A:"9000000000000000000",B:"9000000000000000000"},{},1),{A:1});
    const {rows}=await f.sql("select ta.b08b_money(0.005)::text a,ta.b08b_money(0.015)::text b,ta.b08b_money(-0.015)::text c");
    assert.deepEqual(rows[0],{a:"0",b:"0.02",c:"-0.02"});
});

test("raw observation after a booked partial can acquire complete fees without losing its identity",async t=>{
    const f=await setup(t);
    const id=await buy(f);
    await observe(f,id,observation(f,id,"one",1,"10000","0"));
    const raw=observation(f,id,"two",1,"10000","0",f.cut+2);
    delete raw.feesComplete;delete raw.fees;
    assert.equal(await observe(f,id,raw),"quarantined");
    assert.equal((await project(f)).valuation,"incomplete");
    assert.equal(await observe(f,id,observation(f,id,"two",1,"10000","0",f.cut+2)),"accounted");
    assert.equal(await terminal(f,id,["one","two"],2),"filled");
    assert.equal(await observe(f,id,raw),"duplicate");
    assert.equal((await project(f)).basisUSD,"20");
    assert.equal((await project(f,mark(f),f.cut+1)).valuation,"incomplete");
});

// Synthetic multi-child plan seeding exercises the downstream accounting routine.
// Public B08 admission currently creates one child. Group admission stays gated.
async function groupOrder(f,price="110000",lots=3) {
    await f.run.commit(f.input,f.store);
    const {orderId:old}=await f.admit();
    const oldLease=await f.lease();
    await f.work(tx=>tx.prepare(oldLease,f.cut+1000)); // verified unsent expiry, releases initial reserve
    const id=uuid(700+Number(f.scope.accountId.slice(-3)));
    const rid=uuid(1700+Number(f.scope.accountId.slice(-3)));
    const botB=uuid(92),childA=uuid(7100),childB=uuid(7101);
    await f.sql("insert into ta.bot select display_name,tenant_id,account_id,$2,config_id,spec_id,desired,runtime,revision from ta.bot where account_id=$1 and bot_id=$3",
        [f.scope.accountId,botB,f.scope.botId]);
    await f.sql(`insert into ta.risk_decision select tenant_id,account_id,$2,'group-seed',payload_hash,policy_id,account_version,
        allowed,reason,snapshot_hash,decided_at from ta.risk_decision where account_id=$1`,[f.scope.accountId,rid]);
    const terms={profile:"b08.synthetic-buy.1",mode:f.mode,memberId:f.principal.memberId,clientId:"sim-"+id,
        specId:f.snapshot.specId,specRevision:1,side:"buy",lots:String(lots),cashUSD:String(lots*Number(price)*.001),
        entryCeiling:price,until:f.cut+4000};
    await f.sql("insert into ta.intent values($1,$2,$3,$4,true,$5,1,$6,'net',false,$7,to_timestamp($8/1000.0))",
        [f.scope.tenantId,f.scope.accountId,id,rid,f.snapshot.specId,lots,terms,f.cut]);
    await f.sql("insert into ta.child_plan values($1,$2,$3,$4,$5,null,2),($1,$2,$3,$6,$7,null,1)",
        [f.scope.tenantId,f.scope.accountId,id,childA,f.scope.botId,childB,botB]);
    // One funded reservation owns the parent hold. Per-child fill allocations
    // and quantities are independently conserved by the production routine.
    await f.sql("insert into ta.reservation values($1,$2,$3,$3,'cash','USD',$4::numeric,$4::numeric,$5)",
        [f.scope.tenantId,f.scope.accountId,id,terms.cashUSD,childA]);
    await f.sql("insert into ta.venue_order values($1,$2,$3,$3,$4,$5,null,'submitting',1,clock_timestamp())",
        [f.scope.tenantId,f.scope.accountId,id,f.snapshot.specId,terms.clientId]);
    await f.sql("insert into ta.b08_work(tenant_id,account_id,order_id,lane,last_cut,submit_cut) values($1,$2,$3,'reconcile',$4,$4)",
        [f.scope.tenantId,f.scope.accountId,id,f.cut]);
    const jid=uuid(2700+Number(f.scope.accountId.slice(-3)));
    await f.sql("begin");
    try {
        await f.sql("insert into ta.journal(tenant_id,account_id,journal_id,source_key,kind,effective_at,recorded_at,request_hash) values($1,$2,$3,'group-seed','reserve',clock_timestamp(),clock_timestamp(),$4)",
            [f.scope.tenantId,f.scope.accountId,jid,hash("group-seed")]);
        await f.sql("insert into ta.posting(tenant_id,account_id,journal_id,line_no,book,ccy,delta) values($1,$2,$3,1,'available','USD',-$4::numeric),($1,$2,$3,2,'reserved','USD',$4::numeric)",
            [f.scope.tenantId,f.scope.accountId,jid,terms.cashUSD]);
        await f.sql("commit");
    } catch(e) {await f.sql("rollback");throw e;}
    return id;
}

test("D05 multi-child fee and rebate vectors conserve native cents through actual fill rows",async t=>{
    for (const rebate of [false,true]) {
        const f=await setup(t,"PAPER","ack",{maxLots:"3",entryCeiling:"110000",deposit:"1000"});
        const id=await groupOrder(f);
        if (rebate) {
            await observe(f,id,observation(f,id,"rebate",3,"100000","-0.05"));
        } else {
            await observe(f,id,observation(f,id,"f1",2,"100000","0.01"));
            await observe(f,id,observation(f,id,"f2",1,"102000","0.02",f.cut+2));
        }
        const {rows}=await f.sql(`select cp.bot_id,trim_scale(sum(a.charge))::text charge from ta.fee_alloc a
            join ta.fill_alloc fa using(tenant_id,account_id,fill_id,slice_id)
            join ta.child_plan cp using(tenant_id,account_id,intent_id,child_id)
            where a.account_id=$1 group by cp.bot_id order by cp.bot_id`,[f.scope.accountId]);
        assert.deepEqual(rows.map(r=>r.charge),rebate?["-0.03","-0.02"]:["0.03","0"]);
        if (!rebate) {
            await terminal(f,id,["f1","f2"],3);
            const p=await project(f,mark(f,"105000"));
            assert.equal(p.cashUSD,"697.97");assert.equal(p.basisUSD,"302");assert.equal(p.unrealizedUSD,"13");
        }
    }
});

test("parent sub-cent settlement and FIFO basis remain invariant across fill/close batching",async t=>{
    for (const split of [false,true]) for (const openingSplit of [false,true]) {
        const f=await setup(t,"PAPER","ack",{maxLots:"3"});
        // Three .001 lots at 3.33 quote settle to one cent total.
        const id=await buy(f);
        // Default maxLots3 and target20 gives 3; total raw .00999.
        if (openingSplit) {
            for (let n=1;n<=3;n++) await observe(f,id,observation(f,id,"tiny"+n,1,"3.33","0",f.cut+n));
        } else await observe(f,id,observation(f,id,"tiny",3,"3.33","0"));
        await terminal(f,id,openingSplit?["tiny1","tiny2","tiny3"]:["tiny"],3);
        assert.equal((await project(f)).basisUSD,"0.01");
        const admitted=await exit(f,2);
        await f.work(async tx=>tx.prepare(await tx.claim(admitted.orderId,uuid(299)),f.cut+100));
        if (split) {
            await observe(f,admitted.orderId,observation(f,admitted.orderId,"close1",1,"10","0",f.cut+101));
            await observe(f,admitted.orderId,observation(f,admitted.orderId,"close2",1,"10","0",f.cut+102));
        } else await observe(f,admitted.orderId,observation(f,admitted.orderId,"close",2,"10","0",f.cut+101));
        // Exercise both opening batchings against both close batchings.
        // The remaining FIFO basis must agree in all four runs.
        const p=await project(f,mark(f,"10"));
        assert.equal(p.lots,"1");
        const sum=await f.sql("select trim_scale(sum(remaining_basis))::text v from ta.open_lot where account_id=$1",[f.scope.accountId]);
        assert.equal(p.basisUSD,sum.rows[0].v);
        assert.equal(p.basisUSD,"0");
    }
});

test("rejected sub-cent execution cannot create inventory after its hold was released",async t=>{
    const f=await setup(t,"PAPER","reject");
    await f.run.commit(f.input,f.store);
    const {orderId}=await f.admit();
    assert.equal(await f.runtime.dispatch(f.principal,await f.lease(),f.cut),"rejected");
    assert.equal(await observe(f,orderId,observation(f,orderId,"after-rejection",1,"0.01","0")),"quarantined");
    const p=await project(f);
    assert.equal(p.lots,"0");assert.equal(p.cashUSD,"100");assert.equal(p.valuation,"incomplete");
});

test("a bot cannot close another bot's confirmed inventory using caller-supplied attribution",async t=>{
    const f=await setup(t);
    const id=await buy(f);
    await observe(f,id,observation(f,id,"owner",2,"10000","0"));await terminal(f,id,["owner"],2);
    const botB=uuid(92);
    await f.sql("insert into ta.bot select display_name,tenant_id,account_id,$2,config_id,spec_id,desired,runtime,revision from ta.bot where account_id=$1 and bot_id=$3",
        [f.scope.accountId,botB,f.scope.botId]);
    const p=await project(f),snapshot=structuredClone(f.snapshot);
    snapshot.version=p.accountVersion;snapshot.confirmedLots="2";
    snapshot.legs=[{botId:botB,lots:"2",grossBudget:"1000"}];
    const target={kind:"protective",scope:{...f.scope,botId:botB},id:hash("wrong-bot"),at:f.cut,expiresAt:f.cut+4000,maxCloseLots:"1"};
    const admission=createFixtureAdmission(f.mode,process.env,"recording-fixture");
    try {await assert.rejects(admission.admit(f.principal,"wrong-bot",snapshot,f.limits,target,f.cut+100),/confirmed exit lots unavailable/);}
    finally {await admission.close();}
    assert.equal((await project(f)).lots,"2");
});
