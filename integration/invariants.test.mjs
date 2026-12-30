import {after, before, test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import pg from "pg";
import {admin} from "../db/scripts/admin.mjs";
import {createOperationalStore} from "../src/storage/operationalStore.ts";

const id=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
const principal={tenantId:id(1),memberId:id(2),accountId:id(3)};
const clientOptions={host:"127.0.0.1",port:Number(process.env.B03_PORT),database:"ta_backtest",
    user:"ta_backtest_app",password:process.env.B03_BACKTEST_PASSWORD,ssl:false};
const fund=[{book:"external",ccy:"USD",delta:"-1000"},{book:"available",ccy:"USD",delta:"1000"}];
let db,app,store;
before(async()=>{
    db=await admin("ta_backtest");
    app=new pg.Client(clientOptions);
    await app.connect();
    store=createOperationalStore("BACKTEST",process.env,1);
});
after(async()=>{await Promise.all([db?.end(),app?.end(),store?.close()]);});

test("mode login cannot connect to the other database or mutate authority/financial rows directly",async()=>{
    const foreign=new pg.Client({...clientOptions,database:"ta_paper"});
    try {await assert.rejects(foreign.connect(),{code:"42501"});} finally {await foreign.end();}
    for(const statement of ["delete from ta.posting","delete from ta.account_grant","update ta.account set next_event=1",
        "set role ta_backtest_writer","create table ta.unauthorized(i integer)","create temporary table unauthorized(i integer)"]) {
        await assert.rejects(app.query(statement),{code:"42501"});
    }
    assert.equal((await app.query("select account_id from ta.account")).rowCount,0);
    for(const [tenant,member,account,expected] of [[1,2,3,1],[5,6,7,1],[1,2,4,0],[5,2,7,0]]) {
        await app.query("begin");
        await app.query("select set_config('ta.tenant_id',$1,true),set_config('ta.member_id',$2,true),set_config('ta.account_id',$3,true)",
            [id(tenant),id(member),id(account)]);
        const {rows}=await app.query("select account_id from ta.account");
        assert.equal(rows.length,expected);
        if(expected) assert.equal(rows[0].account_id,id(account));
        await app.query("rollback");
        assert.equal((await app.query("select account_id from ta.account")).rowCount,0);
    }
});

test("serialized journal, audit, event and version share one commit and sequence",async()=>{
    const snapshot=async()=>(await db.query(`select next_event,version,
        (select count(*) from ta.outbox where tenant_id=$1 and account_id=$2) as events,
        (select count(*) from ta.audit where tenant_id=$1 and account_id=$2) as audits
        from ta.account where tenant_id=$1 and account_id=$2`,[id(1),id(3)])).rows[0];
    const before=await snapshot();
    await assert.rejects(store.transaction(principal,async tx=>{
        await tx.postJournal(randomUUID(),fund); throw Error("rollback fixture");
    }),/rollback fixture/);
    assert.deepEqual(await snapshot(),before);
    const key=randomUUID();
    const journal=await store.transaction(principal,tx=>tx.postJournal(key,fund));
    assert.equal(await store.transaction(principal,tx=>tx.postJournal(key,fund)),journal);
    const result=await snapshot();
    for(const field of Object.keys(before)) assert.equal(BigInt(result[field]),BigInt(before[field])+1n);
    const linked=await db.query(`select 1 from ta.outbox e join ta.audit a on
        (a.tenant_id,a.account_id,a.correlation_id)=(e.tenant_id,e.account_id,e.event_id)
        where e.payload->>'journalId'=$1 and e.seq=$2 and a.actor_ref=$3`,[journal,before.next_event,id(2)]);
    assert.equal(linked.rowCount,1);
    // A later balanced pair still cannot be added to a sealed journal.
    await assert.rejects(db.query(`insert into ta.posting(tenant_id,account_id,journal_id,line_no,book,ccy,delta)
        values($1,$2,$3,3,'available','USD',1),($1,$2,$3,4,'external','USD',-1)`,
        [id(1),id(3),journal]),{code:"23503"});
    await assert.rejects(db.query("delete from ta.journal where journal_id=$1",[journal]),/append-only/);
});

test("owner-path checks enforce per-currency balance and composite ownership at the database boundary",async()=>{
    const jid=randomUUID();
    await db.query("begin");
    try {
        await db.query(`insert into ta.journal(tenant_id,account_id,journal_id,source_key,kind,effective_at,recorded_at,request_hash)
            values($1,$2,$3,$4,'deposit',now(),now(),repeat('0',64))`,[id(1),id(3),jid,randomUUID()]);
        await db.query(`insert into ta.posting(tenant_id,account_id,journal_id,line_no,book,ccy,delta)
            values($1,$2,$3,1,'available','USD',1),($1,$2,$3,2,'external','B03UNIT',-1)`,[id(1),id(3),jid]);
        await assert.rejects(db.query("commit"),/unbalanced journal/);
    } finally {await db.query("rollback");}
    assert.equal((await db.query("select from ta.journal where journal_id=$1",[jid])).rowCount,0);
    await assert.rejects(db.query("insert into ta.account_grant values($1,$2,$3)",[id(1),id(7),id(2)]),{code:"23503"});
});
