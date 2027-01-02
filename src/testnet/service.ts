import { candleSignal, candleStrategies, type Candle } from "../strategy/candleSignals.js";
import { numeric } from "../marketData/delta/wire.js";
import {closureHistory,accountPnlRevision,botPnlRevision,snapshotPerformance,accountDisplayProjection,displayFillPageQualified,uniqueDisplayFillIds,sealAccountPnl,verifiedAccountPnl,legacyAccountPnl,qualifiedBotDisplayTerms,botPerformance,noBot,verifyBotHistory,positionPnlRevision,samePositionMultiplier,settlementAliasesAgree,type PositionPnlFact,type PositionPnlEvidence,type AccountPerformance,type AccountPnlProof,type BotPerformance} from "./performance.js";
import { dailyLossLimit, evaluateDailyLoss, replayProtectiveLosses, qualifiedProduct, type AdmissionEvidence, type ProductTerms, type Journal } from "./dailyLoss.js";
import {privateHints,type Listen} from "./privateHints.js";
import {retirement,RetirementError} from "./retirement.js";
import {localQuota,retrySeconds,type Priority} from './quota.js';
import {syncHints} from './hints.js';
import { verifyTestnetIdentity } from "./identity.js";
import {TestnetDeploymentDrainError,TestnetStopDisconnectedError,TestnetFillScopeError,TestnetEventScopeError,TestnetEventStaleError,type ScopedEventState,type StoredBrokerRecord} from "./store.js";
import {evaluateResume,validResumeIdentity,rawResumeIdentityComplete,sealResumeSnapshot,verifiedResumeSnapshot,type ResumeIdentity,type ResumeSnapshotProof} from "./resume.js";
import {captureOpenOrders,recoverOpenOrders,captureReconciliation,completeProductFillIdentities,type OpenOrderCapture} from "./orderEvidenceCapture.js";
import { canonical } from "../backtest/manifest.js";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { boundedDeltaResponse, deltaFailure, deltaTestnetRest } from "../brokers/deltaRead.js";
import type { StoredBotRecord, StoredIntentRecord, TestnetStore } from "./store.js";

export const drainNotice="Deployment maintenance: new TESTNET entries temporarily held.";
export const protectionMove=(entry:number,mark:number,currentSize:number)=>((mark-entry)/entry)*100*(currentSize>0?1:-1);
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
  unrealizedPnlEvidence?: PositionPnlEvidence;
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
  sync?: {orderEvidence?:OpenOrderCapture;resumeProof?:ResumeSnapshotProof;metadataAt:number; retryAt:number; failures:number; attemptedAt:number; riskProducts?: Record<string,ProductTerms>; positionPnlProducts?: Record<string,ProductTerms>; riskVenueUserId?: string; performance?: ReturnType<typeof snapshotPerformance>["account"]; accountPnlProof?:AccountPnlProof; positionPnlProof?: {revision:typeof positionPnlRevision;observedAt:string;facts:PositionPnlFact[]}};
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
  | { action: "start" | "pause" | "stop"; id: string; revision: string }
  | { action: "resume"; id: string; revision: string; reconciliationProof?: string }
  | { action: "emergency_stop"; id?: string; revision?: string };

const STRATEGIES = [
  { id: "TA-001.futures@1", label: "Trend Rider" },
  { id: "TA-002.futures@1", label: "Channel Breaker" },
  { id: "TA-003.futures@1", label: "Volatility Shield" },
  { id: "TA-004.futures@1", label: "Range Master" },
  ...candleStrategies,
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

// Both the venue and persisted snapshots may encode epoch micros as text.
// Parse only zoned ISO timestamps and keep sub-millisecond precision.
export function fillMicros(value:unknown):number|null {
  const text=strOrNull(value);
  if(!text)return null;
  if(/^[1-9]\d{15}$/.test(text)){
    const micros=Number(text);
    return Number.isSafeInteger(micros)?micros:null;
  }
  const parts=/^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,6}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(text);
  if(!parts)return null;
  const [,date,hour,minute,second,fraction="",zone]=parts;
  const midnight=Date.parse(date!);
  if(!Number.isFinite(midnight)||new Date(midnight).toISOString().slice(0,10)!==date)return null;
  const micros=Date.parse(`${date}T${hour}:${minute}:${second}${zone}`)*1000+Number(fraction.padEnd(6,"0"));
  return Number.isSafeInteger(micros)&&micros>0?micros:null;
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

function parsePositiveInteger(raw: string | undefined, max = 10_000): number | null {
  if (!raw || !/^[1-9]\d{0,5}$/.test(raw)) return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0 || n > max) return null;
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
  constructor(status: number, message: string, readonly code="testnet_request_rejected") {
    super(message);
    this.status = status;
  }
}

type BotCommandResult={bot:TestnetBotReport|null;board:TestnetBotBoard};
export type BotCommandFence=(work:()=>Promise<BotCommandResult>)=>Promise<BotCommandResult>;
export type BrokerDisconnectFence=(work:()=>Promise<TestnetBrokerStatus>)=>Promise<TestnetBrokerStatus>;
export type BrokerEnrollmentFence=(work:()=>Promise<TestnetBrokerStatus>)=>Promise<TestnetBrokerStatus>;
export type BrokerRevealFence=(work:()=>Promise<{apiKey:string}>)=>Promise<{apiKey:string}>;

export type AuthorizeScopeFn = (scope: TestnetScope) => Promise<boolean>;

// C1 capability is an in-process composition/transport restriction, not
// isolation from hostile code holding the same OS/DB/credential privileges.
// Historical maintenance/rehearsal callers retain the explicit combined
// compatibility export below; deployed API and worker choose narrower roles.
type ServiceRole="control"|"execution"|"compatibility";
// Additional staged custody evidence only; never a grant or replacement for
// the durable release, identity, scope, risk and journal checks.
export type StagedAdmissionEvidence=Readonly<{fresh:()=>boolean;dispatch:<T>(work:()=>Promise<T>)=>Promise<T>}>;
function buildTestnetService(
  role:ServiceRole,
  env: NodeJS.ProcessEnv,
  store: TestnetStore,
  transport: typeof fetch = fetch,
  now: () => number = Date.now,
  listen?: Listen,
  stagedAdmission?:StagedAdmissionEvidence,
) {
  const keyMaterial = env.TA_TESTNET_SECRET_KEY;
  if (!keyMaterial || keyMaterial.length < 32) {
    throw Error("TA_TESTNET_SECRET_KEY required (minimum 32 characters) for TESTNET credential encryption.");
  }
  const aesKey = createHash("sha256").update(keyMaterial).digest();
  const inFlight = new Set<string>();
  const lastTickByBot = new Map<string, number>();
  // A local pending observation can only make entries more restrictive;
  // the durable daily risk fence is required to admit any entry.
  const pendingRiskHalts = new Map<string,string>();

  if(env.TA_TESTNET_QUOTA_MODE!==undefined && env.TA_TESTNET_QUOTA_MODE!=="postgres")
    throw Error("Unsupported TESTNET quota mode. All replicas must share PostgreSQL.");
  if(!store.admitRequest && (transport===fetch || env.TA_PROFILE==="gcp-loopback" || env.TA_TESTNET_QUOTA_MODE))
    throw Error("Shared TESTNET quota required");
  const admit=store.admitRequest?.bind(store)??localQuota(now);
  const freshAdmission=()=>{try{return !stagedAdmission||stagedAdmission.fresh()===true;}catch{return false;}};
  const entryAdmission=async()=>freshAdmission()&&await store.entryAdmissionOpen().catch(()=>false)&&freshAdmission();
  const hints=syncHints(env);
  const streams=privateHints(listen,now);
  const metrics={requests:0,syncs:0,lastLatencyMs:0,failures:0,redis:hints.metrics};
  function snapshotFresh(status?:TestnetBrokerStatus|null){
    const age=now()-Date.parse(status?.lastVerifiedAt??"");
    return status?.state==="connected" && status.instruments.length>0 && age>=0 && age<15000;
  }
  function view(status:TestnetBrokerStatus,venueId?:string,includeProof=false,bindingCurrent=false){
    const {sync,...visible}=status;
    const fresh=snapshotFresh(status);
    const verified=Boolean(venueId&&sync?.riskVenueUserId===venueId&&sync.performance&&fresh&&!status.lastError);
    const proof=sync?.positionPnlProof,observedAt=status.lastVerifiedAt;
    const metadataAge=Date.parse(observedAt??"")-(sync?.metadataAt??0);
    const eligible=includeProof&&verified&&status.provider==="delta-india"&&status.environment==="india-testnet"&&status.mode==="TESTNET"&&
      proof?.revision===positionPnlRevision&&proof.observedAt===observedAt&&typeof observedAt==="string"&&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(observedAt)&&new Date(observedAt).toISOString()===observedAt&&typeof sync?.metadataAt==="number"&&
      metadataAge>=0&&metadataAge<300000&&Array.isArray(proof.facts);
    const products=new Map<string,number>(),facts=new Map<string,PositionPnlFact|null>(),catalog=new Map<string,{symbol:string;currency:string|null;lot:string}|null>();
    if(eligible){
      for(const p of visible.positions)products.set(p.productId,(products.get(p.productId)??0)+1);
      for(const i of visible.instruments)catalog.set(i.id,catalog.has(i.id)?null:{symbol:i.symbol,currency:i.settlementCurrency,lot:i.lot});
    }
    if(eligible)for(const f of proof!.facts){
      if(f&&typeof f.productId==="string")facts.set(f.productId,facts.has(f.productId)?null:f);
    }
    const positions=visible.positions.map(({unrealizedPnlEvidence:_discard,...p})=>{
      // Always discard arbitrary legacy/public fields from persisted snapshots.
      // Only versioned internal facts from the same qualified observation may
      // be exposed, and never on old clients' strict legacy contract.
      const f=facts.get(p.productId),terms=sync?.riskProducts?.[p.productId],qualified=sync?.positionPnlProducts?.[p.productId],instrument=catalog.get(p.productId);
      if(!verified)return {...p,unrealizedPnl:null};
      if(!f||products.get(p.productId)!==1||f.productId!==p.productId||f.size!==p.size||f.amount!==p.unrealizedPnl||
         !/^[1-9]\d{0,19}$/.test(p.productId)||!/^-?[1-9]\d{0,14}$/.test(p.size))return p;
      if(typeof f.amount!=="string"||!/^-?(?:0|[1-9]\d*)(?:\.\d{1,18})?$/.test(f.amount)||f.amount.length>64||
        typeof f.currency!=="string"||!/^[A-Z0-9]{1,12}$/.test(f.currency)||terms?.currency!==f.currency||qualified?.currency!==f.currency||instrument?.currency!==f.currency||typeof f.symbol!=="string"||f.symbol!==p.symbol||instrument?.symbol!==f.symbol||
        !samePositionMultiplier(terms?.multiplier,f.multiplier)||!samePositionMultiplier(qualified?.multiplier,f.multiplier)||!samePositionMultiplier(instrument?.lot,f.multiplier)||
        !["venue_reported","linear_mark"].includes(f.method)||!observedAt)return p;
      return {...p,unrealizedPnlEvidence:{revision:positionPnlRevision,productId:f.productId,size:f.size,amount:f.amount,currency:f.currency,method:f.method,observedAt}};
    });
    const account=verified&&bindingCurrent?verifiedAccountPnl(status,venueId)?.account:undefined;
    const safe={...visible,positions,pnl:legacyAccountPnl(account)};
    return status.state==="connected"&&!fresh
      ? {...safe,state:"error" as const,lastError:"Stale TESTNET snapshot. Refresh required."}:safe;
  }
  function seal(scope: TestnetScope, payload: { apiKey: string; apiSecret: string; accountId?: string }): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", aesKey, iv);
    cipher.setAAD(Buffer.from(`${scope.tenantId}:${scope.memberId}`, "utf8"));
    const enc = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), enc]);
  }

  function unseal(scope: TestnetScope, record: Buffer): { apiKey: string; apiSecret: string; accountId?: string } {
    const iv = record.subarray(0, 12);
    const tag = record.subarray(12, 28);
    const data = record.subarray(28);
    const decipher = createDecipheriv("aes-256-gcm", aesKey, iv);
    decipher.setAAD(Buffer.from(`${scope.tenantId}:${scope.memberId}`, "utf8"));
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8"));
  }

  const send:typeof fetch=async(input,init)=>{
    // Defense at the actual transport boundary as well as deltaRequest;
    // a control service may send only explicit GETs.
    if(role==="control"&&init?.method!=="GET")throw Error("testnet_execution_disarmed");
    metrics.requests++;
    const response=await transport(input,init);
    if(response.status===429)await admit("poll",retrySeconds(response.headers.get("retry-after"),now()));
    return response;
  };
  const identityRead:typeof fetch=async(input,init)=>{
    if(!await admit("poll",0))return Response.json({success:false},{status:429});
    return send(input,init);
  };

  async function deltaRequest(
    method: "GET" | "POST" | "DELETE",
    path: string,
    query: Record<string, string> = {},
    cred?: { apiKey: string; apiSecret: string },
    bodyObj?: unknown,
    deadline?:AbortSignal,
    priority:Priority="poll",
    exact=false,
  ): Promise<{ status: number; json: Record<string, unknown> | null }> {
    if (method !== "GET" && (role==="control" || env.TA_TESTNET_ARMED !== "1" || path !== "/v2/orders")) {
      throw Error("testnet_execution_disarmed");
    }
    // Mutations reserve capacity before journaling so local throttling cannot strand an intent.
    if(method==="GET"&&!await admit(priority,0))return {status:429,json:null};
    const url = new URL(path, deltaTestnetRest);
    if (url.origin !== deltaTestnetRest || url.username || url.password || url.hash) {
      throw Error("testnet_endpoint_denied");
    }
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
    const response = await send(url, {
      method,
      headers,
      redirect: "error",
      signal: deadline?AbortSignal.any([deadline,AbortSignal.timeout(8000)]):AbortSignal.timeout(8000),
      ...(body ? { body } : {}),
    });
    let json: Record<string, unknown> | null = null;
    try {
      json = exact ? await boundedDeltaResponse(response) : (await response.json()) as Record<string, unknown>;
    } catch {
      json = null;
    }
    return { status: response.status, json };
  }

  function mapInstruments(raw: unknown): TestnetInstrument[] {
    if (!Array.isArray(raw)) throw Error("testnet_product_schema_invalid");
    const out: TestnetInstrument[] = [];
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const r = item as Record<string, unknown>;
      const id = strOrNull(r.id);
      const symbol = strOrNull(r.symbol);
      const kind = strOrNull(r.contract_type) ?? strOrNull(r.product_type) ?? "unknown";
      const state = strOrNull(r.state);
      if (!id || !symbol) continue;
      if (state && state !== "live") continue;
      if (kind !== "perpetual_futures") continue;
      const tick = strOrNull(r.tick_size);
      const lot = strOrNull(r.contract_value);
      const settlementCurrency = strOrNull((r.settling_asset as Record<string, unknown> | undefined)?.symbol ?? r.settlement_currency);
      if (!tick || !lot || !settlementCurrency || !(Number(tick) > 0) || !(Number(lot) > 0)) continue;
      out.push({
        id,
        symbol,
        kind,
        tick,
        lot,
        settlementCurrency,
        markPrice: strOrNull(r.mark_price),
        maxLeverage: strOrNull(r.default_leverage ?? r.max_leverage_notional),
      });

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

  function mapPositions(raw: unknown, symbolById: Map<string, string>, positionPnl: ReadonlyMap<string,string>): TestnetPosition[] {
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
        unrealizedPnl: positionPnl.get(productId)??null,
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
      if (!id || !productId || !strOrNull(r.size) || !strOrNull(r.price)) continue;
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


  // Every page uses the normal signed GET, quota priority and shared deadline.
  // Only return a complete window. Never infer a terminal order from a prefix.
  async function accountPages(path: "/v2/orders"|"/v2/fills", query: Record<string,string>,
    cred: {apiKey:string;apiSecret:string}, priority:Priority, deadline:AbortSignal, exact=false
  ): Promise<{status:number;json:Record<string,unknown>|null;failure?:string}> {
    const rows=new Map<string,Record<string,unknown>>();
    const cursors=new Set<string>();
    const invalid=(failure:string)=>({status:200,json:null,failure});
    let after="";
    const pageSize=path==="/v2/fills"?50:100;
    for(let page=0;page<1000/pageSize;page++){
      if(deadline.aborted) return {status:0,json:null};
      const response=await deltaRequest("GET",path,{...query,page_size:String(pageSize),...(after?{after}:{})},
        cred,undefined,deadline,priority,exact);
      const data=response.json;
      if(response.status!==200 || data?.success!==true) return response;
      if(!Array.isArray(data.result)||data.result.length>pageSize||
         (!data.meta||typeof data.meta!=="object"||Array.isArray(data.meta)||!Object.hasOwn(data.meta,"after"))) return invalid("invalid_page");
      for(const item of data.result){
        const id=strOrNull(item?.id);
        if(!id||!strOrNull(item.product_id)||(typeof item.id==="number"&&!Number.isSafeInteger(item.id))||
           (path==="/v2/fills"&&(!strOrNull(item.size)||!strOrNull(item.price))))return invalid("invalid_record");
        if(path==="/v2/fills"&&item.created_at!=null&&fillMicros(item.created_at)===null)return invalid("invalid_timestamp");
        const prior=rows.get(id);
        if(prior&&canonical(prior)!==canonical(item))return invalid("conflicting_duplicate");
        rows.set(id,item);
      }
      const next=(data.meta as {after?:unknown}|undefined)?.after;
      if(next===null)return {status:200,json:{success:true,result:[...rows.values()]}};
      if(typeof next!=="string"||!next||/\s|[\x00-\x1f\x7f]/.test(next)||next.length>2048||cursors.has(next))return invalid("pagination_invalid");
      cursors.add(next);
      after=next;
    }
    return invalid("pagination_limit");
  }

  async function fetchLiveSnapshot(
    cred: { apiKey: string; apiSecret: string; accountId?: string },
    accountHint: string,
    priorStatus?: TestnetBrokerStatus | null,
    verifiedBalances?: {status: number; json: Record<string, unknown>},
    priority:Priority="poll",
    recoverResumeHistory=false,
    evidenceBinding?:StoredBrokerRecord,
  ): Promise<TestnetBrokerStatus> {
    const deadline=AbortSignal.timeout(12000);
    async function snapshotRead(path: string, query: Record<string, string>, auth?: typeof cred) {
      try {
        return await deltaRequest("GET", path, query, auth,undefined,deadline,priority,path==="/v2/products"||path==="/v2/wallet/balances"||path==="/v2/positions/margined");
      } catch (error) {
        if (!verifiedBalances) throw error;
        return {status: 0, json: null};
      }
    }
    function diagnostic(path: string, response: {status: number; json: Record<string, unknown> | null}) {
      if (!response.status) return path + " HTTP unavailable transport_failure";
      return `${path} HTTP ${response.status} ${deltaFailure(response.json, response.status)}`;
    }
    const balRes = verifiedBalances ?? await snapshotRead("/v2/wallet/balances", {}, cred);
    if (balRes.status !== 200 || balRes.json?.success !== true || !Array.isArray(balRes.json.result)) {
      return {...(priorStatus ?? emptyStatus("error")), state: "error", enrolled: true,
        accountHint, lastError: diagnostic("/v2/wallet/balances", balRes)};
    }
    const metadataAt=priorStatus?.sync?.metadataAt??0;
    let instruments=priorStatus?.instruments??[];
    let riskProducts=priorStatus?.sync?.riskProducts??{};
    let positionPnlProducts=priorStatus?.sync?.positionPnlProducts??{};
    const renew=!instruments.length||!priorStatus?.sync?.riskProducts||now()<metadataAt||now()-metadataAt>=300000||!metadataAt;
    if(renew){
    const products: unknown[] = [];
    const cursors = new Set<string>();
    let rejectedMetadata = 0;
    let cursor: string | null = null;
    try {
      for (let page = 0; page < 20; page++) {
        const query: Record<string,string> = {contract_types:"perpetual_futures",states:"live",page_size:"100"};
        if (cursor) query.after = cursor;
        const response = await snapshotRead("/v2/products", query);
        if (response.status !== 200 || response.json?.success !== true || !Array.isArray(response.json.result))
          throw Error(diagnostic("/v2/products", response));
        products.push(...response.json.result);
        const next = (response.json.meta as Record<string,unknown> | undefined)?.after;
        if (next == null || next === "") {cursor = null; break;}
        if (typeof next !== "string" || next.length > 2048 || cursors.has(next)) throw Error("/v2/products pagination_invalid");
        cursors.add(next); cursor = next;
      }
      if (cursor) throw Error("/v2/products pagination_limit");
    } catch (error) {
      return {...(priorStatus ?? emptyStatus("error")), state:"error", enrolled:true,
        accountHint, lastError: error instanceof Error && /^\/v2\/products (pagination_invalid|pagination_limit|HTTP (unavailable|\d{3}) [a-z_]+)$/.test(error.message) ? error.message : "/v2/products discovery_failed"};
    }
    const eligible = products.filter(item => item && typeof item === "object" && (item as Record<string,unknown>).contract_type === "perpetual_futures" && (item as Record<string,unknown>).state === "live");
    const mapped = mapInstruments(products);
    riskProducts={};positionPnlProducts={};
    const productIds=new Set<string>();
    for(const raw of products){
      const id=raw && typeof raw==="object" ? strOrNull((raw as Record<string,unknown>).id) : null;
      if(id && /^[1-9]\d{0,19}$/.test(id)){
        const proof=qualifiedProduct(raw,id);
        if(productIds.has(id)){delete riskProducts[id];delete positionPnlProducts[id];}
        else if(proof){
          riskProducts[id]=proof;
          if(settlementAliasesAgree(raw,proof.currency))positionPnlProducts[id]=proof;
        }
        productIds.add(id);
      }
    }
    rejectedMetadata = eligible.length - mapped.length;
    instruments = [...new Map(mapped.map(item => [item.id,item])).values()]
      .sort((a,b) => a.symbol.localeCompare(b.symbol) || a.id.localeCompare(b.id));
    if (!instruments.length) return {...(priorStatus ?? emptyStatus("error")), state:"error", enrolled:true,
      accountHint, lastError: rejectedMetadata ? `/v2/products rejected_metadata count=${rejectedMetadata}` : "/v2/products empty_eligible_catalogue"};
    }
    else instruments=instruments.map(i=>({...i,markPrice:null}));
    const symbolById = new Map(instruments.map((i) => [i.id, i.symbol]));

    // Delta start_time uses microseconds. Overlap the last confirmed fill
    // by one minute for delayed receipts. Intent reconciliation never uses this cursor.
    const previous=priorStatus?.fills??[];
    const cutoff=now()*1000;
    const latest=previous.reduce((max,f)=>{
      const time=fillMicros(f.createdAt)??0;
      return time>max&&time<=cutoff?time:max;
    },0);
    const fillQuery:Record<string,string>={};
    const priorResume=verifiedResumeSnapshot(priorStatus,priorStatus?.sync?.riskVenueUserId);
    // Preserve ordinary incremental polling even during a legacy rollout.
    // An explicit refresh may attempt bounded additional history only after
    // the normal snapshot succeeds; routine workers never make that request.
    if(latest>60000000)fillQuery.start_time=String(latest-60000000);
    const orderStarted=now();
    const [posRes, ordRes, fillRes] = await Promise.all([
      snapshotRead("/v2/positions/margined", {}, cred),
      accountPages("/v2/orders",{state:"open,pending"},cred,priority,deadline,true),
      accountPages("/v2/fills",fillQuery,cred,priority,deadline,true),
    ]);

    // Fail closed: never interpret failed position, order, or fill calls as empty.
    for (const [label, r] of [
      ["/v2/positions/margined", posRes],
      ["/v2/orders", ordRes],
      ["/v2/fills", fillRes],
    ] as const) {
      if (r.status === 401 || r.status === 403) {
        return {
          ...(priorStatus ?? emptyStatus("unauthorized")),
          state: "unauthorized",
          enrolled: true,
          accountHint,
          lastError: diagnostic(label, r),
        };
      }
      if (r.status !== 200 || r.json?.success !== true || !Array.isArray(r.json.result) || (r.json.meta as Record<string, unknown> | undefined)?.after) {
        return {
          ...(priorStatus ?? emptyStatus("error")),
          state: "error",
          enrolled: true,
          accountHint,
          lastError: "failure" in r && r.failure ? label+" "+r.failure : r.status === 200 && r.json?.success === true ? label + " HTTP 200 incomplete" : diagnostic(label, r),
        };
      }
    }

    const walletOwners=(balRes.json.result as Array<Record<string,unknown>>).map(r=>strOrNull(r?.user_id));
    const riskVenueUserId=walletOwners.length && walletOwners.every(id=>id===walletOwners[0]) &&
      /^[1-9]\d{0,19}$/.test(walletOwners[0]??"") ? walletOwners[0]! : undefined;
    const balances = mapBalances(balRes.json.result);
    if((posRes.json!.result as unknown[]).some((item:any)=>!strOrNull(item?.product_id)||
        !/^-?\d+(?:\.\d+)?$/.test(strOrNull(item?.size)??"")))
      return {...(priorStatus??emptyStatus()),state:"error",enrolled:true,lastError:"Invalid TESTNET position evidence."};
    const orders = mapOrders(ordRes.json!.result, symbolById);
    const incoming=mapFills(fillRes.json!.result,symbolById);
    const priorById=new Map(previous.map(f=>[f.id,f]));
    const sameAmount=(a:string|null,b:string|null)=>{
      if(a===b)return true;
      if(a===null||b===null)return false;
      try{return numeric(a)===numeric(b);}catch{return false;}
    };
    let receiptTimeConsistent=true;
    for(const fill of incoming){
      const old=priorById.get(fill.id);
      if(priorStatus&&old){
        if(old.productId!==fill.productId||old.side!==fill.side||!sameAmount(old.size,fill.size)||
           !sameAmount(old.price,fill.price)||!sameAmount(old.fee,fill.fee)){
          return {...priorStatus,state:"error",lastError:"/v2/fills conflicting_duplicate"};
        }
        if(old.createdAt!==fill.createdAt&&fillMicros(old.createdAt)!==fillMicros(fill.createdAt)){
          receiptTimeConsistent=false;
          // Do not replace a known immutable receipt time with conflicting
          // evidence and then bless that replacement on the next full read.
          // A previously unavailable time may be repaired by a complete
          // subsequent observation, never by inventing one here.
          if(fillMicros(old.createdAt)!==null)fill.createdAt=old.createdAt;
        }
        // Preserve the established display representation of numerically
        // identical overlapping receipts even when lossless JSON includes
        // trailing decimal zeros. Ownership compares exact values, not text.
        fill.size=old.size;fill.price=old.price;fill.fee=old.fee;
      }
    }
    const seen=new Set(incoming.map(f=>f.id));
    // Bound only the display history. Execution evidence remains in PostgreSQL.
    let fills=[...incoming,...previous.filter(f=>!seen.has(f.id))].slice(0,1000);

    const {account:performance,positionPnl,positionPnlFacts}=snapshotPerformance(posRes.json!.result as unknown[],instruments,riskProducts,riskVenueUserId,positionPnlProducts);
    const positions=mapPositions(posRes.json!.result,symbolById,positionPnl);
    // Strict read-only aggregate proof is separate from legacy per-position
    // and execution evidence. No raw receipt, account key or new call.
    let display:ReturnType<typeof accountDisplayProjection>|undefined;
    try{display=accountDisplayProjection(posRes.json!.result as unknown[],balRes.json.result as unknown[],
      instruments,riskProducts,positionPnlProducts,riskVenueUserId,performance);}catch{/* Optional display proof unavailable. */}
    const snapshotAt=now(),observedAt=new Date(snapshotAt).toISOString();
    const rawComplete=!!riskVenueUserId&&receiptTimeConsistent&&
      rawResumeIdentityComplete(posRes.json!.result as unknown[],"position",riskVenueUserId,symbolById)&&
      rawResumeIdentityComplete(ordRes.json!.result as unknown[],"order",riskVenueUserId,symbolById)&&
      rawResumeIdentityComplete(fillRes.json!.result as unknown[],"fill",riskVenueUserId,symbolById);
    let historyComplete=fills.length<1000&&
      (fillQuery.start_time?priorResume?.fillHistoryComplete===true&&priorResume.venueUserId===riskVenueUserId:
        previous.every(f=>seen.has(f.id)));
    let displayHistoryComplete=false;
    try{displayHistoryComplete=historyComplete&&rawComplete&&displayFillPageQualified(fillRes.json!.result as unknown[],instruments,positionPnlProducts,riskVenueUserId)&&
      (!fillQuery.start_time||verifiedAccountPnl(priorStatus,riskVenueUserId)?.fillHistoryComplete===true);}catch{/* Optional display proof unavailable. */}
    // On-demand historical proof is optional. A long-lived account can
    // exceed the display cap; neither that nor a provider timeout/429 may
    // poison the already successful ordinary observation or active bots.
    // Keep its original timestamp instead of calling a slow historical
    // lookup a fresh position observation.
    const priorHistory=fillQuery.start_time?verifiedAccountPnl(priorStatus,riskVenueUserId)?.history:undefined;
    let historyRows=fillRes.json!.result as unknown[];
    if(recoverResumeHistory&&rawComplete&&(!historyComplete||((priorHistory===undefined||priorHistory===null)&&previous.some(f=>!seen.has(f.id))&&displayHistoryComplete))&&fillQuery.start_time&&!deadline.aborted){
      try{
        const recovered=await accountPages("/v2/fills",{},cred,priority,deadline,true);
        const raw=recovered.json?.result;
        if(recovered.status===200&&recovered.json?.success===true&&Array.isArray(raw)&&
           rawResumeIdentityComplete(raw,"fill",riskVenueUserId!,symbolById)){
          const complete=mapFills(raw,symbolById),byId=new Map(complete.map(f=>[f.id,f]));
          if(complete.length<1000&&fills.every(old=>{
            const f=byId.get(old.id);return f&&f.productId===old.productId&&f.side===old.side&&
              sameAmount(f.size,old.size)&&sameAmount(f.price,old.price)&&sameAmount(f.fee,old.fee)&&
              fillMicros(f.createdAt)===fillMicros(old.createdAt);
          })&&complete.every(f=>(fillMicros(f.createdAt)??0)<=snapshotAt*1000)){
            if(historyComplete){
              if(complete.length===fills.length&&displayFillPageQualified(raw,instruments,positionPnlProducts,riskVenueUserId))
                historyRows=raw;
            }else{
              historyRows=raw;
              const ordinary=new Map(fills.map(f=>[f.id,f]));
              // Only use the complete reply when it corroborates every
              // retained receipt. Preserve exact-equivalent display amounts.
              fills=complete.map(f=>ordinary.get(f.id)??f);
              historyComplete=true;
              try{displayHistoryComplete=displayFillPageQualified(raw,instruments,positionPnlProducts,riskVenueUserId);}catch{displayHistoryComplete=false;}
            }
          }
        }
      }catch{/* Optional history unavailable; normal snapshot remains valid. */}
    }
    const resumeProof=rawComplete?sealResumeSnapshot({positions,orders,fills},observedAt,riskVenueUserId!,historyComplete):undefined;
    let accountPnlProof:AccountPnlProof|undefined;
    try{if(riskVenueUserId&&display)accountPnlProof=sealAccountPnl({positions,balances,fills,instruments,riskProducts,positionPnlProducts,metadataAt:renew?snapshotAt:metadataAt},
      observedAt,riskVenueUserId,display,!!resumeProof?.fillHistoryComplete&&displayHistoryComplete&&uniqueDisplayFillIds(fills.map(f=>f.id)),
      closureHistory(historyRows,priorHistory??undefined,fills,positions,instruments,observedAt,riskVenueUserId,fillMicros)??
        (historyRows.length===fills.length||priorHistory!==undefined?null:undefined));}catch{/* Optional display proof unavailable. */}
    // Optional internal evidence only, existing complete lossless order GET.
    // Enrollment has no persisted generation yet; don't capture on that path.
    const orderEvidence=rawComplete&&evidenceBinding?.venueUserId&&riskVenueUserId===evidenceBinding.venueUserId?
      captureOpenOrders({tenantId:evidenceBinding.tenantId,memberId:evidenceBinding.memberId,
        venueUserId:evidenceBinding.venueUserId,generation:evidenceBinding.generation},
        {started:orderStarted,ended:snapshotAt},observedAt,ordRes.json!.result as unknown[],{positions,orders,fills}):undefined;
    return {
      provider: "delta-india",
      environment: "india-testnet",
      mode: "TESTNET",
      state: "connected",
      enrolled: true,
      accountHint,
      lastVerifiedAt: observedAt,
      sync:{metadataAt:renew?snapshotAt:metadataAt,retryAt:0,failures:0,attemptedAt:snapshotAt,riskProducts,positionPnlProducts,riskVenueUserId,performance,resumeProof,orderEvidence,accountPnlProof,
        positionPnlProof:{revision:positionPnlRevision,observedAt,facts:[...positionPnlFacts.values()]}},
      lastError: null,
      balances,
      positions,
      orders,
      fills,
      instruments,
      pnl: legacyAccountPnl(accountPnlProof?.account),
    };
  }

  async function toReport(b: StoredBotRecord, liveStatus?: TestnetBrokerStatus | null): Promise<TestnetBotReport> {
    const activity = await store.listActivity(b.id, 20);
    const evidence = await store.botEvidence(b);
    const orders = liveStatus?.orders.filter(o => o.productId === b.instrumentId && evidence.ids.has(o.id)) ?? [];
    const fills = mapFills(evidence.fills,new Map([[b.instrumentId,b.symbol]]));
    return {
      id: b.id,
      revision: String(b.revision),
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
      activity,
      orders,
      fills,
      pnl: {
        // Account marks and the loss guard cannot establish bot-level P&L.
        realized: null, unrealized: null,
      },
    };
  }

  async function buildBoard(scope: TestnetScope): Promise<TestnetBotBoard> {
    const record = await store.getBroker(scope);
    const acct = record?.venueUserId && record.state !== "disconnected" ? record : null;
    const bots = await store.listBots(scope);
    const valid=snapshotFresh(acct?.snapshot);
    const items = await Promise.all(bots.map((b) => toReport(b, valid?acct?.snapshot:null)));
    return {
      mode: "TESTNET",
      brokerState: acct ? (valid?acct.state:"error") : "disconnected",
      strategies: STRATEGIES,
      frames: FRAMES,
      instruments: valid?acct?.snapshot?.instruments??[]:[],
      items,
    };
  }

  function intentMatchesScope(scope:TestnetScope,bot:StoredBotRecord,intent:StoredIntentRecord):boolean {
    return bot.tenantId===scope.tenantId&&bot.memberId===scope.memberId&&intent.tenantId===scope.tenantId&&
      intent.memberId===scope.memberId&&intent.botId===bot.id&&intent.instrumentId===bot.instrumentId&&
      intent.terms?.product===bot.instrumentId;
  }

  async function reconcileIntent(
    scope: TestnetScope,
    bot: StoredBotRecord,
    intent: StoredIntentRecord,
    cred: { apiKey: string; apiSecret: string },
    priority:Priority="reconcile",
    deferred?:string[],
  ): Promise<{kind:"settled"|"unsettled"|"scope_mismatch"}|{kind:"verified_working";venueOrderId:string}> {
    // A bot-id-only journal lookup may expose inconsistent historical rows.
    // Never look up or mutate another scope on the current account.
    if(!intentMatchesScope(scope,bot,intent))return {kind:"scope_mismatch"};
    const observe=(kind:"unknown"|"observed",state:ScopedEventState,facts?:unknown,venueOrderId?:string|null)=>
      store.recordScopedEvent(scope,bot.id,bot.instrumentId,intent.clientId,intent.state,intent.venueOrderId,kind,state,facts,venueOrderId);
    try {
      const evidenceStarted=now();
      const ordRes = await deltaRequest("GET", `/v2/orders/client_order_id/${intent.clientId}`, {}, cred,undefined,undefined,priority,!!intent.terms.riskBasis);
      if (ordRes.status !== 200 || !ordRes.json || ordRes.json.success === false || !ordRes.json.result) {
        // A missing lookup alone proves nothing. Require the original POST rejection,
        // an unambiguous journal and no evidence of an accepted order.
        if (intent.state==="unknown" && !intent.venueOrderId && intent.terms.candleClose===undefined && intent.terms.action==="open" &&
            (ordRes.status===400 || ordRes.status===404) && ordRes.json?.success===false && ordRes.json.result==null &&
            (ordRes.json.error as {code?:unknown}|undefined)?.code==="order_not_found") {
          const proof=await store.legacyMarginRejection(bot,intent.clientId);
          if(proof==="verified"){
            const marginRejectionNotice=await store.recordMarginRejection(bot,intent.clientId,true);
            if(bot.lastError==="Order submission uncertain/rejected (insufficient_margin); reconciliation required." ||
               bot.lastError===`Paused on restart: unresolved order ${intent.clientId}.`)
              bot.lastError=marginRejectionNotice;
            return {kind:"settled"};
          }
          if(proof==="pre_migration" && deferred && env.TA_TESTNET_ARMED!=="1"){
            deferred.push(intent.clientId);
            return {kind:"settled"};
          }
        }
        await observe("unknown", "unknown", { status: ordRes.status });
        return {kind:"unsettled"};
      }
      const row = ordRes.json.result as Record<string, unknown>;
      const venueId = strOrNull(row.id);
      const productId = strOrNull(row.product_id);
      const side = row.side === "buy" || row.side === "sell" ? row.side : null;
      const size = Number(row.size);
      const remaining = row.unfilled_size==null ? NaN : Number(row.unfilled_size);
      const reduceOnly = Boolean(row.reduce_only);
      const rawState = strOrNull(row.state);

      if (
        !venueId || !/^[1-9][0-9]{0,14}$/.test(venueId) ||
        (intent.venueOrderId !== null && intent.venueOrderId !== venueId) ||
        !["closed","filled","cancelled","canceled","open","pending"].includes(rawState??"") ||
        !Number.isSafeInteger(remaining) || remaining < 0 || remaining > size ||
        (intent.terms.riskBasis && (typeof row.size!=="string" || !/^[1-9]\d{0,14}$/.test(row.size) ||
          typeof row.unfilled_size!=="string" || !/^(0|[1-9]\d{0,14})$/.test(row.unfilled_size) ||
          typeof row.reduce_only!=="boolean")) ||
        row.client_order_id !== intent.clientId ||
        productId !== intent.terms.product ||
        side !== intent.terms.side ||
        size !== intent.terms.size ||
        reduceOnly !== (intent.terms.action === "close")
      ) {
        await observe("unknown", "discrepancy", { reason: "order_mismatch",
          ...(venueId&&/^[1-9][0-9]{0,14}$/.test(venueId)?{observedVenueId:venueId}:{}) });
        if (bot.state === "running") { bot.state = "paused"; bot.revision += 1; }
        bot.lastError = `Order reconciliation mismatch for ${intent.clientId}.`;
        await store.updateBot(bot);
        await store.appendActivity(bot.id, scope, "reconcile_discrepancy", bot.lastError);
        return {kind:"unsettled"};
      }

      const fillsRes = await accountPages("/v2/fills",{product_ids:intent.instrumentId},cred,priority,AbortSignal.timeout(12000),!!intent.terms.riskBasis);
      if (fillsRes.status !== 200 || !fillsRes.json || fillsRes.json.success !== true || !Array.isArray(fillsRes.json.result)) {
        await observe("unknown", "unknown", { reason: "fills_unavailable" }, venueId);
        return {kind:"unsettled"};
      }

      const evidenceEnded=now();
      const matchedFills = (fillsRes.json.result as Array<Record<string, unknown>>).filter(
        (f) => strOrNull(f.order_id) === venueId,
      );
      const fillIds = matchedFills.map(f => strOrNull(f.id));
      const complete = fillIds.every(Boolean) && new Set(fillIds).size === fillIds.length &&
        matchedFills.every(f => strOrNull(f.product_id) === productId && f.side === side &&
          Number.isSafeInteger(Number(f.size)) && Number(f.size) > 0 &&
          (!intent.terms.riskBasis || (typeof f.size==="string" && /^[1-9]\d{0,14}$/.test(f.size))));
      const filledQty = matchedFills.reduce((sum, f) => sum + Number(f.size ?? 0), 0);
      if (!complete || filledQty !== size - remaining) {
        await observe("unknown", "discrepancy", { reason: "fill_qty_mismatch", filledQty, expected: size - remaining }, venueId);
        if (bot.state === "running") { bot.state = "paused"; bot.revision += 1; }
        bot.lastError = `Fill quantity discrepancy on order ${venueId}.`;
        await store.updateBot(bot);
        await store.appendActivity(bot.id, scope, "fill_discrepancy", bot.lastError);
        return {kind:"unsettled"};
      }

      for (const f of matchedFills) {
        const fid = strOrNull(f.id);
        if (fid) await store.recordScopedFill(scope,bot.id,bot.instrumentId,intent.clientId,fid,f);
      }

      const nextState: StoredIntentRecord["state"] =
        (rawState === "closed" || rawState === "filled") && remaining === 0
          ? "observed_filled"
          : rawState === "cancelled" || rawState === "canceled"
            ? "observed_canceled"
            : "observed_working";

      // The reconciliation caller holds the verified account lock. Carry its
      // durable binding forward with the terminal fill receipt; old receipts
      // without it cannot authorize new entries.
      const binding=await store.getBroker(scope).catch(()=>null);
      const basis=intent.terms.riskBasis;
      let orderEvidence;
      try{orderEvidence=ordRes.json?.success===true&&binding?.venueUserId&&binding.state==="connected"&&!binding.lastError&&basis?.venueUserId===binding.venueUserId&&basis.generation===binding.generation&&
        binding.tenantId===scope.tenantId&&binding.memberId===scope.memberId&&
        intent.tenantId===scope.tenantId&&intent.memberId===scope.memberId&&intent.botId===bot.id&&bot.tenantId===scope.tenantId&&bot.memberId===scope.memberId&&intent.instrumentId===bot.instrumentId&&
        rawResumeIdentityComplete([row],"order",binding.venueUserId,new Map([[bot.instrumentId,bot.symbol]]))&&
        rawResumeIdentityComplete(fillsRes.json.result as unknown[],"fill",binding.venueUserId,new Map([[bot.instrumentId,bot.symbol]]))&&
        completeProductFillIdentities(fillsRes.json.result as unknown[],intent.instrumentId,binding.venueUserId,bot.symbol)?
        captureReconciliation({tenantId:scope.tenantId,memberId:scope.memberId,venueUserId:binding.venueUserId,
          generation:binding.generation,botId:bot.id,product:intent.instrumentId,clientId:intent.clientId},
          {started:evidenceStarted,ended:evidenceEnded},row,matchedFills):undefined;}catch{/* Optional evidence never changes reconciliation outcome. */}
      await observe("observed", nextState, { venueId, rawState, remaining,
        riskVenueUserId:binding?.venueUserId??undefined,...(orderEvidence?{orderEvidence}:{}) }, venueId);
      if(nextState==="observed_filled"||nextState==="observed_canceled")return {kind:"settled"};
      // Cancellation admission requires this call's successfully verified
      // working order, not a previously persisted observed_working state.
      return ordRes.json?.success===true&&remaining>0&&(rawState==="open"||rawState==="pending") ? {kind:"verified_working",venueOrderId:venueId} : {kind:"unsettled"};
    } catch (error) {
      if(error instanceof TestnetFillScopeError||error instanceof TestnetEventScopeError)return {kind:"scope_mismatch"};
      if(error instanceof TestnetEventStaleError)return {kind:"unsettled"};
      try{await observe("unknown","unknown");}
      catch(failure){if(failure instanceof TestnetEventScopeError)return {kind:"scope_mismatch"};}
      return {kind:"unsettled"};
    }
  }

  async function submitJournaledOrder(
    scope: TestnetScope,
    bot: StoredBotRecord,
    cred: { apiKey: string; apiSecret: string },
    action: "open" | "close",
    side: "buy" | "sell",
    size: number,
    reason: string,
    authorizeScope: AuthorizeScopeFn,
    generation: string,
    candleClose?: number,
    riskBasis?: AdmissionEvidence,
    riskDay?: string,
    onCandidate?: (clientId:string, terms:StoredIntentRecord["terms"])=>void,
  ): Promise<boolean> {
    if(role==="control")throw Error("testnet_execution_disarmed");
    const unresolved = await store.listUnresolvedIntents(bot.id);
    for (const u of unresolved) {
      const settled = await reconcileIntent(scope, bot, u, cred);
      if (settled.kind!=="settled") {
        bot.lastError = settled.kind==="scope_mismatch"?"Unresolved intent scope mismatch blocks new order submission.":`Unresolved order intent ${u.clientId} blocks new order submission.`;
        await store.updateBot(bot);
        await store.appendActivity(bot.id, scope, "intent_blocked", bot.lastError);
        return false;
      }
    }

    if (env.TA_TESTNET_ARMED !== "1" || !(await authorizeScope(scope))) {
      await store.appendActivity(bot.id,scope,"signal_only",env.TA_TESTNET_ARMED !== "1"
        ? "Execution disarmed. Signal recorded without an order." : "Execution authorization unavailable.");
      return false;
    }
    const seq = (await store.countIntents(bot.id)) + 1;
    const clientId = createHash("sha256")
      .update(JSON.stringify(["delta-india-testnet", scope.tenantId, scope.memberId, bot.id, seq]))
      .digest("hex")
      .slice(0, 32);

    const terms = { action, product: bot.instrumentId, side, size, limit: null, candleClose, riskBasis };
    const protective = action==="close" && candleClose===undefined;
    const expiresAt = candleClose!==undefined && candleStrategies.some(s=>s.id===bot.strategyId)
      ? (candleClose+RESOLUTION_SECONDS[bot.frame]!)*1000 : Infinity;
    // Leave time for the durable admission and final authorization. Never
    // allocate a new candle intent right at the next interval boundary.
    if((!protective&&!freshAdmission())||now()+5000>=expiresAt || !await admit(protective?"emergency":"entry",0) ||
       now()+5000>=expiresAt||(!protective&&!freshAdmission()))return false;
    onCandidate?.(clientId,terms);
    try{
      await store.beginExecutionIntent({
        clientId,
        botId: bot.id,
        tenantId: scope.tenantId,
        memberId: scope.memberId,
        instrumentId: bot.instrumentId,
        terms,
        reservation: String(size),
      },generation,riskDay);
    }catch(error){
      if(protective||!(error instanceof TestnetDeploymentDrainError))throw error;
      bot.lastError=drainNotice;
      await store.updateBot(bot);
      return false;
    }

    const observe=(kind:"unknown"|"observed",state:ScopedEventState,facts?:unknown,venueOrderId?:string|null)=>
      store.recordScopedEvent(scope,bot.id,bot.instrumentId,clientId,"submitting",null,kind,state,facts,venueOrderId);
    try {
      if (!(await authorizeScope(scope))||(!protective&&!freshAdmission())) {
        if(Number.isFinite(expiresAt))await store.recordNotDispatched(bot,clientId,"authorization_revoked");
        else await observe("unknown", "unknown", { reason: "authorization_revoked" });
        return false;
      }
      if (now()>=expiresAt) {
        await store.recordNotDispatched(bot,clientId,"expired_before_dispatch");
        bot.lastError="Candle expired during admission. No order was dispatched.";
        await store.updateBot(bot);
        return false;
      }
      const sendOrder=()=>deltaRequest("POST", "/v2/orders", {}, cred, {
        product_id: Number(bot.instrumentId),
        size,
        side,
        order_type: "market_order",
        reduce_only: action === "close",
        client_order_id: clientId,
      });
      const res=(!protective&&stagedAdmission)?await stagedAdmission.dispatch(sendOrder):await sendOrder();

      if (action==="open" && res.status===400 && res.json?.success===false &&
          res.json.result==null && res.json.id==null && res.json.order_id==null && (res.json.error as {code?:unknown}|undefined)?.code==="insufficient_margin"){
        await store.recordMarginRejection(bot,clientId,false);
        return false;
      }
      if (res.status < 200 || res.status >= 300 || !res.json || res.json.success === false || !res.json.result) {
        const msg = strOrNull((res.json?.error as Record<string, unknown> | undefined)?.code) ?? `HTTP ${res.status}`;
        await observe("unknown", "unknown", { status: res.status, code: msg, ambiguous:true });
        bot.lastError = `Order submission uncertain/rejected (${msg}); reconciliation required.`;
        await store.updateBot(bot);
        await store.appendActivity(bot.id, scope, "order_uncertain", bot.lastError);
        return false;
      }

      const row = res.json.result as Record<string, unknown>;
      const venueId = strOrNull(row.id);
      if (!venueId||!/^[1-9][0-9]{0,14}$/.test(venueId)||row.client_order_id!==clientId||
          strOrNull(row.product_id)!==bot.instrumentId||row.side!==side||
          !(typeof row.size==="number"&&Number.isSafeInteger(row.size)||typeof row.size==="string"&&/^[1-9][0-9]{0,14}$/.test(row.size))||
          Number(row.size)!==size||
          typeof row.reduce_only!=="boolean"||row.reduce_only!==(action==="close")) {
        await observe("unknown","unknown",{reason:"ack_mismatch",
          ...(venueId&&/^[1-9][0-9]{0,14}$/.test(venueId)?{observedVenueId:venueId}:{})});
        return false;
      }
      const remaining = Number(row.unfilled_size ?? row.size ?? size);
      const rawState = strOrNull(row.state);
      const nextState: StoredIntentRecord["state"] = "acknowledged";
      await observe("observed", nextState, { venueId, rawState, remaining }, venueId);
      bot.lastError = null;
      await store.updateBot(bot);
      await store.appendActivity(bot.id, scope, protective ? "risk_close_order" : "order_submitted", `${side} ${size} ${bot.symbol} (${reason})`);
      return true;
    } catch (error) {
      const stale=error instanceof TestnetEventStaleError||error instanceof TestnetEventScopeError;
      if(!stale)await observe("unknown", "unknown", { reason: "transport_error" }).catch(() => {});
      bot.lastError = stale?"Order journal changed; reconciliation required before next order.":
        "Order submission transport failed; reconciliation required before next order.";
      await store.updateBot(bot);
      await store.appendActivity(bot.id, scope, "order_unknown", bot.lastError);
      return false;
    }
  }

  async function evaluateAndExecuteBot(
    scope: TestnetScope,
    bot: StoredBotRecord,
    cred: { apiKey: string; apiSecret: string },
    status: TestnetBrokerStatus,
    authorizeScope: AuthorizeScopeFn,
    generation: string,
    venueUserId: string | null,
  ) {
    const unresolved = await store.listUnresolvedIntents(bot.id);
    for (const u of unresolved) {
      const settled = await reconcileIntent(scope, bot, u, cred);
      if (settled.kind!=="settled") return;
    }

    const pos = status.positions.find((p) => p.productId === bot.instrumentId);
    const currentSize = pos ? Number(pos.size) : 0;
    if (currentSize !== await store.netConfirmedLots(bot.id)) {
      bot.lastError = "Venue position differs from confirmed bot inventory. Owner reconciliation required.";
      await store.updateBot(bot);
      return;
    }
    const maxSize = Number(bot.maxPositionSize);
    const orderSize = Number(bot.positionSize);
    const productTerms=status.sync?.riskProducts?.[bot.instrumentId];
    const observedAt=now();
    let protective=false, protectiveFailed=false, protectiveError:unknown;
    let closeCandidate:{clientId:string; terms:StoredIntentRecord["terms"]}|undefined;
    // Mark-based exits must not depend on the strategy candle endpoint.
    if (pos && pos.entryPrice && pos.markPrice && currentSize !== 0) {
      const entry = Number(pos.entryPrice);
      const mark = Number(pos.markPrice);
      if (entry > 0 && mark > 0) {
        const movePct = protectionMove(entry,mark,currentSize);
        const sl = -Number(bot.stopLossPct);
        const tp = Number(bot.takeProfitPct);
        if (movePct <= sl || movePct >= tp) {
          const closeSide = currentSize > 0 ? "sell" : "buy";
          const reason = movePct <= sl ? `Stop-loss triggered (${movePct.toFixed(2)}%)` : `Take-profit triggered (${movePct.toFixed(2)}%)`;
          protective=true;
          bot.lastSignal = { action: closeSide, reason, at: new Date(observedAt).toISOString() };
          // Dispatch first. The existing intent journal carries the exact
          // observation for crash recovery without a new pre-exit DB write.
          try{
            await submitJournaledOrder(scope, bot, cred, "close", closeSide, Math.abs(currentSize), reason, authorizeScope,generation,undefined,
              productTerms&&venueUserId&&status.sync?.riskVenueUserId===venueUserId&&
                status.positions.filter(p=>p.productId===bot.instrumentId).length===1&&/^-?[1-9]\d{0,14}$/.test(pos.size)?
                {...productTerms,venueUserId,generation,admittedAt:now(),flatGenesis:false,
                protectiveObservation:{observedAt,positionSize:pos.size,entryPrice:pos.entryPrice,mark:pos.markPrice,maxLoss:bot.maxDailyLoss}}:undefined,
              undefined,(clientId,terms)=>{closeCandidate={clientId,terms};});
          }catch(error){
            protectiveFailed=true;
            protectiveError=error;
          }
        }
      }
    }

    // Protective dispatch is never gated by accounting. After the attempt,
    // replay the observation that triggered it, not a possibly recovered mark.
    // The scope lock remains held and a fresh UTC fence is checked at entry.
    const day = new Date(observedAt).toISOString().slice(0,10);
    for(const [id,prior] of pendingRiskHalts)if(prior<day)pendingRiskHalts.delete(id);
    let lossBreached=false;
    let entryHalted=pendingRiskHalts.get(bot.id)===day;
    let haltEvidenceUnavailable=false;
    let recordAudit=false;
    let riskBasis: AdmissionEvidence|undefined;
    let historyStart:number|null=null;
    let journal:Journal|undefined;
    try {
      // An outstanding venue order not accounted for in the terminal bot
        // journal makes current inventory attribution ambiguous.
      if(!productTerms || !venueUserId || status.sync?.riskVenueUserId!==venueUserId ||
         status.positions.filter(p=>p.productId===bot.instrumentId).length>1 ||
         (pos&&!/^-?(0|[1-9]\d{0,14})$/.test(pos.size)) ||
         status.orders.some(o=>o.productId===bot.instrumentId))
        throw Error("daily_loss_evidence_unavailable");
      journal=await store.dailyLossJournal(bot);
      if(closeCandidate){
        // Only this just-admitted protective intent may be omitted from the
        // pre-dispatch prefix, and never any recorded fill. The venue lock
        // serializes admission and no reconciliation happens after POST.
        const candidate=closeCandidate;
        const recorded=journal.intents.find(i=>i.clientId===candidate.clientId);
        if(recorded){
          if(journal.intents.at(-1)!==recorded||journal.fills.some(f=>f.clientId===candidate.clientId)||
            canonical(recorded.submitting)!==canonical(candidate.terms)||canonical(recorded.terms)!==canonical(candidate.terms))
            throw Error("daily_loss_evidence_unavailable");
          journal={intents:journal.intents.slice(0,-1),fills:journal.fills};
        }
      }
      const input={journal,product:bot.instrumentId,venueUserId,terms:productTerms,currentSize,
        mark:pos?.markPrice??null,entryPrice:pos?.entryPrice??null,maxLoss:bot.maxDailyLoss,now:observedAt,micros:fillMicros};
      const recovered=replayProtectiveLosses(input);
      lossBreached=recovered.breached;
      haltEvidenceUnavailable=recovered.unavailable;
      try{
        const result=evaluateDailyLoss(input);
        historyStart=result.historyStart;
        riskBasis={...productTerms,venueUserId,generation,admittedAt:now(),flatGenesis:result.flatGenesis};
        lossBreached ||= result.breached;
      }catch{
        haltEvidenceUnavailable=true;
      }
      if(lossBreached){pendingRiskHalts.set(bot.id,day);entryHalted=true;}
      // Incomplete proof with no known breach must not create a speculative
      // halted day or a clear authorization. Proven historical breaches are
      // persisted even if another part of the current evidence is unavailable.
      if(haltEvidenceUnavailable&&!entryHalted)throw Error("daily_loss_evidence_unavailable");
      const state=await store.beginDailyRiskEvaluation(bot,day);
      if(!state)throw Error("daily_risk_fence_unavailable");
      if(state==="halted")entryHalted=true;
      else {
        if(!await store.completeDailyRiskEvaluation(bot,day,entryHalted))
          throw Error("daily_risk_fence_changed");
        recordAudit=entryHalted;
      }
      pendingRiskHalts.delete(bot.id);
    } catch {
      haltEvidenceUnavailable=true;
      if(entryHalted)await store.appendActivity(bot.id,scope,"daily_entry_halt",day).catch(()=>{});
    }
    if(recordAudit){
      await store.appendActivity(bot.id,scope,"daily_entry_halt",day).catch(()=>{});
      await store.appendActivity(bot.id,scope,"risk_halt",`Confirmed-fill daily loss limit (${bot.maxDailyLoss} ${productTerms?.currency??""}) breached.`).catch(()=>{});
    }

    if(protective){
      // Do not overwrite the order-specific protective failure or bot state.
      // The durable day latch is independent of that outcome.
      if(protectiveFailed)throw protectiveError;
      return;
    }

    if (entryHalted || haltEvidenceUnavailable) {
      bot.lastError = haltEvidenceUnavailable
        ? "Confirmed-fill daily risk evidence unavailable; new entries prohibited."
        : lossBreached
          ? `Confirmed-fill daily loss limit (${bot.maxDailyLoss} ${productTerms?.currency??""}) breached; new entries halted for the UTC day.`
          : "Daily risk halt is active; new entries halted for the UTC day.";
      if (entryHalted && !haltEvidenceUnavailable && currentSize === 0) {
        bot.state = "paused";
        bot.revision += 1;
      }
      await store.updateBot(bot);
      return;
    }

    // Do not change a running bot's state during a release drain. Mark-based
    // protection and order reconciliation already ran above; only new entry
    // evaluation is held. beginExecutionIntent performs the atomic final gate check.
    const admission=await entryAdmission();
    if(!admission){
      bot.lastError=drainNotice;
      await store.updateBot(bot);
      return;
    }

    const sec = RESOLUTION_SECONDS[bot.frame];
    if (!FRAMES.includes(bot.frame) || !sec || !STRATEGIES.some(s=>s.id===bot.strategyId)) {
      bot.lastError = "Unsupported strategy or timeframe. Entries blocked.";
      await store.updateBot(bot);
      return;
    }
    const advanced = candleStrategies.some(s=>s.id===bot.strategyId);
    const nowSec = Math.floor(now() / 1000);
    const startSec = nowSec - sec * 30;
    let closedCandles: Candle[] = [];
    try {
      const candleRes = await deltaRequest("GET", "/v2/history/candles", {
        resolution: bot.frame,
        symbol: bot.symbol,
        start: String(startSec),
        end: String(nowSec),
      }, undefined, undefined, undefined, "poll", advanced);
      if (candleRes.status !== 200 || !candleRes.json || (advanced ? candleRes.json.success !== true : candleRes.json.success === false) || !Array.isArray(candleRes.json.result)) {
        bot.lastError = `Delta TESTNET candles unavailable (HTTP ${candleRes.status}).`;
        await store.updateBot(bot);
        await store.appendActivity(bot.id, scope, "feed_error", bot.lastError);
        return;
      }
      closedCandles = candleRes.json.result
        .map((c) => {
          const r = c as Record<string, unknown>;
          if (advanced && (typeof r.time!=="string" || !/^[1-9]\d{0,11}$/.test(r.time))) throw Error("Invalid candle time");
          const price = (v:unknown) => advanced ? numeric(v) : String(Number(v));
          return { time: Number(r.time), close: price(r.close), high: price(r.high), low: price(r.low) };
        })
        .filter((c) => Number.isFinite(c.time) && Number.isFinite(+c.close) && Number.isFinite(+c.high) && Number.isFinite(+c.low) && c.time + sec <= nowSec)
        .sort((a, b) => a.time - b.time);
    } catch {
      bot.lastError = "Unable to fetch Delta TESTNET candles for signal evaluation.";
      await store.updateBot(bot);
      await store.appendActivity(bot.id, scope, "feed_error", bot.lastError);
      return;
    }

    // Validate strictly increasing closed candle ordering and freshness.
    for (let i = 1; i < closedCandles.length; i++) {
      if (closedCandles[i]!.time <= closedCandles[i - 1]!.time) {
        bot.lastError = "Invalid duplicate or out-of-order candle timestamps from Delta TESTNET.";
        await store.updateBot(bot);
        await store.appendActivity(bot.id, scope, "feed_invalid", bot.lastError);
        return;
      }
    }
    const latestCandle = closedCandles[closedCandles.length - 1];
    if (closedCandles.length < 5 || !latestCandle || nowSec - latestCandle.time > sec * 3) {
      bot.lastError = "Stale or insufficient closed Delta TESTNET candle history.";
      await store.updateBot(bot);
      await store.appendActivity(bot.id, scope, "feed_stale", bot.lastError);
      return;
    }

    // The protection loop wakes several times per candle. Include exits for
    // the new strategies to prevent reopening on the very same observation.
    const candleClose=latestCandle.time+sec;
    if(!Number.isSafeInteger(candleClose)||await store.entryRecorded(bot,candleClose,advanced))return;

    // Retired instruments may still require reconciliation and protective exits.
    const instrument=status.instruments.find(i=>i.id===bot.instrumentId && i.symbol===bot.symbol);
    if(!instrument)return;
    const latest = +latestCandle.close;
    const prev = +closedCandles[closedCandles.length - 2]!.close;
    const avg = closedCandles.slice(-5).reduce((s, c) => s + Number(c.close), 0) / 5;
    let signal: "buy" | "sell" | "hold" = "hold";
    let reason = "Neutral closed-candle condition";

    let reducing = false;
    if (advanced) {
      const decision = candleSignal(bot.strategyId, closedCandles, sec, nowSec, currentSize, orderSize, pos?.entryPrice??null, instrument.tick);
      reason = decision.reason;
      if (decision.action==="exit") {
        if (!currentSize || !pos?.entryPrice || !pos.markPrice) return;
        reducing = true;
        signal = currentSize>0 ? "sell" : "buy";
      } else signal = decision.action;
    } else if (bot.strategyId === "TA-001.futures@1") {
      if (latest > avg && latest > prev) { signal = "buy"; reason = "Uptrend above 5-bar mean"; }
      else if (latest < avg && latest < prev) { signal = "sell"; reason = "Downtrend below 5-bar mean"; }
    } else if (bot.strategyId === "TA-002.futures@1") {
      const hi = Math.max(...closedCandles.slice(-5, -1).map((c) => +c.high));
      const lo = Math.min(...closedCandles.slice(-5, -1).map((c) => +c.low));
      if (latest > hi) { signal = "buy"; reason = "Upper channel breakout"; }
      else if (latest < lo) { signal = "sell"; reason = "Lower channel breakdown"; }
    } else if (bot.strategyId === "TA-003.futures@1") {
      const range = +latestCandle.high - +latestCandle.low;
      if (range / latest < 0.03 && latest > avg) { signal = "buy"; reason = "Low-volatility trend entry"; }
      else if (range / latest < 0.03 && latest < avg) { signal = "sell"; reason = "Low-volatility short entry"; }
    } else if (bot.strategyId === "TA-004.futures@1") {
      if (latest < avg * 0.995) { signal = "buy"; reason = "Range lower-band reversion"; }
      else if (latest > avg * 1.005) { signal = "sell"; reason = "Range upper-band reversion"; }
    }

    bot.lastSignal = { action: signal, reason, at: new Date(now()).toISOString() };
    await store.updateBot(bot);
    if (signal === "hold") return;

    const size = reducing ? Math.abs(currentSize) : orderSize;
    const projected = signal === "buy" ? currentSize + size : currentSize - size;
    if (Math.abs(projected) > maxSize) {
      await store.appendActivity(bot.id, scope, "risk_cap", `Skipped ${signal}: projected position ${projected} exceeds max ${maxSize}`);
      return;
    }

    if(!riskBasis || !journal || new Date(now()).toISOString().slice(0,10)!==day)return;
    // Account-scoped complete venue history must still match the immutable
    // bot journal before another entry. A manual round trip can leave the
    // same net position, so net lots alone do not prove attribution.
    if(historyStart!==null){
      try{
        const history=await accountPages("/v2/fills",{product_ids:bot.instrumentId,start_time:String(historyStart*1000)},
          cred,"entry",AbortSignal.timeout(12000),true);
        if(history.status!==200||history.json?.success!==true||!Array.isArray(history.json.result))
          throw Error("daily_loss_history_unavailable");
        const expected=new Map(journal.fills.map(f=>[f.venueId,canonical(f.facts)]));
        for(const raw of history.json.result){
          const id=strOrNull(raw?.id), time=fillMicros(raw?.created_at);
          if(!id||time===null||time<historyStart*1000||time>now()*1000||expected.get(id)!==canonical(raw))
            throw Error("daily_loss_history_mismatch");
          expected.delete(id);
        }
        if(expected.size)throw Error("daily_loss_history_incomplete");
      }catch{
        bot.lastError="Confirmed-fill venue history unavailable or inconsistent; new entries prohibited.";
        await store.updateBot(bot);
        return;
      }
    }
    if(new Date(now()).toISOString().slice(0,10)!==day)return;
    // A candle exit shares the entry cursor, admission fences and quota. It
    // must close only confirmed inventory and retain the pre-close loss proof.
    if (advanced && Math.floor(now()/1000)>=candleClose+sec) return;
    if (reducing && pos?.entryPrice && pos.markPrice) {
      riskBasis.protectiveObservation={observedAt,positionSize:pos.size,entryPrice:pos.entryPrice,
        mark:pos.markPrice,maxLoss:bot.maxDailyLoss};
    }
    await submitJournaledOrder(scope, bot, cred, reducing ? "close" : "open", signal, size, reason, authorizeScope,generation,candleClose,
      {...riskBasis,admittedAt:now()},day);
  }

  async function processStop(scope: TestnetScope, bot: StoredBotRecord, account: StoredBrokerRecord,
    authorizeScope?: AuthorizeScopeFn): Promise<void> {
    if(role==="control")throw Error("testnet_execution_disarmed");
    if (env.TA_TESTNET_ARMED !== "1" || !authorizeScope || !(await authorizeScope(scope))) return;
    const credential = unseal(scope, account.encryptedCredentials);
    for (const intent of await store.listUnresolvedIntents(bot.id)) {
      const result=await reconcileIntent(scope,bot,intent,credential,"emergency");
      // Unsettled scope is not ownership evidence permitting cancellation.
      // Keep stop_pending and never use a foreign client/order identifier.
      if(result.kind==="scope_mismatch")return;
      if(result.kind!=="verified_working")continue;
      const observed = (await store.listUnresolvedIntents(bot.id)).find(row => row.clientId === intent.clientId);
      if(observed&&!intentMatchesScope(scope,bot,observed))return;
      if (observed?.state !== "observed_working" || observed.venueOrderId!==result.venueOrderId) continue;
      if (await store.cancelAttempted(intent.clientId) || !(await authorizeScope(scope))) continue;
      if(!await admit("emergency",0))return;
      // A crash after journaling leaves a reconciliation obligation, never a blind cancel replay.
      if(!await store.recordScopedCancelAttempt(scope,bot.id,bot.instrumentId,observed.clientId,observed.venueOrderId))return;
      try {
        if (!(await authorizeScope(scope))) return;
        await deltaRequest("DELETE","/v2/orders",{},credential,{
          id:Number(observed.venueOrderId),product_id:Number(observed.instrumentId),
        });
      } catch { /* Exchange observation determines the outcome. */ }
      // The successful scoped claim atomically changed working to canceling;
      // carry that proven state into the immediate observation CAS.
      if((await reconcileIntent(scope,bot,{...observed,state:"canceling"},credential,"emergency")).kind==="scope_mismatch")return;
    }
    if ((await store.listUnresolvedIntents(bot.id)).length) return;
    const snapshot = await fetchLiveSnapshot(credential,account.accountHint,account.snapshot,undefined,"emergency",false,account);
    if (snapshot.state !== "connected") return;
    const residual = snapshot.positions.find(p => p.productId === bot.instrumentId && Number(p.size) !== 0);
    const note = residual
      ? `Bot orders reconciled. Residual account position (${residual.size}) requires owner review.`
      : "Bot orders reconciled. No residual account position observed for this instrument.";
    await store.refreshBroker({...account,snapshot,lastVerifiedAt:snapshot.lastVerifiedAt});
    await store.finishStop(bot,note,!!residual);
    await store.appendActivity(bot.id,scope,"emergency_reconciled",note);
  }

  // Project public reads against the same binding that supplied the snapshot,
  // including coalesced refreshes. Internal consumers still need the full sync state.
  async function synchronize(scope:TestnetScope,urgent=false,maintenance=false,project:(s:TestnetBrokerStatus,venueId:string,bindingCurrent:boolean)=>TestnetBrokerStatus=s=>s,
      recoverResumeHistory=false,pinned?:{venueUserId:string;generation:string}){
    const expected=await store.getBroker(scope);
    if(!expected?.venueUserId||expected.state==="disconnected"||pinned&&
      (expected.venueUserId!==pinned.venueUserId||expected.generation!==pinned.generation))return emptyStatus();
    return store.withLock(scope,"refresh",async()=>{
      const acct=await store.getBroker(scope);
      if(!acct?.venueUserId||acct.generation!==expected.generation||acct.state==="disconnected"||
        pinned&&(acct.venueUserId!==pinned.venueUserId||acct.tenantId!==scope.tenantId||acct.memberId!==scope.memberId))return emptyStatus();
      const prior=acct.snapshot,started=now();
      if(prior && ((prior.sync?.retryAt??0)>started ||
        (!maintenance&&snapshotFresh(prior)&&started-Date.parse(prior.lastVerifiedAt!)<(urgent?2000:10000))))return project(prior,acct.venueUserId,acct.state==="connected"&&!acct.lastError&&acct.lastVerifiedAt===prior.lastVerifiedAt&&acct.tenantId===scope.tenantId&&acct.memberId===scope.memberId);
      let next:TestnetBrokerStatus;
      try{
        next=await fetchLiveSnapshot(unseal(scope,acct.encryptedCredentials),acct.accountHint,prior,undefined,"poll",recoverResumeHistory,acct);
      }catch{
        next={...(prior??emptyStatus()),state:"error",enrolled:true,lastError:"TESTNET transport unavailable"};
      }
      metrics.syncs++;
      metrics.lastLatencyMs=now()-started;
      if(next.state!=="connected"){
        metrics.failures++;
        const failures=Math.min(6,(prior?.sync?.failures??0)+1);
        next.sync={metadataAt:prior?.sync?.metadataAt??0,riskProducts:prior?.sync?.riskProducts,positionPnlProducts:prior?.sync?.positionPnlProducts,failures,attemptedAt:started,
          retryAt:now()+Math.min(60000,2000*2**failures)+Math.floor(Math.random()*1000)};
      }
      const saved=await store.refreshBroker({...acct,state:next.state,lastVerifiedAt:next.lastVerifiedAt,lastError:next.lastError,snapshot:next});
      if(!saved)return emptyStatus();
      if(next.state==="connected")void hints.mark(scope);
      else void hints.invalidate(scope);
      return project(next,acct.venueUserId,next.state==="connected"&&!next.lastError&&acct.tenantId===scope.tenantId&&acct.memberId===scope.memberId);
    },expected.venueUserId);
  }

  return {
    retirement:retirement(store,now,aesKey,snapshotFresh,async(scope,a,bot,history,orderId,exact)=>{
      const credential=unseal(scope,a.encryptedCredentials);
      const identity=await verifyTestnetIdentity(credential,identityRead,now);
      if(!identity.ok||identity.id!==a.venueUserId)throw new TestnetError(403,"Venue identity could not be verified.");
      const snapshot=await synchronize(scope,true,true);
      if(!snapshotFresh(snapshot))throw new RetirementError(409,"refresh_required","Verify the TESTNET account again.");
      if(snapshot.orders.length)throw new RetirementError(409,"outstanding_orders","Resolve outstanding TESTNET account orders before retirement.");
      if(snapshot.positions.some(p=>!/^0(?:\.0+)?$/.test(p.size)))
        throw new RetirementError(409,"account_not_flat","Fresh flat TESTNET account with no open orders required.");
      if(!history)return {fills:[],order:null};
      const deadline=AbortSignal.timeout(12000);
      const result=await accountPages("/v2/fills",{product_ids:bot.instrumentId},credential,"reconcile",deadline,exact);
      if(result.status!==200||result.json?.success!==true||!Array.isArray(result.json.result))
        throw new RetirementError(409,"incomplete_close_history","Cannot verify complete TESTNET fill history.");
      let order=null;
      if(typeof orderId==="function")orderId=orderId(result.json.result);
      if(orderId){
        if(!/^[1-9][0-9]{0,14}$/.test(orderId))throw new TestnetError(422,"Invalid closing order ID.");
        const reply=await deltaRequest("GET","/v2/orders/"+orderId,{},credential,undefined,deadline,"reconcile",exact);
        if(reply.status!==200||reply.json?.success!==true||!reply.json.result)
          throw new RetirementError(409,"manual_order_unverified","Closing order not verified.");
        order=reply.json.result as Record<string,unknown>;
      }
      return {fills:result.json.result,order};
    },fillMicros),
    async monitoring(scope:TestnetScope){
      const record=await store.getBroker(scope);
      const snapshot=record?.snapshot;
      return {fresh:snapshotFresh(snapshot),state:record?.state??"disconnected",
        lastVerifiedAt:record?.lastVerifiedAt??null,failures:snapshot?.sync?.failures??0,
        retryAt:snapshot?.sync?.retryAt??null};
    },
    metrics,close:()=>{streams.close();return hints.close();},
    executionArmed: () => env.TA_TESTNET_ARMED === "1",
    async getStatus(scope: TestnetScope,includeProof=false): Promise<TestnetBrokerStatus> {
      const acct = await store.getBroker(scope);
      if (!acct?.venueUserId || acct.state === "disconnected") return emptyStatus("disconnected");
      const bindingCurrent=acct.state==="connected"&&!acct.lastError&&acct.lastVerifiedAt===acct.snapshot?.lastVerifiedAt&&acct.tenantId===scope.tenantId&&acct.memberId===scope.memberId;
      return view(acct.snapshot ?? {...emptyStatus("error",acct.lastError??"TESTNET snapshot unavailable."),enrolled:true,accountHint:acct.accountHint},acct.venueUserId,includeProof&&bindingCurrent,bindingCurrent);
    },

    async revealApiKey(scope: TestnetScope,fence?:BrokerRevealFence) {
      // Capture the canonical venue binding, then serialize with rotation and
      // disconnect. Never wait for the venue lock inside a session transaction.
      const expected=await store.getBroker(scope);
      if(!expected?.venueUserId||expected.state==="disconnected"||
         expected.tenantId!==scope.tenantId||expected.memberId!==scope.memberId)
        throw new TestnetError(403,"No verified TESTNET enrollment.");
      return store.withLock(scope,"reveal",async()=>{
        const read=async()=>{
          const account=await store.getBroker(scope);
          if (!account?.venueUserId || account.state==="disconnected" ||
              account.tenantId!==scope.tenantId || account.memberId!==scope.memberId ||
              account.venueUserId!==expected.venueUserId || account.generation!==expected.generation)
            throw new TestnetError(403,"No current verified TESTNET enrollment.");
          const {apiKey,apiSecret}=unseal(scope,account.encryptedCredentials);
          if (apiKey===apiSecret || maskKey(apiKey)!==account.accountHint)
            throw new TestnetError(503,"TESTNET key unavailable.");
          return {apiKey};
        };
        return fence?fence(read):read();
      },expected.venueUserId);
    },

    async enroll(
      scope: TestnetScope,
      input: { apiKey: string; apiSecret: string; accountId?: string },
      fence?:BrokerEnrollmentFence,
    ): Promise<TestnetBrokerStatus> {
      if(!await entryAdmission())
        throw new TestnetError(409,"Deployment maintenance is holding TESTNET broker changes. Retry after the release.");
      // Enrollment prepares new credentials without monopolizing the venue
      // lock or the identity transaction. Fence both time and any committed
      // account/bot/intent/activity/fill change across that preparation.
      const preparationWatermark=await store.watermark(scope);
      const previous = await store.getBroker(scope);
      const preparedStarted=now();
      const failed=async(failure:TestnetBrokerStatus)=>{
        // Failed GET preparation is not an exemption from final authority.
        // Do not disclose even the current masked broker view after revocation.
        const read=async()=>{
          const current=await store.getBroker(scope);
          if(!current?.venueUserId||current.state==="disconnected")return view({...failure,enrolled:false});
          return view({...current.snapshot??emptyStatus(),state:failure.state,enrolled:true,
            accountHint:current.accountHint,lastError:failure.lastError});
        };
        return fence?fence(read):read();
      };
      const hint = maskKey(input.apiKey);
      let status: TestnetBrokerStatus;
      let venueId: string;
      try {
        const identity = await verifyTestnetIdentity(input, identityRead, now);
        if (identity.ok === false) return failed(emptyStatus(identity.state, identity.error));
        venueId = identity.id;
        status = await fetchLiveSnapshot(input, hint, null, identity.balances);
      } catch {
        return failed({...emptyStatus("error","Unable to reach Delta Exchange India TESTNET."),accountHint:hint});
      }
      if (status.state !== "connected") return failed(status);
      try {
        // Existing verified venue is immutable; never choose a different lock
        // for its rotation. SQL CAS remains the final atomic mutation guard.
        const lockVenue=previous?.venueUserId??venueId;
        return await store.withLock(scope,"enroll",async () => {
          const commit=async()=>{
            if(previous?.venueUserId&&previous.venueUserId!==venueId)
              throw new TestnetError(409,"TESTNET enrollment changed. Refresh before retrying.");
            const current=await store.getBroker(scope);
            if((current?.generation??"0")!==(previous?.generation??"0")||
               (current?.venueUserId??null)!==(previous?.venueUserId??null)||
               current&&(current.tenantId!==scope.tenantId||current.memberId!==scope.memberId))
              throw new TestnetError(409,"TESTNET enrollment changed. Refresh before retrying.");
            if (current && !current.venueUserId && await store.hasOrders(scope)) {
              throw new TestnetError(409,"Legacy TESTNET orders lack verified venue ownership. Owner reconciliation is required.");
            }
            // A same-generation refresh or bot movement during GET
            // preparation must not be replaced by the optimistic snapshot.
            // All venue-side mutation paths share this canonical lock.
            if(await store.watermark(scope)!==preparationWatermark)
              throw new TestnetError(409,"TESTNET enrollment evidence changed. Refresh before retrying.");
            const elapsed=now()-preparedStarted;
            if(!Number.isFinite(elapsed)||elapsed<0||elapsed>=15000||!snapshotFresh(status))
              throw new TestnetError(409,"TESTNET enrollment evidence expired. Refresh before retrying.");
            if(!freshAdmission())throw new TestnetError(409,"Deployment maintenance is holding TESTNET broker changes. Retry after the release.");
            const saved = await store.upsertBroker({
              ...scope, encryptedCredentials:seal(scope,input), accountHint:hint,
              venueUserId:venueId, generation:previous?.generation??"0",state:"connected",
              lastVerifiedAt:status.lastVerifiedAt,lastError:null,snapshot:status,
            },previous?.generation??"0");
            if (!saved) throw new TestnetError(409,await entryAdmission()
              ?"TESTNET enrollment changed. Refresh before retrying."
              :"Deployment maintenance is holding TESTNET broker changes. Retry after the release.");
            void hints.invalidate(scope);
            return view(status,venueId,false,true);
          };
          return fence?fence(commit):commit();
        },lockVenue);
      } catch (error) {
        if ((error as {code?: string}).code === "23505") throw new TestnetError(409,"TESTNET venue account already assigned.");
        throw error;
      }
    },

    async verifyMaintenanceIdentity(scope:TestnetScope,generation:string,venue:string){
      const account=await store.getBroker(scope);
      if(!account||account.state==="disconnected"||account.generation!==generation||account.venueUserId!==venue)return false;
      const result=await verifyTestnetIdentity(unseal(scope,account.encryptedCredentials),identityRead,now);
      return result.ok&&result.id===venue;
    },

    async maintenanceSnapshot(scope: TestnetScope): Promise<TestnetBrokerStatus> {
      return synchronize(scope,true,true,(s,id,bindingCurrent)=>view(s,id,false,bindingCurrent));
    },

    async refresh(scope: TestnetScope,includeProof=false): Promise<TestnetBrokerStatus> {
      return synchronize(scope,true,false,(s,id,bindingCurrent)=>view(s,id,includeProof&&bindingCurrent,bindingCurrent),true);
    },

    async disconnect(scope: TestnetScope,fence:BrokerDisconnectFence): Promise<TestnetBrokerStatus> {
      if(!fence)throw new TestnetError(403,"Session authority required.");
      const reject=()=>new TestnetError(409,"Fresh verified flat TESTNET account, no working orders and fully reconciled bot history required before disconnecting.");
      const gate=()=>new TestnetError(409,"Deployment maintenance is holding TESTNET broker changes. Retry after the release.");
      const expected=await store.getBroker(scope);
      // Explicit repeat after a lost response neither mutates generation nor
      // creates a tombstone, but still needs current session authority.
      if(!expected||expected.state==="disconnected")return fence(async()=>{
        const current=await store.getBroker(scope);
        if(current?.generation!==expected?.generation||current?.venueUserId!==expected?.venueUserId||
            current&&current.state!=="disconnected")throw reject();
        return emptyStatus("disconnected");
      });
      if(expected.tenantId!==scope.tenantId||expected.memberId!==scope.memberId||
         !expected.venueUserId||!/^[1-9]\d{0,19}$/.test(expected.venueUserId)||
         !/^[1-9]\d{0,18}$/.test(expected.generation))throw reject();
      if(!await entryAdmission())throw gate();
      const binding={...scope,venueUserId:expected.venueUserId,generation:expected.generation};
      const started=now();
      // One ordinary GET-only snapshot, not optional full-history recovery.
      const snapshot=await synchronize(scope,true,true,s=>s,false,binding);
      const observedAt=snapshot.lastVerifiedAt;
      const qualified=()=>{
        try{
          if(!observedAt||!snapshotFresh(snapshot)||snapshot.lastError||!snapshot.enrolled||
              snapshot.provider!=="delta-india"||snapshot.environment!=="india-testnet"||snapshot.mode!=="TESTNET"||
              snapshot.sync?.riskVenueUserId!==binding.venueUserId||snapshot.sync?.failures!==0||snapshot.sync.retryAt!==0||
              !verifiedResumeSnapshot(snapshot,binding.venueUserId)||
              snapshot.orders.length||snapshot.positions.some(p=>! /^[1-9]\d{0,19}$/.test(p.productId)||! /^0(?:\.0+)?$/.test(p.size))||
              new Set(snapshot.positions.map(p=>p.productId)).size!==snapshot.positions.length||
              !uniqueDisplayFillIds(snapshot.fills.map(f=>f.id)))return false;
          const capture=recoverOpenOrders(snapshot.sync.orderEvidence,binding,observedAt,
            {positions:snapshot.positions,orders:snapshot.orders,fills:snapshot.fills},now());
          return !!capture&&capture.interval.started>=started&&capture.orders.length===0;
        }catch{return false;}
      };
      const readStartedAt=snapshot.sync?.orderEvidence?.interval.started;
      if(!observedAt||typeof readStartedAt!=="number"||!qualified())throw reject();
      try{
        const response=await fence(()=>store.withLock(scope,"disconnect",async()=>{
          const current=await store.getBroker(scope);
          if(!current||current.state!=="connected"||current.lastError||current.generation!==binding.generation||
              current.venueUserId!==binding.venueUserId||current.tenantId!==scope.tenantId||current.memberId!==scope.memberId||
              current.lastVerifiedAt!==observedAt||canonical(current.snapshot)!==canonical(snapshot)||!qualified())throw reject();
          if(!freshAdmission())throw gate();
          const saved=await store.deleteBrokerVerified(scope,{...binding,lastVerifiedAt:observedAt,readStartedAt,snapshot},async ids=>{
            try{
              if(ids.length>64)return false;
              const bots=await store.listBots(scope,"all");
              const selected=ids.map(id=>bots.find(bot=>bot.id===id));
              if(selected.some(bot=>!bot||bot.stopPending||bot.tenantId!==scope.tenantId||bot.memberId!==scope.memberId))return false;
              let count=0;
              const byProduct=new Map<string,{start:number;journal:Journal}[]>();
              const receiptIds:string[]=[];
              const symbols=new Map(snapshot.instruments.map(i=>[i.id,i.symbol]));
              for(const bot of selected){
                if(!bot)return false;
                const journal=await store.dailyLossJournal(bot);
                count+=journal.intents.length+journal.fills.length;
                if(count>10000)return false;
                if(!journal.intents.length&&!journal.fills.length)continue;
                const terms=snapshot.sync?.riskProducts?.[bot.instrumentId];
                if(!terms||symbols.get(bot.instrumentId)!==bot.symbol||await store.netConfirmedLots(bot.id)!==0||
                    !rawResumeIdentityComplete(journal.fills.map(f=>f.facts),"fill",binding.venueUserId,symbols))return false;
                receiptIds.push(...journal.fills.map(f=>f.venueId));
                const result=evaluateDailyLoss({journal,product:bot.instrumentId,venueUserId:binding.venueUserId,terms,
                  currentSize:0,mark:null,entryPrice:null,maxLoss:bot.maxDailyLoss,now:Date.parse(observedAt),micros:fillMicros});
                if(!result.flatGenesis){
                  if(result.historyStart===null||!verifiedResumeSnapshot(snapshot,binding.venueUserId)?.fillHistoryComplete)return false;
                  const group=byProduct.get(bot.instrumentId)??[];
                  // Every local abort/no-fill rejection was already proved by
                  // the individual replay, not inferred from venue absence.
                  group.push({start:result.historyStart,journal:{...journal,intents:journal.intents.filter(i=>
                    i.state==="observed_filled"||i.state==="observed_canceled")}});
                  byProduct.set(bot.instrumentId,group);
                }
              }
              if(!uniqueDisplayFillIds(receiptIds))return false;
              for(const [product,group] of byProduct){
                // Treat sequential bots' known receipts as one account-level
                // set, while retaining the separately proved zero per bot.
                // Unmatched or duplicate venue fills since the earliest
                // proved genesis still block credential deletion.
                group.sort((a,b)=>a.start-b.start);
                const combined={intents:group.flatMap(g=>g.journal.intents),fills:group.flatMap(g=>g.journal.fills)};
                if(!verifyBotHistory(combined,product,snapshot.fills,fillMicros,Date.parse(observedAt)))return false;
              }
              return freshAdmission()&&qualified();
            }catch{return false;}
          });
          if(!saved)throw reject();
          return emptyStatus("disconnected");
        },binding.venueUserId));
        void hints.invalidate(scope);
        return response;
      }catch(error){
        if(error instanceof TestnetDeploymentDrainError)throw gate();
        throw error;
      }
    },

    async performance(scope:TestnetScope,includeEvidence=false) {
      const watermark=await store.watermark(scope);
      const acct=await store.getBroker(scope),snapshot=acct?.snapshot;
      const bots=await store.listBots(scope);
      const blank=(reason:"snapshot_unavailable"|"incomplete_journal"="snapshot_unavailable")=>({
        mode:"TESTNET" as const,observedAt:null,account:{state:"unavailable" as const,byCurrency:[] as AccountPerformance[]},
        historicalRealized:{value:null,reason:"historical_account_evidence_unavailable" as const},
        bots:bots.map(b=>noBot(b.id,String(b.revision),reason))
      });
      if(!acct?.venueUserId||acct.state!=="connected"||acct.lastError||snapshot?.lastError||!snapshotFresh(snapshot)||
        acct.tenantId!==scope.tenantId||acct.memberId!==scope.memberId||acct.lastVerifiedAt!==snapshot?.lastVerifiedAt||
        snapshot?.sync?.riskVenueUserId!==acct.venueUserId||!snapshot.sync.performance)return blank();
      const accountProof=verifiedAccountPnl(snapshot,acct.venueUserId);
      if(!accountProof)return blank();
      const allBots=await store.listBots(scope,"all");
      if(bots.some(b=>!allBots.some(a=>a.id===b.id&&a.revision===b.revision)))return blank();
      const account=accountProof.account;
      const completeDisplayHistory=accountProof.fillHistoryComplete&&verifiedResumeSnapshot(snapshot,acct.venueUserId)?.fillHistoryComplete===true;
      // Bounded, sequential read-only journal work; avoid a DB burst on other
      // API and risk workloads. Large workspaces remain explicitly unavailable.
      const results:BotPerformance[]=[];
      const limit=32;
      for(const b of bots.slice(0,limit)){
        try{
          if(await store.hasDisposition(b.id)||await store.isQuarantined(b.id))throw Error("unavailable");
          const journal=await store.dailyLossJournal(b);
          const positions=snapshot.positions.filter(p=>p.productId===b.instrumentId);
          const exclusive=allBots.filter(x=>x.instrumentId===b.instrumentId).length===1&&positions.length===1&&
            !snapshot.orders.some(o=>o.productId===b.instrumentId);
          results.push(botPerformance({id:b.id,revision:String(b.revision),product:b.instrumentId,symbol:b.symbol,
            terms:qualifiedBotDisplayTerms(snapshot,b.instrumentId,b.symbol),venueUserId:acct.venueUserId,now:Date.parse(snapshot.lastVerifiedAt!),journal,
            position:accountProof.qualifiedPositions.includes(b.instrumentId)?positions[0]??null:null,exclusive,
            historyVerified:completeDisplayHistory&&verifyBotHistory(journal,b.instrumentId,snapshot.fills,fillMicros,Date.parse(snapshot.lastVerifiedAt!)),micros:fillMicros}));
        }catch{results.push(noBot(b.id,String(b.revision),"incomplete_journal"));}
      }
      results.push(...bots.slice(limit).map(b=>noBot(b.id,String(b.revision),"incomplete_journal")));
      const latest=await store.getBroker(scope);
      if((await store.watermark(scope))!==watermark||latest?.generation!==acct.generation||latest.venueUserId!==acct.venueUserId||
         latest.lastVerifiedAt!==acct.lastVerifiedAt||latest.tenantId!==scope.tenantId||latest.memberId!==scope.memberId||
         latest.lastVerifiedAt!==latest.snapshot?.lastVerifiedAt||latest.state!=="connected"||latest.lastError||!snapshotFresh(snapshot)||
         verifiedAccountPnl(latest.snapshot,acct.venueUserId)?.digest!==accountProof.digest)return blank();
      const latestBots=await store.listBots(scope,"all"),latestActive=await store.listBots(scope);
      const sameBots=(a:StoredBotRecord[],b:StoredBotRecord[])=>a.length===b.length&&a.every(x=>b.some(y=>x.id===y.id&&x.revision===y.revision));
      if(!sameBots(latestBots,allBots)||!sameBots(latestActive,bots))return blank();
      for(let i=0;i<results.length&&i<limit;i++){
        const item=results[i]!;
        if(await store.hasDisposition(item.id)||await store.isQuarantined(item.id))results[i]=noBot(item.id,item.revision,"incomplete_journal");
      }
      if((await store.watermark(scope))!==watermark||!snapshotFresh(snapshot))return blank();
      // Emit independent presentation markers only after all final scope, cut,
      // watermark and bot-revision checks succeed; never on a blank response.
      const markedBots=includeEvidence?results.map(item=>
        [item.realized,item.unrealized,item.fees].some(v=>v.reason==="available"&&v.value!==null)
          ?{...item,pnlEvidence:{revision:botPnlRevision,observedAt:accountProof.observedAt}}:item):results;
      return {mode:"TESTNET" as const,observedAt:snapshot.lastVerifiedAt,account,
        ...(includeEvidence&&account.state!=="unverified_currency"&&completeDisplayHistory&&accountProof.history?.summary?{closedPositions:accountProof.history.summary}:{}),
        ...(includeEvidence?{accountPnlEvidence:{revision:accountPnlRevision,observedAt:accountProof.observedAt}}:{}),
        historicalRealized:{value:null,reason:"historical_account_evidence_unavailable" as const},bots:markedBots};
    },

    async board(scope: TestnetScope): Promise<TestnetBotBoard> {
      return buildBoard(scope);
    },

    async resumePreview(scope:TestnetScope,id:string,identity:ResumeIdentity){
      if(!validResumeIdentity(identity))throw new TestnetError(403,"Session authority required.");
      const existing=await store.getBot(scope,id);
      if(!existing)throw new TestnetError(404,"Bot not found.");
      const pinned=await store.getBroker(scope);
      return store.withLock(scope,existing.instrumentId,async()=>{
        const bot=await store.getBot(scope,id),account=await store.getBroker(scope);
        if(!bot)throw new TestnetError(404,"Bot not found.");
        if(account?.generation!==pinned?.generation||account?.venueUserId!==pinned?.venueUserId)
          throw new TestnetError(409,"TESTNET account changed. Refresh before preview.");
        return evaluateResume({store,scope,bot,account,identity,key:aesKey,now,fresh:snapshotFresh,micros:fillMicros,
          armed:env.TA_TESTNET_ARMED==="1",move:protectionMove});
      },pinned?.venueUserId??undefined);
    },

    async command(scope: TestnetScope, cmd: TestnetBotCommand, requestKey?: string, identity?:ResumeIdentity,fence?:BotCommandFence): Promise<BotCommandResult> {
      // Only keyed create/start admission can use the prepare-then-current
      // authority path. Existing direct fixtures, resume and other controls
      // retain their prior semantics; no unfenced fallback for this path.
      if(fence&&(!requestKey||(cmd.action!=="create"&&cmd.action!=="start")))
        throw new TestnetError(403,"Session authority required.");
      let expected:StoredBrokerRecord|null|undefined;
      const prepare=async()=>{
        if(cmd.action==="create"||cmd.action==="start"||cmd.action==="resume"){
          expected=await store.getBroker(scope);
          if(cmd.action==="resume"){
            const bot=await store.getBot(scope,cmd.id);
            if(!bot)throw new TestnetError(404,"Bot not found.");
            if(bot.stopPending||bot.state==="emergency_stopped")throw new TestnetError(409,"Emergency-stopped bots cannot be restarted.");
            // A confirmation must consume the still-current preview, not
            // silently refresh it into a different evidence set.
            if(!expected?.venueUserId||!snapshotFresh(expected.snapshot))throw new TestnetError(409,"Refresh TESTNET and review a new reconciliation preview.","testnet_resume_refresh_required");
            if(!validResumeIdentity(identity)||!cmd.reconciliationProof)throw new TestnetError(409,"Resume with reconciliation preview required.","testnet_resume_preview_required");
          }else if(!expected?.venueUserId||!snapshotFresh(await synchronize(scope)))throw new TestnetError(422,"Fresh TESTNET snapshot required.");
        }
      };
      const apply=async()=>{
      const acct = await store.getBroker(scope);

      if (cmd.action === "create") {
        if (!acct || acct.state !== "connected" || !acct.snapshot || !snapshotFresh(acct.snapshot)) {
          throw new TestnetError(422, "Connect and verify Delta Exchange India TESTNET before creating bots.");
        }
        const instrument = acct.snapshot.instruments.find((i) => i.id === cmd.instrumentId || i.symbol === cmd.instrumentId);
        if (!instrument) throw new TestnetError(422, "Selected instrument is not qualified on Delta TESTNET.");
        if(await store.instrumentBlocked(scope,instrument.id,instrument.symbol))throw new TestnetError(409,"Instrument quarantined.");
        if (!STRATEGIES.some((s) => s.id === cmd.strategyId)) throw new TestnetError(422, "Unsupported strategy.");
        if (!FRAMES.includes(cmd.frame)) throw new TestnetError(422, "Unsupported timeframe.");

        const posSize = parsePositiveInteger(cmd.positionSize, 1000);
        const maxPos = parsePositiveInteger(cmd.maxPositionSize, 10000);
        let maxLoss:ReturnType<typeof dailyLossLimit>|null=null;
        try{maxLoss=dailyLossLimit(cmd.maxDailyLoss);}catch{/* same invalid-risk response below */}
        const sl = parsePositiveDecimal(cmd.stopLossPct, 100);
        const tp = parsePositiveDecimal(cmd.takeProfitPct, 1000);
        const lev = cmd.leverage ? parsePositiveDecimal(cmd.leverage, 100) : 1;
        const maxLev = instrument.maxLeverage ? Number(instrument.maxLeverage) : 100;
        if (!posSize || !maxPos || posSize > maxPos || !maxLoss || !sl || !tp || !lev || lev > maxLev) {
          throw new TestnetError(422, "Invalid contract quantity, leverage, or risk parameters.");
        }

        const bot: StoredBotRecord = {
          id: randomUUID(),
          tenantId: scope.tenantId,
          memberId: scope.memberId,
          revision: 1,
          state: "stopped",
          instrumentId: instrument.id,
          symbol: instrument.symbol,
          strategyId: cmd.strategyId,
          frame: cmd.frame,
          positionSize: String(posSize),
          maxPositionSize: String(maxPos),
          maxDailyLoss: cmd.maxDailyLoss,
          stopLossPct: cmd.stopLossPct,
          takeProfitPct: cmd.takeProfitPct,
          leverage: cmd.leverage ?? "1",
          cumulativeLoss: "0",
          lastSignal: null,
          lastError: null,
        };
        if(!freshAdmission())throw new TestnetError(409,"Deployment maintenance is holding new TESTNET strategies. Retry after the release.");
        try{await store.insertBot(bot);}
        catch(error){if(error instanceof TestnetDeploymentDrainError)throw new TestnetError(409,"Deployment maintenance is holding new TESTNET strategies. Retry after the release.");throw error;}
        await store.appendActivity(bot.id, scope, "created", `Configured ${instrument.symbol} (${cmd.strategyId})`);
        return { bot: await toReport(bot, acct.snapshot), board: await buildBoard(scope) };
      }

      if (cmd.action === "emergency_stop") {
        let written:number;
        try{written=await store.requestStop(scope,cmd.id);}
        catch(error){
          if(error instanceof TestnetStopDisconnectedError)throw new TestnetError(409,"TESTNET account disconnected. Verify protection and any orders directly at the broker.");
          throw error;
        }
        if (cmd.id && !written) throw new TestnetError(404,"Bot not found.");
        const bot = cmd.id ? await store.getBot(scope,cmd.id) : null;
        return {bot:bot ? await toReport(bot,acct?.snapshot) : null,board:await buildBoard(scope)};
      }

      const existing = await store.getBot(scope, cmd.id);
      if (!existing) throw new TestnetError(404, "Bot not found.");

      const updated = await store.withLock(scope, existing.instrumentId, async () => {
        const bot = await store.getBot(scope, cmd.id);
        if (!bot) throw new TestnetError(404, "Bot not found.");
        if (String(bot.revision) !== cmd.revision) throw new TestnetError(409, "Bot revision conflict.");

        if (bot.stopPending || bot.state === "emergency_stopped")
          throw new TestnetError(409,"Emergency-stopped bots cannot be restarted.");
        let admission:{generation:string;venueUserId:string;observedAt:string}|undefined;
        if (cmd.action === "start" || cmd.action === "resume") {
          if(!await entryAdmission())
            throw new TestnetError(409,"Deployment maintenance is holding new TESTNET entries. Retry after the release.");
          const current = await store.getBroker(scope);
          if(await store.isQuarantined(bot.id)||await store.instrumentBlocked(scope,bot.instrumentId,bot.symbol)||await store.hasDisposition(bot.id))throw new TestnetError(409,"Historical attribution quarantined. Restart prohibited.");
          if (!current?.venueUserId || current.generation!==expected?.generation || current.venueUserId!==expected?.venueUserId || current.state !== "connected" || !snapshotFresh(current.snapshot) || !current.snapshot?.instruments.some(i=>i.id===bot.instrumentId&&i.symbol===bot.symbol)) {
            throw new TestnetError(422, "Connected Delta Exchange India TESTNET broker required.");
          }
          const plan=await evaluateResume({store,scope,bot,account:current,identity,key:aesKey,now,fresh:snapshotFresh,
            micros:fillMicros,armed:env.TA_TESTNET_ARMED==="1",move:protectionMove});
          if(plan.blockers.includes("peer_active"))throw new TestnetError(409,"Only one active TESTNET bot per account and instrument is permitted.");
          if(cmd.action==="start"&&plan.previouslyRun)throw new TestnetError(409,"Resume with reconciliation required for a previously used bot.","testnet_resume_preview_required");
          if(plan.action!==cmd.action||plan.blockers.length)throw new TestnetError(409,"Reconciliation required: "+(plan.blockers[0]??"invalid lifecycle transition"),"testnet_reconciliation_required");
          if(cmd.action==="resume"){
            const supplied=Buffer.from(cmd.reconciliationProof??""),expectedProof=Buffer.from(plan.proof??"");
            if(!expectedProof.length||supplied.length!==expectedProof.length||!timingSafeEqual(supplied,expectedProof))
              throw new TestnetError(409,"Reconciliation preview changed. Refresh and review before resuming.","testnet_resume_preview_changed");
          }
          if(!current.lastVerifiedAt)throw new TestnetError(409,"Reconciliation observation unavailable.");
          admission={generation:current.generation,venueUserId:current.venueUserId,observedAt:current.lastVerifiedAt};
          bot.state = "running";
          bot.lastError = null;
        } else if (cmd.action === "pause") {
          bot.state = "paused";
        } else if (cmd.action === "stop") {
          bot.state = "stopped";
        }
        bot.revision += 1;
        if(admission&&!freshAdmission())throw new TestnetError(409,"Deployment maintenance is holding new TESTNET entries. Retry after the release.");
        const ok = await store.updateBot(bot, Number(cmd.revision),admission);
        if (!ok) throw new TestnetError(409, admission?"Bot, account or entry admission changed. Refresh before retrying.":"Bot revision conflict.");
        await store.appendActivity(bot.id, scope, cmd.action, `Bot ${cmd.action} in TESTNET mode.`);
        return bot;
      },cmd.action==="start"||cmd.action==="resume"?expected?.venueUserId??undefined:undefined);

      return { bot: await toReport(updated, acct?.snapshot), board: await buildBoard(scope) };
      };
      const commit=async()=>{
        if(cmd.action!=="create"||!expected?.venueUserId)return apply();
        const pinned=expected;
        return store.withLock(scope,"admission",async()=>{
          const current=await store.getBroker(scope);
          if(current?.generation!==pinned.generation||current.venueUserId!==pinned.venueUserId||
             current.state!=="connected"||!snapshotFresh(current.snapshot))
            throw new TestnetError(409,"TESTNET account changed. Refresh before retrying.");
          return apply();
        },expected.venueUserId);
      };
      if(requestKey){
        // Same-session retries may retrieve the committed receipt without
        // another mutation. A different session cannot replay an old review
        // decision even with the original idempotency key and proof.
        const fingerprint=createHash("sha256").update(canonical(cmd.action==="resume"?{cmd,identity}:cmd)).digest("hex");
        return store.withCommand(scope,requestKey,fingerprint,commit,prepare,fence);
      }
      await prepare();
      return commit();
    },

    async reconcileOnStartup(authorizeScope?: AuthorizeScopeFn): Promise<string[]> {
      if(role==="control")throw Error("testnet_execution_disarmed");
      const deferred:string[]=[];
      const scopes = await store.listAllConnectedScopes();
      for (const s of scopes) {
        const scope: TestnetScope = { tenantId: s.tenantId, memberId: s.memberId };
        const bots = await store.listBots(scope);
        for (const b of bots) {
          await store.withLock(scope, b.instrumentId, async () => {
            const [freshBot, account] = await Promise.all([store.getBot(scope,b.id),store.getBroker(scope)]);
            if (!freshBot || !account || account.generation !== s.generation || account.state !== "connected") return;
            if (!authorizeScope || !(await authorizeScope(scope))) {
              if (freshBot.state === "running") {
                freshBot.state = "paused";
                freshBot.revision += 1;
                freshBot.lastError = "Authorization revoked; halted on startup reconciliation.";
                await store.updateBot(freshBot);
                await store.appendActivity(freshBot.id, scope, "authorization_revoked", freshBot.lastError);
              }
              return;
            }
            if(await store.isQuarantined(freshBot.id))return;
            const unresolved = await store.listUnresolvedIntents(freshBot.id);
            if (!unresolved.length) return;
            const cred = unseal(scope, account.encryptedCredentials);
            for (const u of unresolved) {
              const settled = await reconcileIntent(scope, freshBot, u, cred,"reconcile",deferred);
              if (settled.kind!=="settled" && freshBot.state === "running") {
                freshBot.state = "paused";
                freshBot.revision += 1;
                freshBot.lastError = settled.kind==="scope_mismatch"?"Paused on restart: unresolved intent scope mismatch.":`Paused on restart: unresolved order ${u.clientId}.`;
                await store.updateBot(freshBot);
                await store.appendActivity(freshBot.id, scope, "restart_reconcile_paused", freshBot.lastError);
              }
              if(settled.kind==="scope_mismatch")return;
            }
          }).catch(() => {});
        }
      }
      return deferred;
    },

    async tickAll(authorizeScope?: AuthorizeScopeFn): Promise<void> {
      if(role==="control")throw Error("testnet_execution_disarmed");
      const scopes = await store.listAllConnectedScopes().catch(error=>{streams.close();throw error;});
      streams.prune(scopes);
      let index=0;
      const processAccount=async(s:StoredBrokerRecord)=>{
        const scope: TestnetScope = { tenantId: s.tenantId, memberId: s.memberId };
        const allBots = await store.listBots(scope);
        const pending = allBots.filter(b => b.stopPending);
        if (pending.length && s.state==="connected") {
          for (const stop of pending) {
            if (now() - (lastTickByBot.get(stop.id) ?? 0) < 5000) continue;
            await store.withLock(scope,stop.instrumentId,async () => {
              const [bot,account] = await Promise.all([store.getBot(scope,stop.id),store.getBroker(scope)]);
              if (bot?.stopPending && account?.state === "connected" && account.generation === s.generation) {
                lastTickByBot.set(bot.id,now());
                await processStop(scope,bot,account,authorizeScope);
              }
            }).catch(() => {});
          }
        }
        const bots = allBots.filter(b => b.state === "running");

        if (!authorizeScope || !(await authorizeScope(scope))) {
          streams.release(s);
          for (const b of bots) {
            await store.withLock(scope,b.instrumentId,async () => {
              const fresh = await store.getBot(scope,b.id);
              if (fresh?.state !== "running") return;
              const revision = fresh.revision++;
              fresh.state = "paused";
              fresh.lastError = "Effective authorization revoked; unattended execution halted.";
              await store.updateBot(fresh,revision);
            }).catch(() => {});
          }
          return;
        }
        const sameHintScope=(record:StoredBrokerRecord|null|undefined)=>record?.tenantId===s.tenantId&&record.memberId===s.memberId&&record.venueUserId===s.venueUserId&&record.generation===s.generation&&record.state==="connected"&&!record.lastError;
        const dirty=streams.demand(s,()=>unseal(scope,s.encryptedCredentials),stagedAdmission?{
          current:freshAdmission,allow:async()=>freshAdmission()&&sameHintScope(await store.getBroker(scope))&&await authorizeScope(scope)&&sameHintScope(await store.getBroker(scope))&&freshAdmission()
        }:undefined);
        if(!dirty && !bots.length && s.snapshot && ((s.snapshot.sync?.retryAt??0)>now() ||
          (snapshotFresh(s.snapshot)&&now()-Date.parse(s.snapshot.lastVerifiedAt!)<10000)))return;
        const due=bots.some(b=>now()-(lastTickByBot.get(b.id)??0)>=Math.max(5000,(RESOLUTION_SECONDS[b.frame]??60)*250));
        const nextStatus=await synchronize(scope,due||dirty);
        const recovering=new Set<string>();
        if(!pending.length&&snapshotFresh(nextStatus)&&nextStatus.lastVerifiedAt!==s.lastVerifiedAt){
          // No dispatch from recovery. Re-read authority and intent under the canonical venue lock.
          for(const id of await store.recoveryBots(scope)){
            recovering.add(id);
            await store.withLock(scope,"recovery",async()=>{
              const account=await store.getBroker(scope),bot=await store.getBot(scope,id);
              if(!account||account.generation!==s.generation||account.venueUserId!==s.venueUserId||
                account.state!=="connected"||!snapshotFresh(account.snapshot)||!bot||bot.stopPending||
                await store.isQuarantined(id)||await store.hasDisposition(id)||!await authorizeScope(scope))return;
              const intent=(await store.listUnresolvedIntents(id))[0];
              if(intent)await reconcileIntent(scope,bot,intent,unseal(scope,account.encryptedCredentials));
            },s.venueUserId!).catch(()=>{metrics.failures++;});
          }
        }
        if(!bots.length||pending.length||!snapshotFresh(nextStatus))return;
        const cred=unseal(scope,s.encryptedCredentials);
        for (const b of bots) {
          const flightKey = `${scope.tenantId}:${scope.memberId}:${b.instrumentId}`;
          if (recovering.has(b.id)||inFlight.has(flightKey)) continue;
          const intervalMs = Math.max(5000, (RESOLUTION_SECONDS[b.frame] ?? 60) * 250);
          if (now() - (lastTickByBot.get(b.id) ?? 0) < intervalMs) continue;

          inFlight.add(flightKey);
          try {
            await store.withLock(scope, b.instrumentId, async () => {
              const fresh = await store.getBot(scope, b.id);
              if (!fresh || fresh.state !== "running") return;
              const latest=await store.getBroker(scope);
              if(latest?.generation!==s.generation||!snapshotFresh(latest.snapshot)||latest.lastVerifiedAt!==nextStatus.lastVerifiedAt)return;
              const allowed = async () => snapshotFresh(nextStatus) && await authorizeScope(scope) && await store.mayDispatch(scope,b.id,s.generation);
              if (!(await allowed())) return;
              lastTickByBot.set(fresh.id,now());
              await evaluateAndExecuteBot(scope,fresh,cred,nextStatus,allowed,s.generation,latest.venueUserId);
            });
          } catch {
            // Lock busy or transient error; keep scheduler resilient.
          } finally {
            inFlight.delete(flightKey);
          }
        }
      };
      async function lane(){
        while(index<scopes.length){
          const s=scopes[index++]!;
          await processAccount(s).catch(()=>{streams.release(s);metrics.failures++;});
        }
      }
      await Promise.all([lane(),lane()]);
    },
  };
}


// The compatibility export is retained for installed GET-only maintenance
// and mixed-version fixtures. Its historical armed/transport behavior is
// unchanged; it is NOT a separate authorized production owner.
export function createTestnetService(env:NodeJS.ProcessEnv,store:TestnetStore,transport:typeof fetch=fetch,now:()=>number=Date.now,listen?:Listen){
    return buildTestnetService("compatibility",env,store,transport,now,listen);
}
export function createTestnetControlService(env:NodeJS.ProcessEnv,store:TestnetStore,transport:typeof fetch=fetch,now:()=>number=Date.now,stagedAdmission?:StagedAdmissionEvidence){
    const s=buildTestnetService("control",env,store,transport,now,undefined,stagedAdmission);
    // Explicit allowlist: no engine/maintenance capability, even while the
    // shared configured armed state remains true for legitimate API controls.
    return Object.freeze({retirement:s.retirement,monitoring:s.monitoring,close:s.close,executionArmed:s.executionArmed,
        getStatus:s.getStatus,revealApiKey:s.revealApiKey,enroll:s.enroll,refresh:s.refresh,disconnect:s.disconnect,
        performance:s.performance,board:s.board,resumePreview:s.resumePreview,command:s.command});
}
export function createTestnetExecutionService(env:NodeJS.ProcessEnv,store:TestnetStore,transport:typeof fetch=fetch,now:()=>number=Date.now,listen?:Listen,stagedAdmission?:StagedAdmissionEvidence){
    const s=buildTestnetService("execution",env,store,transport,now,listen,stagedAdmission);
    return Object.freeze({reconcileOnStartup:s.reconcileOnStartup,tickAll:s.tickAll,metrics:s.metrics,close:s.close});
}
export type TestnetControlService=ReturnType<typeof createTestnetControlService>;
export type TestnetExecutionService=ReturnType<typeof createTestnetExecutionService>;
