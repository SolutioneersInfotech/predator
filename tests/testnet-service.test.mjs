import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import { createTestnetService, TestnetError } from "../src/testnet/service.ts";
import { TestnetBusyError } from "../src/testnet/store.ts";
import { testnetRouter } from "../src/testnet/router.ts";
import { futuresValid } from "../src/derivatives/api/validation.ts";

const SECRET_ENV = { TA_TESTNET_SECRET_KEY: "0123456789abcdef0123456789abcdef" };

function createMemoryStore() {
  const brokers = new Map();
  const bots = new Map();
  const intents = new Map();
  const events = [];
  const fills = new Map();
  const activities = [];
  const locks = new Set();

  const store = {
    async withLock(scope, instrumentId, fn) {
      const k = `${scope.tenantId}:${scope.memberId}:${instrumentId}`;
      if (locks.has(k)) throw new TestnetBusyError();
      locks.add(k);
      try {
        return await fn({});
      } finally {
        locks.delete(k);
      }
    },
    async getBroker(scope) {
      return brokers.get(`${scope.tenantId}:${scope.memberId}`) ?? null;
    },
    async upsertBroker(record) {
      brokers.set(`${record.tenantId}:${record.memberId}`, structuredClone(record));
    },
    async deleteBroker(scope) {
      brokers.delete(`${scope.tenantId}:${scope.memberId}`);
    },
    async listAllConnectedScopes() {
      return [...brokers.values()]
        .filter((b) => b.state === "connected")
        .map((b) => ({
          tenantId: b.tenantId,
          memberId: b.memberId,
          encryptedCredentials: b.encryptedCredentials,
          accountHint: b.accountHint,
          snapshot: b.snapshot,
        }));
    },
    async listBots(scope) {
      return [...bots.values()]
        .filter((b) => b.tenantId === scope.tenantId && b.memberId === scope.memberId)
        .map((b) => structuredClone(b));
    },
    async getBot(scope, id) {
      const b = bots.get(id);
      if (!b || b.tenantId !== scope.tenantId || b.memberId !== scope.memberId) return null;
      return structuredClone(b);
    },
    async insertBot(bot) {
      bots.set(bot.id, structuredClone(bot));
    },
    async updateBot(bot, expectedRevision) {
      const cur = bots.get(bot.id);
      if (!cur || cur.tenantId !== bot.tenantId || cur.memberId !== bot.memberId) return false;
      if (expectedRevision !== undefined && cur.revision !== expectedRevision) return false;
      bots.set(bot.id, structuredClone(bot));
      return true;
    },
    async appendActivity(botId, scope, event, detail) {
      activities.push({ botId, tenantId: scope.tenantId, memberId: scope.memberId, event, detail, at: new Date().toISOString() });
    },
    async listActivity(botId, limit = 20) {
      return activities.filter((a) => a.botId === botId).slice(-limit).map((a) => ({ at: a.at, event: a.event, detail: a.detail }));
    },
    async listUnresolvedIntents(botId) {
      return [...intents.values()]
        .filter((i) => i.botId === botId && !["observed_filled", "observed_canceled"].includes(i.state))
        .map((i) => structuredClone(i));
    },
    async countIntents(botId) {
      return [...intents.values()].filter((i) => i.botId === botId).length;
    },
    async beginIntent(intent) {
      intents.set(intent.clientId, { ...structuredClone(intent), state: "submitting", venueOrderId: null });
      events.push({ clientId: intent.clientId, kind: "submitting", facts: intent.terms });
    },
    async recordEvent(clientId, kind, nextState, facts, venueOrderId) {
      events.push({ clientId, kind, facts });
      const cur = intents.get(clientId);
      if (cur) {
        cur.state = nextState;
        if (venueOrderId) cur.venueOrderId = venueOrderId;
      }
    },
    async recordFill(venueId, clientId, botId, facts) {
      if (!fills.has(venueId)) fills.set(venueId, { venueId, clientId, botId, facts });
    },
    async close() {},
    _debug: { intents, events, fills, locks },
  };
  return store;
}

function mockDeltaTransport(opts = {}) {
  const calls = [];
  const nowSec = opts.nowSec ?? 1_700_000_000;
  const fn = async (url, init = {}) => {
    const u = new URL(String(url));
    const method = init.method ?? "GET";
    const parsedBody = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: u.pathname, search: u.search, headers: init.headers, body: parsedBody });

    if (u.pathname === "/v2/products") {
      return Response.json({
        success: true,
        result: [
          {
            id: 27,
            symbol: "BTCUSD",
            contract_type: "perpetual_futures",
            state: "live",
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
      if (opts.failPositions) return Response.json({ success: false }, { status: 503 });
      const pos = typeof opts.position === "function" ? opts.position() : (opts.position ?? []);
      return Response.json({ success: true, result: pos });
    }
    if (u.pathname === "/v2/orders" && method === "GET") {
      const ords = typeof opts.openOrders === "function" ? opts.openOrders() : (opts.openOrders ?? []);
      return Response.json({ success: true, result: ords });
    }
    if (u.pathname.startsWith("/v2/orders/client_order_id/")) {
      const cid = u.pathname.split("/").pop();
      if (opts.lookupOrder) return Response.json({ success: true, result: opts.lookupOrder(cid) });
      return Response.json({
        success: true,
        result: { id: "999", client_order_id: cid, product_id: 27, side: "buy", size: "1", unfilled_size: "0", state: "closed", reduce_only: false },
      });
    }
    if (u.pathname === "/v2/fills") {
      if (opts.fills) return Response.json({ success: true, result: opts.fills() });
      return Response.json({
        success: true,
        result: [{ id: "f1", order_id: "999", product_id: 27, product_symbol: "BTCUSD", side: "buy", size: "1", price: "95000", commission: "0.05", created_at: "2026-12-23T12:00:00Z" }],
      });
    }
    if (u.pathname === "/v2/history/candles") {
      if (opts.staleCandles) {
        return Response.json({
          success: true,
          result: [{ time: nowSec - 10000, close: 94000, high: 94100, low: 93900 }],
        });
      }
      return Response.json({
        success: true,
        result: [
          { time: nowSec - 1500, close: 94000, high: 94100, low: 93900 },
          { time: nowSec - 1200, close: 94200, high: 94300, low: 94100 },
          { time: nowSec - 900, close: 94400, high: 94500, low: 94300 },
          { time: nowSec - 600, close: 94600, high: 94700, low: 94500 },
          { time: nowSec - 300, close: 95100, high: 95200, low: 94900 },
        ],
      });
    }
    if (u.pathname === "/v2/orders" && method === "POST") {
      if (opts.failOrderSubmit) throw Error("network_timeout");
      return Response.json({
        success: true,
        result: {
          id: "999",
          client_order_id: parsedBody.client_order_id,
          product_id: parsedBody.product_id,
          side: parsedBody.side,
          size: String(parsedBody.size),
          unfilled_size: "0",
          state: "closed",
          reduce_only: parsedBody.reduce_only,
        },
      });
    }
    if (u.pathname === "/v2/orders" && method === "DELETE") {
      return Response.json({ success: true, result: { id: parsedBody?.id ?? "501", state: "cancelled" } });
    }
    return Response.json({ success: false }, { status: 404 });
  };
  return { fn, calls };
}

test("fails closed without stable TA_TESTNET_SECRET_KEY", () => {
  assert.throws(() => createTestnetService({}, createMemoryStore()));
  assert.throws(() => createTestnetService({ TA_TESTNET_SECRET_KEY: "short" }, createMemoryStore()));
});

test("enrollment rejects invalid credentials, isolates scopes, and fails closed on positions error", async () => {
  const store = createMemoryStore();
  const rejected = createTestnetService(SECRET_ENV, store, mockDeltaTransport({ rejectAuth: true }).fn);
  const scopeA = { tenantId: randomUUID(), memberId: randomUUID() };
  const scopeB = { tenantId: randomUUID(), memberId: randomUUID() };

  const bad = await rejected.enroll(scopeA, { apiKey: "badkey1234", apiSecret: "badsecret1234" });
  assert.equal(bad.state, "unauthorized");
  assert.equal(bad.enrolled, false);

  const failPos = createTestnetService(SECRET_ENV, store, mockDeltaTransport({ failPositions: true }).fn);
  const errPos = await failPos.enroll(scopeA, { apiKey: "testkey1234", apiSecret: "testsecret1234" });
  assert.equal(errPos.state, "error");
  assert.equal(errPos.enrolled, false);

  const okSvc = createTestnetService(SECRET_ENV, store, mockDeltaTransport().fn);
  const good = await okSvc.enroll(scopeA, { apiKey: "testkey1234", apiSecret: "testsecret1234", accountId: "delta-1" });
  assert.equal(good.state, "connected");
  assert.ok(!JSON.stringify(good).includes("testsecret1234"));
  assert.ok(futuresValid("TestnetBrokerStatus", good));

  const statusB = await okSvc.getStatus(scopeB);
  assert.equal(statusB.state, "disconnected");
});

test("enforces single active bot per instrument, journaled client_order_id before I/O, and restart reconciliation", async () => {
  const store = createMemoryStore();
  const nowSec = 1_700_000_000;
  let failOrderSubmit = true;
  const mock = mockDeltaTransport({
    nowSec,
    get failOrderSubmit() { return failOrderSubmit; },
  });
  // Override POST /v2/orders dynamically
  const transport = async (url, init) => {
    if (new URL(String(url)).pathname === "/v2/orders" && init?.method === "POST" && failOrderSubmit) {
      throw Error("simulated_crash_after_submit");
    }
    return mock.fn(url, init);
  };

  const svc = createTestnetService(SECRET_ENV, store, transport, () => nowSec * 1000);
  const scope = { tenantId: randomUUID(), memberId: randomUUID() };
  await svc.enroll(scope, { apiKey: "testkey1234", apiSecret: "testsecret1234" });

  const b1 = await svc.command(scope, {
    action: "create", instrumentId: "27", strategyId: "TA-001.futures@1", frame: "5m",
    positionSize: "1", maxPositionSize: "2", maxDailyLoss: "100", stopLossPct: "2", takeProfitPct: "4", leverage: "2",
  });
  const b2 = await svc.command(scope, {
    action: "create", instrumentId: "27", strategyId: "TA-002.futures@1", frame: "5m",
    positionSize: "1", maxPositionSize: "2", maxDailyLoss: "100", stopLossPct: "2", takeProfitPct: "4",
  });

  await svc.command(scope, { action: "start", id: b1.bot.id, revision: b1.bot.revision });
  // Second active bot on same instrument rejected (409)
  await assert.rejects(
    () => svc.command(scope, { action: "start", id: b2.bot.id, revision: b2.bot.revision }),
    (err) => err instanceof TestnetError && err.status === 409,
  );

  // Tick records intent BEFORE failed exchange call -> intent becomes unknown
  await svc.tickAll();
  const intents = [...store._debug.intents.values()];
  assert.equal(intents.length, 1);
  assert.equal(intents[0].state, "unknown");

  // Restart reconciliation settles unknown intent via client_order_id lookup & fills
  failOrderSubmit = false;
  await svc.reconcileOnStartup();
  assert.equal(store._debug.intents.get(intents[0].clientId).state, "observed_filled");
  assert.equal(store._debug.fills.size, 1);
});

test("halting on stale candles, authorization revocation, and emergency stop verification", async () => {
  const store = createMemoryStore();
  const nowSec = 1_700_000_000;
  let openOrders = [{ id: "501", product_id: 27, product_symbol: "BTCUSD", side: "buy", size: "1", unfilled_size: "1", state: "open", reduce_only: false }];
  let position = [{ product_id: 27, product_symbol: "BTCUSD", size: "1", entry_price: "94500", mark_price: "95000", margin: "50", unrealized_pnl: "5" }];
  let stale = true;
  const mock = mockDeltaTransport({
    nowSec,
    openOrders: () => openOrders,
    position: () => position,
    get staleCandles() { return stale; },
  });
  const transport = async (url, init) => {
    const u = new URL(String(url));
    if (u.pathname === "/v2/history/candles" && stale) {
      return Response.json({ success: true, result: [{ time: nowSec - 10000, close: 94000, high: 94100, low: 93900 }] });
    }
    if (u.pathname === "/v2/orders" && init?.method === "DELETE") openOrders = [];
    if (u.pathname === "/v2/orders" && init?.method === "POST") position = [];
    return mock.fn(url, init);
  };

  const svc = createTestnetService(SECRET_ENV, store, transport, () => nowSec * 1000);
  const scope = { tenantId: randomUUID(), memberId: randomUUID() };
  await svc.enroll(scope, { apiKey: "testkey1234", apiSecret: "testsecret1234" });

  const b = await svc.command(scope, {
    action: "create", instrumentId: "27", strategyId: "TA-001.futures@1", frame: "5m",
    positionSize: "1", maxPositionSize: "5", maxDailyLoss: "100", stopLossPct: "2", takeProfitPct: "4",
  });
  await svc.command(scope, { action: "start", id: b.bot.id, revision: b.bot.revision });

  // Stale candles must not submit order
  await svc.tickAll();
  assert.equal(store._debug.intents.size, 0);

  await store.withLock(scope, "27", async () => {
    await assert.rejects(svc.command(scope, { action: "emergency_stop", id: b.bot.id }), TestnetBusyError);
    assert.equal((await store.getBot(scope, b.bot.id)).state, "running");
    assert.equal(store._debug.intents.size, 0);
  });

  // Emergency stop cancels order, closes position, and verifies flat
  const stopped = await svc.command(scope, { action: "emergency_stop", id: b.bot.id });
  assert.equal(stopped.bot.state, "emergency_stopped");
  assert.equal(stopped.bot.lastError, null);
  assert.ok(stopped.bot.activity.some((a) => a.event === "emergency_verified_flat"));

  // Revoked authorization halts running bot
  const b2 = await svc.command(scope, {
    action: "create", instrumentId: "27", strategyId: "TA-001.futures@1", frame: "5m",
    positionSize: "1", maxPositionSize: "5", maxDailyLoss: "100", stopLossPct: "2", takeProfitPct: "4",
  });
  await svc.command(scope, { action: "start", id: b2.bot.id, revision: b2.bot.revision });
  await svc.tickAll(async () => false);
  const afterRevoke = await store.getBot(scope, b2.bot.id);
  assert.equal(afterRevoke.state, "paused");
  assert.match(afterRevoke.lastError ?? "", /authorization revoked/i);
});

test("router enforces CSRF, permissions, and 409 when per-instrument lock is busy", async (t) => {
  const store = createMemoryStore();
  const svc = createTestnetService(SECRET_ENV, store, mockDeltaTransport().fn);
  const scope = { tenantId: randomUUID(), memberId: randomUUID() };
  await svc.enroll(scope, { apiKey: "testkey1234", apiSecret: "testsecret1234" });
  const created = await svc.command(scope, {
    action: "create", instrumentId: "27", strategyId: "TA-001.futures@1", frame: "5m",
    positionSize: "1", maxPositionSize: "5", maxDailyLoss: "100", stopLossPct: "2", takeProfitPct: "4",
  });

  let perms = ["bot.manage", "audit.read", "account.read"];
  const csrf = randomUUID();
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.session = { tenantId: scope.tenantId, userId: scope.memberId, csrfToken: csrf, permissions: perms };
    next();
  });
  app.use("/testnet", testnetRouter(svc));
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => new Promise((r) => srv.close(r)));
  const base = `http://127.0.0.1:${srv.address().port}/testnet`;

  // Simulate held advisory lock
  store._debug.locks.add(`${scope.tenantId}:${scope.memberId}:27`);
  const busyRes = await fetch(base + "/bots", {
    method: "POST",
    headers: { "content-type": "application/json", "X-CSRF-Token": csrf, "Idempotency-Key": randomUUID() },
    body: JSON.stringify({ action: "start", id: created.bot.id, revision: created.bot.revision }),
  });
  assert.equal(busyRes.status, 409);
  store._debug.locks.clear();

  perms = ["account.read"];
  assert.equal((await fetch(base + "/broker")).status, 403);
});
