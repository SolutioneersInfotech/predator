import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { admin } from "../db/scripts/admin.mjs";
import { simulator } from "./fixtures/linear-futures.mjs";
import { adverse, breached, fixing, fund, observe, perpetual, profitable } from "./fixtures/perpetual.mjs";

test("profitable and adverse synthetic perpetuals settle fees, basis and funding through PostgreSQL", async t => {
    const green = await profitable();
    assert.deepEqual(green.funding, { fundingUSD: "3", signedLots: 1 });
    assert.equal(green.projection.equityUSD, "1033");
    assert.equal(green.projection.realizedUSD, "30");
    assert.equal(green.projection.perpetualRisk.fundingUSD, "3");
    assert.equal(green.projection.expiry, null);
    const red = await adverse();
    assert.equal(red.equityUSD, "466");
    assert.equal(red.realizedUSD, "-30");
    assert.equal(red.perpetualRisk.fundingUSD, "-4");
    const db = await admin("ta_backtest");
    t.after(() => db.end());
    const { rows: [chronology] } = await db.query(
        "select cutoff::text,observed_cut::text from ta.perpetual_funding where account_id=$1", [green.scope.accountId]);
    assert.deepEqual(chronology, { cutoff: "100", observed_cut: "111" });
    const { rows: [{ n }] } = await db.query(`select count(*)::int n from
        (select journal_id,ccy from ta.posting where account_id=$1 group by journal_id,ccy having sum(delta)<>0) broken`,
        [green.scope.accountId]);
    assert.equal(n, 0);
    assert.equal((await db.query(`select has_function_privilege('ta_backtest_linear',
        'ta.linear_apply_v1(text,uuid,bigint,jsonb)','EXECUTE') as unsafe`)).rows[0].unsafe, false);
});

test("missing rate fences openings, requests cancellation and reconciles late executions at cutoff once", async t => {
    const { f, owner } = await perpetual();
    t.after(f.close);
    await observe(f, 2, "3", "4");
    await assert.rejects(f.apply("mark", 3, { price: "2" }), /qualified mark/);
    await assert.rejects(observe(f, 3, "3.5", "4"), /off grid/);
    await assert.rejects(observe(f, 3, "3", "4", 4), /stale/);
    const reserve = () => f.reserve(50, "short", 1, "3", owner);
    const race = await Promise.allSettled([reserve(), reserve()]);
    const first = race.find(v => v.status === "fulfilled").value;
    assert.equal(race.filter(v => v.status === "fulfilled").length, 1);
    const sent = await f.prepare(51, first);
    await f.apply("perpMonitor", 100, {});
    const waiting = (await f.read(100)).perpetualRisk;
    assert.equal(waiting.fundingStatus, "missing_rate");
    assert.equal(waiting.cancelOpeningOrderId, sent.orderId);
    await assert.rejects(f.reserve(100, "short", 1, "3", owner), /fenced/);
    await assert.rejects(fund(f, 100, 100), /missing funding/);
    await fixing(f, 101, 100, "4", "0.01");
    await assert.rejects(fund(f, 101, 100), /unresolved/);
    const unknown = await f.apply("unknown", 102, { orderId: sent.orderId, epoch: sent.epoch });
    const execution = randomUUID();
    await f.fill(103, unknown, 1, "3", "0", execution, 100);
    await f.terminal(104, unknown, "complete", 1, [execution]);
    const receipt = randomUUID();
    const settled = { fundingUSD: "0.4", signedLots: -1 };
    assert.deepEqual(await fund(f, 105, 100, receipt), settled);
    const alias = randomUUID();
    assert.deepEqual(await fund(f, 106, 100, alias), settled);
    assert.equal((await f.read(106)).cut, 105);
    await assert.rejects(f.apply("perpMonitor", 106, {}, alias), { code: "23505" });
    await assert.rejects(fund(f, 106, 300), /in sequence/);
    assert.deepEqual(await fund(f, 105, 100, receipt), settled);
    await assert.rejects(fixing(f, 106, 100, "5", "0.01"), { code: "23505" });
    const fresh = (await f.read(106)).perpetualRisk;
    assert.equal(fresh.cancelOpeningOrderId, null);
    assert.equal(fresh.equityUSD, "1000.4");
    assert.equal(fresh.mark, "3");
    assert.equal(fresh.index, "4");
    assert.equal(fresh.maintenanceUSD, "3");
    assert.equal((await f.read(6000)).perpetualRisk.effectiveLeverage, null);
});

test("durable breached PAPER wallet pauses opening, retries residual liquidation after quiescence and books deficit", async t => {
    const { f, scope, owner } = await breached();
    t.after(() => f.close().catch(() => {}));
    const pauseDb = await admin("ta_paper");
    t.after(() => pauseDb.end());
    await pauseDb.query("update ta.account set state='paused' where tenant_id=$1 and account_id=$2", [scope.tenantId, scope.accountId]);
    const start = (await f.read(102)).perpetualRisk;
    assert.equal(start.liquidationState, "reduce");
    assert.equal(start.equityUSD, "-20");
    assert.equal(start.initialMarginUSD, "40");
    assert.equal(start.maintenanceUSD, "2");
    assert.equal(start.effectiveLeverage, null);
    assert.equal(start.liquidationEstimateMethod, "linear-pre-quantization-synthetic");
    assert.match(start.liquidationEstimateUSD, /^2\.2/);
    await assert.rejects(f.reserve(102, "long", 1, "1", owner), /fenced/);
    await assert.rejects(f.reserve(102, "short", 1, "1", randomUUID(), true), /fenced/);
    const closedMode = simulator(scope, "BACKTEST");
    t.after(closedMode.close);
    await assert.rejects(closedMode.read(102), { code: "42501" });
    const liquidationId = randomUUID();
    const mandatory = await f.apply("perpLiquidate", 103, {}, liquidationId);
    assert.deepEqual(await f.apply("perpLiquidate", 103, {}, liquidationId), mandatory);
    const order = await f.prepare(104, mandatory);
    const partialId = randomUUID();
    await f.fill(105, order, 1, "1", "1", partialId);
    await f.close();
    const resumed = simulator(scope, "PAPER");
    t.after(resumed.close);
    const pending = await resumed.read(106);
    assert.equal(pending.signedLots, 1);
    assert.equal(pending.activeOrder.filled, 1);
    assert.equal(pending.perpetualRisk.mandatoryOrderId, order.orderId);
    const unknown = await resumed.apply("unknown", 106, { orderId: order.orderId, epoch: order.epoch });
    await assert.rejects(resumed.apply("perpLiquidate", 107, {}), /unresolved order/);
    await assert.rejects(resumed.terminal(107, unknown, "canceled", 1, []), /terminal proof/);
    await resumed.terminal(107, unknown, "canceled", 1, [partialId]);
    const residual = await resumed.prepare(109, await resumed.apply("perpLiquidate", 108, {}));
    const finalId = randomUUID();
    await resumed.fill(110, residual, 1, "1", "1", finalId);
    await resumed.terminal(111, residual, "complete", 1, [finalId]);
    const end = await resumed.read(111);
    assert.equal(end.signedLots, 0);
    assert.equal(end.perpetualRisk.liquidationState, "deficit");
    assert.equal(end.perpetualRisk.flatDeficitUSD, "22");
    assert.equal(end.perpetualRisk.collateralUSD, "0");
    assert.equal(end.perpetualRisk.reservedUSD, "0");
    assert.equal(end.perpetualRisk.equityUSD, "-22");
    const { rows: [{ n }] } = await pauseDb.query(`select count(*)::int n from
        (select journal_id from ta.posting where account_id=$1 group by journal_id,ccy having sum(delta)<>0) broken`,
        [scope.accountId]);
    assert.equal(n, 0);
});
