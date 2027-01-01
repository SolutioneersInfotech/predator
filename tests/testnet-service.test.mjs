import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import { createTestnetService, createTestnetControlService, createTestnetExecutionService, TestnetError } from "../src/testnet/service.ts";
import { TestnetBusyError, TestnetDeploymentDrainError, TestnetFillScopeError, TestnetEventScopeError, TestnetEventStaleError, TestnetStopDisconnectedError } from "../src/testnet/store.ts";
import { testnetRouter } from "../src/testnet/router.ts";
import { futuresValid } from "../src/derivatives/api/validation.ts";

const SECRET_ENV = { TA_TESTNET_ARMED: "1", TA_TESTNET_SECRET_KEY: "0123456789abcdef0123456789abcdef" };

const qualifiedProduct = {
  id:"27", symbol:"BTCUSD", contract_type:"perpetual_futures", state:"live",
  tick_size:"0.5", contract_value:"0.001", notional_type:"vanilla",
  underlying_asset:{symbol:"BTC"}, quoting_asset:{symbol:"USD"},
  settling_asset:{symbol:"USD"}, contract_unit_currency:"BTC",
  mark_price:"95000", default_leverage:"10"
};
const qualifiedFill = (f) => ({product:qualifiedProduct, settling_asset_symbol:"USD",
  meta_data:{total_commission_in_settling_asset:"0.05"}, ...f});
async function seedQualifiedEntry(store,scope,bot,at,size=2){
  await store.beginIntent({...scope,clientId:"historical",botId:bot.id,instrumentId:"27",
    terms:{action:"open",product:"27",side:"buy",size,limit:null,
      riskBasis:{currency:"USD",multiplier:"0.001",venueUserId:"42",generation:"1",admittedAt:at-1000,flatGenesis:true}},
    reservation:"0"});
  await store.recordFill("historical-fill","historical",bot.id,qualifiedFill({id:"historical-fill",
    order_id:"777",side:"buy",size:String(size),product_id:"27",price:"95000",created_at:String((at-500)*1000)}));
  await store.recordEvent("historical","observed","observed_filled",{venueId:"777",rawState:"closed",remaining:0,riskVenueUserId:"42"}, "777");
}

// Model bots that were already running before a worker-only fault fixture.
// Lifecycle tests exercise the public command separately; seeded external
// positions/legacy journals must not be adopted via a new Start.
async function seedRunningFixture(store,scope,bot){
  const current=await store.getBot(scope,bot.id);
  assert.equal(await store.updateBot({...current,state:"running",revision:current.revision+1},current.revision),true);
}
const resumeIdentity={sessionRevision:"1",sessionKey:"a".repeat(64)};

function createMemoryStore() {
  const brokers = new Map();
  const bots = new Map();
  const intents = new Map();
  const events = [];
  const fills = new Map();
  const activities = [];
  const riskDays = new Map();
  const locks = new Set();
  let drain=false;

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
    async upsertBroker(record, generation) {
      if(drain)return false;
      const key = `${record.tenantId}:${record.memberId}`;
      const previous = brokers.get(key);
      if ((previous?.generation??"0") !== generation) return false;
      if ([...brokers].some(([other,row]) => other !== key && row.venueUserId === record.venueUserId))
        throw Object.assign(Error("duplicate"),{code:"23505"});
      brokers.set(key,structuredClone({...record,generation:String(Number(generation)+1)}));
      return true;
    },
    async refreshBroker(record) {
      const key = `${record.tenantId}:${record.memberId}`;
      const row = brokers.get(key);
      if (!row || row.generation !== record.generation || row.state === "disconnected") return false;
      brokers.set(key,structuredClone(record));
      return true;
    },
    async deleteBrokerVerified(scope,expected,verifyJournal) {
      if(drain)throw new TestnetDeploymentDrainError();
      const row = await store.getBroker(scope);
      if(!row||row.state!=="connected"||row.generation!==expected.generation||row.venueUserId!==expected.venueUserId||
        row.lastVerifiedAt!==expected.lastVerifiedAt||JSON.stringify(row.snapshot)!==JSON.stringify(expected.snapshot))return false;
      const targets=await store.listBots(scope);
      if(targets.some(bot=>bot.stopPending)||[...intents.values()].some(i=>
        (i.tenantId===scope.tenantId&&i.memberId===scope.memberId||targets.some(b=>b.id===i.botId))&&
        (!targets.some(b=>b.id===i.botId&&b.instrumentId===i.instrumentId)||i.tenantId!==scope.tenantId||i.memberId!==scope.memberId||
          !["observed_filled","observed_canceled","observed_rejected","not_dispatched"].includes(i.state))))return false;
      if(!await verifyJournal(targets.map(b=>b.id)))return false;
      brokers.set(`${scope.tenantId}:${scope.memberId}`,{...row,state:"disconnected",generation:String(Number(row.generation)+1),
        encryptedCredentials:Buffer.alloc(0),snapshot:null,lastVerifiedAt:null,lastError:null,accountHint:""});
      for(const bot of targets)if(["running","paused"].includes(bot.state))bots.set(bot.id,{...bot,state:"stopped",revision:bot.revision+1});
      return true;
    },
    async listAllConnectedScopes() {
      return [...brokers.values()].filter(b => b.state === "connected").map(b => structuredClone(b));
    },
    async requestStop(scope,id) {
      if((await store.getBroker(scope))?.state==="disconnected")throw new TestnetStopDisconnectedError();
      const targets = (await store.listBots(scope)).filter(bot=>id===undefined||bot.id===id);
      for (const bot of targets) bots.set(bot.id,{...bot,revision:bot.revision+1,stopPending:true,state:"emergency_stopped",lastError:"Emergency stop pending exchange reconciliation."});
      return targets.length;
    },
    async finishStop(bot,note,pending=false) {
      if(bots.get(bot.id)?.revision===bot.revision)bots.set(bot.id,{...bot,stopPending:pending,lastError:note});
    },
    async entryAdmissionOpen(){return !drain;},
    async mayDispatch(scope,id,generation) {
      const account=await store.getBroker(scope);
      return account?.generation===generation && account.state==="connected" &&
        (await store.getBot(scope,id))?.state==="running" && !(await store.listBots(scope)).some(b=>b.stopPending);
    },
    async hasOrders(scope) {return [...intents.values()].some(i=>i.tenantId===scope.tenantId&&i.memberId===scope.memberId);},
    async cancelAttempted(id) {return events.some(row=>row.clientId===id&&row.kind==="canceling");},
    async withCommand(_scope,_key,_fingerprint,fn,prepare,fence) {await prepare?.();return fence?fence(fn):fn();},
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
      if(drain&&["grid.futures@1","donchian.futures@1","bands.futures@1"].includes(bot.strategyId))throw new TestnetDeploymentDrainError();
      bots.set(bot.id, structuredClone(bot));
    },
    async watermark(scope) {
      const same=x=>x.tenantId===scope.tenantId&&x.memberId===scope.memberId;
      return JSON.stringify([await store.getBroker(scope),await store.listBots(scope),
        [...intents.values()].filter(same),[...fills.values()].filter(f=>same(bots.get(f.botId)??{})),activities.filter(same)]);
    },
    async handoverRiskClear(bot,day) {
      return !["pending","halted"].includes(riskDays.get(bot.id+":"+day))&&!activities.some(a=>a.botId===bot.id&&a.event==="daily_entry_halt"&&a.detail===day);
    },
    async updateBot(bot, expectedRevision, admission) {
      const cur = bots.get(bot.id);
      if (!cur || cur.tenantId !== bot.tenantId || cur.memberId !== bot.memberId) return false;
      if (expectedRevision !== undefined && cur.revision !== expectedRevision) return false;
      if(admission){
        const a=await store.getBroker(bot);
        if(drain||a?.generation!==admission.generation||a?.venueUserId!==admission.venueUserId||a?.lastVerifiedAt!==admission.observedAt)return false;
      }
      bots.set(bot.id, structuredClone(bot));
      return true;
    },
    async appendActivity(botId, scope, event, detail) {
      activities.push({ botId, tenantId: scope.tenantId, memberId: scope.memberId, event, detail, at: new Date().toISOString() });
    },
    async beginDailyRiskEvaluation(bot,day) {
      const current=await store.getBot(bot,bot.id);if(!current||current.stopPending)return null;
      const key=bot.id+":"+day,prior=riskDays.get(key);
      const audit=activities.some(a=>a.botId===bot.id&&a.tenantId===bot.tenantId&&
        a.memberId===bot.memberId&&a.event==="daily_entry_halt"&&a.detail===day);
      const state=audit||prior==="pending"||prior==="halted"?"halted":"pending";
      riskDays.set(key,state);return state;
    },
    async completeDailyRiskEvaluation(bot,day,halt) {
      const key=bot.id+":"+day;
      if(!await store.getBot(bot,bot.id)||riskDays.get(key)!=="pending")return false;
      riskDays.set(key,halt?"halted":"clear");return true;
    },
    async dailyLossJournal(bot) {
      return {intents:[...intents.values()].filter(i=>i.botId===bot.id&&i.tenantId===bot.tenantId&&i.memberId===bot.memberId)
        .map(i=>({...i,submitting:events.find(e=>e.clientId===i.clientId&&e.kind==="submitting")?.facts,
          observed:events.filter(e=>e.clientId===i.clientId).at(-1)?.facts})),
        fills:[...fills.values()].filter(f=>f.botId===bot.id)};
    },
    async botEvidence(bot) {
      return {fills:[...fills.values()].filter(f=>f.botId===bot.id).map(f=>f.facts),
        ids:new Set([...intents.values()].filter(i=>i.botId===bot.id).map(i=>i.venueOrderId))};
    },
    async listActivity(botId, limit = 20) {
      return activities.filter((a) => a.botId === botId).slice(-limit).map((a) => ({ at: a.at, event: a.event, detail: a.detail }));
    },
    async hasDisposition(){return false;},
    async instrumentBlocked(){return false;},
    async isQuarantined() { return false; },
    async recoveryBots(){return [];},
    async listUnresolvedIntents(botId) {
      return [...intents.values()]
        .filter((i) => i.botId === botId && !["observed_filled", "observed_canceled","observed_rejected","not_dispatched"].includes(i.state))
        .map((i) => structuredClone(i));
    },
    async entryRecorded(bot,close,includeExits=false) {
      return [...intents.values()].some(i=>i.botId===bot.id&&(includeExits||i.terms.action==="open")&&i.terms.candleClose>=close);
    },
    async legacyMarginRejection(){return null;},
    async recordNotDispatched(bot,id,reason){
      const i=intents.get(id);
      assert.equal(i?.state,"submitting");assert.equal(i.botId,bot.id);
      await store.recordEvent(id,"not_dispatched","not_dispatched",{localOutcome:"not_dispatched",reason});
    },
    async recordMarginRejection(bot,id){
      await store.recordEvent(id,"observed","observed_rejected",{rawState:"rejected",status:400,code:"insufficient_margin"});
      await store.appendActivity(bot.id,bot,"entry_rejected","insufficient_margin");
    },
    async countIntents(botId) {
      return [...intents.values()].filter((i) => i.botId === botId).length;
    },
    async beginIntent(intent) {
      if(drain&&intent.terms.action==="open")throw new TestnetDeploymentDrainError();
      intents.set(intent.clientId, { ...structuredClone(intent), state: "submitting", venueOrderId: null });
      events.push({ clientId: intent.clientId, kind: "submitting", facts: intent.terms });
    },
    async beginExecutionIntent(intent,generation,riskDay) {
      assert.equal(typeof generation,"string");
      return store.beginIntent(intent,generation,riskDay);
    },
    async recordEvent(clientId, kind, nextState, facts, venueOrderId) {
      events.push({ clientId, kind, facts });
      const cur = intents.get(clientId);
      if (cur) {
        cur.state = nextState;
        if (venueOrderId) cur.venueOrderId = venueOrderId;
      }
    },
    async netConfirmedLots(botId) {
      return [...fills.values()].filter(f=>f.botId===botId)
        .reduce((lots,f)=>lots+(f.facts.side==="buy"?1:-1)*Number(f.facts.size),0);
    },
    async recordScopedEvent(scope,botId,product,clientId,expectedState,expectedVenueOrderId,kind,nextState,facts,venueOrderId){
      const i=intents.get(clientId),b=bots.get(botId);
      if(!i||!b||i.botId!==botId||i.tenantId!==scope.tenantId||i.memberId!==scope.memberId||
        b.tenantId!==scope.tenantId||b.memberId!==scope.memberId||i.instrumentId!==product||b.instrumentId!==product||
        i.terms.product!==product)throw new TestnetEventScopeError();
      if(i.state!==expectedState||i.venueOrderId!==expectedVenueOrderId||(venueOrderId!=null&&i.venueOrderId!=null&&venueOrderId!==i.venueOrderId)||
        ["observed_filled","observed_canceled","observed_rejected","not_dispatched"].includes(i.state))throw new TestnetEventStaleError();
      await store.recordEvent(clientId,kind,nextState,facts,venueOrderId);
    },
    async recordScopedCancelAttempt(scope,botId,product,clientId,venueOrderId){
      const i=intents.get(clientId),b=bots.get(botId);
      if(!i||!b||i.botId!==botId||i.tenantId!==scope.tenantId||i.memberId!==scope.memberId||
        b.tenantId!==scope.tenantId||b.memberId!==scope.memberId||i.instrumentId!==product||b.instrumentId!==product||
        i.terms.product!==product||i.state!=="observed_working"||i.venueOrderId!==venueOrderId||events.some(e=>e.clientId===clientId&&e.kind==="canceling"))return false;
      await store.recordEvent(clientId,"canceling","canceling");return true;
    },
    async recordScopedFill(scope,botId,product,clientId,venueId,facts){
      const i=intents.get(clientId),b=bots.get(botId);
      if(!i||!b||i.botId!==botId||i.tenantId!==scope.tenantId||i.memberId!==scope.memberId||
        b.tenantId!==scope.tenantId||b.memberId!==scope.memberId||i.instrumentId!==product||b.instrumentId!==product||
        i.terms.product!==product)throw new TestnetFillScopeError();
      await store.recordFill(venueId,clientId,botId,facts);
    },
    async recordFill(venueId, clientId, botId, facts) {
      if (!fills.has(venueId)) fills.set(venueId, { venueId, clientId, botId, facts });
    },
    async close() {},
    _debug: { intents, events, fills, locks, riskDays, setDrain(value){drain=value;} },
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

    if (u.pathname === "/v2/users/trading_preferences") return Response.json({success:true,result:{user_id:42,default_auto_topup:true}});
    if (u.pathname === "/v2/products") {
      return Response.json({
        success: true,
        result: [qualifiedProduct],
      });
    }
    if (u.pathname === "/v2/wallet/balances") {
      if (opts.rejectAuth) return Response.json({ success: false, error: { code: "invalid_api_key" } }, { status: 401 });
      return Response.json({
        success: true,
        result: [{ user_id: 42, asset_symbol: "USD", balance: "1000.0", available_balance: "950.0", blocked_margin: "50.0" }],
      });
    }
    if (u.pathname === "/v2/positions/margined") {
      if (opts.failPositions) return Response.json({ success: false }, { status: 503 });
      const pos = typeof opts.position === "function" ? opts.position() : (opts.position ?? []);
      return Response.json({ success: true, result: pos });
    }
    if (u.pathname === "/v2/orders" && method === "GET") {
      const ords = typeof opts.openOrders === "function" ? opts.openOrders() : (opts.openOrders ?? []);
      return Response.json({ success: true, result: ords, meta:{after:null} });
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
      if (opts.fills) return Response.json({ success: true, result: opts.fills(), meta:{after:null} });
      return Response.json({
        success: true,
        meta:{after:null}, result: [{ id: "f1", order_id: "999", product_id: 27, product_symbol: "BTCUSD", side: "buy", size: "1", price: "95000", commission: "0.05", created_at: "2026-12-23T12:00:00Z" }],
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
  assert.equal(errPos.lastError, "/v2/positions/margined HTTP 503 http_failure");

  const okSvc = createTestnetService(SECRET_ENV, store, mockDeltaTransport().fn);
  const good = await okSvc.enroll(scopeA, { apiKey: "testkey1234", apiSecret: "testsecret1234", accountId: "42" });
  assert.equal(good.state, "connected");
  assert.ok(!JSON.stringify(good).includes("testsecret1234"));
  assert.ok(futuresValid("TestnetBrokerStatus", good));

  assert.equal((await okSvc.enroll(scopeB,{apiKey:"testkey1234",apiSecret:"testsecret1234",accountId:"43"})).state,"unauthorized");
  await assert.rejects(okSvc.enroll(scopeB,{apiKey:"testkey1234",apiSecret:"testsecret1234"}), error=>error.status===409);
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
  let historicalPages=0, missingMeta=true;
  // Override POST /v2/orders dynamically
  const transport = async (url, init) => {
    if (url.pathname==="/v2/fills"&&url.searchParams.has("product_ids")){
      assert.equal(url.searchParams.has("start_time"),false);
      if(missingMeta)return Response.json({success:true,result:[
        {id:"f1",order_id:"999",product_id:27,side:"buy",size:1,price:"95000",created_at:1700000000123456}
      ]});
      historicalPages++;
      assert.equal(url.searchParams.get("page_size"),"50");
      const page=Number(url.searchParams.get("after"));
      if(page<11){
        const result=Array.from({length:50},(_,i)=>({id:"old-"+(page*50+i),order_id:"888",product_id:27,
          price:"95000",size:1,side:"buy",created_at:1700000000123456-page*50-i}));
        return Response.json({success:true,result,meta:{after:String(page+1)}});
      }
      assert.equal(page,11);
    }
    if (new URL(String(url)).pathname === "/v2/orders" && init?.method === "POST" && failOrderSubmit) {
      throw Error("simulated_crash_after_submit");
    }
    return mock.fn(url, init);
  };

  const svc = createTestnetControlService(SECRET_ENV, store, async(url,init)=>{
    assert.equal(init.method,"GET");return transport(url,init);
  }, () => nowSec * 1000);
  const engine = createTestnetExecutionService(SECRET_ENV, store, transport, () => nowSec * 1000);
  assert.equal(svc.executionArmed(),true);
  assert.equal("tickAll" in svc,false);assert.equal("reconcileOnStartup" in svc,false);assert.equal("maintenanceSnapshot" in svc,false);
  assert.equal("command" in engine,false);assert.equal("enroll" in engine,false);assert.equal("revealApiKey" in engine,false);
  assert.ok(Object.isFrozen(svc)&&Object.isFrozen(engine));
  const scope = { tenantId: randomUUID(), memberId: randomUUID() };
  await svc.enroll(scope, { apiKey: "testkey1234", apiSecret: "testsecret1234" });

  const b1 = await svc.command(scope, {
    action: "create", instrumentId: "27", strategyId: "TA-001.futures@1", frame: "5m",
    positionSize: "1", maxPositionSize: "2", maxDailyLoss: "100", stopLossPct: "2", takeProfitPct: "4", leverage: "2",
  });
  assert.deepEqual(b1.bot.fills, []);
  assert.equal(b1.bot.pnl.realized, null);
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
  await engine.tickAll(async()=>true);
  const intents = [...store._debug.intents.values()];
  assert.equal(intents.length, 1);
  assert.equal(intents[0].state, "unknown");

  // Restart reconciliation settles unknown intent via client_order_id lookup & fills
  failOrderSubmit = false;
  await engine.reconcileOnStartup(async()=>true);
  assert.equal(store._debug.intents.get(intents[0].clientId).state,"unknown");
  assert.equal(store._debug.fills.size,0);
  missingMeta=false;
  await engine.reconcileOnStartup(async()=>true);
  assert.equal(store._debug.intents.get(intents[0].clientId).state, "observed_filled");
  assert.equal(store._debug.fills.size, 1);
  assert.equal(historicalPages,12);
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
  await seedRunningFixture(store,scope,b.bot);

  // Stale candles must not submit order
  await svc.tickAll(async()=>true);
  assert.equal(store._debug.intents.size, 0);

  await store.withLock(scope,"27",async()=>{
    const stopped = await svc.command(scope,{action:"emergency_stop",id:b.bot.id});
    assert.equal(stopped.bot.state,"emergency_stopped");
    assert.equal((await store.getBot(scope,b.bot.id)).stopPending,true);
    assert.equal(store._debug.intents.size,0);
  });
  await createTestnetService(SECRET_ENV,store,transport,()=>nowSec*1000).tickAll(async()=>true);
  const stopped = await store.getBot(scope,b.bot.id);
  assert.equal(stopped.stopPending,true);
  assert.match(stopped.lastError,/Residual account position/);
  assert.equal(openOrders.length,1);
  assert.equal(position.length,1);

  position=[];
  await createTestnetService(SECRET_ENV,store,transport,()=>nowSec*1000).tickAll(async()=>true);

  // Revoked authorization halts running bot
  const b2 = await svc.command(scope, {
    action: "create", instrumentId: "27", strategyId: "TA-001.futures@1", frame: "5m",
    positionSize: "1", maxPositionSize: "5", maxDailyLoss: "100", stopLossPct: "2", takeProfitPct: "4",
  });
  await seedRunningFixture(store,scope,b2.bot);
  await svc.tickAll(async () => false);
  const afterRevoke = await store.getBot(scope, b2.bot.id);
  assert.equal(afterRevoke.state, "paused");
  assert.match(afterRevoke.lastError ?? "", /authorization revoked/i);
});

test("router enforces CSRF, permissions, and 409 when per-instrument lock is busy", async (t) => {
  const store = createMemoryStore();
  const svc = createTestnetControlService(SECRET_ENV, store, mockDeltaTransport().fn);
  const scope = { tenantId: randomUUID(), memberId: randomUUID() };
  await svc.enroll(scope, { apiKey: "testkey1234", apiSecret: "testsecret1234" });
  const created = await svc.command(scope, {
    action: "create", instrumentId: "27", strategyId: "TA-001.futures@1", frame: "5m",
    positionSize: "1", maxPositionSize: "5", maxDailyLoss: "100", stopLossPct: "2", takeProfitPct: "4",
  });

  let perms = ["bot.manage", "audit.read", "account.read"],activeSession=true;
  const csrf = randomUUID();
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.session = { tenantId: scope.tenantId, userId: scope.memberId, csrfToken: csrf, permissions: perms, sessionRevision:"1" };
    res.locals.token="test-router-session";
    next();
  });
  app.use("/testnet", testnetRouter(svc,{withSession:async(_token,_session,work)=>{if(!activeSession)throw Error("unauthorized");return work();}}));
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => new Promise((r) => srv.close(r)));
  const base = `http://127.0.0.1:${srv.address().port}/testnet`;

  store.requestMetrics=async()=>({recent:2,cooling:false});
  const health=await fetch(base+"/sync-health");
  assert.equal(health.headers.get("cache-control"),"no-store");
  const payload=await health.json();
  assert.equal(payload.provider,undefined);
  assert.equal(payload.api,undefined);
  assert.equal(payload.fresh,true);
  for(const value of [scope.memberId,scope.tenantId,"testkey1234","testsecret1234"])
    assert.equal(JSON.stringify(payload).includes(value),false);
  const resumeUrl=base+"/bots/resume-preview?id="+created.bot.id;
  assert.equal((await fetch(resumeUrl)).status,403);
  const previewHeaders={"X-CSRF-Token":csrf};
  const preview=await fetch(resumeUrl,{headers:previewHeaders});
  assert.equal(preview.status,200);assert.equal(preview.headers.get("cache-control"),"private, no-store");
  assert.equal((await preview.json()).action,"start");
  assert.equal((await fetch(resumeUrl+"&other=1",{headers:previewHeaders})).status,422);
  assert.equal((await fetch(base+"/bots/resume-preview?id="+randomUUID(),{headers:previewHeaders})).status,404);
  activeSession=false;
  assert.equal((await fetch(resumeUrl,{headers:previewHeaders})).status,403);
  activeSession=true;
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
  assert.equal((await fetch(resumeUrl,{headers:previewHeaders})).status,403);
  assert.equal((await fetch(base+"/sync-health")).status,403);
  assert.equal((await fetch(base + "/broker")).status, 403);
});

test("emergency worker cancels only reconciled bot order and recovers a lost cancel acknowledgement",async()=>{
  const store=createMemoryStore();
  const scope={tenantId:randomUUID(),memberId:randomUUID()};
  const nowSec=1_700_000_000;
  const canceled=[];
  let badRemainder=true;
  const accountOrders=[{id:"501",product_id:27,side:"buy",size:"1",unfilled_size:"1",state:"open"},
    {id:"502",product_id:27,side:"buy",size:"1",unfilled_size:"1",state:"open"}];
  const mock=mockDeltaTransport({nowSec,openOrders:()=>accountOrders, fills:()=>[],
    lookupOrder:id=>({id:"501",client_order_id:id,product_id:27,side:"buy",size:"1",unfilled_size:canceled.length&&badRemainder?"-1":"1",
      state:canceled.length?"canceled":"open",reduce_only:false})});
  const transport=async(url,init)=>{
    if(init.method==="DELETE"){
      const id=String(JSON.parse(String(init.body)).id);
      canceled.push(id);
      accountOrders.splice(accountOrders.findIndex(order=>order.id===id),1);
      throw Error("lost cancel acknowledgement");
    }
    return mock.fn(url,init);
  };
  const make=()=>createTestnetService(SECRET_ENV,store,transport,()=>nowSec*1000);
  const service=make();
  await service.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const {bot}=await service.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",
    frame:"5m",positionSize:"1",maxPositionSize:"1",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
  await store.beginIntent({...scope,botId:bot.id,clientId:randomUUID().replaceAll("-",""),instrumentId:"27",
    terms:{action:"open",product:"27",side:"buy",size:1,limit:null},reservation:"1"});
  await service.command(scope,{action:"emergency_stop",id:bot.id});
  await make().tickAll(async()=>true);
  assert.equal((await store.getBot(scope,bot.id)).stopPending,true);
  badRemainder=false;
  await make().tickAll(async()=>true);
  assert.deepEqual(canceled,["501"]);
  assert.deepEqual(accountOrders.map(order=>order.id),["502"]);
  assert.equal((await store.getBot(scope,bot.id)).stopPending,false);
  assert.equal(mock.calls.filter(call=>call.method==="POST").length,0);
});

test("disarmed enrollment signs TESTNET GETs, verifies both identities losslessly and reuses wallet snapshot", async () => {
  const store = createMemoryStore();
  const scope = {tenantId:randomUUID(), memberId:randomUUID()};
  const input = {apiKey:randomUUID(), apiSecret:randomUUID(), accountId:"9007199254740993"};
  const {createHmac} = await import("node:crypto");
  const paths = [];
  const fallback = mockDeltaTransport();
  let valid = true;
  const svc = createTestnetService({TA_TESTNET_SECRET_KEY:randomUUID()},store,async (url, init) => {
    paths.push(url.pathname);
    valid &&= url.origin === "https://cdn-ind.testnet.deltaex.org" && init.method === "GET" && init.redirect === "error";
    if (paths.length <= 2) {
      const expected = createHmac("sha256", input.apiSecret).update("GET1700000000"+url.pathname).digest("hex");
      valid &&= init.headers.timestamp === "1700000000" && init.headers.signature === expected &&
        init.headers["api-key"] === input.apiKey && !url.search && !init.body;
      return new Response(paths.length === 1 ?
        '{"success":true,"result":{"user_id":9007199254740993,"default_auto_topup":true}}' :
        '{"success":true,"result":[{"user_id":"9007199254740993","asset_symbol":"USD","balance":"1","available_balance":"1"}]}');
    }
    return fallback.fn(url,init);
  },()=>1700000000999);
  const status = await svc.enroll(scope,input);
  assert.equal(status.state,"connected");
  assert.equal(valid,true);
  assert.deepEqual(paths.slice(0,2),["/v2/users/trading_preferences","/v2/wallet/balances"]);
  assert.equal(paths.filter(p=>p==="/v2/wallet/balances").length,1);
  assert.equal(paths.includes("/v2/profile"),false);
  assert.equal((await store.getBroker(scope)).venueUserId,input.accountId);
});

test("identity failures disclose only endpoint, HTTP status and safe reasons; no binding on ambiguity", async () => {
  const sensitive = randomUUID();
  const scope = {tenantId:randomUUID(), memberId:randomUUID()};
  for (const [wallet, status, body, expected] of [
    [false,403,{error:"UnauthorizedApiAccess",message:sensitive},/403 permission_denied code=UnauthorizedApiAccess/],
    [false,401,{error:{code:"SignatureExpired",context:sensitive}},/401 clock_skew code=SignatureExpired/],
    [false,401,{error:"Signature Mismatch"},/401 signature_mismatch/],
    [false,200,{success:true,result:{id:42}},/missing_or_invalid result.user_id/],
    [false,200,{success:true,result:{user_id:43}},/accountId mismatch/],
    [true,401,{error:{code:sensitive}},/401 authentication_denied/],
    [true,200,{success:true,result:[]},/missing_or_invalid/],
    [true,200,{success:true,result:[{id:42}]},/missing_or_invalid/],
    [true,200,{success:true,result:[{user_id:42},{user_id:43}]},/identity mismatch/],
    [true,503,{error:{code:sensitive}},/503 http_failure/],
    [true,0,null,/HTTP unavailable transport_failure/],
  ]) {
    const store = createMemoryStore();
    const svc = createTestnetService({TA_TESTNET_SECRET_KEY:randomUUID()},store,async url=>{
      if (wallet && url.pathname.endsWith("trading_preferences")) return Response.json({success:true,result:{user_id:42}});
      if (!status) throw Error(sensitive);
      return Response.json(body,{status});
    });
    const result = await svc.enroll(scope,{apiKey:sensitive,apiSecret:sensitive,accountId:"42"});
    assert.equal(result.enrolled,false);
    assert.equal(result.state, status === 0 || status === 503 ? "error" : "unauthorized");
    assert.ok(result.lastError.startsWith(wallet?"/v2/wallet/balances HTTP":"/v2/users/trading_preferences HTTP"));
    assert.match(result.lastError,expected);
    assert.ok(!JSON.stringify(result).includes(sensitive));
    assert.ok(!await store.getBroker(scope));
    assert.ok(futuresValid("TestnetBrokerStatus",result));
  }
});


test("public product pages deduplicate, sort and retain BTCUSD 84", async () => {
  const store = createMemoryStore();
  const base = mockDeltaTransport();
  const scope = {tenantId:randomUUID(),memberId:randomUUID()};
  const product = (id,symbol) => ({id,symbol,contract_type:"perpetual_futures",state:"live",tick_size:"0.5",contract_value:"0.001",settling_asset:{symbol:"USD"}});
  const service = createTestnetService(SECRET_ENV,store,async (url,init) => {
    if (url.pathname !== "/v2/products") return base.fn(url,init);
    assert.equal(url.searchParams.get("contract_types"),"perpetual_futures");
    assert.equal(url.searchParams.get("states"),"live");
    if (!url.searchParams.has("after")) return Response.json({success:true,meta:{after:"next"},result:[product(85,"ETHUSD"),product(84,"BTCUSD")]});
    return Response.json({success:true,meta:{after:null},result:[product(84,"BTCUSD"),product(86,"SOLUSD"),{...product(87,"BADUSD"),tick_size:null}]});
  });
  const status = await service.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  assert.equal(status.state,"connected");
  assert.deepEqual(status.instruments.map(x=>x.id),["84","85","86"]);
});

test("empty and malformed product catalogues fail closed", async () => {
  for (const result of [[],null]) {
    const store = createMemoryStore(),base = mockDeltaTransport();
    const service = createTestnetService(SECRET_ENV,store,(url,init)=>url.pathname === "/v2/products" ? Response.json({success:true,result,meta:{after:null}}) : base.fn(url,init));
    const status = await service.enroll({tenantId:randomUUID(),memberId:randomUUID()},{apiKey:"testkey1234",apiSecret:"testsecret1234"});
    assert.equal(status.state,"error");
    assert.match(status.lastError,/empty_eligible_catalogue|response_schema_failure/);
  }
});

test("zero-bot enrolled broker repairs an empty stored catalogue without arming", async () => {
  const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()};
  const base=mockDeltaTransport();
  const svc=createTestnetService({TA_TESTNET_SECRET_KEY:SECRET_ENV.TA_TESTNET_SECRET_KEY},store,base.fn);
  const enrolled=await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  assert.equal(enrolled.state,"connected");
  const prior=await store.getBroker(scope);
  await store.refreshBroker({...prior,snapshot:{...prior.snapshot,instruments:[]}});
  assert.equal((await svc.board(scope)).items.length,0);
  assert.equal((await svc.board(scope)).instruments.length,0);
  const repaired=await svc.refresh(scope);
  assert.equal(repaired.instruments.some(x=>x.symbol==="BTCUSD"),true);
  assert.equal((await svc.board(scope)).instruments.some(x=>x.symbol==="BTCUSD"),true);
  assert.equal((await store.getBroker(scope)).generation,prior.generation);
});

test("idle synchronization bounds reads, expires marks and honors revocation and disarmed stops",async()=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()};
 let now=1700000000000;
 const mock=mockDeltaTransport();
 const svc=createTestnetService({TA_TESTNET_SECRET_KEY:SECRET_ENV.TA_TESTNET_SECRET_KEY},store,mock.fn,()=>now);
 await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
 mock.calls.length=0;
 for(let i=0;i<60;i++){now+=1000;await svc.tickAll(async()=>true);}
 assert.equal(mock.calls.length,24);
 assert.equal((await svc.getStatus(scope)).instruments[0].markPrice,null);
 now+=20000;
 await svc.tickAll(async()=>false);
 assert.equal(mock.calls.length,24);
 assert.equal((await svc.board(scope)).brokerState,"error");
 const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
  positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
 assert.equal(mock.calls.length,28);
 await svc.command(scope,{action:"emergency_stop",id:bot.id});
 now+=20000;
 await svc.tickAll(async()=>true);
 assert.equal(mock.calls.length,32);
 assert.ok(mock.calls.every(c=>c.method==="GET"));
});

test("maintenance bypasses a warm refresh while retaining quota and persisted backoff",async()=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()};
 const opts={},mock=mockDeltaTransport(opts);
 const svc=createTestnetService(SECRET_ENV,store,mock.fn,()=>1700000000000);
 await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
 mock.calls.length=0;
 await svc.refresh(scope);
 assert.equal(mock.calls.length,0);
 opts.failPositions=true;
 assert.equal((await svc.maintenanceSnapshot(scope)).state,"error");
 assert.equal(mock.calls.length,4);
 await svc.maintenanceSnapshot(scope);
 assert.equal(mock.calls.length,4);
 assert.ok(mock.calls.every(c=>c.method==="GET"));
});

test("paged account snapshot overlaps fills, retains history and preserves enrollment on loop or rotation failure",async()=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()};
 const mock=mockDeltaTransport(),requests=[];
 let now=1700000000000,phase="first";
 const fill={id:"abc",product_id:27,price:"90000",size:"1",side:"buy",created_at:new Date(now).toISOString()};
 const order={id:65,product_id:27,state:"open",size:"1",side:"buy"};
 const transport=async(url,init)=>{
  assert.equal(init.method,"GET");
  if(!["/v2/orders","/v2/fills"].includes(url.pathname))return mock.fn(url,init);
  requests.push(url);
  const after=url.searchParams.get("after");
  const isFill=url.pathname==="/v2/fills";
  if(phase==="changed"&&isFill)return Response.json({success:true,meta:{after:null},result:[{...fill,price:"1"}]});
  if(phase==="loop"&&isFill)return Response.json({success:true,result:[],meta:{after:"private-cursor"}});
  if(phase==="delta"&&isFill)return Response.json({success:true,meta:{after:null},result:[{...fill,id:"new"}]});
  const row=isFill?fill:order;
  return Response.json({success:true,result:after?[row,{...row,id:isFill?"def":66}]:[row],meta:{after:after?null:"a+/="}});
 };
 const svc=createTestnetService(SECRET_ENV,store,transport,()=>now);
 const initial=await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
 assert.equal(initial.state,"connected");
 assert.deepEqual(initial.fills.map(f=>f.id),["abc","def"]);
 assert.deepEqual(initial.orders.map(o=>o.id),["65","66"]);
 assert.ok(requests.filter(u=>u.pathname==="/v2/orders").every(u=>u.searchParams.get("state")==="open,pending"));
 assert.equal(requests.filter(u=>u.searchParams.get("after")==="a+/=").length,2);
 const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
  positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
 now+=20000;phase="delta";
 const priorRequests=requests.length;
 const delta=await svc.refresh(scope);
 const deltaReads=requests.slice(priorRequests).filter(u=>u.pathname==="/v2/fills");
 assert.equal(deltaReads[0].searchParams.get("start_time"),"1699999940000000");
 // Explicit refresh may corroborate unavailable closure metadata with one bounded full read.
 assert.equal(deltaReads.length,2);assert.equal(deltaReads[1].searchParams.get("start_time"),null);
 assert.deepEqual(delta.fills.map(f=>f.id),["new","abc","def"]);
 now+=20000;phase="changed";
 const conflict=await svc.refresh(scope);
 assert.equal(conflict.lastError,"/v2/fills conflicting_duplicate");
 assert.deepEqual(conflict.fills,delta.fills);
 now+=20000;phase="loop";
 const failed=await svc.refresh(scope);
 assert.equal(failed.state,"error");
 assert.equal(failed.lastError,"/v2/fills pagination_invalid");
 assert.equal(failed.enrolled,true);
 assert.deepEqual(failed.fills,delta.fills);
 const saved=structuredClone(await store.getBroker(scope));
 const rotation=await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
 assert.equal(rotation.enrolled,true);
 assert.equal(rotation.state,"error");
 assert.ok(futuresValid("TestnetBrokerStatus",rotation));
 assert.deepEqual(rotation.orders,delta.orders);
 assert.deepEqual(structuredClone(await store.getBroker(scope)),saved);
 const count=requests.length;
 await svc.refresh(scope);
 assert.equal(requests.length,count);
 const board=await svc.board(scope);
 assert.equal(board.brokerState,"error");
 assert.equal(board.items[0].id,bot.id);
 assert.deepEqual(board.instruments,[]);
 assert.ok(futuresValid("TestnetBotBoard",board));
 await assert.rejects(svc.command(scope,{action:"start",id:bot.id,revision:bot.revision}),/Fresh TESTNET/);
 await assert.rejects(svc.disconnect(scope,work=>work()),error=>error.status===409);
 assert.equal((await svc.board(scope)).items[0].id,bot.id);
});

test("open order pagination rejects conflicting rows, exhausted windows and throttled continuations",async()=>{
 for(const [kind,count] of [["conflict",2],["limit",10],["quota",2]]){
  let pages=0;
  const mock=mockDeltaTransport();
  const service=createTestnetService(SECRET_ENV,createMemoryStore(),async(url,init)=>{
   if(url.pathname!=="/v2/orders")return mock.fn(url,init);
   pages++;
   if(kind==="quota"&&pages===2)return Response.json({success:false},{status:429,headers:{"Retry-After":"30"}});
   return Response.json({success:true,result:[{id:1,product_id:27,size:kind==="conflict"?pages:1}],meta:{after:String(pages)}});
  });
  const status=await service.enroll({tenantId:randomUUID(),memberId:randomUUID()},{apiKey:randomUUID(),apiSecret:randomUUID()});
  assert.equal(status.state,"error");
  assert.equal(status.enrolled,false);
  assert.equal(pages,count);
  assert.match(status.lastError,/conflicting_duplicate|pagination_limit|HTTP 429/);
 }
});

test("incremental fills preserve Delta epoch and zoned ISO microseconds across refresh",async()=>{
 for(const timestamp of [1700000000123456,"1700000000123456","2023-11-14T22:13:20.123456Z","2023-11-15T03:43:20.123456+05:30"]){
  const scope={tenantId:randomUUID(),memberId:randomUUID()};
  const starts=[];
  let now=1700000001000;
  const mock=mockDeltaTransport({fills:()=>[{id:"ab",product_id:27,price:"90000",size:"1",created_at:timestamp}]});
  const svc=createTestnetService(SECRET_ENV,createMemoryStore(),(url,init)=>{
   if(url.pathname==="/v2/fills"){
    assert.equal(url.searchParams.get("page_size"),"50");
    starts.push(url.searchParams.get("start_time"));
   }
   return mock.fn(url,init);
  },()=>now);
  assert.equal((await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()})).state,"connected");
  now+=20000;
  assert.equal((await svc.refresh(scope)).state,"connected");
  assert.deepEqual(starts,[null,"1699999940123456"]);
 }
});

test("invalid fill timestamps and unproven order or fill termination fail closed",async()=>{
 const sample={id:"abc",product_id:27,price:"90000",size:1};
 const check=async(path,meta,result,error)=>{
  const mock=mockDeltaTransport();
  const svc=createTestnetService(SECRET_ENV,createMemoryStore(),(url,init)=>url.pathname===path?
    Response.json({success:true,result,meta}):mock.fn(url,init));
  const status=await svc.enroll({tenantId:randomUUID(),memberId:randomUUID()},{apiKey:randomUUID(),apiSecret:randomUUID()});
  assert.equal(status.state,"error");
  assert.equal(status.enrolled,false);
  assert.match(status.lastError,error);
 };
 for(const created_at of [1700000000,1700000000000,"9999999999999999","2024-02-31T12:00:00Z","2024-01-01","bad"])
  await check("/v2/fills",{after:null},[{...sample,created_at}],/invalid_timestamp/);
 for(const path of ["/v2/orders","/v2/fills"])
  for(const meta of [undefined,null,{},[],{after:false},{after:0},{after:""},{after:" next"}])
   await check(path,meta,[],/invalid_page|pagination_invalid/);
 await check("/v2/fills",{after:null},Array(51).fill(sample),/invalid_page/);
});

test("quarantined historical attribution cannot restart or issue another lookup on startup",async()=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()};
 const mock=mockDeltaTransport();
 const svc=createTestnetService(SECRET_ENV,store,mock.fn,()=>1700000000000);
 await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
 const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
   positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
 store.isQuarantined=async id=>id===bot.id;
 let lookups=0;
 store.listUnresolvedIntents=async()=>{lookups++;return [];};
 mock.calls.length=0;
 await assert.rejects(svc.command(scope,{action:"start",id:bot.id,revision:bot.revision}),e=>e.status===409&&/quarantined/.test(e.message));
 await svc.reconcileOnStartup(async()=>true);
 assert.equal(lookups,0);
 assert.equal(mock.calls.length,0);
 assert.equal((await svc.board(scope)).items[0].state,"stopped");
});

test("TESTNET lifecycle router requires scoped permission, CSRF, strict payload and a final session fence",async t=>{
 const id=randomUUID(),session={tenantId:randomUUID(),userId:randomUUID(),permissions:["account.read","audit.read","bot.manage"],csrfToken:randomUUID()};
 let revoked=false,commits=0;
 const app=express();
 app.use(express.json());
 app.use((req,res,next)=>{res.locals.session=session;res.locals.token="fixture";next();});
 app.use(testnetRouter({retirement:{
   async list(scope,filter){assert.equal(scope.memberId,session.userId);assert.equal(filter,"archived");return {mode:"TESTNET",items:[]};},
   async apply(scope,kind,input,key,fence){
    assert.equal(scope.tenantId,session.tenantId);
    return fence(async()=>{commits++;return {id:input.id,disposition:kind};});
   }
 }},{withSession:async(token,s,work)=>{assert.equal(s,session);if(revoked)throw Error("unauthorized");return work();}}));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const root='http://127.0.0.1:'+server.address().port+'/bots/';
 const base={id,revision:"1",generation:"1",confirmation:"archive"};
 const post=(b,csrf=session.csrfToken)=>fetch(root+"archive",{method:"POST",headers:{"Content-Type":"application/json","X-CSRF-Token":csrf,"Idempotency-Key":randomUUID()},body:JSON.stringify(b)});
 assert.equal((await fetch(root+"lifecycle?filter=archived")).status,200);
 assert.equal((await fetch(root+"lifecycle?filter=invalid")).status,422);
 assert.equal((await post(base,"invalid")).status,403);
 assert.equal((await post({...base,memberId:randomUUID()})).status,422);
 assert.equal((await post({...base,confirmation:"delete"})).status,422);
 assert.equal((await post(base)).status,200);
 revoked=true;
 assert.equal((await post(base)).status,403);
 session.permissions=["account.read"];
 assert.equal((await fetch(root+"lifecycle")).status,403);
 assert.equal(commits,1);
});

test("private hints coalesce, recover stopped partial fills and external cancellation without writes",async()=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()};
 let now=1700000000000,notify,closed=0,state="open";
 const mock=mockDeltaTransport({
  lookupOrder:cid=>({id:501,client_order_id:cid,product_id:27,side:"buy",size:2,unfilled_size:1,state,reduce_only:false}),
  fills:()=>[{id:"hint1",order_id:501,product_id:27,size:1,side:"buy",price:"101",created_at:1699999999000000}]
 });
 const make=()=>createTestnetService({TA_TESTNET_SECRET_KEY:SECRET_ENV.TA_TESTNET_SECRET_KEY},store,mock.fn,()=>now,
   (_,signal)=>{notify=signal;return ()=>closed++;});
 const svc=make();
 await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
 const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
  positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
 const id=randomUUID().replaceAll("-","");
 await store.beginIntent({...scope,clientId:id,botId:bot.id,instrumentId:"27",terms:{product:"27",side:"buy",size:2,action:"open"}});
 store.recoveryBots=async()=>[bot.id];
 await svc.tickAll(async()=>true);
 mock.calls.length=0;
 notify();notify();now+=1000;await svc.tickAll(async()=>true);
 assert.equal(mock.calls.length,0);
 now+=1000;await svc.tickAll(async()=>true);
 assert.equal(store._debug.intents.get(id).state,"observed_working");
 assert.equal(store._debug.fills.size,1);
 svc.close();
 assert.equal(closed,1);
 const restarted=make();
 await restarted.reconcileOnStartup(async()=>true);
 await restarted.tickAll(async()=>true);
 state="unrecognized";notify();now+=2500;await restarted.tickAll(async()=>true);
 assert.equal((await store.getBot(scope,bot.id)).state,"stopped");
 assert.equal(store._debug.intents.get(id).state,"discrepancy");
 state="cancelled";notify();now+=2500;await restarted.tickAll(async()=>true);
 assert.equal(store._debug.intents.get(id).state,"observed_canceled");
 assert.equal(store._debug.fills.size,1);
 await restarted.tickAll(async()=>false);
 assert.equal(closed,2);
 assert.ok(mock.calls.every(c=>c.method==="GET"));
 restarted.close();
});

test("closing candidates require complete local history and preserve ambiguity",async()=>{
 const {closureCandidates}=await import("../src/testnet/retirement.ts");
 const entry={id:"1",product_id:91,side:"sell",size:20,created_at:1};
 const exit={...entry,id:"2",order_id:123,side:"buy",created_at:2};
 const read=rows=>closureCandidates(rows,"91",-20n,[entry],Number);
 assert.throws(()=>read([exit]),/incomplete close history/);
 assert.deepEqual(read([entry,{...exit,size:19}]).candidates,[]);
 assert.deepEqual(read([entry,exit]).candidates,["123"]);
 assert.deepEqual(read([entry,exit,{...exit,id:"3",order_id:234}]).candidates,["123","234"]);
});

test("BTCUSD Channel Breaker consumes each closed 5m breakout once across restart; protection still runs",async()=>{
  const store=createMemoryStore(), scope={tenantId:randomUUID(),memberId:randomUUID()};
  const base=1700000100;
  let now=base+39, mark=48000, posts=0;
  const mock=mockDeltaTransport({
    position:()=>posts?[{product_id:27,size:-10,entry_price:48000,mark_price:mark}]:[],
    lookupOrder:cid=>({id:999,client_order_id:cid,product_id:27,side:"sell",size:10,unfilled_size:0,state:"closed",reduce_only:false}),
    fills:()=>posts?[{id:"abc123",order_id:999,product_id:27,side:"sell",size:10,price:"48000",created_at:(base+39)*1e6}].map(qualifiedFill):[]
  });
  const transport=async(url,init)=>{
    if(url.pathname==="/v2/history/candles"){
      const close=now-now%300;
      return Response.json({success:true,result:Array.from({length:5},(_,i)=>({
        time:close-(5-i)*300,high:48200,low:i===4?47999:48050,close:i===4?48000:48100
      }))});
    }
    if(init.method==="POST"){
      posts++;
      if(posts===2)return Response.json({success:false,error:{code:"insufficient_margin"}},{status:400});
    }
    return mock.fn(url,init);
  };
  const service=()=>createTestnetService(SECRET_ENV,store,transport,()=>now*1000);
  let svc=service();
  await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-002.futures@1",frame:"5m",
    positionSize:"10",maxPositionSize:"100",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
  await svc.command(scope,{action:"start",id:bot.id,revision:bot.revision});
  const tick=()=>svc.tickAll(async()=>true);
  await tick();
  assert.equal(posts,1);
  now+=75;
  await tick();
  assert.equal(await store.netConfirmedLots(bot.id),-10);
  assert.equal(posts,1);
  svc.close();
  svc=service();
  now+=75;
  await tick();
  assert.equal(posts,1);
  now=base+310;
  await tick();
  assert.equal(posts,2);
  assert.deepEqual([...store._debug.intents.values()].map(i=>i.state),["observed_filled","observed_rejected"]);
  assert.equal((await store.listUnresolvedIntents(bot.id)).length,0);
  assert.equal((await store.listActivity(bot.id)).at(-1).event,"entry_rejected");
  now+=75;
  await tick();
  assert.equal(posts,2);
  assert.equal(await store.netConfirmedLots(bot.id),-10);
  mark=49200;
  now+=75;
  await tick();
  assert.equal(posts,3);
  assert.equal(mock.calls.at(-1).body.reduce_only,true);
  assert.equal(mock.calls.at(-1).body.side,"buy");
  svc.close();
});

test("ambiguous margin responses remain unresolved, even after a missing lookup",async()=>{
 for(const [status,body] of [[500,{success:false}],[400,{success:true,result:{id:123}}],[400,{success:false,result:{id:123}}]]){
  const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore(),mock=mockDeltaTransport();
  let writes=0;
  const svc=createTestnetService(SECRET_ENV,store,async(url,init)=>{
    if(init.method==="POST"){
      writes++;
      return Response.json({...body,error:{code:"insufficient_margin"}},{status});
    }
    if(url.pathname.includes("/client_order_id/"))return Response.json({success:false,error:{code:"order_not_found"}},{status:400});
    return mock.fn(url,init);
  },()=>1700000000000);
  await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
    positionSize:"1",maxPositionSize:"2",maxDailyLoss:"10",stopLossPct:"2",takeProfitPct:"4"});
  await svc.command(scope,{action:"start",id:bot.id,revision:bot.revision});
  await svc.tickAll(async()=>true);
  await svc.reconcileOnStartup(async()=>true);
  assert.equal(writes,1);
  assert.equal((await store.listUnresolvedIntents(bot.id))[0].state,"unknown");
  assert.equal(store._debug.fills.size,0);
  svc.close();
 }
});

test("attributed TESTNET protection is independent of unavailable, stale or duplicate signal candles",async()=>{
  for (const [kind,side,mark] of [["http","buy",92000],["stale","sell",98000],["duplicate","buy",100000],["halt-evidence","buy",92000]]) {
    const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
    const at=1700000100000, size=side==="buy"?2:-2;
    if(kind==="halt-evidence")store.beginDailyRiskEvaluation=async()=>{throw Error("unavailable");};
    const mock=mockDeltaTransport({position:[{product_id:27,size,entry_price:95000,mark_price:mark,unrealized_pnl:"0"}]});
    let candleCalls=0;
    const transport=async(url,init)=>{
      if(url.pathname==="/v2/history/candles"){
        candleCalls++;
        if(kind==="http")return Response.json({success:false},{status:503});
        if(kind==="stale")return Response.json({success:true,result:[{time:1,close:1,high:1,low:1}]});
        return Response.json({success:true,result:[{time:1,close:1,high:1,low:1},{time:1,close:1,high:1,low:1}]});
      }
      return mock.fn(url,init);
    };
    const svc=createTestnetService(SECRET_ENV,store,transport,()=>at);
    await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
    const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
      positionSize:"2",maxPositionSize:"6",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
    await store.beginIntent({clientId:"historical",botId:bot.id,...scope,instrumentId:"27",
      terms:{action:"open",product:"27",side,size:2,limit:null},reservation:"0"});
    await store.recordFill("historical-fill","historical",bot.id,{side,size:2,product_id:27,price:"95000"});
    await store.recordEvent("historical","observed","observed_filled",{}, "777");
    await seedRunningFixture(store,scope,bot);
    await svc.tickAll(async()=>true);
    const writes=mock.calls.filter(c=>c.method==="POST");
    assert.equal(writes.length,1,kind);
    assert.equal(writes[0].body.reduce_only,true,kind);
    assert.equal(writes[0].body.side,side==="buy"?"sell":"buy",kind);
    assert.equal(writes[0].body.size,2,kind);
    assert.equal(candleCalls,0,kind);
    svc.close();
  }
});

test("daily loss halt survives restart and recovery, protects open inventory and pauses only when flat",async()=>{
  const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
  let now=1700000100000, mark=94000, pnl="-120", flat=false, closeAt=0;
  const mock=mockDeltaTransport({
    position:()=>flat?[]:[{product_id:27,size:2,entry_price:95000,mark_price:mark,unrealized_pnl:pnl}],
    lookupOrder:cid=>({id:999,client_order_id:cid,product_id:27,side:"sell",size:2,unfilled_size:0,state:"closed",reduce_only:true}),
    fills:()=>flat?[{id:"close-fill",order_id:999,product_id:27,side:"sell",size:2,price:String(mark),created_at:closeAt*1000}].map(qualifiedFill):[],
  });
  const transport=async(url,init)=>{
    if(url.pathname==="/v2/history/candles")return Response.json({success:false},{status:503});
    return mock.fn(url,init);
  };
  const service=()=>createTestnetService(SECRET_ENV,store,transport,()=>now);
  let svc=service();
  const audit=store.appendActivity.bind(store);
  store.appendActivity=async(...args)=>{
    if(["daily_entry_halt","risk_halt"].includes(args[2]))throw Error("audit insert unavailable");
    return audit(...args);
  };
  await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
    positionSize:"2",maxPositionSize:"6",maxDailyLoss:"1",stopLossPct:"2",takeProfitPct:"4"});
  await seedQualifiedEntry(store,scope,bot,now);
  await seedRunningFixture(store,scope,bot);
  const tick=()=>svc.tickAll(async()=>true);
  const writes=()=>mock.calls.filter(c=>c.method==="POST");
  await tick();
  const latched=await store.getBot(scope,bot.id);
  assert.equal(latched.state,"running");
  assert.match(latched.lastError,/new entries halted/);
  assert.equal(writes().length,0);
  assert.equal(await store.beginDailyRiskEvaluation(latched,new Date(now).toISOString().slice(0,10)),"halted");
  svc.close();
  svc=service();
  now+=75000;
  pnl="0";mark=95000; // A temporary recovery must not clear the day's entry halt.
  await tick();
  assert.match((await store.getBot(scope,bot.id)).lastError,/new entries halted/);
  assert.equal(writes().length,0);
  now+=75000;mark=92000;
  await tick();
  assert.equal(writes().length,1);
  assert.equal(writes()[0].body.reduce_only,true);
  assert.equal(writes()[0].body.side,"sell");
  now+=75000;flat=true;closeAt=now;
  await tick();
  assert.equal(await store.netConfirmedLots(bot.id),0);
  const paused=await store.getBot(scope,bot.id);
  assert.equal(paused.state,"paused");
  const denied=await svc.resumePreview(scope,bot.id,resumeIdentity);
  assert.ok(denied.blockers.includes("daily_risk_halted"));
  await assert.rejects(svc.command(scope,{action:"resume",id:bot.id,revision:String(paused.revision)},undefined,resumeIdentity),/preview required|Refresh TESTNET/);
  now+=75000;
  await tick();
  assert.equal((await store.getBot(scope,bot.id)).state,"paused");
  assert.equal(writes().length,1);
  // Day rollover alone does not auto-resume a paused bot, but a deliberate
  // resume on the next UTC day is no longer fenced by yesterday's latch.
  now+=86400000;
  await tick();
  assert.equal((await store.getBot(scope,bot.id)).state,"paused");
  const nextDay=await store.getBot(scope,bot.id);
  // The mocked retained history omits the original entry; a new day alone
  // cannot establish ownership. Simulate an already-running worker to test
  // its separate day rollover behavior.
  const nextPreview=await svc.resumePreview(scope,bot.id,resumeIdentity);
  assert.ok(nextPreview.blockers.includes("risk_evidence_unavailable"));
  await seedRunningFixture(store,scope,nextDay);
  now+=75000;
  await tick();
  assert.equal((await store.getBot(scope,bot.id)).state,"running");
  assert.match((await store.getBot(scope,bot.id)).lastError,/candles unavailable/);
  assert.equal(writes().length,1);
  svc.close();
});

test("failed daily-risk completion leaves pending authority closed across restart even if P&L recovers",async()=>{
  const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
  let now=1700000100000,pnl="-120",mark=94000,fail=true;
  const complete=store.completeDailyRiskEvaluation.bind(store),audit=store.appendActivity.bind(store);
  store.completeDailyRiskEvaluation=async(...args)=>{
    if(fail&&args[2])throw Error("risk completion unavailable");
    return complete(...args);
  };
  store.appendActivity=async(...args)=>{
    if(args[2]==="daily_entry_halt")throw Error("independent audit unavailable");
    return audit(...args);
  };
  const mock=mockDeltaTransport({
    position:()=>[{product_id:27,size:2,entry_price:95000,mark_price:mark,unrealized_pnl:pnl}],
  });
  let candleCalls=0;
  const transport=async(url,init)=>{
    if(url.pathname==="/v2/history/candles"){
      candleCalls++;
      const end=Math.floor(now/1000);
      return Response.json({success:true,result:Array.from({length:5},(_,i)=>({
        time:end-(5-i)*300,close:94000+i*300,high:96000,low:93000
      }))});
    }
    return mock.fn(url,init);
  };
  const service=()=>createTestnetService(SECRET_ENV,store,transport,()=>now);
  let svc=service();
  await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
    positionSize:"2",maxPositionSize:"6",maxDailyLoss:"1",stopLossPct:"2",takeProfitPct:"4"});
  await seedQualifiedEntry(store,scope,bot,now);
  await seedRunningFixture(store,scope,bot);
  await svc.tickAll(async()=>true);
  assert.match((await store.getBot(scope,bot.id)).lastError,/evidence unavailable/);
  assert.equal(mock.calls.filter(c=>c.method==="POST").length,0);
  svc.close();
  fail=false;pnl="0";mark=95000;now+=75000;
  svc=service();await svc.tickAll(async()=>true);
  assert.match((await store.getBot(scope,bot.id)).lastError,/new entries halted/);
  assert.equal(mock.calls.filter(c=>c.method==="POST").length,0);
  assert.equal(candleCalls,0);
  svc.close();
});

test("Delta key reveal is explicit, session-fenced, owner-only and never returns the signing secret", async t=>{
  const store=createMemoryStore(),svc=createTestnetService(SECRET_ENV,store,mockDeltaTransport().fn);
  const tenantId=randomUUID(),memberId=randomUUID(),csrfToken=randomUUID(),token=randomUUID();
  const permissions=["bot.manage","audit.read","account.read"];
  let session={tenantId,userId:memberId,csrfToken,permissions},revoked=false;
  const scope={tenantId,memberId},apiKey=randomUUID(),apiSecret=randomUUID();
  const enrolled=await svc.enroll(scope,{apiKey,apiSecret});
  assert.equal(enrolled.enrolled,true);
  for(const credential of [apiKey,apiSecret])assert.ok(!JSON.stringify(await svc.getStatus(scope)).includes(credential));
  const app=express(),origin="https://terminal.invalid";
  app.use(express.json(),(_req,res,next)=>{res.locals.session=session;res.locals.token=token;next()});
  app.use(testnetRouter(svc,{withSession:async(actual,expected,work)=>{
    assert.equal(actual,token);assert.equal(expected,session);
    if(revoked)throw Error("unauthorized");
    return work();
  }},origin));
  const server=app.listen(0,"127.0.0.1");
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));await svc.close()});
  await new Promise(resolve=>server.once("listening",resolve));
  const url="http://127.0.0.1:"+server.address().port+"/broker/reveal-key";
  const read=(body={},csrf=csrfToken,Origin=origin)=>fetch(url,{method:"POST",headers:{Origin,"Content-Type":"application/json","X-CSRF-Token":csrf},body:JSON.stringify(body)});
  assert.equal((await fetch(url)).status,404);
  assert.equal((await read({},csrfToken,"http://terminal.invalid")).status,403);
  assert.equal((await read({},"bad")).status,403);
  assert.equal((await read({memberId})).status,422);
  const original=session;
  for(const change of [{userId:randomUUID()},{tenantId:randomUUID()},{permissions:["account.read"]}]){
    session={...original,...change};
    assert.equal((await read()).status,403);
  }
  session=original;revoked=true;
  assert.equal((await read()).status,403);
  revoked=false;
  const result=await read();
  assert.equal(result.status,200);
  assert.match(result.headers.get("cache-control"),/private, no-store/);
  assert.equal(result.headers.get("cdn-cache-control"),"no-store");
  assert.equal(result.headers.has("etag"),false);
  assert.deepEqual(await result.json(),{apiKey});
  await svc.disconnect(scope,work=>work());
  assert.equal((await read()).status,403);
});

test("deployment drain holds new entries without pausing running bots, then resumes on reopening",async()=>{
  const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
  let now=1700000100000;
  const mock=mockDeltaTransport();
  let candleCalls=0;
  const transport=async(url,init)=>{
    if(url.pathname==="/v2/history/candles"){
      candleCalls++;
      const end=Math.floor(now/1000);
      return Response.json({success:true,result:Array.from({length:5},(_,i)=>({
        time:end-(5-i)*300,close:94000+i*300,high:96000,low:93000
      }))});
    }
    return mock.fn(url,init);
  };
  const svc=createTestnetService(SECRET_ENV,store,transport,()=>now);
  await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
    positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
  const running=await svc.command(scope,{action:"start",id:bot.id,revision:bot.revision});
  store._debug.setDrain(true);
  await assert.rejects(svc.enroll(scope,{apiKey:"replacementkey",apiSecret:"replacementsecret"}),error=>error.status===409);
  await assert.rejects(svc.disconnect(scope,work=>work()),error=>error.status===409);
  assert.equal((await store.getBroker(scope)).state,"connected");
  await svc.tickAll(async()=>true);
  assert.equal((await store.getBot(scope,bot.id)).state,"running");
  assert.equal(String((await store.getBot(scope,bot.id)).revision),running.bot.revision);
  assert.match((await store.getBot(scope,bot.id)).lastError,/Deployment maintenance/);
  assert.equal(candleCalls,0);
  assert.equal(mock.calls.filter(c=>c.method==="POST").length,0);
  store._debug.setDrain(false);now+=75000;
  await svc.tickAll(async()=>true);
  assert.equal(candleCalls,1);
  assert.equal(mock.calls.filter(c=>c.method==="POST").length,1);
  assert.equal(mock.calls.find(c=>c.method==="POST").body.reduce_only,false);
  svc.close();
});

test("deployment fence racing the fast entry check rejects journal admission; attributed protection still works",async()=>{
  const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
  let now=1700000100000,position=[];
  const mock=mockDeltaTransport({position:()=>position});
  const transport=async(url,init)=>{
    if(url.pathname==="/v2/history/candles"){
      const end=Math.floor(now/1000);
      return Response.json({success:true,result:Array.from({length:5},(_,i)=>({
        time:end-(5-i)*300,close:94000+i*300,high:96000,low:93000
      }))});
    }
    return mock.fn(url,init);
  };
  const svc=createTestnetService(SECRET_ENV,store,transport,()=>now);
  await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
    positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
  await svc.command(scope,{action:"start",id:bot.id,revision:bot.revision});
  const real=store.entryAdmissionOpen;
  store.entryAdmissionOpen=async()=>{store._debug.setDrain(true);return true;};
  await svc.tickAll(async()=>true);
  assert.equal(store._debug.intents.size,0);
  assert.equal(mock.calls.filter(c=>c.method==="POST").length,0);
  assert.match((await store.getBot(scope,bot.id)).lastError,/Deployment maintenance/);
  // A historical, confirmed entry predates the drain. No real exchange writes.
  store._debug.setDrain(false);
  await store.beginIntent({clientId:"historical",botId:bot.id,...scope,instrumentId:"27",
    terms:{action:"open",product:"27",side:"buy",size:1,limit:null},reservation:"0"});
  await store.recordFill("historical-fill","historical",bot.id,{side:"buy",size:1,product_id:27,price:"95000"});
  await store.recordEvent("historical","observed","observed_filled",{}, "777");
  store.entryAdmissionOpen=real;store._debug.setDrain(true);
  position=[{product_id:27,size:1,entry_price:95000,mark_price:92000,unrealized_pnl:"-10"}];
  now+=75000;
  await svc.tickAll(async()=>true);
  const writes=mock.calls.filter(c=>c.method==="POST");
  assert.equal(writes.length,1);
  assert.equal(writes[0].body.reduce_only,true);
  assert.equal(writes[0].body.side,"sell");
  assert.equal((await store.getBot(scope,bot.id)).state,"running");
  svc.close();
});

test("confirmed realized-only losses remain entry-fenced on a flat bot after restart",async()=>{
  const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
  let now=1700000100000;
  const mock=mockDeltaTransport({position:[],fills:()=>[]});
  const service=()=>createTestnetService(SECRET_ENV,store,mock.fn,()=>now);
  let svc=service();
  await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
    positionSize:"1",maxPositionSize:"2",maxDailyLoss:"1",stopLossPct:"2",takeProfitPct:"4"});
  await seedQualifiedEntry(store,scope,bot,now-5000,1);
  const close={...scope,clientId:"closed",botId:bot.id,instrumentId:"27",reservation:"0",
    terms:{action:"close",product:"27",side:"sell",size:1,limit:null,riskBasis:{
      currency:"USD",multiplier:"0.001",venueUserId:"42",generation:"1",admittedAt:now-2000,flatGenesis:false,
      protectiveObservation:{observedAt:now-2001,positionSize:"1",entryPrice:"95000",mark:"95000",maxLoss:"1"}}}};
  await store.beginIntent(close);
  await store.recordFill("closed-fill","closed",bot.id,qualifiedFill({id:"closed-fill",order_id:"778",product_id:"27",
    price:"93900",size:"1",side:"sell",created_at:String((now-1000)*1000)}));
  await store.recordEvent("closed","observed","observed_filled",{venueId:"778",rawState:"closed",remaining:0,riskVenueUserId:"42"},"778");
  await seedRunningFixture(store,scope,bot);
  await svc.tickAll(async()=>true);
  const halted=await store.getBot(scope,bot.id);
  assert.equal(halted.state,"paused");
  assert.match(halted.lastError,/Confirmed-fill daily loss limit/);
  assert.equal(mock.calls.filter(c=>c.method==="POST").length,0);
  await svc.close();svc=service();now+=75000;
  const denied=await svc.resumePreview(scope,bot.id,resumeIdentity);
  assert.equal(denied.action,null);
  await assert.rejects(svc.command(scope,{action:"resume",id:bot.id,revision:String(halted.revision)},undefined,resumeIdentity),/preview required|Refresh TESTNET/);
  await svc.tickAll(async()=>true);
  assert.equal((await store.getBot(scope,bot.id)).state,"paused");
  assert.equal(mock.calls.filter(c=>c.method==="POST").length,0);
  await svc.close();
});

test("legacy accounting evidence blocks entries without pausing, and qualified entries reject incomplete venue history",async()=>{
  for(const legacy of [true,false]){
    const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
    const now=1700000100000;
    // On the second iteration, an external fill has the same net position as
    // the local journal but is not attributed. Even complete pages must match.
    const mock=mockDeltaTransport({position:[{product_id:27,size:1,entry_price:"95000",mark_price:"95000"}],
      fills:()=>[qualifiedFill({id:"external",order_id:"555",product_id:"27",size:"1",side:"buy",price:"95000",created_at:String(now*1000)})],nowSec:now/1000});
    const svc=createTestnetService(SECRET_ENV,store,mock.fn,()=>now);
    await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
    const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
      positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
    await seedQualifiedEntry(store,scope,bot,now-1000,1);
    if(legacy)store._debug.events.find(e=>e.clientId==="historical"&&e.kind==="submitting").facts.riskBasis=undefined;
    await seedRunningFixture(store,scope,bot);
    await svc.tickAll(async()=>true);
    const current=await store.getBot(scope,bot.id);
    assert.equal(current.state,"running");
    assert.match(current.lastError,legacy?/risk evidence unavailable/:/venue history unavailable or inconsistent/);
    assert.equal(mock.calls.filter(c=>c.method==="POST").length,0);
    await svc.close();
  }
});

test("legacy display fill overlap does not become a conflict on numerically equivalent wire JSON",async()=>{
  const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
  let now=1700000100000, price="12.34";
  const createdAt=String(now*1000);
  const mock=mockDeltaTransport();
  const transport=async(url,init)=>{
    if(url.pathname==="/v2/fills"){
      // A persisted pre-upgrade snapshot contains ordinary JSON-decoded
      // numeric price. Repeated venue serialization may add trailing zeros.
      return new Response(`{"success":true,"meta":{"after":null},"result":[{"id":"overlap","order_id":123,"product_id":27,"side":"buy","size":1,"price":${price},"created_at":"${createdAt}"}]}`,
        {headers:{"content-type":"application/json"}});
    }
    return mock.fn(url,init);
  };
  const svc=createTestnetService(SECRET_ENV,store,transport,()=>now);
  const enrolled=await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  assert.equal(enrolled.fills[0].price,"12.34");
  price="12.3400";now+=20000;
  const refreshed=await svc.refresh(scope);
  assert.equal(refreshed.state,"connected");
  assert.equal(refreshed.fills[0].price,"12.34");
  assert.equal(mock.calls.filter(c=>c.method!=="GET").length,0);
  await svc.close();
});

test("manual close retirement preserves legacy proof and accepts exact equivalent new-format decimals",async()=>{
  const {proveClose}=await import("../src/testnet/retirement.ts");
  const bot={instrumentId:"27"};
  const tracked={id:"tracked",order_id:"123",product_id:"27",side:"buy",size:"1",price:"12.3400",created_at:"1000"};
  const close={id:"closed",order_id:"124",product_id:"27",side:"sell",size:"1",price:"12.10",created_at:"2000"};
  const order={id:"124",product_id:"27",state:"closed",reduce_only:true,client_order_id:null,unfilled_size:"0",side:"sell",size:"1"};
  const facts={shared:false,fills:[{id:"tracked",client:"entry",facts:tracked}],intents:[{client:"entry",terms:{}}]};
  const check=(f,price)=>proveClose(bot,f,1n,{order,fills:[{...tracked,price},close]},"124",3,Number);
  assert.deepEqual(check(facts,"12.3400"),{orderId:"124",fillIds:["closed"],lots:"1",side:"sell"});
  assert.throws(()=>check(facts,"12.34"),/history conflict/); // legacy comparison unchanged
  const exact={...facts,intents:[{client:"entry",terms:{riskBasis:{currency:"USD"}}}]};
  assert.deepEqual(check(exact,"12.34"),{orderId:"124",fillIds:["closed"],lots:"1",side:"sell"});
  assert.throws(()=>check(exact,"12.340000000000000001"),/history conflict/);
});

test("qualified stop and daily-loss breach persists across disarmed or quota-denied protection and restart",async()=>{
 for(const disarmed of [true,false]){
  const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
  let now=1700000100000,mark="92000";
  const mock=mockDeltaTransport({position:()=>[{product_id:27,size:2,entry_price:"95000",mark_price:mark}]});
  const service=armed=>createTestnetService(armed?SECRET_ENV:{TA_TESTNET_SECRET_KEY:SECRET_ENV.TA_TESTNET_SECRET_KEY},store,mock.fn,()=>now);
  let denyQuota=!disarmed;
  if(!disarmed)store.admitRequest=async priority=>priority!=="emergency"||!denyQuota;
  let svc=service(!disarmed);
  await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
    positionSize:"1",maxPositionSize:"3",maxDailyLoss:"1",stopLossPct:"2",takeProfitPct:"4"});
  await seedQualifiedEntry(store,scope,bot,now-5000);
  await seedRunningFixture(store,scope,bot);
  await svc.tickAll(async()=>true);
  assert.equal(mock.calls.filter(c=>c.method==="POST").length,0);
  const key=bot.id+":"+new Date(now).toISOString().slice(0,10);
  assert.equal(store._debug.riskDays.get(key),"halted");
  assert.equal((await store.getBot(scope,bot.id)).state,"running");
  await svc.close();svc=service(true);denyQuota=false;now+=75000;mark="95000";
  await svc.tickAll(async()=>true);
  assert.equal(store._debug.riskDays.get(key),"halted");
  assert.match((await store.getBot(scope,bot.id)).lastError,/new entries halted/);
  assert.equal(mock.calls.filter(c=>c.method==="POST").length,0);
  await svc.close();
 }
});

test("durable pre-close observation preserves the loss halt after favorable fill, even if latch write never ran",async()=>{
  for(const crash of [false,true]){
    const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
    let now=1700000100000,flat=false;
    const mock=mockDeltaTransport({position:()=>flat?[]:[{product_id:27,size:2,entry_price:"95000",mark_price:"92000"}],
      lookupOrder:cid=>({id:999,client_order_id:cid,product_id:27,side:"sell",size:2,unfilled_size:0,state:"closed",reduce_only:true}),
      fills:()=>flat?[qualifiedFill({id:"favorable-close",order_id:"999",product_id:"27",side:"sell",size:"2",price:"95100",created_at:String(now*1000)})]:[]});
    const service=()=>createTestnetService(SECRET_ENV,store,mock.fn,()=>now);
    let svc=service();
    await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
    const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
      positionSize:"1",maxPositionSize:"3",maxDailyLoss:"1",stopLossPct:"2",takeProfitPct:"4"});
    await seedQualifiedEntry(store,scope,bot,now-5000);
    await seedRunningFixture(store,scope,bot);
    const originalJournal=store.dailyLossJournal.bind(store);
    let proofQueries=0;
    store.dailyLossJournal=async(...args)=>{
      proofQueries++;
      // The authorized reduce-only POST must already have happened before
      // touching new daily-loss evidence (even a failed proof cannot delay it).
      assert.equal(mock.calls.filter(c=>c.method==="POST").length,1);
      if(crash)throw Error("simulated process loss after close admission and before latch");
      return originalJournal(...args);
    };
    await svc.tickAll(async()=>true);
    assert.equal(proofQueries,1);
    const posts=mock.calls.filter(c=>c.method==="POST");
    assert.equal(posts.length,1);assert.equal(posts[0].body.reduce_only,true);
    const closed=[...store._debug.intents.values()].find(i=>i.terms.action==="close");
    const durable=store._debug.events.find(e=>e.clientId===closed.clientId&&e.kind==="submitting");
    assert.deepEqual(durable.facts.riskBasis.protectiveObservation,{
      observedAt:now,positionSize:"2",entryPrice:"95000",mark:"92000",maxLoss:"1"});
    const key=bot.id+":"+new Date(now).toISOString().slice(0,10);
    assert.equal(store._debug.riskDays.get(key),crash?undefined:"halted");
    // Restart after the close was admitted; the venue now confirms a
    // favorable close. Realized loss + fees alone is below the cap.
    await svc.close();store.dailyLossJournal=originalJournal;svc=service();
    now+=75000;flat=true;
    await svc.reconcileOnStartup(async()=>true);
    await svc.tickAll(async()=>true);
    assert.equal(await store.netConfirmedLots(bot.id),0);
    assert.equal(store._debug.riskDays.get(key),"halted",`crash=${crash}`);
    assert.equal((await store.getBot(scope,bot.id)).state,"paused",`crash=${crash}`);
    assert.equal(mock.calls.filter(c=>c.method==="POST").length,1);
    await svc.close();
  }
});

test("accepted leading-zero daily-loss config admits qualified first entry and invalid exact thresholds reject at create",async()=>{
  const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
  const now=1700000100000, mock=mockDeltaTransport({position:[],nowSec:now/1000});
  const svc=createTestnetService(SECRET_ENV,store,mock.fn,()=>now);
  await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const create={action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
    positionSize:"1",maxPositionSize:"2",stopLossPct:"2",takeProfitPct:"4"};
  await assert.rejects(svc.command(scope,{...create,maxDailyLoss:"1000000.000000000000000000001"}),
    error=>error instanceof TestnetError&&error.status===422);
  await assert.rejects(svc.command(scope,{...create,maxDailyLoss:"000.0000"}),
    error=>error instanceof TestnetError&&error.status===422);
  const raw="0100.00000000000000000000";
  const {bot}=await svc.command(scope,{...create,maxDailyLoss:raw});
  // Keep the established string field and display shape unchanged.
  assert.equal(bot.maxDailyLoss,raw);
  await svc.command(scope,{action:"start",id:bot.id,revision:bot.revision});
  await svc.tickAll(async()=>true);
  const writes=mock.calls.filter(c=>c.method==="POST");
  assert.equal(writes.length,1);assert.equal(writes[0].body.reduce_only,false);
  await svc.close();
});

test("Grid Bot journals one layer per close and exits only confirmed exposure after restart",async t=>{
  const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
  let now=1800000005, price=99000, position=0;
  const fills=[],orders=new Map();
  const mock=mockDeltaTransport({
    position:()=>position?[{product_id:27,size:position,entry_price:99000,mark_price:price}]:[],
    lookupOrder:cid=>orders.get(cid),fills:()=>fills
  });
  const transport=async(url,init)=>{
    if(url.pathname==="/v2/history/candles"){
      const end=now-now%300;
      return Response.json({success:true,result:Array.from({length:23},(_,i)=>{
        const close=i===21?price:i===22?50000:100000;
        return {time:end-(22-i)*300,high:close,low:close,close};
      }).reverse()});
    }
    if(init.method==="POST"){
      const body=JSON.parse(init.body),id=String(500+orders.size);
      orders.set(body.client_order_id,{...body,id,unfilled_size:0,state:"closed"});
      fills.push(qualifiedFill({id:"fill"+id,order_id:id,product_id:"27",side:body.side,
        price:String(price),size:String(body.size),created_at:String(now*1e6)}));
      position+=body.side==="buy"?body.size:-body.size;
      return Response.json({success:true,result:orders.get(body.client_order_id)});
    }
    return mock.fn(url,init);
  };
  const service=()=>createTestnetService(SECRET_ENV,store,transport,()=>now*1000);
  let svc=service();
  t.after(()=>svc.close());
  await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const board=await svc.board(scope);
  assert.equal(futuresValid("TestnetBotBoard",board),true);
  assert.deepEqual(board.strategies.slice(-3).map(s=>s.label),["Grid Bot","Donchian Breakout","Bollinger Re-entry"]);
  const config={action:"create",instrumentId:"27",strategyId:"grid.futures@1",frame:"5m",
    positionSize:"2",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"5",takeProfitPct:"5"};
  await assert.rejects(svc.command(scope,{...config,strategyId:"cross.futures@1"}),/Unsupported strategy/);
  const {bot}=await svc.command(scope,config);
  assert.equal(bot.state,"stopped");
  await svc.command(scope,{action:"start",id:bot.id,revision:bot.revision});
  const tick=()=>svc.tickAll(async()=>true);
  await tick();
  assert.equal(position,2);
  await svc.close();
  svc=service();
  now+=80;
  await tick();
  assert.equal(orders.size,1);
  assert.equal(await store.netConfirmedLots(bot.id),2);
  now+=300;
  price=98000;
  await tick();
  assert.equal(orders.size,1);
  assert.equal((await store.listActivity(bot.id)).at(-1).event,"risk_cap");
  now+=300;
  price=100000;
  await tick();
  assert.deepEqual([...orders.values()].map(o=>[o.side,o.size,o.reduce_only]),[["buy",2,false],["sell",2,true]]);
  assert.equal(position,0);
  now+=80;
  price=99000;
  await tick();
  assert.equal(await store.netConfirmedLots(bot.id),0);
  assert.equal(orders.size,2);
  now+=300;
  await tick();
  assert.equal(orders.size,3);
});

test("TESTNET candle strategies fail closed on invalid responses and expiration during admission",async t=>{
  for(const failure of ["missing_success","off_tick","shifted","expiry","late","disarmed"]){
    const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore(),mock=mockDeltaTransport();
    const end=1800000000;
    let now=end+(failure==="late"?298:292),posts=0;
    const transport=async(url,init)=>{
      if(init.method==="POST")posts++;
      if(url.pathname!=="/v2/history/candles")return mock.fn(url,init);
      return Response.json({success:failure==="missing_success"?undefined:true,result:Array.from({length:22},(_,i)=>{
        const close=i===21?(failure==="off_tick"?98999.9:99000):100000;
        return {time:end-(22-i)*300-(failure==="shifted"?1:0),high:close,low:close,close};
      })});
    };
    const insert=store.beginExecutionIntent;
    store.beginExecutionIntent=async(...args)=>{
      await insert(...args);
      if(failure==="expiry")now=end+300;
    };
    const svc=createTestnetService({...SECRET_ENV,TA_TESTNET_ARMED:failure==="disarmed"?"0":"1"},store,transport,()=>now*1000);
    t.after(()=>svc.close());
    await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
    const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"grid.futures@1",frame:"5m",
      positionSize:"1",maxPositionSize:"3",maxDailyLoss:"100",stopLossPct:"5",takeProfitPct:"5"});
    await seedRunningFixture(store,scope,bot);
    await svc.tickAll(async()=>true);
    assert.equal(posts,0,failure);
    assert.equal(store._debug.intents.size,failure==="expiry"?1:0,failure);
    if(failure==="expiry"){
      assert.equal((await store.listUnresolvedIntents(bot.id)).length,0);
      assert.equal([...store._debug.intents.values()][0].state,"not_dispatched");
      assert.match((await store.getBot(scope,bot.id)).lastError,/expired during admission/);
    }
  }
});

test("GET TESTNET performance presents scoped confirmed account and bot evidence without exchange calls",async(t)=>{
 const store=createMemoryStore(),now=1700000000000;
 let clock=now;
 const mock=mockDeltaTransport({position:[{product_id:27,size:"2",entry_price:"95000",mark_price:"95100",realized_pnl:"0.125"}],
   fills:()=>[{id:"historical-fill",order_id:"777",product_id:27,product_symbol:"BTCUSD",side:"buy",size:"2",price:"95000",commission:"0.05",created_at:String((now-500)*1000)}]});
 let changed=false;
 store.watermark=async()=>String(store._debug.fills.size)+(changed?"-new":"");
 const svc=createTestnetService(SECRET_ENV,store,mock.fn,()=>clock);
 const scope={tenantId:randomUUID(),memberId:randomUUID()},other={tenantId:randomUUID(),memberId:randomUUID()};
 await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
 const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",positionSize:"1",
   maxPositionSize:"5",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
 await seedQualifiedEntry(store,scope,bot,now,2);
 let identity=scope,permissions=["bot.manage","audit.read","account.read"];
 const app=express();app.use((_req,res,next)=>{res.locals.session={tenantId:identity.tenantId,userId:identity.memberId,permissions};next();});
 app.use("/testnet",testnetRouter(svc));
 const srv=await new Promise(r=>{const s=app.listen(0,"127.0.0.1",()=>r(s));});t.after(()=>new Promise(r=>srv.close(r)));
 const base="http://127.0.0.1:"+srv.address().port+"/testnet";
 const before=mock.calls.length;
 const response=await fetch(base+"/performance");assert.equal(response.status,200);
 assert.equal(response.headers.get("cache-control"),"private, no-store");
 const value=await response.json();assert.ok(futuresValid("TestnetPerformance",value));
 assert.equal(value.account.byCurrency[0].unrealized.value,"0.2");
 assert.equal(value.account.byCurrency[0].realizedOpen.value,"0.125");
 assert.equal(value.historicalRealized.value,null);
 assert.deepEqual(value.bots.map(x=>[x.id,x.realized.value,x.unrealized.value,x.fees.value]),[[bot.id,"-0.05","0.2","0.05"]]);
 const evidenceUrl=base+"/performance?accountPnlEvidence=v1";
 const optResponse=await fetch(evidenceUrl);assert.equal(optResponse.status,200);assert.equal(optResponse.headers.get("cache-control"),"private, no-store");
 const opt=await optResponse.json();assert.ok(futuresValid("TestnetPerformance",opt));
 const {accountPnlEvidence,bots:marked,...otherFields}=opt;
 assert.deepEqual(accountPnlEvidence,{revision:"verified-account-pnl.1",observedAt:value.observedAt});
 assert.deepEqual(marked[0].pnlEvidence,{revision:"verified-bot-pnl.1",observedAt:value.observedAt});
 assert.deepEqual({...otherFields,bots:marked.map(({pnlEvidence,...row})=>row)},value);
 assert.equal(value.accountPnlEvidence,undefined);assert.equal(value.bots[0].pnlEvidence,undefined);
 for(const query of ["accountPnlEvidence=true","accountPnlEvidence=v2","accountPnlEvidence=v1&accountPnlEvidence=v1","accountPnlEvidence[v]=v1","accountPnlEvidence=v1&tenantId="+other.tenantId]){
   assert.equal((await fetch(base+"/performance?"+query)).status,422);
 }
 const legacy=await (await fetch(base+"/broker")).json();assert.ok(futuresValid("TestnetBrokerStatus",legacy));
 assert.deepEqual(legacy.pnl,{realized:null,unrealized:"0.2",currency:"USD"});assert.equal(legacy.sync,undefined);
 assert.equal(legacy.positions[0].unrealizedPnl,"0.2");
 const snapshot=(await store.getBroker(scope)).snapshot;
 for(const owner of ["43",undefined]){
   snapshot.sync.riskVenueUserId=owner;
   for(const report of [await svc.getStatus(scope),await svc.refresh(scope)]){
     assert.equal(report.pnl.unrealized,null);
     assert.equal(report.positions[0].unrealizedPnl,null);
     assert.equal(report.sync,undefined);
   }
 }
 snapshot.sync.riskVenueUserId="42";
 const originalJournal=store.dailyLossJournal;
 store.dailyLossJournal=async b=>{const j=await originalJournal(b);changed=true;return j;};
 const raced=await (await fetch(evidenceUrl)).json();assert.equal(raced.account.state,"unavailable");assert.equal(raced.bots[0].realized.value,null);assert.equal(raced.accountPnlEvidence,undefined);assert.equal(raced.bots[0].pnlEvidence,undefined);
 store.dailyLossJournal=originalJournal;changed=false;
 const prior=await (await fetch(base+"/bots")).json();assert.ok(futuresValid("TestnetBotBoard",prior));
 assert.deepEqual(prior.items[0].pnl,{realized:null,unrealized:null});
 permissions=["account.read"];assert.equal((await fetch(base+"/performance")).status,403);
 permissions=["bot.manage","audit.read","account.read"];identity=other;
 const isolated=await (await fetch(evidenceUrl)).json();assert.equal(isolated.account.state,"unavailable");assert.deepEqual(isolated.bots,[]);assert.equal(isolated.accountPnlEvidence,undefined);
 identity=scope;assert.equal((await fetch(base+"/performance?tenantId="+other.tenantId)).status,422);
 clock+=16000;
 const stale=await (await fetch(evidenceUrl)).json();assert.equal(stale.account.state,"unavailable");assert.equal(stale.bots[0].unrealized.value,null);assert.equal(stale.accountPnlEvidence,undefined);assert.equal(stale.bots[0].pnlEvidence,undefined);
 assert.equal((await (await fetch(base+"/broker")).json()).positions[0].unrealizedPnl,null);
 assert.equal(mock.calls.length,before);
});

test("position P&L proof is opt-in, snapshot-bound, currency-qualified and never promoted from legacy evidence",async(t)=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()},other={tenantId:randomUUID(),memberId:randomUUID()};
 let clock=1700000000000,positions=[{product_id:27,size:"2",entry_price:"100",mark_price:"99",realized_pnl:"0"},
   {product_id:28,size:"-3",unrealized_pnl:"0",realized_pnl:"0"}];
 const opts={position:()=>positions,fills:()=>[]},mock=mockDeltaTransport(opts);
 const indian={...qualifiedProduct,id:"28",symbol:"ETHINR",underlying_asset:{symbol:"ETH"},quoting_asset:{symbol:"INR"},settling_asset:{symbol:"INR"},contract_unit_currency:"ETH",contract_value:"0.01"};
 let catalogAliases={};
 const transport=async(url,init)=>{const result=await mock.fn(url,init);return new URL(String(url)).pathname==="/v2/products"?Response.json({success:true,result:[{...qualifiedProduct,...catalogAliases},indian]}):result;};
 const svc=createTestnetService(SECRET_ENV,store,transport,()=>clock);t.after(()=>svc.close());
 const enrollment=await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
 assert.equal(enrollment.state,"connected");assert.ok(enrollment.positions.every(p=>!Object.hasOwn(p,"unrealizedPnlEvidence")));
 let identity=scope,permissions=["bot.manage","audit.read","account.read"];
 const csrf="test-csrf-proof",app=express();app.use(express.json());app.use((_req,res,next)=>{res.locals.session={tenantId:identity.tenantId,userId:identity.memberId,permissions,csrfToken:csrf};next();});app.use("/testnet",testnetRouter(svc));
 const srv=await new Promise(r=>{const s=app.listen(0,"127.0.0.1",()=>r(s));});t.after(()=>new Promise(r=>srv.close(r)));
 const base="http://127.0.0.1:"+srv.address().port+"/testnet/broker",suffix="?positionPnlEvidence=v1";
 const read=(q="")=>fetch(base+q),refresh=(q="")=>fetch(base+"/refresh"+q,{method:"POST",headers:{"Content-Type":"application/json","X-CSRF-Token":csrf},body:"{}"});
 const json=async promise=>{const r=await promise;assert.equal(r.status,200);const data=await r.json();assert.ok(futuresValid("TestnetBrokerStatus",data));assert.equal(data.sync,undefined);return data;};
 const proofs=data=>data.positions.map(p=>p.unrealizedPnlEvidence);
 const noProof=data=>assert.ok(data.positions.every(p=>!Object.hasOwn(p,"unrealizedPnlEvidence")));
 const before=mock.calls.length,legacy=await json(read()),response=await read(suffix);assert.equal(response.headers.get("cache-control"),"private, no-store");
 const explicit=await json(Promise.resolve(response));
 assert.deepEqual(proofs(explicit),[{revision:"verified-position-pnl.1",productId:"27",size:"2",amount:"-0.002",currency:"USD",method:"linear_mark",observedAt:explicit.lastVerifiedAt},{revision:"verified-position-pnl.1",productId:"28",size:"-3",amount:"0",currency:"INR",method:"venue_reported",observedAt:explicit.lastVerifiedAt}]);
 assert.deepEqual(explicit.pnl,legacy.pnl);assert.deepEqual(explicit.positions.map(({unrealizedPnlEvidence,...row})=>row),legacy.positions);
 noProof(legacy);noProof(await json(refresh()));assert.deepEqual(proofs(await json(refresh(suffix))),proofs(explicit));assert.equal(mock.calls.length,before);
 for(const bad of ["?positionPnlEvidence=v2","?positionPnlEvidence=v1&positionPnlEvidence=v1","?positionPnlEvidence=v1&tenantId=foreign"]){assert.equal((await read(bad)).status,422);assert.equal((await refresh(bad)).status,422);}assert.equal(mock.calls.length,before);
 const record=await store.getBroker(scope),original=structuredClone(record);
 const change=async(mutator)=>{const copy=structuredClone(original);mutator(copy);assert.equal(await store.refreshBroker(copy),true);return json(read(suffix));};
 for(const mutate of [r=>delete r.snapshot.sync.positionPnlProducts,r=>delete r.snapshot.sync.positionPnlProof,r=>{r.snapshot.positions[0].unrealizedPnlEvidence=explicit.positions[0].unrealizedPnlEvidence;delete r.snapshot.sync.positionPnlProof;},
   r=>r.snapshot.sync.positionPnlProof.revision="legacy",r=>r.snapshot.sync.positionPnlProof.observedAt=new Date(clock-1).toISOString(),
   r=>r.snapshot.sync.riskVenueUserId="999",r=>r.state="error",r=>r.lastError="failed",r=>r.lastVerifiedAt=new Date(clock-1).toISOString(),r=>r.snapshot.sync.metadataAt=clock-300001,r=>r.snapshot.sync.metadataAt=clock+1,r=>{r.lastVerifiedAt=r.snapshot.lastVerifiedAt=r.snapshot.sync.positionPnlProof.observedAt=new Date(clock+1).toISOString();},r=>{r.lastVerifiedAt=r.snapshot.lastVerifiedAt=r.snapshot.sync.positionPnlProof.observedAt=new Date(clock).toISOString().replace(".000Z","Z");}])noProof(await change(mutate));
 for(const mutate of [r=>{const p=r.snapshot.sync.positionPnlProof;p.facts.push({...p.facts[0]});},r=>r.snapshot.positions.push({...r.snapshot.positions[0]}),r=>r.snapshot.sync.positionPnlProof.facts[0].size="3",r=>r.snapshot.sync.positionPnlProof.facts[0].amount="99",r=>r.snapshot.sync.positionPnlProof.facts[0].currency="EUR",r=>r.snapshot.sync.positionPnlProof.facts[0].method="unsupported",r=>delete r.snapshot.sync.riskProducts["27"],r=>delete r.snapshot.sync.positionPnlProducts["27"],r=>r.snapshot.sync.positionPnlProducts["27"].currency="INR",r=>r.snapshot.sync.positionPnlProducts["27"].multiplier="0.01",r=>r.snapshot.instruments.find(i=>i.id==="27").settlementCurrency="EUR",r=>r.snapshot.instruments.push({...r.snapshot.instruments.find(i=>i.id==="27")}),r=>r.snapshot.positions[0].symbol="ETHINR",r=>r.snapshot.sync.positionPnlProof.facts[0].symbol="ETHINR",r=>r.snapshot.instruments.find(i=>i.id==="27").symbol="ETHINR",r=>r.snapshot.sync.riskProducts["27"].multiplier="0.01",r=>r.snapshot.sync.positionPnlProof.facts[0].multiplier="NaN"]) {
   const x=await change(mutate);assert.ok(x.positions.filter(p=>p.productId==="27").every(p=>!Object.hasOwn(p,"unrealizedPnlEvidence")));assert.deepEqual(x.positions.find(p=>p.productId==="28").unrealizedPnlEvidence,explicit.positions[1].unrealizedPnlEvidence);
 }
 // A persisted catalogue row may contradict the qualified risk terms and proof.
 for(const lot of ["0.01","0","-0.001","NaN","1e-3","0.0010000000000000001"]){
   const x=await change(r=>r.snapshot.instruments.find(i=>i.id==="27").lot=lot);
   assert.equal(x.positions[0].unrealizedPnlEvidence,undefined,lot);
   assert.equal(x.positions[0].unrealizedPnl,legacy.positions[0].unrealizedPnl);
   assert.deepEqual(x.pnl,legacy.pnl);
   assert.deepEqual(x.positions[1].unrealizedPnlEvidence,explicit.positions[1].unrealizedPnlEvidence);
 }
 const equivalent=await change(r=>{
   r.snapshot.instruments.find(i=>i.id==="27").lot="0.001000";
   r.snapshot.sync.riskProducts["27"].multiplier="0.0010";
   r.snapshot.sync.positionPnlProof.facts[0].multiplier="0.00100";
 });
 assert.deepEqual(proofs(equivalent),proofs(explicit));
 assert.equal(await store.refreshBroker(original),true);identity=other;noProof(await json(read(suffix)));assert.equal((await json(read(suffix))).positions.length,0);identity=scope;permissions=["account.read"];assert.equal((await read(suffix)).status,403);permissions=["bot.manage","audit.read","account.read"];
 clock+=15000;const stale=await json(read(suffix));assert.equal(stale.state,"error");noProof(stale);assert.equal(stale.positions[0].unrealizedPnl,null);assert.equal(mock.calls.length,before);
 // Same ordinary refresh budget: one wallet, one position, orders and fills,
 // no metadata/other calls in either version while the catalogue is fresh.
 clock+=1000;const legacyRefresh=await json(refresh());let calls=mock.calls.length-before;assert.equal(calls,4);noProof(legacyRefresh);
 clock+=3000;positions=positions.map((p,i)=>i===0?{...p,mark_price:"101"}:p);const newest=await json(refresh(suffix));assert.equal(mock.calls.length-before,2*calls);assert.equal(newest.positions[0].unrealizedPnlEvidence.amount,"0.002");assert.equal(newest.positions[0].unrealizedPnlEvidence.observedAt,new Date(clock).toISOString());
  // Contradictory signed venue row is not promoted while the other verified row remains usable.
 clock+=3000;positions=positions.map((p,i)=>i===0?{...p,user_id:"999",product_symbol:"ETHINR",product:{id:"27",settling_asset:{symbol:"usd"}}}:{...p,user_id:42});
 const contradictory=await json(refresh(suffix));assert.equal(contradictory.positions[0].symbol,"ETHINR");assert.equal(contradictory.positions[0].unrealizedPnl,"0.002");assert.equal(contradictory.positions[0].unrealizedPnlEvidence,undefined);assert.equal(contradictory.positions[1].unrealizedPnlEvidence.amount,"0");
 assert.equal(mock.calls.length-before,3*calls);
 // Preserve old projection and suppress contradictory position and catalogue aliases.
 clock+=3000;positions=[{product_id:27,size:"2",entry_price:"100",mark_price:"101",settlement_currency:"INR",
   product:{id:"27",settling_asset:{symbol:"USD"},settlement_currency:"INR"}},{product_id:28,size:"-3",unrealized_pnl:"0"}];
 const aliasConflict=await json(refresh(suffix));assert.equal(aliasConflict.positions[0].unrealizedPnl,"0.002");
 assert.equal(aliasConflict.positions[0].unrealizedPnlEvidence,undefined);
 assert.equal(aliasConflict.positions[1].unrealizedPnlEvidence.amount,"0");assert.equal(mock.calls.length-before,4*calls);
 positions[0]={product_id:27,size:"2",entry_price:"100",mark_price:"101",settlement_currency:"USD",settling_asset_symbol:"USD"};
 catalogAliases={settlement_currency:"INR"};
 clock+=300001;const metadataStart=mock.calls.length,conflictingCatalog=await json(refresh(suffix));
 assert.equal(mock.calls.length-metadataStart,calls+1);assert.equal(conflictingCatalog.positions[0].unrealizedPnl,"0.002");
 assert.equal(conflictingCatalog.positions[0].unrealizedPnlEvidence,undefined);assert.equal(conflictingCatalog.positions[1].unrealizedPnlEvidence.amount,"0");
 const conflictingStored=await store.getBroker(scope);
 assert.equal(conflictingStored.snapshot.sync.riskProducts["27"].currency,"USD");
 assert.equal(conflictingStored.snapshot.sync.positionPnlProducts["27"],undefined);
 catalogAliases={settlement_currency:"USD",settling_asset_symbol:"USD"};
 clock+=3000;const warmStart=mock.calls.length,warm=await json(refresh(suffix));
 assert.equal(mock.calls.length-warmStart,calls);assert.equal(warm.positions[0].unrealizedPnlEvidence,undefined);assert.equal(warm.positions[0].unrealizedPnl,"0.002");
 clock+=300001;const recovered=await json(refresh(suffix));assert.equal(recovered.positions[0].unrealizedPnlEvidence.amount,"0.002");
 assert.equal(recovered.positions[0].unrealizedPnlEvidence.currency,"USD");assert.equal(recovered.positions[1].unrealizedPnlEvidence.amount,"0");
 clock+=3000;opts.failPositions=true;const failed=await json(refresh(suffix));assert.equal(failed.state,"error");noProof(failed);assert.equal(failed.positions[0].unrealizedPnl,null);assert.ok(mock.calls.every(c=>c.method==="GET"));
});

test("expired Grid layer is terminal local non-dispatch; restart protects confirmed inventory",async t=>{
  const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
  let now=1800000005,price=99000,position=0,expireLayer=false,posts=0,lookups=0;
  const fills=[],orders=new Map();
  const mock=mockDeltaTransport({position:()=>position?[{product_id:27,size:position,entry_price:99000,mark_price:price}]:[],
    lookupOrder:cid=>{lookups++;return orders.get(cid);},fills:()=>fills});
  const transport=async(url,init)=>{
    if(url.pathname==="/v2/history/candles"){
      const end=now-now%300;
      return Response.json({success:true,result:Array.from({length:22},(_,i)=>{
        const close=i===21?price:100000;return {time:end-(22-i)*300,high:close,low:close,close};
      })});
    }
    if(init.method==="POST"){
      posts++;const body=JSON.parse(init.body),id=String(500+orders.size);
      orders.set(body.client_order_id,{...body,id,unfilled_size:0,state:"closed"});
      fills.push(qualifiedFill({id:"fill"+id,order_id:id,product_id:"27",side:body.side,
        price:String(price),size:String(body.size),created_at:String(now*1e6)}));
      position+=body.side==="buy"?body.size:-body.size;
      return Response.json({success:true,result:orders.get(body.client_order_id)});
    }
    return mock.fn(url,init);
  };
  const insert=store.beginExecutionIntent;
  store.beginExecutionIntent=async(...args)=>{await insert(...args);if(expireLayer)now=now-now%300+300;};
  const service=()=>createTestnetService(SECRET_ENV,store,transport,()=>now*1000);
  let svc=service();t.after(()=>svc.close());
  await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"grid.futures@1",frame:"5m",
    positionSize:"1",maxPositionSize:"3",maxDailyLoss:"100000",stopLossPct:"5",takeProfitPct:"5"});
  await svc.command(scope,{action:"start",id:bot.id,revision:bot.revision});
  await svc.tickAll(async()=>true);assert.equal(position,1);assert.equal(posts,1);
  now=1800000592;price=98000;expireLayer=true;
  await svc.tickAll(async()=>true);
  assert.equal(position,1);assert.equal(posts,1);
  assert.deepEqual([...store._debug.intents.values()].map(i=>i.state),["observed_filled","not_dispatched"]);
  assert.equal((await store.listUnresolvedIntents(bot.id)).length,0);
  const before=lookups;await svc.close();svc=service();expireLayer=false;
  now+=80;price=90000;
  await svc.tickAll(async()=>true);
  assert.equal(position,0);assert.equal(posts,2);
  assert.equal(lookups,before,"local abort must not require a venue order lookup");
  assert.equal([...orders.values()].at(-1).reduce_only,true);
  assert.equal([...orders.values()].at(-1).size,1);
});

test("experimental strategy creation remains fenced until the release drain reopens",async t=>{
 const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore(),mock=mockDeltaTransport();
 const svc=createTestnetService(SECRET_ENV,store,mock.fn);t.after(()=>svc.close());
 await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
 const command={action:"create",instrumentId:"27",strategyId:"grid.futures@1",frame:"5m",positionSize:"1",maxPositionSize:"3",maxDailyLoss:"100",stopLossPct:"5",takeProfitPct:"5"};
 store._debug.setDrain(true);
 await assert.rejects(svc.command(scope,command),/Deployment maintenance is holding new TESTNET strategies/);
 assert.equal((await store.listBots(scope)).length,0);
 store._debug.setDrain(false);
 assert.equal((await svc.command(scope,command)).bot.state,"stopped");
});

test("resume preview and confirmation bind active session, revision and exact snapshot without venue I/O",async(t)=>{
  const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
  let now=1700000100000,position=[];
  const mock=mockDeltaTransport({position:()=>position,nowSec:now/1000});
  const svc=createTestnetService(SECRET_ENV,store,mock.fn,()=>now);t.after(()=>svc.close());
  await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
    positionSize:"2",maxPositionSize:"6",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
  const initial=await svc.resumePreview(scope,bot.id,resumeIdentity);
  assert.equal(initial.action,"start");assert.equal(initial.eligibility,"new_flat");assert.equal(initial.proof,null);
  assert.equal(futuresValid("TestnetResumePreview",initial),true);
  const running=await svc.command(scope,{action:"start",id:bot.id,revision:bot.revision});
  const halted=await svc.command(scope,{action:"stop",id:bot.id,revision:running.bot.revision});
  await assert.rejects(svc.command(scope,{action:"start",id:bot.id,revision:halted.bot.revision}),/Resume with reconciliation/);
  await assert.rejects(svc.command(scope,{action:"resume",id:bot.id,revision:halted.bot.revision},undefined,resumeIdentity),/preview required|Refresh TESTNET/);
  const n=mock.calls.length;
  const preview=await svc.resumePreview(scope,bot.id,resumeIdentity);
  assert.equal(preview.action,"resume");assert.equal(preview.eligibility,"flat");assert.match(preview.proof,/^[a-f0-9]{64}$/);
  assert.equal(futuresValid("TestnetResumePreview",preview),true);
  await assert.rejects(svc.resumePreview({...scope,memberId:randomUUID()},bot.id,resumeIdentity),e=>e.status===404);
  const command={action:"resume",id:bot.id,revision:preview.revision,reconciliationProof:preview.proof};
  await assert.rejects(svc.command(scope,command,undefined,{...resumeIdentity,sessionKey:"b".repeat(64)}),/preview changed/);
  const a=await store.getBroker(scope);a.snapshot.pnl.unrealized="1.23";await store.refreshBroker(a);
  await assert.rejects(svc.command(scope,command,undefined,resumeIdentity),/preview changed/);
  const fresh=await svc.resumePreview(scope,bot.id,resumeIdentity);
  assert.notEqual(fresh.proof,preview.proof);
  const actual=await svc.command(scope,{...command,reconciliationProof:fresh.proof},undefined,resumeIdentity);
  assert.equal(actual.bot.state,"running");
  await assert.rejects(svc.command(scope,{...command,reconciliationProof:fresh.proof},undefined,resumeIdentity),/revision conflict/);
  assert.equal(mock.calls.length,n);
  assert.equal(mock.calls.filter(c=>c.method==="POST").length,0);
});

test("resume only allows fully attributed open inventory; manual partial/full close and unknown intents remain blocked",async(t)=>{
  const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
  let now=1700000100000;
  let size=2;
  const historical=qualifiedFill({id:"historical-fill",order_id:"777",side:"buy",size:"2",product_id:"27",price:"95000",created_at:String((now-500)*1000)});
  const mock=mockDeltaTransport({position:()=>size?[{product_id:27,size,entry_price:"95000",mark_price:"95000"}]:[],fills:()=>[historical],nowSec:now/1000});
  const svc=createTestnetService(SECRET_ENV,store,mock.fn,()=>now);t.after(()=>svc.close());
  await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
    positionSize:"2",maxPositionSize:"6",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
  await seedQualifiedEntry(store,scope,bot,now);
  const old=structuredClone(await store.getBroker(scope));
  delete old.snapshot.sync.resumeProof;await store.refreshBroker(old);
  now+=16000;
  const beforePoll=mock.calls.length;
  await svc.tickAll(async()=>true);
  const fillsPoll=mock.calls.slice(beforePoll).filter(c=>c.path==="/v2/fills");
  assert.equal(fillsPoll.length,1);assert.match(fillsPoll[0].search,/start_time=/);
  const incomplete=await svc.resumePreview(scope,bot.id,resumeIdentity);
  assert.equal(incomplete.action,null);assert.ok(incomplete.blockers.includes("risk_evidence_unavailable"));
  now+=3000;const beforeRefresh=mock.calls.length;
  await svc.refresh(scope);
  const refreshCalls=mock.calls.slice(beforeRefresh).filter(c=>c.path==="/v2/fills");
  assert.equal(refreshCalls.length,2);assert.match(refreshCalls[0].search,/start_time=/);
  assert.doesNotMatch(refreshCalls[1].search,/start_time=/);
  const exact=await svc.resumePreview(scope,bot.id,resumeIdentity);
  assert.equal(exact.eligibility,"attributed_open",JSON.stringify(exact));assert.equal(exact.action,"resume");
  assert.equal(exact.positionLots,"2");assert.equal(exact.recordedLots,"2");
  for(const residual of ["1","0"]){
    size=Number(residual);now+=16000;
    await svc.refresh(scope);
    const p=await svc.resumePreview(scope,bot.id,resumeIdentity);
    assert.equal(p.positionLots,residual);assert.equal(p.recordedLots,"2");
    assert.ok(p.blockers.includes("position_mismatch"));assert.equal(p.proof,null);
    await assert.rejects(svc.command(scope,{action:"resume",id:bot.id,revision:exact.revision,reconciliationProof:exact.proof},undefined,resumeIdentity),/Reconciliation required/);
  }
  size=2;now+=16000;await svc.refresh(scope);
  await store.beginIntent({...scope,clientId:"uncertain",botId:bot.id,instrumentId:"27",
    terms:{action:"open",product:"27",side:"buy",size:1,limit:null},reservation:"0"});
  const unknown=await svc.resumePreview(scope,bot.id,resumeIdentity);
  assert.ok(unknown.blockers.includes("unknown_intent"));assert.equal(unknown.proof,null);
  assert.equal(mock.calls.filter(c=>c.method==="POST").length,0);
});

test("resume authority requires lossless raw product and account identities, not display-only legacy projections",async(t)=>{
  const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
  let now=1700000100000,orders=[],fills=[],positions=[];
  const mock=mockDeltaTransport({openOrders:()=>orders,fills:()=>fills,position:()=>positions,nowSec:now/1000});
  const svc=createTestnetService(SECRET_ENV,store,mock.fn,()=>now);t.after(()=>svc.close());
  await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
    positionSize:"2",maxPositionSize:"6",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
  const running=await svc.command(scope,{action:"start",id:bot.id,revision:bot.revision});
  await svc.command(scope,{action:"stop",id:bot.id,revision:running.bot.revision});
  const prior=await store.getBroker(scope);
  assert.equal((await svc.resumePreview(scope,bot.id,resumeIdentity)).action,"resume");
  // Old projected snapshots must explicitly refresh before confirmation.
  delete prior.snapshot.sync.resumeProof;
  await store.refreshBroker(prior);
  const count=mock.calls.length;
  const legacy=await svc.resumePreview(scope,bot.id,resumeIdentity);
  assert.equal(legacy.action,null);assert.ok(legacy.blockers.includes("broker_refresh_required"));
  assert.equal(mock.calls.length,count);
  const check=async()=>{
    now+=75000;await svc.refresh(scope);
    const before=mock.calls.length,p=await svc.resumePreview(scope,bot.id,resumeIdentity);
    assert.equal(mock.calls.length,before);
    return p;
  };
  const goodOrder={id:"123",product_id:"27",product_symbol:"BTCUSD",side:"buy",size:"1",unfilled_size:"1",state:"open"};
  for(const raw of [{...goodOrder,product_id:"027"},{...goodOrder,product_id:"unknown"},
    {...goodOrder,user_id:"999"},{...goodOrder,product_id:"84",product_symbol:"BTCUSD"}]){
    orders=[raw];const p=await check();
    assert.equal(p.proof,null);assert.equal(p.eligibility,"unavailable");
    assert.ok(p.blockers.includes("broker_refresh_required"));
  }
  // Canonical but not currently catalogued unrelated products remain valid.
  orders=[{...goodOrder,product_id:"987654",product_symbol:"EXPIREDUSD"}];
  assert.equal((await check()).action,"resume");
  orders=[goodOrder];const ownWorking=await check();
  assert.equal(ownWorking.proof,null);assert.ok(ownWorking.blockers.includes("working_orders"));
  orders=[];
  const goodFill={id:"fill-a",order_id:"123",product_id:"27",product_symbol:"BTCUSD",side:"buy",size:"1",price:"95000",created_at:String((now-1000)*1000)};
  fills=[{...goodFill,product_id:"027"}];assert.equal((await check()).action,null);
  fills=[{...goodFill,id:"fill-b",user_id:"999"}];assert.equal((await check()).action,null);
  fills=[];positions=[{product_id:"027",product_symbol:"BTCUSD",size:"1",entry_price:"95000",mark_price:"95000"}];
  assert.equal((await check()).action,null);
  positions=[];assert.equal((await check()).action,"resume");
  const validReceipt={...goodFill,id:"valid-time",created_at:String((now-1000)*1000)};
  fills=[validReceipt];assert.equal((await check()).action,"resume");
  fills=[{...validReceipt,created_at:String((now-2000)*1000)}];
  assert.equal((await check()).action,null);
  assert.equal((await check()).action,null); // repeating a contradictory receipt cannot bless it
  assert.equal((await store.getBroker(scope)).snapshot.fills.find(f=>f.id==="valid-time").createdAt,validReceipt.created_at);
  fills=[validReceipt];assert.equal((await check()).action,"resume");
  const tampered=await store.getBroker(scope);tampered.snapshot.positions=[{productId:"27",symbol:"BTCUSD",size:"9"}];
  await store.refreshBroker(tampered);
  assert.equal((await svc.resumePreview(scope,bot.id,resumeIdentity)).action,null);
  assert.equal(mock.calls.filter(x=>x.method==="POST").length,0);
});

test("legacy long-lived account retains healthy incremental worker refresh when explicit full history exceeds cap",async(t)=>{
  const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
  let now=1700000100000,large=false;
  const recent={id:"recent",order_id:"777",product_id:"27",product_symbol:"BTCUSD",side:"buy",size:"1",price:"95000",created_at:String((now-1000)*1000)};
  const mock=mockDeltaTransport({fills:()=>[recent],nowSec:now/1000});
  const reads=[];
  const transport=async(url,init)=>{
    assert.equal(init.method,"GET"); // no exchange mutation, even with a running fixture
    if(url.pathname==="/v2/history/candles")return Response.json({success:false},{status:503});
    if(url.pathname==="/v2/fills"){
      reads.push(url.search);
      if(large&&!url.searchParams.has("start_time")){
        const page=Number(url.searchParams.get("after")??0);
        return Response.json({success:true,meta:{after:String(page+1)},result:Array.from({length:50},(_,i)=>({
          ...recent,id:"archive-"+(page*50+i),created_at:String((now-100000-page*50-i)*1000)
        }))});
      }
    }
    return mock.fn(url,init);
  };
  const svc=createTestnetService(SECRET_ENV,store,transport,()=>now);t.after(()=>svc.close());
  await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
    positionSize:"2",maxPositionSize:"6",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
  await seedRunningFixture(store,scope,bot);
  const legacy=structuredClone(await store.getBroker(scope));
  delete legacy.snapshot.sync.resumeProof;
  legacy.snapshot.fills=[...legacy.snapshot.fills,...Array.from({length:999},(_,i)=>({
    id:"old-"+i,productId:"27",symbol:"BTCUSD",side:"buy",size:"1",price:"95000",fee:null,
    createdAt:String((now-2000-i)*1000)
  }))];
  await store.refreshBroker(legacy);large=true;
  reads.length=0;now+=75000;await svc.tickAll(async()=>true);
  assert.equal(reads.length,1);assert.match(reads[0],/start_time=/);
  assert.equal((await store.getBroker(scope)).state,"connected");
  assert.equal((await store.getBot(scope,bot.id)).state,"running");
  assert.equal((await store.getBroker(scope)).snapshot.sync.resumeProof.fillHistoryComplete,false);
  now+=75000;reads.length=0;
  const fresh=await svc.refresh(scope);
  assert.equal(fresh.state,"connected");assert.equal(fresh.fills.length,1000);
  assert.match(reads[0],/start_time=/);assert.equal(reads.filter(q=>!q.includes("start_time=")).length,20);
  assert.equal((await store.getBroker(scope)).snapshot.sync.resumeProof.fillHistoryComplete,false);
  assert.equal((await store.getBot(scope,bot.id)).state,"running");
  now+=75000;reads.length=0;await svc.tickAll(async()=>true);
  assert.equal(reads.length,1);assert.match(reads[0],/start_time=/);
  assert.equal((await store.getBroker(scope)).state,"connected");
});

test("account P&L provenance fails closed independently of broker health, flatness or historical realized",async t=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()};let clock=1700000000000;
 let positions=[{product_id:27,product_symbol:"BTCUSD",size:"2",entry_price:"100",mark_price:"125",realized_pnl:"0.01",unrealized_pnl:"0.05",user_id:42}];
 let balances=[{user_id:42,asset_symbol:"USD",balance:"1000",available_balance:"1000"}];
 const mock=mockDeltaTransport({position:()=>positions,fills:()=>[]});
 const transport=async(url,init)=>{const r=await mock.fn(url,init);return new URL(String(url)).pathname==="/v2/wallet/balances"?Response.json({success:true,result:balances}):r;};
 const svc=createTestnetService(SECRET_ENV,store,transport,()=>clock);t.after(()=>svc.close());
 await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
 const read=async()=>{
  const before=mock.calls.length,result=await svc.performance(scope,true),broker=await svc.getStatus(scope,true);
  assert.equal(mock.calls.length,before);assert.ok(futuresValid("TestnetPerformance",result));assert.ok(futuresValid("TestnetBrokerStatus",broker));assert.equal(broker.sync,undefined);
  assert.deepEqual(result.accountPnlEvidence,result.account.state==="unavailable"?undefined:{revision:"verified-account-pnl.1",observedAt:result.observedAt});
  assert.equal(result.historicalRealized.value,null);assert.equal(broker.pnl.realized,null);assert.deepEqual((await svc.getStatus(scope)).pnl,broker.pnl);return {result,broker};
 };
 const initial=await read();assert.equal(initial.result.account.byCurrency[0].realizedOpen.value,"0.01");assert.equal(initial.broker.pnl.unrealized,"0.05");
 const normal=structuredClone(positions[0]),fresh=structuredClone(await store.getBroker(scope));
 // Old or tampered persisted aggregate proofs are not valid current evidence.
 for(const mutate of [r=>delete r.snapshot.sync.accountPnlProof,r=>r.snapshot.sync.accountPnlProof.account.byCurrency[0].unrealized.value="99",
  r=>r.snapshot.positions[0].markPrice="999",r=>r.snapshot.balances[0].asset="INR",r=>r.snapshot.sync.accountPnlProof.venueUserId="999",
  r=>r.lastVerifiedAt=new Date(clock-1).toISOString(),r=>r.state="error",r=>r.lastError="contradicted account record"]){
  const copy=structuredClone(fresh);mutate(copy);assert.equal(await store.refreshBroker(copy),true);
  const x=await read();assert.equal(x.result.account.state,"unavailable");assert.equal(x.broker.pnl.unrealized,null);
 }
 assert.equal(await store.refreshBroker(fresh),true);
 const refresh=async()=>{clock+=3000;const start=mock.calls.length;assert.equal((await svc.refresh(scope,true)).state,"connected");assert.equal(mock.calls.length-start,4);return read();};
 for(const bad of [{user_id:"999"},{user_id:null},{settlement_currency:"INR"},{product_symbol:"ETHINR"},{product:{id:"27",contract_value:"0.1"}}]){
  positions=[{...normal,...bad}];const x=await refresh();assert.equal(x.result.account.state,"unverified_currency");assert.deepEqual(x.result.account.byCurrency,[]);
  assert.deepEqual(x.broker.pnl,{realized:null,unrealized:null,currency:null});assert.equal(x.broker.positions[0].unrealizedPnlEvidence,undefined);
 }
 positions=[{product_id:27,size:"0",user_id:999}];const contradictoryFlat=await refresh();
 assert.equal(contradictoryFlat.result.account.state,"unverified_currency");assert.equal(contradictoryFlat.broker.pnl.unrealized,null);
 positions=[];const flat=await refresh();assert.equal(flat.result.account.state,"flat");assert.equal(flat.result.account.byCurrency[0].unrealized.value,"0");
 assert.deepEqual(flat.broker.pnl,{realized:null,unrealized:"0",currency:"USD"});
 balances=[...balances,{user_id:42,asset_symbol:"INR",balance:"100",available_balance:"100"}];
 const multi=await refresh();assert.equal(multi.result.account.state,"flat");assert.deepEqual(multi.result.account.byCurrency,[]);
 assert.deepEqual(multi.broker.pnl,{realized:null,unrealized:null,currency:null});
 assert.ok(mock.calls.every(c=>c.method==="GET"));
});
test("bot performance requires complete presentation history for open mark and rejects contradictory journal owner without extra retrieval",async t=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()};let clock=1700000000000;
 let fills=[{id:"historical-fill",order_id:"777",product_id:27,product_symbol:"BTCUSD",side:"buy",size:"2",price:"95000",commission:"0.05",created_at:String((clock-500)*1000)}];
 const mock=mockDeltaTransport({position:[{product_id:27,size:"2",entry_price:"95000",mark_price:"95100",realized_pnl:"0.125"}],fills:()=>fills});
 const svc=createTestnetService(SECRET_ENV,store,mock.fn,()=>clock);t.after(()=>svc.close());
 await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
 const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",positionSize:"1",
   maxPositionSize:"5",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
 await seedQualifiedEntry(store,scope,bot,clock,2);
 const first=await svc.performance(scope);assert.equal(first.bots[0].unrealized.value,"0.2");assert.equal(first.bots[0].realized.value,"-0.05");
 const stored=structuredClone(await store.getBroker(scope));assert.ok(stored.snapshot.sync.accountPnlProof.fillHistoryComplete);
 // The signed display page may carry an explicit contradictory owner even
 // when legacy mapping removes it. Evidence rejects mark attribution only.
 const originalFill={...fills[0]};fills=[{...originalFill,user_id:null}];clock+=3000;
 let pageStart=mock.calls.length;await svc.refresh(scope);assert.equal(mock.calls.length-pageStart,4);
 const badPage=await svc.performance(scope,true);assert.equal(badPage.bots[0].realized.value,"-0.05");assert.equal(badPage.bots[0].unrealized.reason,"inventory_mismatch");assert.deepEqual(badPage.bots[0].pnlEvidence,{revision:"verified-bot-pnl.1",observedAt:badPage.observedAt});
 fills=[originalFill];assert.equal(await store.refreshBroker(stored),true);
 // A legacy complete *resume* projection is not new display proof and does
 // not authorize a full history fetch. Existing refresh remains four GETs.
 const legacy=structuredClone(stored);delete legacy.snapshot.sync.accountPnlProof;assert.equal(await store.refreshBroker(legacy),true);
 clock+=3000;let before=mock.calls.length;await svc.refresh(scope);assert.equal(mock.calls.length-before,4);
 const read=await svc.performance(scope);assert.equal(read.bots[0].realized.value,"-0.05");assert.equal(read.bots[0].unrealized.reason,"inventory_mismatch");
 assert.equal(mock.calls.length-before,4);
 // Contradictory explicit persisted receipt owner is not authoritative.
 store._debug.fills.get("historical-fill").facts.user_id="999";
 const contradicted=await svc.performance(scope,true);assert.equal(contradicted.bots[0].realized.reason,"incomplete_journal");assert.equal(contradicted.bots[0].unrealized.value,null);assert.equal(contradicted.bots[0].pnlEvidence,undefined);assert.deepEqual(contradicted.accountPnlEvidence,{revision:"verified-account-pnl.1",observedAt:contradicted.observedAt});
 assert.equal(mock.calls.length-before,4);
 assert.ok(mock.calls.every(c=>c.method==="GET"));
});

test("scoped fill precheck prevents foreign lookup/event and typed write mismatch remains unresolved; GET-only historical recovery succeeds",async()=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()},mock=mockDeltaTransport();
 const svc=createTestnetService({...SECRET_ENV,TA_TESTNET_ARMED:"0"},store,mock.fn,()=>1700000000000);
 try{
  await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
   positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
  await seedRunningFixture(store,scope,bot);
  const clientId="historical-lost-ack";
  await store.beginIntent({...scope,botId:bot.id,clientId,instrumentId:"27",
    terms:{action:"open",product:"27",side:"buy",size:1,limit:null},reservation:"1"});
  await store.recordEvent(clientId,"unknown","unknown",{reason:"fixture"});
  const durable=store._debug.intents.get(clientId),before=store._debug.events.length;
  durable.memberId=randomUUID();
  mock.calls.length=0;await svc.reconcileOnStartup(async()=>true);
  assert.equal(mock.calls.length,0);assert.equal(store._debug.events.length,before);
  const paused=await store.getBot(scope,bot.id);assert.equal(paused.state,"paused");
  assert.match(paused.lastError,/scope mismatch/);assert.ok(!paused.lastError.includes(clientId));
  assert.ok((await store.listActivity(bot.id)).every(a=>!a.detail.includes(clientId)));
  assert.equal(durable.state,"unknown");assert.equal(store._debug.fills.size,0);
  durable.memberId=scope.memberId;
  const write=store.recordScopedFill;store.recordScopedFill=async()=>{throw new TestnetFillScopeError();};
  mock.calls.length=0;await svc.reconcileOnStartup(async()=>true);
  assert.deepEqual(mock.calls.map(x=>[x.method,x.path]),[["GET","/v2/orders/client_order_id/"+clientId],["GET","/v2/fills"]]);
  assert.equal(store._debug.events.length,before);assert.equal(durable.state,"unknown");assert.equal(store._debug.fills.size,0);
  store.recordScopedFill=write;
  mock.calls.length=0;await svc.reconcileOnStartup(async()=>true);
  assert.deepEqual(mock.calls.map(x=>[x.method,x.path]),[["GET","/v2/orders/client_order_id/"+clientId],["GET","/v2/fills"]]);
  assert.equal(durable.state,"observed_filled");assert.equal(durable.venueOrderId,"999");assert.equal(store._debug.fills.size,1);
 }finally{svc.close();}
});

test("pending emergency stop never cancels mismatched initial/reloaded intent or typed scoped fill/cancel race",async()=>{
 for(const mode of ["initial","fill-race","reload","cancel-race","get-error","changed-order","zero-remainder","valid"]){
  const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()};
  const mock=mockDeltaTransport({lookupOrder:cid=>({id:"999",client_order_id:cid,product_id:27,side:"buy",
    size:mode==="zero-remainder"?"1":"2",unfilled_size:mode==="zero-remainder"?"0":"1",state:"open",reduce_only:false})});
  const transport=async(url,init)=>{
   if(mode==="get-error"&&new URL(url).pathname.includes("/client_order_id/")){
     mock.calls.push({method:init.method,path:new URL(url).pathname});
     return Response.json({success:false},{status:503});
   }
   return mock.fn(url,init);
  };
  const svc=createTestnetService(SECRET_ENV,store,transport,()=>1700000000000);
  try{
   await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
   const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
     positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
   const clientId="fixture-"+mode;
   await store.beginIntent({...scope,botId:bot.id,clientId,instrumentId:"27",terms:{action:"open",product:"27",side:"buy",size:mode==="zero-remainder"?1:2,limit:null},reservation:"2"});
   await store.recordEvent(clientId,"observed","observed_working",{venueId:"999"},"999");
   await svc.command(scope,{action:"emergency_stop",id:bot.id});
   const durable=store._debug.intents.get(clientId),before=store._debug.events.length;
   if(mode==="initial")durable.memberId=randomUUID();
   if(mode==="fill-race")store.recordScopedFill=async()=>{throw new TestnetFillScopeError();};
   if(mode==="reload"){
     const original=store.recordEvent;store.recordEvent=async(...args)=>{await original(...args);if(args[0]===clientId)durable.memberId=randomUUID();};
   }
   if(mode==="cancel-race")store.recordScopedCancelAttempt=async()=>false;
   if(mode==="get-error"){
     // Failed journal persistence leaves the old observed_working row.
     store.recordEvent=async()=>{throw Error("fixture journal failure");};
   }
   if(mode==="changed-order"){
     const original=store.recordEvent;store.recordEvent=async(...args)=>{await original(...args);if(args[0]===clientId)durable.venueOrderId="1000";};
   }
   mock.calls.length=0;await svc.tickAll(async()=>true);
   assert.ok(mock.calls.every(c=>c.method==="GET"||mode==="valid"&&c.method==="DELETE"),mode);
   assert.equal(mock.calls.filter(c=>c.method==="DELETE").length,mode==="valid"?1:0,mode);
   assert.equal((await store.getBot(scope,bot.id)).stopPending,true,mode);
   assert.equal(store._debug.events.filter(e=>e.kind==="canceling").length,mode==="valid"?1:0,mode);
   if(mode==="initial"||mode==="fill-race")assert.equal(store._debug.events.length,before,mode);
   if(mode==="initial")assert.ok(!mock.calls.some(c=>c.path.includes("/client_order_id/")));
   if(mode==="zero-remainder"){assert.equal(store._debug.fills.size,1);assert.equal(durable.state,"observed_working");}
  }finally{svc.close();}
 }
});

test("submission preflight recheck redacts a newly surfaced mismatched intent and never submits",async()=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()},mock=mockDeltaTransport();
 const svc=createTestnetService(SECRET_ENV,store,mock.fn,()=>1700000000000);
 try{
  await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
   positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4",leverage:"2"});
  await svc.command(scope,{action:"start",id:bot.id,revision:bot.revision});
  const foreign="foreign-fixture-client";let checks=0;
  const original=store.listUnresolvedIntents;
  store.listUnresolvedIntents=async id=>{
   if(id===bot.id&&++checks===2)return [{...scope,memberId:randomUUID(),botId:bot.id,clientId:foreign,
      instrumentId:"27",terms:{action:"open",product:"27",side:"buy",size:1,limit:null},reservation:"1",state:"unknown",venueOrderId:null}];
   return original(id);
  };
  mock.calls.length=0;const before=store._debug.events.length;
  await svc.tickAll(async()=>true);
  assert.equal(checks,2);assert.ok(mock.calls.every(c=>c.method==="GET"));
  assert.ok(!mock.calls.some(c=>c.path.includes("/client_order_id/")));
  assert.equal(store._debug.events.length,before);assert.equal(store._debug.intents.size,0);
  const current=await store.getBot(scope,bot.id);
  assert.match(current.lastError,/scope mismatch/);assert.ok(!current.lastError.includes(foreign));
  assert.ok((await store.listActivity(bot.id)).every(a=>!a.detail.includes(foreign)));
 }finally{svc.close();}
});

test("scoped observation lost commit ACK cannot regress terminal legacy fill or append unknown on retry",async()=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()},mock=mockDeltaTransport();
 const svc=createTestnetService({...SECRET_ENV,TA_TESTNET_ARMED:"0"},store,mock.fn,()=>1700000000000);
 try{
  await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
   positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
  const clientId="fixture-commit-ack-lost";
  await store.beginIntent({...scope,botId:bot.id,clientId,instrumentId:"27",terms:{action:"open",product:"27",side:"buy",size:1,limit:null},reservation:"1"});
  await store.recordEvent(clientId,"unknown","unknown",{reason:"fixture"});
  const observe=store.recordScopedEvent;
  store.recordScopedEvent=async(...args)=>{
    await observe(...args);
    if(args[7]==="observed_filled")throw Error("fixture commit response lost");
  };
  mock.calls.length=0;await svc.reconcileOnStartup(async()=>true);
  assert.deepEqual(mock.calls.map(x=>[x.method,x.path]),[["GET","/v2/orders/client_order_id/"+clientId],["GET","/v2/fills"]]);
  assert.equal(store._debug.intents.get(clientId).state,"observed_filled");
  assert.equal(store._debug.fills.size,1);
  assert.equal(store._debug.events.filter(e=>e.clientId===clientId).length,3);
  mock.calls.length=0;await svc.reconcileOnStartup(async()=>true);
  assert.equal(mock.calls.length,0);assert.equal(store._debug.events.filter(e=>e.clientId===clientId).length,3);
 }finally{svc.close();}
});

test("scope mismatch on unknown-event fallback pauses local bot with generic diagnostics and no foreign event",async()=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()},mock=mockDeltaTransport();
 const svc=createTestnetService(SECRET_ENV,store,async(url,init)=>{
   if(new URL(url).pathname.includes("/client_order_id/"))throw Error("fixture GET failure");
   return mock.fn(url,init);
 },()=>1700000000000);
 try{
  await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
   positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
  await seedRunningFixture(store,scope,bot);
  const clientId="foreign-after-lookup";
  await store.beginIntent({...scope,botId:bot.id,clientId,instrumentId:"27",terms:{action:"open",product:"27",side:"buy",size:1,limit:null},reservation:"1"});
  const before=store._debug.events.length;store.recordScopedEvent=async()=>{throw new TestnetEventScopeError();};
  await svc.reconcileOnStartup(async()=>true);
  assert.equal(store._debug.events.length,before);
  const paused=await store.getBot(scope,bot.id);assert.equal(paused.state,"paused");
  assert.match(paused.lastError,/scope mismatch/);assert.ok(!paused.lastError.includes(clientId));
  assert.ok((await store.listActivity(bot.id)).every(a=>!a.detail.includes(clientId)));
 }finally{svc.close();}
});

test("submission acknowledgment commit response lost keeps acknowledged receipt and GET-only restart reconciliation",async()=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()},mock=mockDeltaTransport();
 const svc=createTestnetService(SECRET_ENV,store,mock.fn,()=>1700000000000);
 try{
  await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
  const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
    positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4",leverage:"2"});
  await svc.command(scope,{action:"start",id:bot.id,revision:bot.revision});
  const observe=store.recordScopedEvent;
  store.recordScopedEvent=async(...args)=>{
    await observe(...args);
    if(args[7]==="acknowledged")throw Error("fixture ACK commit response lost");
  };
  mock.calls.length=0;await svc.tickAll(async()=>true);
  assert.equal(mock.calls.filter(c=>c.method==="POST").length,1);
  const [intent]=[...store._debug.intents.values()];
  assert.equal(intent.state,"acknowledged");
  assert.equal(store._debug.events.filter(e=>e.clientId===intent.clientId).length,2);
  mock.calls.length=0;await svc.reconcileOnStartup(async()=>true);
  assert.ok(mock.calls.every(c=>c.method==="GET"));
  assert.equal(store._debug.intents.get(intent.clientId).state,"observed_filled");
  assert.equal(store._debug.events.filter(e=>e.clientId===intent.clientId).length,3);
 }finally{svc.close();}
});

test("successful scoped cancel uses detached canceling snapshot for terminal observation in same tick",async()=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()};
 let canceled=false;const mock=mockDeltaTransport({lookupOrder:cid=>({id:"999",client_order_id:cid,product_id:27,side:"buy",
   size:"2",unfilled_size:"1",state:canceled?"canceled":"open",reduce_only:false})});
 const svc=createTestnetService(SECRET_ENV,store,async(url,init)=>{
   if(init.method==="DELETE"){canceled=true;}
   return mock.fn(url,init);
 },()=>1700000000000);
 try{
   await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
   const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
      positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
   const clientId="fixture-cancel-detached";
   await store.beginIntent({...scope,botId:bot.id,clientId,instrumentId:"27",terms:{action:"open",product:"27",side:"buy",size:2,limit:null},reservation:"2"});
   await store.recordEvent(clientId,"observed","observed_working",{venueId:"999"},"999");
   await svc.command(scope,{action:"emergency_stop",id:bot.id});
   mock.calls.length=0;await svc.tickAll(async()=>true);
   assert.equal(mock.calls.filter(c=>c.method==="DELETE").length,1);
   assert.equal(mock.calls.filter(c=>c.path.includes("/client_order_id/")).length,2);
   assert.equal(store._debug.intents.get(clientId).state,"observed_canceled");
   assert.equal((await store.getBot(scope,bot.id)).stopPending,false);
   assert.equal(store._debug.events.filter(e=>e.kind==="canceling").length,1);
 }finally{svc.close();}
});

test("wrong-client or contradictory terms ACK never binds an order ID, later exact GET can reconcile",async()=>{
 for(const mismatch of ["client","side","size","reduce_only","missing-reduce-only","string-reduce-only"]){
  const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()},mock=mockDeltaTransport();
  const svc=createTestnetService(SECRET_ENV,store,async(url,init)=>{
    if(init.method==="POST"){
      const original=await mock.fn(url,init),body=await original.json();
      body.result.id="777";
      if(mismatch==="client")body.result.client_order_id="foreign";
      if(mismatch==="side")body.result.side=body.result.side==="buy"?"sell":"buy";
      if(mismatch==="size")body.result.size="99";
      if(mismatch==="reduce_only")body.result.reduce_only=!body.result.reduce_only;
      if(mismatch==="missing-reduce-only")delete body.result.reduce_only;
      if(mismatch==="string-reduce-only")body.result.reduce_only=String(body.result.reduce_only);
      return Response.json(body);
    }
    return mock.fn(url,init);
  },()=>1700000000000);
  try{
    await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
    const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
       positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4",leverage:"2"});
    await svc.command(scope,{action:"start",id:bot.id,revision:bot.revision});
    mock.calls.length=0;await svc.tickAll(async()=>true);
    const [intent]=[...store._debug.intents.values()];
    assert.equal(intent.state,"unknown");assert.equal(intent.venueOrderId,null);
    assert.deepEqual(store._debug.events.at(-1).facts,{reason:"ack_mismatch",observedVenueId:"777"});
    assert.equal(mock.calls.filter(c=>c.method==="POST").length,1);
    mock.calls.length=0;await svc.reconcileOnStartup(async()=>true);
    assert.ok(mock.calls.every(c=>c.method==="GET"));
    assert.equal(intent.state,"observed_filled");assert.equal(intent.venueOrderId,"999");
  }finally{svc.close();}
 }
});

test("contradictory observed order ID is evidence only, retains original durable ID",async()=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()},mock=mockDeltaTransport({lookupOrder:cid=>({
   id:"778",client_order_id:cid,product_id:27,side:"buy",size:"1",unfilled_size:"0",state:"closed",reduce_only:false})});
 const svc=createTestnetService(SECRET_ENV,store,mock.fn,()=>1700000000000);
 try{
   await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
   const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
      positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
   const clientId="fixture-proven-id";
   await store.beginIntent({...scope,botId:bot.id,clientId,instrumentId:"27",terms:{action:"open",product:"27",side:"buy",size:1,limit:null},reservation:"1"});
   await store.recordEvent(clientId,"observed","acknowledged",{venueId:"999"},"999");
   mock.calls.length=0;await svc.reconcileOnStartup(async()=>true);
   assert.deepEqual(mock.calls.map(c=>[c.method,c.path]),[["GET","/v2/orders/client_order_id/"+clientId]]);
   const i=store._debug.intents.get(clientId);assert.equal(i.state,"discrepancy");assert.equal(i.venueOrderId,"999");
   assert.deepEqual(store._debug.events.at(-1).facts,{reason:"order_mismatch",observedVenueId:"778"});
   assert.equal(store._debug.fills.size,0);
 }finally{svc.close();}
});

test("live intent admission failure never falls back to legacy insert or sends an order; lost commit remains unresolved",async()=>{
 for(const committed of [false,true]){
  const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()},mock=mockDeltaTransport();
  let lookups=0;
  const svc=createTestnetService(SECRET_ENV,store,async(url,init)=>{
    if(url.pathname.includes("/client_order_id/")){
      lookups++;
      return Response.json({success:false,error:{code:"order_not_found"}},{status:400});
    }
    return mock.fn(url,init);
  },()=>1700000000000);
  try{
    await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
    const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
      positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4",leverage:"2"});
    await svc.command(scope,{action:"start",id:bot.id,revision:bot.revision});
    const insert=store.beginIntent;
    let calls=0,legacyCalls=0;
    store.beginIntent=async()=>{legacyCalls++;throw Error("legacy admission forbidden");};
    store.beginExecutionIntent=async(i,generation,day)=>{
      calls++;
      assert.equal(i.tenantId,scope.tenantId);assert.equal(i.memberId,scope.memberId);
      assert.equal(i.botId,bot.id);assert.equal(i.instrumentId,"27");
      assert.equal(i.terms.product,"27");assert.equal(i.reservation,String(i.terms.size));
      assert.equal(generation,"1");assert.equal(i.terms.riskBasis.generation,generation);
      assert.equal(day,"2023-11-14");
      if(committed)await insert(i,generation,day);
      throw Error("fixture admission response lost");
    };
    mock.calls.length=0;await svc.tickAll(async()=>true);
    assert.equal(calls,1);assert.equal(legacyCalls,0);
    assert.equal(mock.calls.filter(c=>c.method==="POST").length,0);
    assert.equal(store._debug.intents.size,committed?1:0);
    mock.calls.length=0;await svc.reconcileOnStartup(async()=>true);
    assert.equal(lookups,committed?1:0);
    assert.ok(mock.calls.every(c=>c.method==="GET"));
    assert.equal(calls,1);assert.equal(legacyCalls,0);
    if(committed)assert.equal((await store.listUnresolvedIntents(bot.id)).length,1);
  }finally{svc.close();}
 }
});

test("disconnect requires a fresh scoped flat snapshot, rejects backoff/mismatched proof and retains credentials",async()=>{
  for(const mode of ["position","order","duplicate","owner","malformed","failure","backoff","unresolved","pending","journal","revoked","generation","cut","gate"]){
    const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
    let now=Date.now(),stage="normal",fenceCalls=0,gets=0;
    const mock=mockDeltaTransport({position:()=>stage==="position"?[{product_id:27,size:"1"}]:
      stage==="duplicate"?[{product_id:27,size:"0"},{product_id:27,size:"0"}]:
      stage==="owner"?[{product_id:27,size:"0",user_id:43}]:stage==="malformed"?[{product_id:27,size:null}]:[],
      openOrders:()=>stage==="order"?[{id:"77",product_id:27,size:"1",unfilled_size:"1",state:"open",side:"buy"}]:[],fills:()=>[]});
    const svc=createTestnetService(SECRET_ENV,store,async(url,init)=>{
      assert.equal(init.method,"GET");gets++;
      if(stage==="failure"&&url.pathname==="/v2/positions/margined")return Response.json({success:false},{status:503});
      return mock.fn(url,init);
    },()=>now);
    try{
      await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
      const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
        positionSize:"1",maxPositionSize:"2",maxDailyLoss:"10",stopLossPct:"1",takeProfitPct:"2"});
      await seedRunningFixture(store,scope,bot);
      if(mode==="backoff"){
        const a=await store.getBroker(scope);
        await store.refreshBroker({...a,snapshot:{...a.snapshot,sync:{...a.snapshot.sync,retryAt:now+30000}}});
      }else if(mode==="pending"){
        await store.requestStop(scope,bot.id);
      }else if(mode==="unresolved"){
        await store.beginIntent({...scope,clientId:"u",botId:bot.id,instrumentId:"27",terms:{action:"open",product:"27",side:"buy",size:1,limit:null},reservation:"1"});
      }else if(mode==="journal"){
        await seedQualifiedEntry(store,scope,bot,now);
      }
      const before=await store.getBroker(scope),priorBot=await store.getBot(scope,bot.id),priorGets=gets;
      stage=mode==="backoff"?"normal":mode;
      const fence=async work=>{
        fenceCalls++;
        if(mode==="revoked")throw Error("unauthorized");
        if(mode==="generation"){
          const a=await store.getBroker(scope);await store.upsertBroker(a,a.generation);
        }
        if(mode==="cut"){
          const a=await store.getBroker(scope);await store.refreshBroker({...a,snapshot:{...a.snapshot,pnl:{...a.snapshot.pnl,currency:"CONFLICT"}}});
        }
        if(mode==="gate")store._debug.setDrain(true);
        return work();
      };
      await assert.rejects(svc.disconnect(scope,fence),error=>mode==="revoked"?error.message==="unauthorized":error.status===409,mode);
      const after=await store.getBroker(scope);
      assert.notEqual(after.state,"disconnected",mode);
      assert.equal(after.encryptedCredentials.length,before.encryptedCredentials.length,mode);
      assert.deepEqual(await store.getBot(scope,bot.id),priorBot,mode);
      assert.ok(gets-priorGets<8,"one bounded ordinary GET snapshot");
      if(mode==="backoff")assert.equal(gets,priorGets);
      if(["position","order","duplicate","owner","malformed","failure","backoff"].includes(mode))assert.equal(fenceCalls,0,mode);
    }finally{await svc.close();}
  }
});

test("disconnect success only stops verified-flat bots, repeat/absent is authoritative without GET or generation mutation",async()=>{
  const scope={tenantId:randomUUID(),memberId:randomUUID()},absent={tenantId:randomUUID(),memberId:randomUUID()};
  const store=createMemoryStore(),mock=mockDeltaTransport({fills:()=>[]});
  const svc=createTestnetService(SECRET_ENV,store,mock.fn,()=>Date.now());
  const fence=work=>work();
  try{
    await assert.rejects(svc.disconnect(absent),error=>error.status===403);
    assert.equal((await svc.disconnect(absent,fence)).state,"disconnected");
    assert.equal(await store.getBroker(absent),null);assert.equal(mock.calls.length,0);
    await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
    const {bot}=await svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
      positionSize:"1",maxPositionSize:"2",maxDailyLoss:"10",stopLossPct:"1",takeProfitPct:"2"});
    await seedRunningFixture(store,scope,bot);
    const before=await store.getBroker(scope);
    assert.equal((await svc.disconnect(scope,fence)).state,"disconnected");
    const after=await store.getBroker(scope),stopped=await store.getBot(scope,bot.id),count=mock.calls.length;
    assert.equal(after.generation,String(Number(before.generation)+1));assert.equal(after.encryptedCredentials.length,0);
    assert.equal(stopped.state,"stopped");assert.ok(!stopped.stopPending);
    assert.equal((await svc.disconnect(scope,fence)).state,"disconnected");
    assert.equal((await store.getBroker(scope)).generation,after.generation);assert.equal(mock.calls.length,count);
    await assert.rejects(svc.command(scope,{action:"emergency_stop",id:bot.id}),error=>error.status===409);
    assert.deepEqual(await store.getBot(scope,bot.id),stopped);
    assert.ok(mock.calls.every(c=>c.method==="GET"));
  }finally{await svc.close();}
});

test("disconnect proves each zero bot and one account-wide receipt set for sequential same-product histories",async()=>{
  for(const mode of ["qualified","alias","owner","extra","unknown"]){
    const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore(),now=Date.now(),venueFills=[];
    const mock=mockDeltaTransport({fills:()=>venueFills});
    const svc=createTestnetService(SECRET_ENV,store,mock.fn,()=>now);
    const sharedId=randomUUID().replaceAll("-","");
    try{
      await svc.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
      const create=()=>svc.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
        positionSize:"1",maxPositionSize:"2",maxDailyLoss:"10",stopLossPct:"1",takeProfitPct:"2"});
      const first=(await create()).bot,second=(await create()).bot,third=(await create()).bot;
      for(const [index,bot] of [first,second].entries()){
        const admitted=now-50000+index*20000;
        for(const [leg,action] of ["open","close"].entries()){
          const clientId=randomUUID().replaceAll("-",""),orderId=String(800+index*2+leg);
          const fillId=index===1&&leg===0&&mode==="alias"?
            [sharedId.slice(0,8),sharedId.slice(8,12),sharedId.slice(12,16),sharedId.slice(16,20),sharedId.slice(20)].join("-"):
            index===0&&leg===0?sharedId:randomUUID();
          const side=action==="open"?"buy":"sell",at=admitted+leg*5000;
          const terms={action,product:"27",side,size:1,limit:null,
            riskBasis:{currency:"USD",multiplier:"0.001",venueUserId:"42",generation:"1",admittedAt:at,flatGenesis:leg===0}};
          await store.beginIntent({...scope,clientId,botId:bot.id,instrumentId:"27",terms,reservation:"0"});
          const receipt=qualifiedFill({id:fillId,order_id:orderId,side,size:"1",product_id:"27",price:"95000",
            user_id:"42",created_at:String((at+1000)*1000)});
          await store.recordFill(fillId,clientId,bot.id,{...receipt,...(mode==="owner"&&index===1&&leg===0?{user_id:"43"}:{})});
          await store.recordEvent(clientId,"observed","observed_filled",{venueId:orderId,rawState:"closed",remaining:0,riskVenueUserId:"42"},orderId);
          if(!(mode==="alias"&&index===1&&leg===0))venueFills.push(receipt);
        }
      }
      // Proven local abort is terminal without needing a venue receipt.
      const aborted=randomUUID().replaceAll("-","");
      await store.beginIntent({...scope,clientId:aborted,botId:third.id,instrumentId:"27",terms:{
        action:"open",product:"27",side:"buy",size:1,limit:null,candleClose:Math.floor(now/1000)-300},reservation:"0"});
      await store.recordEvent(aborted,mode==="unknown"?"unknown":"not_dispatched",mode==="unknown"?"unknown":"not_dispatched",
        {localOutcome:"not_dispatched",reason:"expired_before_dispatch"});
      if(mode==="extra")venueFills.push(qualifiedFill({id:randomUUID(),order_id:"888",side:"sell",size:"1",product_id:"27",price:"95000",
        user_id:"42",created_at:String((now-5000)*1000)}));
      if(mode==="qualified")assert.equal((await svc.disconnect(scope,work=>work())).state,"disconnected");
      else{
        await assert.rejects(svc.disconnect(scope,work=>work()),error=>error.status===409,mode);
        assert.equal((await store.getBroker(scope)).state,"connected",mode);
      }
      assert.ok(mock.calls.every(c=>c.method==="GET"));
    }finally{await svc.close();}
  }
});

test("account closure history includes manual trades and counts cumulative realized only once",async t=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()};
 const clock=1700000000000;
 const fill=(id,side,size,after,pnl)=>({id:String(id),product_id:27,product_symbol:"BTCUSD",user_id:42,
   side,size,price:"101",settling_asset_symbol:"USD",created_at:(clock-5000+id)*1000,
   meta_data:{new_position:{size:after,realized_pnl:pnl}}});
 const fills=[fill(3,"sell",1,0,"-0.300000000000000001"),fill(2,"sell",1,1,"-0.2"),fill(1,"buy",2,2,"0")];
 const mock=mockDeltaTransport({position:()=>[],fills:()=>fills});
 const svc=createTestnetService(SECRET_ENV,store,mock.fn,()=>clock);t.after(()=>svc.close());
 await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
 const result=await svc.performance(scope,true);
 assert.deepEqual(result.closedPositions?.byCurrency,[{currency:"USD",value:"-0.300000000000000001",closes:1}]);
 assert.ok(futuresValid("TestnetPerformance",result));
 assert.equal((await svc.performance(scope)).closedPositions,undefined);
});

test("incremental account closures preserve exact zeros and reject incomplete or conflicting receipts",async()=>{
 const {closureHistory}=await import("../src/testnet/performance.ts");
 const {performanceResponse}=await import("../src/testnet/performanceResponse.ts");
 const fills=[1,2,3,4].map(id=>({id:String(id),createdAt:id,productId:"27",side:id%2?"buy":"sell",size:"1"}));
 const raw=fills.map(f=>({id:f.id,product_id:27,settling_asset_symbol:"USD",
   meta_data:{new_position:{size:Number(f.id)%2,realized_pnl:f.id==="2"?"0.1":"-0.1"}}}));
 const read=(page,prior,n=4)=>closureHistory(page,prior,fills.slice(0,n),[],[],new Date(10).toISOString(),"42",x=>x*1000);
 const prior=read(raw.slice(0,2),undefined,2);
 const result=read(raw.slice(2),prior);
 assert.deepEqual(result.summary.byCurrency,[{currency:"USD",value:"0",closes:2}]);
 const response={closedPositions:result.summary};
 assert.deepEqual(performanceResponse(response),{});
 assert.equal(performanceResponse(response,"application/json; history=closed-positions-v1"),response);
 assert.equal(read(raw.slice(1)),undefined);
 raw[1].meta_data.new_position.realized_pnl="10";
 assert.equal(read(raw,prior),undefined);
 delete raw[3].meta_data.new_position.realized_pnl;
 assert.equal(read(raw),undefined);
});

test("explicit refresh recovers old closed-position evidence when prior history is null",async t=>{
 const store=createMemoryStore(),scope={tenantId:randomUUID(),memberId:randomUUID()};
 let clock=1700000000000;
 const initial=clock;
 const fill=(id,side,after,at,pnl)=>({id:String(id),product_id:27,product_symbol:"BTCUSD",user_id:42,
   side,size:1,price:"101",settling_asset_symbol:"USD",created_at:at*1000,
   meta_data:{new_position:{size:after,...(pnl===undefined?{}:{realized_pnl:pnl})}}});
 const oldBuy=fill(1,"buy",1,initial-180000,"0"),oldClose=fill(2,"sell",0,initial-179000,undefined);
 const recentBuy=fill(3,"buy",1,initial-5000,"0"),recentClose=fill(4,"sell",0,initial-4000,"-0.1");
 const all=[recentClose,recentBuy,oldClose,oldBuy];let page=all;
 const mock=mockDeltaTransport({position:()=>[],fills:()=>page});
 const transport=async(url,init)=>{
  const request=new URL(String(url));
  if(request.pathname==="/v2/fills")page=request.searchParams.has("start_time")?all.slice(0,2):all;
  return mock.fn(url,init);
 };
 const svc=createTestnetService(SECRET_ENV,store,transport,()=>clock);t.after(()=>svc.close());
 await svc.enroll(scope,{apiKey:"testkey1234",apiSecret:"testsecret1234"});
 const prior=(await store.getBroker(scope)).snapshot.sync.accountPnlProof;
 assert.equal(prior.history,null);assert.equal(prior.fillHistoryComplete,true);
 assert.equal((await svc.performance(scope,true)).closedPositions,undefined);
 oldClose.meta_data.new_position.realized_pnl="0.1";clock+=10000;
 const baseline=mock.calls.length;
 await svc.refresh(scope);
 const reads=mock.calls.slice(baseline).filter(c=>c.path==="/v2/fills");
 assert.equal(reads.length,2);assert.ok(new URLSearchParams(reads[0].search).has("start_time"));
 assert.ok(!new URLSearchParams(reads[1].search).has("start_time"));
 assert.deepEqual((await svc.performance(scope,true)).closedPositions?.byCurrency,[{currency:"USD",value:"0",closes:2}]);
 assert.ok((await store.getBroker(scope)).snapshot.sync.accountPnlProof.history);
 assert.ok(mock.calls.every(c=>c.method==="GET"));
});

test("staged missing root admission evidence holds new mock entries yet preserves existing attributed protection",async t=>{
 const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
 let now=1700000100000,position=[],fresh=true,entryDispatches=0;
 const mock=mockDeltaTransport({position:()=>position});
 const transport=async(url,init)=>{
  if(url.pathname==="/v2/history/candles"){
   const end=Math.floor(now/1000);
   return Response.json({success:true,result:Array.from({length:5},(_,i)=>({time:end-(5-i)*300,close:94000+i*300,high:96000,low:93000}))});
  }
  return mock.fn(url,init);
 };
 const evidence={fresh:()=>fresh,dispatch:async work=>{assert.equal(fresh,true);entryDispatches++;return work();}};
 const control=createTestnetControlService(SECRET_ENV,store,transport,()=>now,evidence);
 const execution=createTestnetExecutionService(SECRET_ENV,store,transport,()=>now,undefined,evidence);
 t.after(()=>{control.close();execution.close();});
 await control.enroll(scope,{apiKey:"fixture1234",apiSecret:"fixturesecret1234"});
 const {bot}=await control.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
    positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
 await control.command(scope,{action:"start",id:bot.id,revision:bot.revision});
 fresh=false;
 await assert.rejects(control.enroll(scope,{apiKey:"replacementkey",apiSecret:"replacementsecret"}),e=>e.status===409);
 await execution.tickAll(async()=>true);
 assert.equal(store._debug.intents.size,0);assert.equal(entryDispatches,0);
 assert.equal(mock.calls.filter(c=>c.method==="POST").length,0);
 assert.equal((await store.getBot(scope,bot.id)).state,"running");
 await store.beginIntent({clientId:"historical",botId:bot.id,...scope,instrumentId:"27",terms:{action:"open",product:"27",side:"buy",size:1,limit:null},reservation:"0"});
 await store.recordFill("historical-fill","historical",bot.id,{side:"buy",size:1,product_id:27,price:"95000"});
 await store.recordEvent("historical","observed","observed_filled",{},"777");
 position=[{product_id:27,size:1,entry_price:95000,mark_price:92000,unrealized_pnl:"-10"}];
 now+=75000;await execution.tickAll(async()=>true);
 const writes=mock.calls.filter(c=>c.method==="POST");
 assert.equal(writes.length,1);assert.equal(writes[0].body.reduce_only,true);assert.equal(entryDispatches,0);
});

test("staged root evidence disappearing after durable mock submission reservation prevents provider dispatch",async t=>{
 const scope={tenantId:randomUUID(),memberId:randomUUID()},store=createMemoryStore();
 let now=1700000100000,fresh=true,entryDispatches=0;
 const mock=mockDeltaTransport();
 const transport=async(url,init)=>{
  if(url.pathname==="/v2/history/candles"){
   const end=Math.floor(now/1000);
   return Response.json({success:true,result:Array.from({length:5},(_,i)=>({time:end-(5-i)*300,close:94000+i*300,high:96000,low:93000}))});
  }
  return mock.fn(url,init);
 };
 const evidence={fresh:()=>fresh,dispatch:async work=>{entryDispatches++;return work();}};
 const control=createTestnetControlService(SECRET_ENV,store,transport,()=>now,evidence);
 const execution=createTestnetExecutionService(SECRET_ENV,store,transport,()=>now,undefined,evidence);
 t.after(()=>{control.close();execution.close();});
 await control.enroll(scope,{apiKey:"fixture1234",apiSecret:"fixturesecret1234"});
 const {bot}=await control.command(scope,{action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",
    positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"});
 await control.command(scope,{action:"start",id:bot.id,revision:bot.revision});
 const begin=store.beginExecutionIntent.bind(store);
 store.beginExecutionIntent=async(...args)=>{await begin(...args);fresh=false;};
 await execution.tickAll(async()=>true);
 assert.equal(store._debug.intents.size,1);
 assert.equal(entryDispatches,0);assert.equal(mock.calls.filter(c=>c.method==="POST").length,0);
 assert.ok(["unknown","not_dispatched"].includes([...store._debug.intents.values()][0].state));
});
