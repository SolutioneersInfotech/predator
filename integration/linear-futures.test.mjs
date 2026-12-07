import { randomUUID } from "node:crypto";
import { Socket } from "node:net";
import assert from "node:assert/strict";
import { test } from "node:test";
import { admin } from "../db/scripts/admin.mjs";
import { createFuturesStore } from "../src/derivatives/store.ts";
import { createOperationalStore } from "../src/storage/operationalStore.ts";
import { demonstrate, expiry, fixtureWallet, simulator } from "./fixtures/linear-futures.mjs";

async function setup(t, { mode = "BACKTEST", deposit = "2000", price = "-5", revision } = {}) {
    const scope = await fixtureWallet(mode, undefined, revision);
    const f = simulator(scope, mode);
    t.after(f.close);
    await f.apply("deposit", 1, { amount: deposit });
    await f.apply("mark", 2, { price });
    return { f, scope, owner: randomUUID() };
}

test("D02/D05 synthetic negative-price entry, variation and exit post USD 200 exactly with zero external SDK traffic", async t => {
    const original = Socket.prototype.connect;
    t.mock.method(Socket.prototype, "connect", function (...args) {
        const candidate = Array.isArray(args[0]) ? args[0][0] : args[0];
        assert.equal(typeof candidate === "object" ? candidate.host : args[1], "127.0.0.1");
        return original.apply(this, args);
    });
    const { projection: p, settled, scope } = await demonstrate();
    assert.equal(settled.variationUSD, "100");
    assert.equal(p.realizedUSD, "200");
    assert.equal(p.equityUSD, "2200");
    assert.equal(p.balance.reserved, "0");
    assert.equal(p.balance.collateral, "0");
    assert.equal(p.activeOrder, null);
    assert.equal(p.signedLots, 0);
    const db = await admin("ta_backtest");
    t.after(() => db.end());
    assert.equal((await db.query(`select count(*)::int n from (select journal_id,ccy from ta.posting where account_id=$1
        group by journal_id,ccy having sum(delta)<>0) bad`, [scope.accountId])).rows[0].n, 0);
});

test("short partial fills, FIFO basis, bounded owner reductions, restart and idempotent variation", async t => {
    const { f, scope, owner } = await setup(t, { deposit: "3000" });
    const entry = await f.prepare(3, await f.reserve(2, "short", 2, "-5", owner));
    const one = randomUUID(), two = randomUUID();
    await f.fill(4, entry, 1, "-5", "1.25", one);
    await assert.rejects(f.fill(4, entry, 1, "-4"), /ineligible/);
    await f.fill(5, entry, 1, "-4", "0.75", two);
    await f.terminal(6, entry, "complete", 2, [two, one]);
    assert.equal((await f.read(6)).balance.collateral, "1000");
    await assert.rejects(f.reserve(6, "long", 1, "-4", owner), /flat or capacity/);
    await assert.rejects(f.reserve(6, "long", 1, "-4", randomUUID(), true), /unattributed/);
    const competing = await Promise.allSettled([
        f.reserve(6, "long", 1, "-4", owner, true), f.reserve(6, "long", 1, "-4", owner, true),
    ]);
    assert.equal(competing.filter(outcome => outcome.status === "fulfilled").length, 1);
    const closing = await f.prepare(7, competing.find(outcome => outcome.status === "fulfilled").value);
    const closingId = randomUUID();
    await f.fill(8, closing, 1, "-4", "1", closingId);
    await assert.rejects(f.terminal(9, closing, "complete", 1, []), /incomplete/);
    await f.terminal(9, closing, "complete", 1, [closingId]);
    assert.equal((await f.read(9)).realizedUSD, "-100");
    const settlement = randomUUID();
    const later = simulator(scope);
    t.after(later.close);
    assert.equal((await f.apply("settle", 10, { price: "-5" }, settlement)).variationUSD, "100");
    assert.equal((await later.apply("settle", 10, { price: "-5" }, settlement)).variationUSD, "100");
    await assert.rejects(later.apply("settle", 10, { price: "-5" }), /cut unresolved/);
    const p = await later.read(11);
    assert.equal(p.realizedUSD, "0");
    assert.equal(p.equityUSD, "2997");
    assert.deepEqual(p.attributedLots, { [owner]: -1 });
    assert.equal(p.balance.fees, "3");
    assert.equal((await later.read(5003)).unrealizedUSD, null);
    await assert.rejects(later.reserve(5003, "short", 1, "-5", owner), /precondition/);
    await assert.rejects(later.apply("expire", expiry, { price: "-3", effectiveCut: expiry, confirmed: false }), /cut unresolved/);
    await later.apply("expire", expiry + 1, { price: "-3", effectiveCut: expiry, confirmed: true });
    const expired = await later.read(expiry + 1);
    assert.equal(expired.balance.collateral, "0");
    assert.equal(expired.equityUSD, "2797");
    assert.equal(expired.signedLots, 0);
    await assert.rejects(later.apply("expire", expiry + 2, { price: "-3", effectiveCut: expiry, confirmed: true }), /flat settlement/);
});

test("concurrent reservations serialize and an UNKNOWN order reconciles a late pre-expiry execution", async t => {
    const { f, scope, owner } = await setup(t, { mode: "PAPER", deposit: "600" });
    const p = { side: "long", attribution: owner, reduceOnly: false, limit: "-5", lots: 1, expires: 10, leverage: 1 };
    const id = randomUUID(), race = randomUUID();
    const entries = await Promise.allSettled([f.apply("reserve", 2, p, id), f.apply("reserve", 2, p, race)]);
    assert.equal(entries.filter(x => x.status === "fulfilled").length, 1);
    const winner = entries.find(x => x.status === "fulfilled").value;
    assert.deepEqual(await f.apply("reserve", 2, p, winner.orderId), winner);
    assert.equal((await f.read(2)).balance.reserved, "502");
    const sent = await f.prepare(3, winner);
    const reopened = simulator(scope, "PAPER");
    t.after(reopened.close);
    const unknown = await reopened.apply("unknown", 15, { ...sent });
    await assert.rejects(f.fill(16, sent, 1, "-5", "0", randomUUID(), 4), /stale futures fence/);
    await assert.rejects(reopened.apply("cancel", 16, unknown), /terminal proof/);
    assert.equal((await reopened.read(16)).balance.reserved, "502");
    await assert.rejects(reopened.apply("settle", 16, { price: "-4" }), /cut unresolved/);
    const key = randomUUID();
    await reopened.fill(17, unknown, 1, "-5", "1", key, 4);
    await reopened.fill(17, unknown, 1, "-5", "1", key, 4);
    await assert.rejects(reopened.fill(17, unknown, 1, "-5", "2", key, 4), { code: "23505" });
    assert.equal((await reopened.read(17)).balance.fees, "1");
    await reopened.terminal(18, unknown, "complete", 1, [key]);
    await assert.rejects(f.reserve(20, "long", 1, "-5", owner), /insufficient futures margin/);
    const backtest = createFuturesStore("BACKTEST", process.env);
    t.after(backtest.close);
    await assert.rejects(backtest.read(scope, 20), { code: "42501" });
    const paper = createFuturesStore("PAPER", process.env);
    t.after(paper.close);
    await assert.rejects(paper.read({ ...scope, memberId: randomUUID() }, 20), { code: "42501" });
    assert.equal((await paper.read(scope, 20)).signedLots, 1);
    const legacy = createOperationalStore("PAPER", process.env);
    t.after(legacy.close);
    await assert.rejects(legacy.transaction(scope, tx => tx.postJournal("forbidden", [{book:"available",ccy:"USD",delta:"10"},{book:"external",ccy:"USD",delta:"-10"}])), { code: "42501" });
});

test("stress reserves closing fees and exact cent rounding matches the large-value domain", async t => {
    const fee = await setup(t, { deposit: "1002.02", price: "1", revision: "B12.3-fee-stress-1" });
    await assert.rejects(fee.f.reserve(2, "long", 1, "1", fee.owner), /insufficient futures margin/);
    assert.equal((await fee.f.read(2)).balance.available, "1002.02");

    const big = await setup(t, { deposit: "200000000000000000", price: "1", revision: "B12.3-precision-1" });
    await big.f.apply("reserve", 2, { attribution: big.owner, side: "long", limit: "1", lots: 1,
        reduceOnly: false, expires: 8, leverage: 3 });
    assert.equal((await big.f.read(2)).balance.reserved, "66666666666666666.66");
});

test("receipt identity is account-scoped and the futures login cannot write tables or reach the other database", async t => {
    const first = await fixtureWallet("PAPER"), second = await fixtureWallet("PAPER");
    const a = simulator(first, "PAPER"), b = simulator(second, "PAPER");
    t.after(() => Promise.all([a.close(), b.close()]));
    const receipt = randomUUID();
    await a.apply("deposit", 1, { amount: "900" }, receipt);
    await b.apply("deposit", 1, { amount: "600" }, receipt);
    assert.equal((await a.read(1)).balance.available, "900");
    assert.equal((await b.read(1)).balance.available, "600");
    const db = await admin("ta_paper");
    t.after(() => db.end());
    const { rows: [check] } = await db.query(`select
      has_table_privilege('ta_paper_linear','ta.posting','SELECT,INSERT,UPDATE,DELETE') as direct,
      has_database_privilege('ta_paper_linear','ta_backtest','CONNECT') as wrong_mode,
      (select count(distinct event_id)::int from ta.outbox where payload->>'receiptId'=$1) as events`, [receipt]);
    assert.deepEqual(check, { direct: false, wrong_mode: false, events: 2 });
});
