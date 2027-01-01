// Unwired, simulation-only proof of cancel-confirm-reduce sequencing. The
// transition function cannot perform I/O, acquire an order capability, call
// a provider, or grant release admission. Its emitted decisions are only
// consumed by the disposable fixture ledger. No real execution adapter.
import {createHash} from "node:crypto";
import {canonical} from "../backtest/manifest.js";
import {decimal} from "../quantitative/decimal.js";
import {classifyOrderEvidence,type OrderScope,type CandidateIdentity,type OrderCandidate} from "./orderEvidence.js";
import {recoverOpenOrders,recoverReconciliation,sameOrderScope} from "./orderEvidenceCapture.js";
import {verifiedResumeSnapshot} from "./resume.js";
import {verifyBotHistory} from "./performance.js";
import {evaluateDailyLoss,type Journal} from "./dailyLoss.js";
import {fillMicros,protectionMove,type TestnetBrokerStatus} from "./service.js";
import type {StoredBotRecord} from "./store.js";

export const protectionEpisodeRevision="staged-testnet-protection.1" as const;
type Phase="latched"|"cancel_claimed"|"entry_terminal"|"close_claimed"|"complete"|"residual_requires_review";
type Direction="buy"|"sell";
type Close={clientId:string;side:Direction;lots:string;claimedAt:string};
type Receipt={id:string;digest:string};
export type StagedProductPositionProof={revision:"staged-product-position.1";scope:OrderScope;product:string;
  interval:{started:number;ended:number};size:string;entryPrice:string|null;digest:string};
export type ProtectionEpisode={revision:typeof protectionEpisodeRevision;id:string;scope:OrderScope;botId:string;
  botRevision:number;product:string;symbol:string;entryClientId:string;entryVenueId:string;
  entrySide:Direction;entryLots:string;breachAt:string;breachLots:string;breachEntry:string;breachMark:string;stopLossPct:string;breachDigest:string;
  phase:Phase;version:number;close:Close|null;lastObservedAt:string;entryReceipts:Receipt[];closeReceipts:Receipt[];entryTerminalDigest:string|null};
export type StageCut={scope:OrderScope;authenticatedScope:OrderScope;bot:StoredBotRecord;
  snapshot:TestnetBrokerStatus;accountStamp:string;accountConnected:boolean;accountError:boolean;
  productPosition?:StagedProductPositionProof;
  journal:Journal;index:{tenantId:string;memberId:string;botId:string;product:string;clientId:string;state:string}[];
  // Independent fixture-owned canonical authority, policy and peer fences.
  // These facts do not grant an actual trading capability.
  authorized:boolean;ownerCurrent:boolean;policyAuthorized:boolean;gateOpen:boolean;quotaAdmitted:boolean;peerExists:boolean;
  now:number};
type Decision={kind:"wait";reason:"unverified"|"authority"|"gate"|"quota"|"already_claimed"|"residual"}|
  {kind:"advance";episode:ProtectionEpisode;simulatedEffect:{kind:"cancel";venueOrderId:string}|{kind:"reduce_only";clientId:string;side:Direction;lots:string}|null};
const wait=(reason:Extract<Decision,{kind:"wait"}>["reason"]):Decision=>({kind:"wait",reason});
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const client=/^[a-f0-9]{32}$/;
const integer=/^-?(0|[1-9]\d{0,14})$/;
const positive=(v:unknown):v is string=>typeof v==="string"&&/^(0|[1-9]\d{0,19})(\.\d{1,18})?$/.test(v)&&decimal(v)>0n;
const validFill=(v:string)=>/^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(v);
type Classified=Extract<ReturnType<typeof classifyOrderEvidence>,{kind:"classified"}>["orders"][number];
type Qualified={orders:readonly Classified[];lots:bigint;position:TestnetBrokerStatus["positions"][number]|undefined};
function need(v:unknown):asserts v{if(!v)throw Error("unverified");}
const hash=(v:unknown)=>createHash("sha256").update(canonical(v)).digest("hex");
// Pure mock of an independently authenticated exact-product GET response.
// The response schema need not echo owner/product; the trusted fixture
// binds the exact signed request's scope and product. Explicit contradictory
// identifiers are never ignored. No network or signing capability here.
export function captureStagedProductPosition(scope:OrderScope,product:string,interval:{started:number;ended:number},raw:unknown):StagedProductPositionProof|null{
  try{
    need(sameOrderScope(scope,scope)&&/^[1-9]\d{0,14}$/.test(product)&&
      Number.isSafeInteger(interval.started)&&Number.isSafeInteger(interval.ended)&&
      interval.started>0&&interval.ended>=interval.started&&interval.ended-interval.started<15000&&
      raw&&typeof raw==="object"&&!Array.isArray(raw));
    const r=raw as Record<string,unknown>;
    need(typeof r.size==="string"&&integer.test(r.size)&&r.size!=="-0"&&
      (!Object.hasOwn(r,"user_id")||r.user_id===scope.venueUserId)&&
      (!Object.hasOwn(r,"product_id")||r.product_id===product));
    const lots=BigInt(r.size);
    need(lots===0n?(r.entry_price===null||r.entry_price==="0"):positive(r.entry_price));
    const body={revision:"staged-product-position.1" as const,scope:{tenantId:scope.tenantId,memberId:scope.memberId,venueUserId:scope.venueUserId,generation:scope.generation},product,
      interval:{started:interval.started,ended:interval.ended},size:r.size,entryPrice:r.entry_price as string|null};
    return {...body,digest:hash(body)};
  }catch{return null;}
}
function corroboratesProductPosition(c:StageCut,q:Qualified){
  try{
    const p=c.productPosition;
    need(p&&sameOrderScope(p.scope,c.scope)&&p.product===c.bot.instrumentId&&
      p.interval.started>Date.parse(c.accountStamp)&&p.interval.ended<=c.now&&
      c.now-p.interval.started<15000);
    const confirmed=captureStagedProductPosition(p.scope,p.product,p.interval,{size:p.size,entry_price:p.entryPrice});
    need(confirmed&&canonical(confirmed)===canonical(p)&&BigInt(p.size)===q.lots&&
      (q.lots===0n||!!q.position&&positive(q.position.entryPrice)&&positive(p.entryPrice)&&
        decimal(p.entryPrice)===decimal(q.position.entryPrice)));
    return true;
  }catch{return false;}
}
function receipts(journal:Journal,id:string):Receipt[]{
  return journal.fills.filter(f=>f.clientId===id).map(f=>({id:f.venueId,digest:hash(f.facts)})).sort((a,b)=>a.id.localeCompare(b.id));
}
function preserves(before:Receipt[],after:Receipt[]){
  return Array.isArray(before)&&new Set(before.map(f=>f.id)).size===before.length&&
    before.every(f=>after.some(x=>x.id===f.id&&x.digest===f.digest));
}
function terminalDigest(c:StageCut,o:Classified){
  const i=c.journal.intents.find(i=>i.clientId===o.clientId)!;
  const last=i.observed as {rawState?:unknown;remaining?:unknown;venueId?:unknown};
  return hash({clientId:o.clientId,venueOrderId:o.venueOrderId,state:i.state,terms:i.terms,
    rawState:last.rawState,remaining:last.remaining,receipts:receipts(c.journal,o.clientId)});
}
function qualify(c:StageCut):Qualified{
  const {scope,bot,snapshot,journal,now}=c,asOf=Date.parse(c.accountStamp);
  need(sameOrderScope(scope,c.authenticatedScope)&&c.accountConnected===true&&c.accountError===false&&
    bot.tenantId===scope.tenantId&&bot.memberId===scope.memberId&&uuid.test(bot.id)&&
    bot.state==="running"&&!bot.stopPending&&c.peerExists===false&&Number.isSafeInteger(bot.revision)&&
    snapshot.state==="connected"&&!snapshot.lastError&&snapshot.enrolled&&snapshot.provider==="delta-india"&&
    snapshot.environment==="india-testnet"&&snapshot.mode==="TESTNET"&&snapshot.lastVerifiedAt===c.accountStamp&&
    snapshot.sync?.riskVenueUserId===scope.venueUserId&&verifiedResumeSnapshot(snapshot,scope.venueUserId)?.fillHistoryComplete&&
    !!snapshot.sync.riskProducts?.[bot.instrumentId]&&Number.isSafeInteger(now)&&Number.isSafeInteger(asOf)&&now>=asOf&&now-asOf<15000&&
    snapshot.instruments.filter(p=>p.id===bot.instrumentId&&p.symbol===bot.symbol).length===1&&
    journal.intents.length>=1&&journal.intents.length<=2&&journal.fills.length<1000&&
    c.index.length===journal.intents.length&&new Set(c.index.map(i=>i.clientId)).size===c.index.length&&
    journal.fills.every(f=>validFill(f.venueId))&&new Set(journal.fills.map(f=>f.venueId.replaceAll("-",""))).size===journal.fills.length);
  const open=recoverOpenOrders(snapshot.sync.orderEvidence,scope,c.accountStamp,
    {positions:snapshot.positions,orders:snapshot.orders,fills:snapshot.fills},now);
  need(open&&snapshot.orders.length===open.orders.length&&snapshot.orders.every(p=>
    p.symbol===bot.symbol&&open.orders.some(o=>o.id===p.id&&o.product_id===p.productId&&o.side===p.side&&
      o.size===p.size&&o.unfilled_size===p.remaining&&o.state===p.state&&o.reduce_only===p.reduceOnly)));
  const candidates:OrderCandidate[]=[],expectedCandidates:CandidateIdentity[]=[];
  for(const i of journal.intents){
    need(c.index.some(r=>r.tenantId===scope.tenantId&&r.memberId===scope.memberId&&r.botId===bot.id&&r.product===bot.instrumentId&&r.clientId===i.clientId&&r.state===i.state));
    const identity={...scope,botId:bot.id,product:bot.instrumentId,clientId:i.clientId};
    const fills=journal.fills.filter(f=>f.clientId===i.clientId);
    const capture=recoverReconciliation((i.observed as {orderEvidence?:unknown}|null)?.orderEvidence,identity,fills.map(f=>f.facts),open,now);
    need(capture);
    expectedCandidates.push(identity);candidates.push({scope,botId:bot.id,product:bot.instrumentId,intent:i,journalFills:fills,...capture});
  }
  need(journal.fills.every(f=>journal.intents.some(i=>i.clientId===f.clientId)));
  const evidence=classifyOrderEvidence({scope,authenticatedScope:c.authenticatedScope,asOf,now,completeOpenOrders:true,
    completeCandidates:true,completeFills:true,openOrders:open.orders,candidates,expectedCandidates});
  need(evidence.kind==="classified");
  // This first slice handles one flat-genesis entry and at most one exit,
  // no other account history/peer orders. Complete projected receipt history
  // and exact raw reconciliation independently corroborate the cut.
  need(verifyBotHistory(journal,bot.instrumentId,snapshot.fills,fillMicros,asOf));
  const pos=snapshot.positions.filter(p=>p.productId===bot.instrumentId);
  need(pos.length<=1&&(!pos[0]||pos[0].symbol===bot.symbol&&integer.test(pos[0].size))&&
    snapshot.positions.every(p=>p.productId===bot.instrumentId||integer.test(p.size)&&BigInt(p.size)===0n));
  const position=pos[0],lots=BigInt(position?.size??"0");
  const orders=evidence.orders;
  let expected=0n;
  for(const o of orders)expected+=(o.side==="buy"?1n:-1n)*(BigInt(o.size)-BigInt(o.remaining));
  need(expected===lots);
  const entry=orders[0]!;
  need(!entry.reduceOnly&&(journal.intents[0]!.submitting as {riskBasis?:{flatGenesis?:boolean}})?.riskBasis?.flatGenesis===true);
  if(lots!==0n){
    need(position&&positive(position.entryPrice)&&positive(position.markPrice));
    const entryFills=journal.fills.filter(f=>f.clientId===entry.clientId);
    const weighted=entryFills.reduce((n,f)=>{const r=f.facts as {size:string;price:string};return n+BigInt(r.size)*decimal(r.price);},0n);
    // This slice disallows crossing/reversal and requires exact entry basis.
    need(weighted===(BigInt(entry.size)-BigInt(entry.remaining))*decimal(position.entryPrice));
    need((entry.side==="buy"&&lots>0n)||(entry.side==="sell"&&lots<0n));
  }
  if(orders.every(o=>o.kind==="terminal")){
    // Independently validate terminal fill quantities, exact immutable cost
    // basis and no unsupported accounting claims. Never infer flat from ACK.
    evaluateDailyLoss({journal,product:bot.instrumentId,venueUserId:scope.venueUserId,terms:snapshot.sync.riskProducts![bot.instrumentId]!,
      currentSize:Number(lots),mark:position?.markPrice??null,entryPrice:position?.entryPrice??null,
      maxLoss:bot.maxDailyLoss,now:asOf,micros:fillMicros});
  }
  return {orders,lots,position};
}
function fence(c:StageCut){
  return c.authorized===true&&c.ownerCurrent===true&&c.policyAuthorized===true;
}
// Only a proven working opening order with attributable nonzero partial fill
// and breached configured SL may create a durable episode. No side effect.
export function latchStagedProtection(c:StageCut,episodeId:string):ProtectionEpisode|null{
  try{
    need(fence(c)&&c.gateOpen===true&&uuid.test(episodeId));
    const q=qualify(c),order=q.orders[0]!,position=q.position;
    need(q.orders.length===1&&order.kind==="attributed_working"&&!order.reduceOnly&&q.lots!==0n&&
      BigInt(order.remaining)>0n&&position&&positive(position.entryPrice)&&positive(position.markPrice)&&positive(c.bot.stopLossPct));
    need(protectionMove(Number(position.entryPrice),Number(position.markPrice),Number(q.lots))<=-Number(c.bot.stopLossPct));
    return {revision:protectionEpisodeRevision,id:episodeId,scope:structuredClone(c.scope),botId:c.bot.id,botRevision:c.bot.revision,
      product:c.bot.instrumentId,symbol:c.bot.symbol,entryClientId:order.clientId,entryVenueId:order.venueOrderId,
      entrySide:order.side,entryLots:order.size,breachAt:c.accountStamp,breachLots:String(q.lots),
      breachEntry:position.entryPrice,breachMark:position.markPrice,stopLossPct:c.bot.stopLossPct,
      breachDigest:hash({scope:c.scope,botId:c.bot.id,botRevision:c.bot.revision,
        stopLossPct:c.bot.stopLossPct,stamp:c.accountStamp,snapshot:c.snapshot,journal:c.journal,index:c.index}),
      phase:"latched",version:1,close:null,lastObservedAt:c.accountStamp,entryReceipts:receipts(c.journal,order.clientId),
      closeReceipts:[],entryTerminalDigest:null};
  }catch{return null;}
}
function advance(e:ProtectionEpisode,phase:Phase,effect:Extract<Decision,{kind:"advance"}>["simulatedEffect"],
  observed:Pick<ProtectionEpisode,"entryReceipts"|"closeReceipts"|"entryTerminalDigest"|"lastObservedAt">,close=e.close):Decision{
  return {kind:"advance",episode:{...structuredClone(e),...structuredClone(observed),phase,version:e.version+1,close},simulatedEffect:effect};
}
// Pure transition. The disposable ledger CAS must durably commit each claim
// before its fake transport sees the effect. On lost acknowledgement or
// process restart, claimed never emits the operation again. A crash BEFORE a
// claim can retry evidence; a crash AFTER claim needs GET-based resolution.
export function decideStagedProtection(e:ProtectionEpisode,c:StageCut,closeClientId:string):Decision{
  try{
    if(!fence(c))return wait("authority");
    if(c.gateOpen!==true)return wait("gate");
    need(e.revision===protectionEpisodeRevision&&uuid.test(e.id)&&/^[a-f0-9]{64}$/.test(e.breachDigest)&&sameOrderScope(e.scope,c.scope)&&
      e.botId===c.bot.id&&e.botRevision===c.bot.revision&&e.product===c.bot.instrumentId&&e.symbol===c.bot.symbol&&
      e.stopLossPct===c.bot.stopLossPct&&positive(e.stopLossPct)&&Number.isSafeInteger(e.version)&&e.version>0&&e.version<Number.MAX_SAFE_INTEGER&&
      Date.parse(c.accountStamp)>=Date.parse(e.lastObservedAt)&&Date.parse(e.lastObservedAt)>=Date.parse(e.breachAt)&&positive(e.breachEntry)&&positive(e.breachMark)&&
      integer.test(e.breachLots)&&BigInt(e.breachLots)!==0n&&/^[1-9]\d{0,14}$/.test(e.entryLots)&&
      (e.entrySide==="buy"?BigInt(e.breachLots)>0n&&BigInt(e.breachLots)<BigInt(e.entryLots):e.entrySide==="sell"&&BigInt(e.breachLots)<0n&&-BigInt(e.breachLots)<BigInt(e.entryLots))&&
      protectionMove(Number(e.breachEntry),Number(e.breachMark),Number(e.breachLots))<=-Number(e.stopLossPct));
    if(e.phase==="complete"||e.phase==="residual_requires_review")return wait("residual");
    const q=qualify(c),entry=q.orders[0]!;
    need(entry.clientId===e.entryClientId&&entry.venueOrderId===e.entryVenueId&&entry.side===e.entrySide&&entry.size===e.entryLots);
    const entryReceipts=receipts(c.journal,entry.clientId),closeReceipts=e.close?receipts(c.journal,e.close.clientId):[];
    need(preserves(e.entryReceipts,entryReceipts)&&preserves(e.closeReceipts,closeReceipts));
    const entryTerminalDigest=entry.kind==="terminal"?terminalDigest(c,entry):null;
    need(e.entryTerminalDigest===null||e.entryTerminalDigest===entryTerminalDigest);
    if(e.phase==="entry_terminal"||e.phase==="close_claimed")need(e.entryTerminalDigest!==null);
    const observed={entryReceipts,closeReceipts,entryTerminalDigest,lastObservedAt:c.accountStamp};
    const newReceipts=entryReceipts.length>e.entryReceipts.length||closeReceipts.length>e.closeReceipts.length;
    const observeOrWait=():Decision=>newReceipts?advance(e,e.phase,null,observed):wait("already_claimed");
    // Latch stays in force even if the mark has subsequently recovered.
    if(e.phase==="latched"){
      need(q.orders.length===1&&e.close===null);
      if(entry.kind==="terminal")return advance(e,"entry_terminal",null,observed);
      if(c.quotaAdmitted!==true)return wait("quota");
      return advance(e,"cancel_claimed",{kind:"cancel",venueOrderId:e.entryVenueId},observed);
    }
    if(e.phase==="cancel_claimed"){
      need(q.orders.length===1&&e.close===null);
      if(entry.kind!=="terminal")return observeOrWait();
      return advance(e,"entry_terminal",null,observed);
    }
    if(e.phase==="entry_terminal"){
      need(q.orders.length===1&&entry.kind==="terminal"&&e.close===null);
      // The venue's margined positions can lag despite a successful GET.
      // Require a genuinely later complete account observation (including
      // the start of its independent capture) to corroborate the terminal
      // fill-derived residual before a simulated close or flat conclusion.
      if(Date.parse(c.accountStamp)<=Date.parse(e.lastObservedAt)||
        !c.snapshot.sync?.orderEvidence||c.snapshot.sync.orderEvidence.interval.started<=Date.parse(e.lastObservedAt)||
        !corroboratesProductPosition(c,q))return wait("unverified");
      if(q.lots===0n)return advance(e,"complete",null,observed);
      if(c.quotaAdmitted!==true)return wait("quota");
      need(client.test(closeClientId)&&closeClientId!==e.entryClientId);
      const close:Close={clientId:closeClientId,side:q.lots>0n?"sell":"buy",lots:String(q.lots>0n?q.lots:-q.lots),claimedAt:c.accountStamp};
      return advance(e,"close_claimed",{kind:"reduce_only",clientId:close.clientId,side:close.side,lots:close.lots},observed,close);
    }
    need(e.phase==="close_claimed"&&e.close&&client.test(e.close.clientId)&&entry.kind==="terminal");
    // No exact receipt (including lost ACK) cannot establish absence.
    if(q.orders.length===1)return observeOrWait();
    const exit=q.orders[1]!;
    need(exit.clientId===e.close.clientId&&exit.reduceOnly&&exit.side===e.close.side&&exit.size===e.close.lots&&
      Number((c.journal.intents[1]!.submitting as {riskBasis?:{admittedAt?:number}})?.riskBasis?.admittedAt)>=Date.parse(e.close.claimedAt));
    if(exit.kind!=="terminal")return observeOrWait();
    if(!corroboratesProductPosition(c,q))return wait("unverified");
    return advance(e,q.lots===0n?"complete":"residual_requires_review",null,observed);
  }catch{return wait("unverified");}
}
