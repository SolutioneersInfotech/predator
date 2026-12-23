import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { deltaTestnetRest } from "../brokers/deltaRead.js";

export type TestnetScope = { tenantId: string; memberId: string };
export type BrokerState = "disconnected" | "connected" | "error" | "unauthorized";
export type BotState = "stopped" | "running" | "paused" | "emergency_stopped";

export type TestnetInstrument = {
  id: string;
  symbol: string;
  kind: string;
  tick: string;
  lot: string;
  settlementCurrency: string | null;
  markPrice: string | null;
  maxLeverage: string | null;
};

export type TestnetBalance = {
  asset: string;
  balance: string;
  available: string;
  blockedMargin: string;
};

export type TestnetPosition = {
  productId: string;
  symbol: string;
  size: string;
  entryPrice: string | null;
  markPrice: string | null;
  margin: string | null;
  liquidationPrice: string | null;
  unrealizedPnl: string | null;
};

export type TestnetOrder = {
  id: string;
  productId: string;
  symbol: string;
  side: "buy" | "sell" | null;
  size: string;
  remaining: string;
  limitPrice: string | null;
  state: string;
  reduceOnly: boolean;
};

export type TestnetFill = {
  id: string;
  productId: string;
  symbol: string;
  side: "buy" | "sell" | null;
  size: string;
  price: string;
  fee: string | null;
  createdAt: string | null;
};

export type TestnetBrokerStatus = {
  provider: "delta-india";
  environment: "india-testnet";
  mode: "TESTNET";
  state: BrokerState;
  enrolled: boolean;
  accountHint: string | null;
  lastVerifiedAt: string | null;
  lastError: string | null;
  balances: TestnetBalance[];
  positions: TestnetPosition[];
  orders: TestnetOrder[];
  fills: TestnetFill[];
  instruments: TestnetInstrument[];
  pnl: { unrealized: string | null; realized: string | null; currency: string | null };
};

export type TestnetBotReport = {
  id: string;
  revision: string;
  state: BotState;
  instrumentId: string;
  symbol: string;
  strategyId: string;
  frame: string;
  positionSize: string;
  maxPositionSize: string;
  maxDailyLoss: string;
  stopLossPct: string;
  takeProfitPct: string;
  leverage: string;
  lastSignal: { action: string; reason: string; at: string } | null;
  lastError: string | null;
  activity: Array<{ at: string; event: string; detail: string }>;
  orders: TestnetOrder[];
  fills: TestnetFill[];
  pnl: { realized: string | null; unrealized: string | null };
};

export type TestnetBotBoard = {
  mode: "TESTNET";
  brokerState: BrokerState;
  strategies: Array<{ id: string; label: string }>;
  frames: string[];
  instruments: TestnetInstrument[];
  items: TestnetBotReport[];
};

export type TestnetBotCommand =
  | {
      action: "create";
      instrumentId: string;
      strategyId: string;
      frame: string;
      positionSize: string;
      maxPositionSize: string;
      maxDailyLoss: string;
      stopLossPct: string;
      takeProfitPct: string;
      leverage?: string;
    }
  | { action: "start" | "pause" | "resume" | "stop"; id: string; revision: string }
  | { action: "emergency_stop"; id?: string; revision?: string };

const STRATEGIES = [
  { id: "TA-001.futures@1", label: "Trend Rider" },
  { id: "TA-002.futures@1", label: "Channel Breaker" },
  { id: "TA-003.futures@1", label: "Volatility Shield" },
  { id: "TA-004.futures@1", label: "Range Master" },
];
const FRAMES = ["1m", "5m", "15m", "1h", "4h", "1d"];
const RESOLUTION_SECONDS: Record<string, number> = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "4h": 14400,
  "1d": 86400,
};

type StoredAccount = {
  encrypted: Buffer;
  accountHint: string;
  status: TestnetBrokerStatus;
};

type InternalBot = TestnetBotReport & {
  scopeKey: string;
  lastTickAt: number;
};

function scopeKey(scope: TestnetScope) {
  return `${scope.tenantId}:${scope.memberId}`;
}

function maskKey(apiKey: string) {
  const clean = apiKey.trim();
  if (clean.length <= 4) return "****";
  return "****" + clean.slice(-4);
}

function strOrNull(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

function strOrZero(v: unknown): string {
  return strOrNull(v) ?? "0";
}

function parsePositiveDecimal(raw: string | undefined, max = 1_000_000): number | null {
  if (!raw || !/^\d+(\.\d+)?$/.test(raw)) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > max) return null;
  return n;
}

function deltaSign(secret: string, method: string, timestamp: string, path: string, query = "", body = "") {
  return createHmac("sha256", secret).update(method + timestamp + path + query + body).digest("hex");
}

function emptyStatus(state: BrokerState = "disconnected", lastError: string | null = null): TestnetBrokerStatus {
  return {
    provider: "delta-india",
    environment: "india-testnet",
    mode: "TESTNET",
    state,
    enrolled: false,
    accountHint: null,
    lastVerifiedAt: null,
    lastError,
    balances: [],
    positions: [],
    orders: [],
    fills: [],
    instruments: [],
    pnl: { unrealized: null, realized: null, currency: null },
  };
}

export class TestnetError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function createTestnetService(
  env: NodeJS.ProcessEnv,
  transport: typeof fetch = fetch,
  now: () => number = Date.now,
) {
  const keyMaterial = env.TA_TESTNET_SECRET_KEY && env.TA_TESTNET_SECRET_KEY.length >= 16
    ? env.TA_TESTNET_SECRET_KEY
    : randomBytes(32).toString("hex");
  const aesKey = createHash("sha256").update(keyMaterial).digest();

  const accounts = new Map<string, StoredAccount>();
  const bots = new Map<string, InternalBot>();

  function seal(payload: { apiKey: string; apiSecret: string; accountId?: string }): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", aesKey, iv);
    const enc = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), enc]);
  }

  function unseal(record: Buffer): { apiKey: string; apiSecret: string; accountId?: string } {
    const iv = record.subarray(0, 12);
    const tag = record.subarray(12, 28);
    const data = record.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", aesKey, iv);
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8"));
  }

  async function deltaRequest(
    method: "GET" | "POST" | "DELETE",
    path: string,
    query: Record<string, string> = {},
    cred?: { apiKey: string; apiSecret: string },
    bodyObj?: unknown,
  ): Promise<{ status: number; json: Record<string, unknown> | null }> {
    const url = new URL(path, deltaTestnetRest);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    const body = bodyObj === undefined ? "" : JSON.stringify(bodyObj);
    const headers: Record<string, string> = {
      Accept: "application/json",
      "User-Agent": "TradeAstra-Testnet/1",
    };
    if (body) headers["Content-Type"] = "application/json";
    if (cred) {
      const timestamp = Math.floor(now() / 1000).toString();
      headers["api-key"] = cred.apiKey;
      headers["timestamp"] = timestamp;
      headers["signature"] = deltaSign(cred.apiSecret, method, timestamp, url.pathname, url.search, body);
    }
    const response = await transport(url, {
      method,
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(8000),
      ...(body ? { body } : {}),
    });
    let json: Record<string, unknown> | null = null;
    try {
      json = (await response.json()) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return { status: response.status, json };
  }

  function mapInstruments(raw: unknown): TestnetInstrument[] {
    if (!Array.isArray(raw)) return [];
    const out: TestnetInstrument[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const id = strOrNull(r.id);
      const symbol = strOrNull(r.symbol);
      const kind = strOrNull(r.contract_type) ?? strOrNull(r.product_type) ?? "perpetual_futures";
      if (!id || !symbol) continue;
      if (!["perpetual_futures", "futures", "move_options", "call_options", "put_options"].includes(kind)) {
        // Still allow spot/perpetual if present, keep kind string
      }
      out.push({
        id,
        symbol,
        kind,
        tick: strOrNull(r.tick_size) ?? "0.5",
        lot: strOrNull(r.contract_value) ?? "1",
        settlementCurrency: strOrNull((r.settling_asset as Record<string, unknown> | undefined)?.symbol ?? r.settlement_currency),
        markPrice: strOrNull(r.mark_price),
        maxLeverage: strOrNull(r.default_leverage ?? r.max_leverage_notional),
      });
      if (out.length >= 40) break;
    }
    return out;
  }

  function mapBalances(raw: unknown): TestnetBalance[] {
    if (!Array.isArray(raw)) return [];
    const out: TestnetBalance[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const asset = strOrNull(r.asset_symbol);
      if (!asset) continue;
      out.push({
        asset,
        balance: strOrZero(r.balance),
        available: strOrZero(r.available_balance),
        blockedMargin: strOrZero(r.blocked_margin ?? r.order_margin ?? "0"),
      });
    }
    return out;
  }

  function mapPositions(raw: unknown, symbolById: Map<string, string>): TestnetPosition[] {
    if (!Array.isArray(raw)) return [];
    const out: TestnetPosition[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const productId = strOrNull(r.product_id);
      if (!productId) continue;
      const symbol = strOrNull(r.product_symbol) ?? symbolById.get(productId) ?? productId;
      out.push({
        productId,
        symbol,
        size: strOrZero(r.size),
        entryPrice: strOrNull(r.entry_price),
        markPrice: strOrNull(r.mark_price),
        margin: strOrNull(r.margin),
        liquidationPrice: strOrNull(r.liquidation_price),
        unrealizedPnl: strOrNull(r.unrealized_pnl),
      });
    }
    return out;
  }

  function mapOrders(raw: unknown, symbolById: Map<string, string>): TestnetOrder[] {
    if (!Array.isArray(raw)) return [];
    const out: TestnetOrder[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const id = strOrNull(r.id);
      const productId = strOrNull(r.product_id);
      if (!id || !productId) continue;
      const side = r.side === "buy" || r.side === "sell" ? r.side : null;
      out.push({
        id,
        productId,
        symbol: strOrNull(r.product_symbol) ?? symbolById.get(productId) ?? productId,
        side,
        size: strOrZero(r.size),
        remaining: strOrZero(r.unfilled_size ?? r.size),
        limitPrice: strOrNull(r.limit_price),
        state: strOrNull(r.state) ?? "unknown",
        reduceOnly: Boolean(r.reduce_only),
      });
    }
    return out;
  }

  function mapFills(raw: unknown, symbolById: Map<string, string>): TestnetFill[] {
    if (!Array.isArray(raw)) return [];
    const out: TestnetFill[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const id = strOrNull(r.id);
      const productId = strOrNull(r.product_id);
      if (!id || !productId) continue;
      const side = r.side === "buy" || r.side === "sell" ? r.side : null;
      out.push({
        id,
        productId,
        symbol: strOrNull(r.product_symbol) ?? symbolById.get(productId) ?? productId,
        side,
        size: strOrZero(r.size),
        price: strOrZero(r.price),
        fee: strOrNull(r.commission),
        createdAt: strOrNull(r.created_at),
      });
    }
    return out;
  }

  async function fetchLiveSnapshot(
    cred: { apiKey: string; apiSecret: string; accountId?: string },
    accountHint: string,
  ): Promise<TestnetBrokerStatus> {
    const [balRes, prodRes] = await Promise.all([
      deltaRequest("GET", "/v2/wallet/balances", {}, cred),
      deltaRequest("GET", "/v2/products", { page_size: "50" }),
    ]);

    if (balRes.status === 401 || balRes.status === 403) {
      return {
        ...emptyStatus("unauthorized", "Delta Exchange India TESTNET rejected credentials."),
        enrolled: true,
        accountHint,
      };
    }
    if (balRes.status < 200 || balRes.status >= 300 || !balRes.json || balRes.json.success === false) {
      return {
        ...emptyStatus("error", `Delta Exchange India TESTNET unavailable (HTTP ${balRes.status}).`),
        enrolled: true,
        accountHint,
      };
    }

    const instruments = prodRes.status === 200 && prodRes.json ? mapInstruments(prodRes.json.result) : [];
    const symbolById = new Map(instruments.map((i) => [i.id, i.symbol]));

    const [posRes, ordRes, fillRes] = await Promise.all([
      deltaRequest("GET", "/v2/positions/margined", {}, cred),
      deltaRequest("GET", "/v2/orders", { page_size: "50", state: "open,pending" }, cred),
      deltaRequest("GET", "/v2/fills", { page_size: "50" }, cred),
    ]);

    const balances = mapBalances(balRes.json.result);
    const positions = posRes.status === 200 && posRes.json ? mapPositions(posRes.json.result, symbolById) : [];
    const orders = ordRes.status === 200 && ordRes.json ? mapOrders(ordRes.json.result, symbolById) : [];
    const fills = fillRes.status === 200 && fillRes.json ? mapFills(fillRes.json.result, symbolById) : [];

    let unrealizedSum = 0;
    let hasUnrealized = false;
    for (const p of positions) {
      if (p.unrealizedPnl !== null && Number.isFinite(Number(p.unrealizedPnl))) {
        unrealizedSum += Number(p.unrealizedPnl);
        hasUnrealized = true;
      }
    }

    return {
      provider: "delta-india",
      environment: "india-testnet",
      mode: "TESTNET",
      state: "connected",
      enrolled: true,
      accountHint,
      lastVerifiedAt: new Date(now()).toISOString(),
      lastError: null,
      balances,
      positions,
      orders,
      fills,
      instruments,
      pnl: {
        unrealized: hasUnrealized ? unrealizedSum.toFixed(4) : null,
        realized: null,
        currency: balances[0]?.asset ?? null,
      },
    };
  }

  function scopedBots(key: string): InternalBot[] {
    return [...bots.values()].filter((b) => b.scopeKey === key);
  }

  function toReport(b: InternalBot, liveStatus?: TestnetBrokerStatus): TestnetBotReport {
    const orders = liveStatus ? liveStatus.orders.filter((o) => o.productId === b.instrumentId) : b.orders;
    const fills = liveStatus ? liveStatus.fills.filter((f) => f.productId === b.instrumentId) : b.fills;
    const matchingPos = liveStatus?.positions.find((p) => p.productId === b.instrumentId);
    return {
      id: b.id,
      revision: b.revision,
      state: b.state,
      instrumentId: b.instrumentId,
      symbol: b.symbol,
      strategyId: b.strategyId,
      frame: b.frame,
      positionSize: b.positionSize,
      maxPositionSize: b.maxPositionSize,
      maxDailyLoss: b.maxDailyLoss,
      stopLossPct: b.stopLossPct,
      takeProfitPct: b.takeProfitPct,
      leverage: b.leverage,
      lastSignal: b.lastSignal,
      lastError: b.lastError,
      activity: b.activity.slice(-20),
      orders,
      fills,
      pnl: {
        realized: b.pnl.realized,
        unrealized: matchingPos?.unrealizedPnl ?? b.pnl.unrealized,
      },
    };
  }

  function appendActivity(bot: InternalBot, event: string, detail: string) {
    bot.activity.push({ at: new Date(now()).toISOString(), event, detail: detail.slice(0, 500) });
    if (bot.activity.length > 50) bot.activity.splice(0, bot.activity.length - 50);
  }

  function bumpRevision(bot: InternalBot) {
    bot.revision = String(Number(bot.revision) + 1);
  }

  async function evaluateAndExecuteBot(bot: InternalBot, cred: { apiKey: string; apiSecret: string }, status: TestnetBrokerStatus) {
    const sec = RESOLUTION_SECONDS[bot.frame] ?? 300;
    const endSec = Math.floor(now() / 1000);
    const startSec = endSec - sec * 25;
    let candles: Array<{ close: number; high: number; low: number }> = [];
    try {
      const candleRes = await deltaRequest("GET", "/v2/history/candles", {
        resolution: bot.frame,
        symbol: bot.symbol,
        start: String(startSec),
        end: String(endSec),
      });
      if (candleRes.status === 200 && candleRes.json && Array.isArray(candleRes.json.result)) {
        candles = candleRes.json.result
          .map((c) => {
            const r = c as Record<string, unknown>;
            return { close: Number(r.close), high: Number(r.high), low: Number(r.low) };
          })
          .filter((c) => Number.isFinite(c.close) && Number.isFinite(c.high) && Number.isFinite(c.low));
      }
    } catch {
      bot.lastError = "Unable to fetch Delta TESTNET candles for signal evaluation.";
      appendActivity(bot, "feed_error", bot.lastError);
      return;
    }

    if (candles.length < 5) {
      bot.lastError = "Insufficient Delta TESTNET candle history for signal evaluation.";
      appendActivity(bot, "feed_insufficient", bot.lastError);
      return;
    }

    const pos = status.positions.find((p) => p.productId === bot.instrumentId);
    const currentSize = pos ? Number(pos.size) : 0;
    const maxSize = Number(bot.maxPositionSize);
    const orderSize = Number(bot.positionSize);
    const maxLoss = Number(bot.maxDailyLoss);
    const unrealized = pos?.unrealizedPnl ? Number(pos.unrealizedPnl) : 0;

    if (Number.isFinite(unrealized) && unrealized <= -maxLoss) {
      bot.state = "paused";
      bot.lastError = `Daily loss limit (${bot.maxDailyLoss}) breached.`;
      appendActivity(bot, "risk_halt", bot.lastError);
      bumpRevision(bot);
      return;
    }

    if (pos && pos.entryPrice && pos.markPrice) {
      const entry = Number(pos.entryPrice);
      const mark = Number(pos.markPrice);
      if (entry > 0 && mark > 0 && currentSize !== 0) {
        const movePct = ((mark - entry) / entry) * 100 * (currentSize > 0 ? 1 : -1);
        const sl = -Number(bot.stopLossPct);
        const tp = Number(bot.takeProfitPct);
        if (movePct <= sl || movePct >= tp) {
          const closeSide = currentSize > 0 ? "sell" : "buy";
          const reason = movePct <= sl ? `Stop-loss triggered (${movePct.toFixed(2)}%)` : `Take-profit triggered (${movePct.toFixed(2)}%)`;
          bot.lastSignal = { action: closeSide, reason, at: new Date(now()).toISOString() };
          await submitDeltaOrder(bot, cred, closeSide, Math.abs(currentSize), true, reason);
          return;
        }
      }
    }

    const latest = candles[candles.length - 1]!.close;
    const prev = candles[candles.length - 2]!.close;
    const avg = candles.slice(-5).reduce((s, c) => s + c.close, 0) / 5;
    let signal: "buy" | "sell" | "hold" = "hold";
    let reason = "Neutral market condition";

    if (bot.strategyId === "TA-001.futures@1") {
      if (latest > avg && latest > prev) { signal = "buy"; reason = "Uptrend above 5-bar mean"; }
      else if (latest < avg && latest < prev) { signal = "sell"; reason = "Downtrend below 5-bar mean"; }
    } else if (bot.strategyId === "TA-002.futures@1") {
      const hi = Math.max(...candles.slice(-5, -1).map((c) => c.high));
      const lo = Math.min(...candles.slice(-5, -1).map((c) => c.low));
      if (latest > hi) { signal = "buy"; reason = "Upper channel breakout"; }
      else if (latest < lo) { signal = "sell"; reason = "Lower channel breakdown"; }
    } else if (bot.strategyId === "TA-003.futures@1") {
      const range = candles[candles.length - 1]!.high - candles[candles.length - 1]!.low;
      if (range / latest < 0.03 && latest > avg) { signal = "buy"; reason = "Low-volatility trend entry"; }
      else if (range / latest < 0.03 && latest < avg) { signal = "sell"; reason = "Low-volatility short entry"; }
    } else {
      if (latest < avg * 0.995) { signal = "buy"; reason = "Range lower-band reversion"; }
      else if (latest > avg * 1.005) { signal = "sell"; reason = "Range upper-band reversion"; }
    }

    bot.lastSignal = { action: signal, reason, at: new Date(now()).toISOString() };
    if (signal === "hold") {
      bot.lastError = null;
      return;
    }

    const projected = signal === "buy" ? currentSize + orderSize : currentSize - orderSize;
    if (Math.abs(projected) > maxSize) {
      appendActivity(bot, "risk_cap", `Skipped ${signal}: projected position ${projected} exceeds max ${maxSize}`);
      return;
    }

    await submitDeltaOrder(bot, cred, signal, orderSize, false, reason);
  }

  async function submitDeltaOrder(
    bot: InternalBot,
    cred: { apiKey: string; apiSecret: string },
    side: "buy" | "sell",
    size: number,
    reduceOnly: boolean,
    reason: string,
  ) {
    try {
      const clientOrderId = randomBytes(16).toString("hex");
      const res = await deltaRequest("POST", "/v2/orders", {}, cred, {
        product_id: Number(bot.instrumentId),
        size,
        side,
        order_type: "market_order",
        reduce_only: reduceOnly,
        client_order_id: clientOrderId,
      });
      if (res.status >= 200 && res.status < 300 && res.json?.success !== false) {
        bot.lastError = null;
        appendActivity(bot, reduceOnly ? "risk_close_order" : "order_submitted", `${side} ${size} ${bot.symbol} (${reason})`);
      } else {
        const msg = strOrNull((res.json?.error as Record<string, unknown> | undefined)?.code) ?? `HTTP ${res.status}`;
        bot.lastError = `Order rejected by Delta TESTNET (${msg}).`;
        appendActivity(bot, "order_rejected", bot.lastError);
      }
    } catch {
      bot.lastError = "Order submission failed: Delta TESTNET unreachable.";
      appendActivity(bot, "order_error", bot.lastError);
    }
  }

  return {
    async getStatus(scope: TestnetScope): Promise<TestnetBrokerStatus> {
      const key = scopeKey(scope);
      const acct = accounts.get(key);
      if (!acct) return emptyStatus("disconnected");
      return acct.status;
    },

    async enroll(
      scope: TestnetScope,
      input: { apiKey: string; apiSecret: string; accountId?: string },
    ): Promise<TestnetBrokerStatus> {
      const key = scopeKey(scope);
      const hint = maskKey(input.apiKey) + (input.accountId ? ` · ${input.accountId}` : "");
      let status: TestnetBrokerStatus;
      try {
        status = await fetchLiveSnapshot(input, hint);
      } catch {
        return {
          ...emptyStatus("error", "Unable to reach Delta Exchange India TESTNET."),
          accountHint: hint,
        };
      }
      if (status.state !== "connected") {
        return { ...status, enrolled: false };
      }
      accounts.set(key, {
        encrypted: seal(input),
        accountHint: hint,
        status,
      });
      return status;
    },

    async refresh(scope: TestnetScope): Promise<TestnetBrokerStatus> {
      const key = scopeKey(scope);
      const acct = accounts.get(key);
      if (!acct) return emptyStatus("disconnected");
      try {
        const cred = unseal(acct.encrypted);
        acct.status = await fetchLiveSnapshot(cred, acct.accountHint);
        return acct.status;
      } catch {
        acct.status = {
          ...acct.status,
          state: "error",
          lastError: "Unable to refresh Delta Exchange India TESTNET snapshot.",
        };
        return acct.status;
      }
    },

    async disconnect(scope: TestnetScope): Promise<TestnetBrokerStatus> {
      const key = scopeKey(scope);
      accounts.delete(key);
      for (const bot of scopedBots(key)) {
        if (bot.state === "running" || bot.state === "paused") {
          bot.state = "stopped";
          appendActivity(bot, "broker_disconnected", "Bot stopped because TESTNET broker disconnected.");
          bumpRevision(bot);
        }
      }
      return emptyStatus("disconnected");
    },

    async board(scope: TestnetScope): Promise<TestnetBotBoard> {
      const key = scopeKey(scope);
      const acct = accounts.get(key);
      return {
        mode: "TESTNET",
        brokerState: acct ? acct.status.state : "disconnected",
        strategies: STRATEGIES,
        frames: FRAMES,
        instruments: acct ? acct.status.instruments : [],
        items: scopedBots(key).map((b) => toReport(b, acct?.status)),
      };
    },

    async command(scope: TestnetScope, cmd: TestnetBotCommand): Promise<{ bot: TestnetBotReport | null; board: TestnetBotBoard }> {
      const key = scopeKey(scope);
      const acct = accounts.get(key);

      if (cmd.action === "create") {
        if (!acct || acct.status.state !== "connected") {
          throw new TestnetError(422, "Connect and verify Delta Exchange India TESTNET before creating bots.");
        }
        const instrument = acct.status.instruments.find((i) => i.id === cmd.instrumentId || i.symbol === cmd.instrumentId);
        if (!instrument) throw new TestnetError(422, "Selected instrument is not available on Delta TESTNET.");
        if (!STRATEGIES.some((s) => s.id === cmd.strategyId)) throw new TestnetError(422, "Unsupported strategy.");
        if (!FRAMES.includes(cmd.frame)) throw new TestnetError(422, "Unsupported timeframe.");

        const posSize = parsePositiveDecimal(cmd.positionSize, 10000);
        const maxPos = parsePositiveDecimal(cmd.maxPositionSize, 100000);
        const maxLoss = parsePositiveDecimal(cmd.maxDailyLoss, 1000000);
        const sl = parsePositiveDecimal(cmd.stopLossPct, 100);
        const tp = parsePositiveDecimal(cmd.takeProfitPct, 1000);
        const lev = cmd.leverage ? parsePositiveDecimal(cmd.leverage, 100) : 1;
        if (!posSize || !maxPos || posSize > maxPos || !maxLoss || !sl || !tp || !lev) {
          throw new TestnetError(422, "Invalid position sizing or risk parameters.");
        }

        const bot: InternalBot = {
          id: randomUUID(),
          revision: "1",
          state: "stopped",
          instrumentId: instrument.id,
          symbol: instrument.symbol,
          strategyId: cmd.strategyId,
          frame: cmd.frame,
          positionSize: cmd.positionSize,
          maxPositionSize: cmd.maxPositionSize,
          maxDailyLoss: cmd.maxDailyLoss,
          stopLossPct: cmd.stopLossPct,
          takeProfitPct: cmd.takeProfitPct,
          leverage: cmd.leverage ?? "1",
          lastSignal: null,
          lastError: null,
          activity: [{ at: new Date(now()).toISOString(), event: "created", detail: `Configured ${instrument.symbol} (${cmd.strategyId})` }],
          orders: [],
          fills: [],
          pnl: { realized: null, unrealized: null },
          scopeKey: key,
          lastTickAt: 0,
        };
        bots.set(bot.id, bot);
        return { bot: toReport(bot, acct.status), board: await this.board(scope) };
      }

      if (cmd.action === "emergency_stop") {
        const targets = cmd.id ? scopedBots(key).filter((b) => b.id === cmd.id) : scopedBots(key);
        if (cmd.id && !targets.length) throw new TestnetError(404, "Bot not found.");
        for (const bot of targets) {
          bot.state = "emergency_stopped";
          bumpRevision(bot);
          appendActivity(bot, "emergency_stop", "Emergency stop triggered.");
          if (acct && acct.status.state === "connected") {
            const cred = unseal(acct.encrypted);
            const openOrders = acct.status.orders.filter((o) => o.productId === bot.instrumentId);
            for (const ord of openOrders) {
              try {
                await deltaRequest("DELETE", "/v2/orders", {}, cred, { id: Number(ord.id), product_id: Number(ord.productId) });
                appendActivity(bot, "emergency_cancel", `Cancelled order ${ord.id}`);
              } catch {
                bot.lastError = `Failed to cancel order ${ord.id} during emergency stop.`;
                appendActivity(bot, "emergency_error", bot.lastError);
              }
            }
            const openPos = acct.status.positions.find((p) => p.productId === bot.instrumentId && Number(p.size) !== 0);
            if (openPos) {
              const sz = Number(openPos.size);
              await submitDeltaOrder(bot, cred, sz > 0 ? "sell" : "buy", Math.abs(sz), true, "Emergency flatten");
            }
          }
        }
        if (acct) await this.refresh(scope);
        const target = cmd.id ? bots.get(cmd.id) : undefined;
        return { bot: target ? toReport(target, acct?.status) : null, board: await this.board(scope) };
      }

      const bot = bots.get(cmd.id);
      if (!bot || bot.scopeKey !== key) throw new TestnetError(404, "Bot not found.");
      if (bot.revision !== cmd.revision) throw new TestnetError(409, "Bot revision conflict.");

      if (cmd.action === "start" || cmd.action === "resume") {
        if (!acct || acct.status.state !== "connected") {
          throw new TestnetError(422, "Connected Delta Exchange India TESTNET broker required.");
        }
        bot.state = "running";
        bot.lastError = null;
        bumpRevision(bot);
        appendActivity(bot, cmd.action, `Bot ${cmd.action}ed in TESTNET mode.`);
      } else if (cmd.action === "pause") {
        bot.state = "paused";
        bumpRevision(bot);
        appendActivity(bot, "pause", "Bot paused.");
      } else if (cmd.action === "stop") {
        bot.state = "stopped";
        bumpRevision(bot);
        appendActivity(bot, "stop", "Bot stopped.");
      }

      return { bot: toReport(bot, acct?.status), board: await this.board(scope) };
    },

    async tickAll(): Promise<void> {
      for (const [key, acct] of accounts.entries()) {
        const running = scopedBots(key).filter((b) => b.state === "running");
        if (!running.length) continue;
        try {
          const cred = unseal(acct.encrypted);
          acct.status = await fetchLiveSnapshot(cred, acct.accountHint);
          if (acct.status.state !== "connected") continue;
          for (const bot of running) {
            const intervalMs = Math.max(5000, (RESOLUTION_SECONDS[bot.frame] ?? 60) * 250);
            if (now() - bot.lastTickAt < intervalMs) continue;
            bot.lastTickAt = now();
            await evaluateAndExecuteBot(bot, cred, acct.status);
          }
        } catch {
          // Keep worker resilient; per-bot errors are recorded in bot.lastError.
        }
      }
    },
  };
}
