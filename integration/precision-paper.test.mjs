import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { admin } from "../db/scripts/admin.mjs";
import { matchObservedQuote } from "../src/derivatives/marketPaper/matcher.ts";
import { deltaIndiaTradingFeePolicy } from "../src/marketData/delta/feePolicy.ts";
import { decimal } from "../src/quantitative/decimal.ts";
import { fixtureWallet, simulator, signedRevision } from "./fixtures/linear-futures.mjs";
import { observe, fixing, fund } from "./fixtures/perpetual.mjs";

// Artificial price band, funding clock and limits. Never venue qualification.
const revision = "fixture.btc.usd18";
const terms = { tick: "0.5", lot: "1", multiplier: "0.001", taker: "0.0005", feePolicy: deltaIndiaTradingFeePolicy };

async function setup(t, amount = "1.000000000000000001") {
    const db = await admin("ta_paper");
    t.after(() => db.end());
    await db.query(`insert into ta.linear_spec values
        ($1,'crypto',0.5,1,0.001,'USD','positive',99,101,9007199254740991,500,25,10,0.00006,10,'usd-18.1')
        on conflict do nothing`, [revision]);
    await db.query("insert into ta.perpetual_spec values ($1,'synthetic-perpetual.1',100,0.25) on conflict do nothing", [revision]);
    const scope = await fixtureWallet("PAPER", undefined, revision);
    await db.query("insert into ta.perpetual_wallet(tenant_id,account_id,next_cut) values($1,$2,100)", [scope.tenantId,scope.accountId]);
    const connect = () => simulator(scope, "PAPER");
    const f = connect();
    t.after(() => f.close().catch(() => {}));
    await f.apply("deposit", 1, { amount });
    await observe(f, 2, "100", "100");
    return { db, scope, f, connect, owner: randomUUID() };
}

// Match one unit of subsequent displayed liquidity, never a scripted fill.
function match(side, remaining, activatedAt, at, bid, ask) {
    const buy = side === "long";
    const fill = matchObservedQuote({ side: buy ? "buy" : "sell", remaining, activatedAt,
        expiresAt: activatedAt+99, limit: buy ? "101" : "99", lastSequence: at-1 },
        { sequence: at, effectiveAt: at, bookAt: at, receivedAt: at, bid, ask, bidLots: 1, askLots: 1 }, terms, at);
    assert.ok(fill);
    return fill;
}
function book(f, order, at, fill, id) {
    return f.fill(at, order, fill.lots, fill.price, fill.fee, id);
}

for (const side of ["long", "short"]) test("fixture PAPER partial fill, restart, funding and paused stop: "+side, async t => {
    const { db, scope, f, connect, owner } = await setup(t);
    const long = side === "long", exit = long ? "short" : "long";
    const reserve = () => f.reserve(3, side, 2, "100", owner);
    const race = await Promise.allSettled([reserve(), reserve()]);
    assert.equal(race.filter(r => r.status === "fulfilled").length, 1);
    assert.match(race.find(r => r.status === "rejected").reason.message, /unresolved/);
    const entry = await f.prepare(4, race.find(r => r.status === "fulfilled").value);
    const first = randomUUID(), second = randomUUID();
    const entryMatch = (at, qty) => long ? match(side, qty, 4, at, "99", "99.5") : match(side, qty, 4, at, "100.5", "101");
    const fill = entryMatch(5, 2);
    assert.equal(fill.fee, "0.000059");
    await assert.rejects(f.fill(5,entry,1,"100","0.000060000000000001"), /ineligible/);
    await assert.rejects(f.fill(5,entry,1,"100","0.0000000000000000001"), /invalid USD/);
    await book(f, entry, 5, fill, first);
    const partial = await f.read(5);
    assert.equal(partial.perpetualRisk.reservedUSD, "0.10106");
    assert.equal(partial.perpetualRisk.collateralUSD, "0.101");
    await f.close();
    const g = connect();
    t.after(g.close);
    await book(g, entry, 5, fill, first);
    assert.deepEqual(await g.read(5), partial);
    await assert.rejects(book(g, entry, 5, { ...fill, fee: "0" }, first), {code:"23505"});
    await book(g, entry, 6, entryMatch(6, fill.remaining), second);
    await g.terminal(7, entry, "complete", 2, [first, second]);
    const favorable = long ? "100.5" : "99.5";
    await observe(g, 8, favorable, "100");
    assert.equal((await g.read(8)).unrealizedUSD, "0.001");
    const reduce = async (at, bid, ask) => {
        const order = await g.prepare(at+1, await g.reserve(at, exit, 1, long ? "99" : "101", owner, true));
        const id = randomUUID();
        await book(g, order, at+2, match(exit, 1, at+1, at+2, bid, ask), id);
        await g.terminal(at+3, order, "complete", 1, [id]);
    };
    await reduce(9, long ? "101" : "99", long ? "101" : "99");
    assert.equal((await g.read(12)).realizedUSD, "0.0005");
    await fixing(g, 100, 100, "100.5", "0.0001");
    const funding = await fund(g, 100, 100);
    assert.equal(funding.fundingUSD, long ? "-0.00001005" : "0.00001005");
    assert.deepEqual(await fund(g, 100, 100), funding);
    await db.query("update ta.account set state='paused' where account_id=$1", [scope.accountId]);
    const stop = long ? "99.5" : "100.5";
    await observe(g, 101, stop, "100");
    const mark = decimal((await g.read(101)).perpetualRisk.mark);
    if (long ? mark <= decimal(stop) : mark >= decimal(stop)) await reduce(102, stop, stop);
    const flat = await g.read(105);
    assert.equal(flat.signedLots, 0);
    assert.equal(flat.activeOrder, null);
    assert.equal(flat.realizedUSD, "-0.0005");
    assert.equal(flat.balance.fees, long ? "0.000235705" : "0.000236295");
    assert.equal(flat.equityUSD, long ? "0.999254245000000001" : "0.999273755000000001");
    assert.equal(flat.perpetualRisk.availableUSD, flat.equityUSD);
    assert.equal(flat.perpetualRisk.collateralUSD, "0");
    assert.equal(flat.perpetualRisk.reservedUSD, "0");
    assert.deepEqual((await db.query(`select sum(delta)::text from ta.posting where account_id=$1
        group by journal_id having sum(delta)<>0`, [scope.accountId])).rows, []);
    assert.equal((await db.query("select count(*)::int n from ta.linear_fill where account_id=$1",[scope.accountId])).rows[0].n,4);
});

test("atom boundaries, policy isolation, insufficient margin and liquidation", async t => {
    const { f, db, scope, owner } = await setup(t, "0.011");
    await assert.rejects(db.query("update ta.linear_wallet set revision=$1 where account_id=$2", [signedRevision,scope.accountId]), /incompatible/);
    await assert.rejects(db.query(`insert into ta.linear_spec values
        ('invalid.grid','crypto',0.5,1,1e-18,'USD','positive',99,101,100,500,25,10,0,10,'usd-18.1')`), {code:"23514"});
    await assert.rejects(db.query(`insert into ta.linear_spec values
        ('synthetic.legacy.1','crypto',1,1,1,'USD','positive',99,101,100,500,25,10,0,10,'usd-18.1')`),
        {constraint:"linear_legacy_policy"});
    const {rows:[values]} = await db.query(`select ta.linear_requirement(s,0.101,3)::text as margin,
        ta.linear_funding(s,0.5e-18)::text as even, ta.linear_funding(s,-1.5e-18)::text as odd
        from ta.linear_spec s where revision=$1`,[revision]);
    assert.deepEqual(values, { margin:"0.033666666666666667", even:"0", odd:"-0.000000000000000002" });
    const reserve = lots => f.apply("reserve", 3, {side:"long", lots, attribution:owner, reduceOnly:false, leverage:10, expires:90, limit:"100"});
    await assert.rejects(reserve(2), /insufficient/);
    const entry = await f.prepare(4,await reserve(1));
    const id = randomUUID();
    await book(f, entry, 5, match("long",1,4,5,"99","99.5"), id);
    await f.terminal(6,entry,"complete",1,[id]);
    await fixing(f,100,100,"100","0.11");
    await fund(f,100,100);
    assert.equal((await f.read(100)).perpetualRisk.liquidationState,"reduce");
    const order = await f.prepare(102,await f.apply("perpLiquidate",101,{}));
    const close = randomUUID();
    await book(f,order,103,match("short",1,102,103,"99.5","100"),close);
    await f.terminal(104,order,"complete",1,[close]);
    const risk = (await f.read(104)).perpetualRisk;
    assert.equal(risk.liquidationState,"deficit");
    assert.equal(risk.flatDeficitUSD,"0.00111741");
});

test("fractional variation resets basis and releases residual reservations exactly", async t => {
    const db = await admin("ta_paper");
    t.after(() => db.end());
    const dated = "fixture.usd18.dated";
    await db.query(`insert into ta.linear_spec values
        ($1,'crypto',0.5,1,0.001,'USD','positive',99,101,500,500,25,10,0.00006,10,'usd-18.1')`,[dated]);
    const scope = await fixtureWallet("PAPER", undefined, dated);
    const f = simulator(scope,"PAPER");
    t.after(f.close);
    await f.apply("deposit",1,{amount:"1"});
    await f.apply("mark",2,{price:"100"});
    const order = await f.prepare(4,await f.reserve(3,"long",2,"100",randomUUID()));
    const id = randomUUID();
    await book(f,order,5,match("long",2,4,5,"99","99.5"),id);
    await f.terminal(6,order,"canceled",1,[id]);
    assert.equal((await f.read(6)).balance.reserved,"0");
    assert.deepEqual(await f.apply("settle",7,{price:"100.5"}),{variationUSD:"0.0005"});
    await f.apply("mark",8,{price:"100.5"});
    assert.equal((await f.read(8)).unrealizedUSD,"0");
    await f.apply("expire",500,{price:"101",effectiveCut:500,confirmed:true});
    assert.equal((await f.read(500)).equityUSD,"1.000941");
});
