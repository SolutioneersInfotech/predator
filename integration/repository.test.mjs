import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { admin } from "../db/scripts/admin.mjs";
import { createOperationalStore } from "../src/storage/operationalStore.ts";

const uuid = n => "00000000-0000-4000-8000-" + String(n).padStart(12,"0");
const scope = { tenantId:uuid(1), memberId:uuid(2), accountId:uuid(3) };
const deposit = (delta, ccy = "USD") => [
    {book:"available",ccy,delta}, {book:"external",ccy,delta:"-"+delta}
];
const fixture = JSON.parse(readFileSync(new URL("../docs/codex-evidence/03-design/D05-golden-vectors.json",import.meta.url)))
    .vectors.find(vector => vector.id === "sim-paper-ledger-recovery");
let db, single, auditor;
before(async () => {
    db = createOperationalStore("PAPER",process.env);
    single = createOperationalStore("PAPER",process.env,1);
    auditor = await admin("ta_paper");
});
after(async () => {await Promise.all([db?.close(),single?.close(),auditor?.end()]);});

async function countJournals(key) {
    const {rows}=await auditor.query("select count(*)::int as n from ta.journal where tenant_id=$1 and account_id=$2 and source_key=$3",
                                     [scope.tenantId,scope.accountId,key]);
    return rows[0].n;
}

// Retry only known serialization aborts, with the identical idempotent request.
async function depositWithRetry(key, lines) {
    for (let attempt=0; ; attempt++) {
        try { return await db.transaction(scope,tx=>tx.postJournal(key,lines)); }
        catch (err) {
            if (!["40001","40P01"].includes(err.code) || attempt>=8) throw err;
        }
    }
}

test("validated loopback binding rejects unsupported modes and pool limits", () => {
    for (const mode of ["LIVE","SANDBOX","unknown"]) assert.throws(()=>createOperationalStore(mode,process.env));
    assert.throws(()=>createOperationalStore("PAPER",{...process.env,B03_HOST:"example.invalid"}));
    assert.throws(()=>createOperationalStore("PAPER",{...process.env,B03_PORT:"65432junk"}));
    assert.throws(()=>createOperationalStore("PAPER",{...process.env,B03_PAPER_PASSWORD:""}));
    assert.throws(()=>createOperationalStore("PAPER",process.env,9));
});

test("idempotent synthetic deposit survives concurrent replay, decimal spelling and mismatched retry", async () => {
    // Use the synthetic funding amount of D05's recovery vector with the slice's USD fixture.
    const key=randomUUID(), lines=deposit(fixture.inputs.deposit);
    const ids=await Promise.all(Array.from({length:4},()=>depositWithRetry(key,lines)));
    assert.equal(new Set(ids).size,1);
    assert.equal(await depositWithRetry(key,deposit("100.0")),ids[0]);
    await assert.rejects(depositWithRetry(key,deposit("101")));
    assert.equal(await countJournals(key),1);
    const {rows}=await auditor.query(`select count(*)::int as n,sum(delta)::text as net
        from ta.posting where journal_id=$1 group by ccy`,[ids[0]]);
    assert.equal(rows[0].n,2);
    assert.match(rows[0].net,/^0(?:\.0+)?$/);
});

test("18-place precision survives Postgres; off-grid and numeric inputs leave no journal", async () => {
    const tiny="0.000000000000000001", key=randomUUID();
    const id=await depositWithRetry(key,deposit(tiny,"B03UNIT"));
    const {rows}=await auditor.query("select delta::text from ta.posting where journal_id=$1 and book='available'",[id]);
    assert.equal(rows[0].delta,tiny);
    for(const bad of [deposit("0.001"),deposit(tiny+"1","B03UNIT"),deposit(0.25)]) {
        const rejected=randomUUID();
        await assert.rejects(db.transaction(scope,tx=>tx.postJournal(rejected,bad)));
        assert.equal(await countJournals(rejected),0);
    }
});

test("callback failure rolls back its receipts, expired handles and foreign account grants fail", async () => {
    let escaped;
    const key=randomUUID();
    await assert.rejects(single.transaction(scope,async tx=>{
        escaped=tx;
        await tx.postJournal(key,deposit("1"));
        throw Error("fixture abort");
    }), /fixture abort/);
    assert.equal(await countJournals(key),0);
    assert.throws(()=>escaped.enqueue("test",key),/scope closed/);
    for (const denied of [{...scope,accountId:uuid(4)}, {...scope,tenantId:uuid(5)}, {...scope,memberId:randomUUID()}]) {
        let entered=false;
        await assert.rejects(single.transaction(denied,async()=>{entered=true;}));
        assert.equal(entered,false);
    }
    const floating=randomUUID();
    await assert.rejects(single.transaction(scope,async tx=>{void tx.postJournal(floating,deposit("1"));}),
        /Incomplete transaction work/);
    assert.equal(await countJournals(floating),0);
    await single.transaction(scope,tx=>tx.postJournal(key,deposit("1")));
    assert.equal(await countJournals(key),1);
});

test("account row serializes transactions on independent connections", async () => {
    let release, entered;
    const acquired=new Promise(resolve=>{entered=resolve;});
    const hold=new Promise(resolve=>{release=resolve;});
    const first=db.transaction(scope,async()=>{entered();await hold;});
    await acquired;
    let secondEntered=false;
    const second=db.transaction(scope,async()=>{secondEntered=true;});
    try {
        let waiting=false;
        for(let i=0;i<50 && !waiting;i++) {
            const {rows}=await auditor.query(`select exists(select from pg_stat_activity where
                datname=current_database() and usename='ta_paper_app' and wait_event_type='Lock'
                and query='select ta.lock_account()') as waiting`);
            waiting=rows[0].waiting;
            if(!waiting) await delay(20);
        }
        assert.equal(waiting,true);
        assert.equal(secondEntered,false);
    } finally {release();await Promise.all([first,second]);}
    assert.equal(secondEntered,true);
});

test("durable lease survives store restart; stale holder and epoch cannot complete", async () => {
    const lane=randomUUID(), key=randomUUID();
    const initial=createOperationalStore("PAPER",process.env,1);
    let first;
    try {
        const job=await initial.transaction(scope,tx=>tx.enqueue(lane,key));
        first=await initial.transaction(scope,tx=>tx.claim(lane,randomUUID(),1));
        assert.equal(first.jobId,job);
    } finally {await initial.close();}
    assert.equal(await db.transaction(scope,tx=>tx.claim(lane,randomUUID(),30)),null);
    await auditor.query("select pg_sleep(1.05)");
    const next=await db.transaction(scope,tx=>tx.claim(lane,randomUUID(),30));
    assert.equal(next.jobId,first.jobId);
    assert.ok(BigInt(next.epoch)>BigInt(first.epoch));
    for(const stale of [first,{...next,holder:first.holder},{...next,epoch:first.epoch}]) {
        await assert.rejects(db.transaction(scope,tx=>tx.complete(stale)));
    }
    const rejectedEffect=randomUUID();
    await assert.rejects(db.transaction(scope,async tx=>{
        await tx.postJournal(rejectedEffect,deposit("1"));
        await tx.complete(first);
    }), /stale lease/);
    assert.equal(await countJournals(rejectedEffect),0);
    await db.transaction(scope,tx=>tx.complete(next));
    assert.equal(await db.transaction(scope,tx=>tx.claim(lane,randomUUID(),30)),null);
});
