import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import { createTestnetService } from "../src/testnet/service.ts";
import { testnetRouter } from "../src/testnet/router.ts";
import { futuresValid } from "../src/derivatives/api/validation.ts";

function mockDeltaTransport(opts = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method ?? "GET";
    calls.push({ method, path: u.pathname, search: u.search, headers: init.headers, body: init.body });

    if (u.pathname === "/v2/products") {
      return Response.json({
        success: true,
        result: [
          {
            id: 27,
            symbol: "BTCUSD",
            contract_type: "perpetual_futures",
            tick_size: "0.5",
            contract_value: "0.001",
            settling_asset: { symbol: "USD" },
            mark_price: "95000",
            default_leverage: "10",
          },
        ],
      });
    }
    if (u.pathname === "/v2/wallet/balances") {
      if (opts.rejectAuth) return Response.json({ success: false, error: { code: "invalid_api_key" } }, { status: 401 });
      return Response.json({
        success: true,
        result: [{ asset_symbol: "USD", balance: "1000.0", available_balance: "950.0", blocked_margin: "50.0" }],
      });
    }
    if (u.pathname === "/v2/positions/margined") {
      return Response.json({
        success: true,
        result: opts.position ?? [],
      });
    }
    if (u.pathname === "/v2/orders" && method === "GET") {
      return Response.json({
        success: true,
        result: opts.openOrders ?? [],
      });
    }
    if (u.pathname === "/v2/fills") {
      return Response.json({
        success: true,
        result: [
          {
            id: "f1",
            product_id: 27,
            product_symbol: "BTCUSD",
            side: "buy",
            size: "1",
            price: "94500",
            commission: "0.05",
            created_at: "2026-12-23T12:00:00Z",
          },
        ],
      });
    }
    if (u.pathname === "/v2/history/candles") {
      return Response.json({
        success: true,
        result: [
          { close: 94000, high: 94100, low: 93900 },
          { close: 94200, high: 94300, low: 94100 },
          { close: 94400, high: 94500, low: 94300 },
          { close: 94600, high: 94700, low: 94500 },
          { close: 95100, high: 95200, low: 94900 },
        ],
      });
    }
    if (u.pathname === "/v2/orders" && (method === "POST" || method === "DELETE")) {
      return Response.json({ success: true, result: { id: 999, state: "open" } });
    }
    return Response.json({ success: false }, { status: 404 });
  };
  return { fn, calls };
}

test("TESTNET enrollment rejects invalid Delta credentials and isolates scopes", async () => {
  const rejected = createTestnetService({}, mockDeltaTransport({ rejectAuth: true }).fn);
  const scopeA = { tenantId: randomUUID(), memberId: randomUUID() };
  const scopeB = { tenantId: randomUUID(), memberId: randomUUID() };

  const bad = await rejected.enroll(scopeA, { apiKey: "badkey1234", apiSecret: "badsecret1234" });
  assert.equal(bad.state, "unauthorized");
  assert.equal(bad.enrolled, false);
  assert.equal(bad.balances.length, 0);
  assert.ok(futuresValid("TestnetBrokerStatus", bad));

  const mock = mockDeltaTransport();
  const okSvc = createTestnetService({}, mock.fn);
  const good = await okSvc.enroll(scopeA, { apiKey: "testkey1234", apiSecret: "testsecret1234", accountId: "delta-1" });
  assert.equal(good.state, "connected");
  assert.equal(good.enrolled, true);
  assert.equal(good.balances[0]?.asset, "USD");
  assert.equal(good.instruments[0]?.symbol, "BTCUSD");
  assert.ok(!JSON.stringify(good).includes("testsecret1234"));
  assert.ok(futuresValid("TestnetBrokerStatus", good));

  // Scope B cannot see Scope A's enrollment
  const statusB = await okSvc.getStatus(scopeB);
  assert.equal(statusB.state, "disconnected");
  assert.equal(statusB.enrolled, false);
});

test("TESTNET bot lifecycle, autonomous tick, and emergency stop", async () => {
  const mock = mockDeltaTransport({
    openOrders: [{ id: "501", product_id: 27, product_symbol: "BTCUSD", side: "buy", size: "1", unfilled_size: "1", state: "open", reduce_only: false }],
    position: [{ product_id: 27, product_symbol: "BTCUSD", size: "1", entry_price: "94500", mark_price: "95000", margin: "50", unrealized_pnl: "5" }],
  });
  const svc = createTestnetService({}, mock.fn, () => 1_700_000_000_000);
  const scope = { tenantId: randomUUID(), memberId: randomUUID() };
  await svc.enroll(scope, { apiKey: "testkey1234", apiSecret: "testsecret1234" });

  // Rejects positionSize > maxPositionSize
  await assert.rejects(() =>
    svc.command(scope, {
      action: "create",
      instrumentId: "27",
      strategyId: "TA-001.futures@1",
      frame: "5m",
      positionSize: "10",
      maxPositionSize: "5",
      maxDailyLoss: "100",
      stopLossPct: "2",
      takeProfitPct: "4",
    }),
  );

  const created = await svc.command(scope, {
    action: "create",
    instrumentId: "27",
    strategyId: "TA-001.futures@1",
    frame: "5m",
    positionSize: "1",
    maxPositionSize: "5",
    maxDailyLoss: "100",
    stopLossPct: "2",
    takeProfitPct: "4",
  });
  assert.equal(created.bot?.state, "stopped");
  assert.ok(futuresValid("TestnetBotReply", created));

  const started = await svc.command(scope, { action: "start", id: created.bot.id, revision: created.bot.revision });
  assert.equal(started.bot?.state, "running");

  await svc.tickAll();
  const postOrder = mock.calls.find((c) => c.method === "POST" && c.path === "/v2/orders");
  assert.ok(postOrder, "expected autonomous tick to submit a Delta TESTNET order");

  const stopped = await svc.command(scope, { action: "emergency_stop", id: created.bot.id });
  assert.equal(stopped.bot?.state, "emergency_stopped");
  const deleteOrder = mock.calls.find((c) => c.method === "DELETE" && c.path === "/v2/orders");
  assert.ok(deleteOrder, "expected emergency_stop to cancel open order");
});

test("TESTNET router enforces CSRF and permissions", async (t) => {
  const svc = createTestnetService({}, mockDeltaTransport().fn);
  let perms = ["bot.manage", "audit.read", "account.read"];
  const csrf = randomUUID();
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.session = { tenantId: randomUUID(), userId: randomUUID(), csrfToken: csrf, permissions: perms };
    next();
  });
  app.use("/testnet", testnetRouter(svc));
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => new Promise((r) => srv.close(r)));
  const base = `http://127.0.0.1:${srv.address().port}/testnet`;

  assert.equal((await fetch(base + "/broker")).status, 200);
  assert.equal((await fetch(base + "/broker/refresh", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 403);
  assert.equal((await fetch(base + "/broker/refresh", { method: "POST", headers: { "content-type": "application/json", "X-CSRF-Token": csrf }, body: "{}" })).status, 200);

  perms = ["account.read"];
  assert.equal((await fetch(base + "/broker")).status, 403);
});
