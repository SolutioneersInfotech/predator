// Conservative, bot-scoped confirmed-fill loss. All amounts are exact rational
// settlement currency units (not INR conversion, wallet P&L, or funding).
import { abs, decimal, SCALE } from "../quantitative/decimal.js";

export type ProductTerms = { currency: string; multiplier: string };
export type AdmissionEvidence = ProductTerms & {
  venueUserId: string; generation: string; admittedAt: number; flatGenesis: boolean;
  // An existing immutable close-submission receipt can preserve the
  // pre-dispatch mark observation across a process crash, without delaying
  // the protective order on a separate accounting write.
  protectiveObservation?: {
    observedAt: number; positionSize: string; entryPrice: string; mark: string; maxLoss: string;
  };
};
type Row = Record<string, unknown>;
export type JournalIntent = {
  clientId: string; venueOrderId: string | null; state: string;
  terms: unknown; submitting: unknown; observed: unknown;
};
export type JournalFill = { venueId: string; clientId: string; facts: unknown };
export type Journal = { intents: JournalIntent[]; fills: JournalFill[] };
function requireProof(value: unknown): asserts value {
  if (!value) throw Error("daily_loss_evidence_unavailable");
}
const row = (value: unknown): Row => {
  requireProof(value && typeof value === "object" && !Array.isArray(value));
  return value as Row;
};
const text = (value: unknown) => {
  requireProof(typeof value === "string" && value.length > 0);
  return value;
};
const amount = (value: unknown) => decimal(text(value));
const positive = (value: unknown) => {
  const n = amount(value); requireProof(n > 0n); return n;
};
const lots = (value: unknown, zero = false) => {
  const raw = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : text(value);
  requireProof(/^(0|[1-9]\d{0,14})$/.test(raw));
  const n = BigInt(raw); requireProof(zero || n > 0n); return n;
};
// Shared exact proof for the locally aborted order, never a venue rejection.
export function provenLocalAbort(i:JournalIntent,matched:readonly JournalFill[]):boolean{
  try{
    const t=row(i.terms),first=row(i.submitting),last=row(i.observed);
    return i.state==="not_dispatched"&&!i.venueOrderId&&!matched.length&&
      last.localOutcome==="not_dispatched"&&Object.keys(last).length===2&&
      ["expired_before_dispatch","authorization_revoked"].includes(String(last.reason))&&
      Number.isSafeInteger(t.candleClose)&&Number(t.candleClose)>0&&first.candleClose===t.candleClose&&
      ["open","close"].includes(String(t.action))&&["buy","sell"].includes(String(t.side))&&
      first.action===t.action&&first.side===t.side&&first.product===t.product&&lots(first.size)===lots(t.size);
  }catch{return false;}
}
export function qualifiedProduct(value: unknown, product: string): ProductTerms | null {
  try {
    const p = row(value);
    const currency = text(row(p.settling_asset).symbol);
    requireProof(p.id === product && p.contract_type === "perpetual_futures" &&
      p.notional_type === "vanilla" && (p.is_inverse==null||p.is_inverse===false) && (p.is_quanto==null||p.is_quanto===false) &&
      /^[A-Z0-9]{1,12}$/.test(currency) && row(p.quoting_asset).symbol === currency &&
      p.contract_unit_currency === text(row(p.underlying_asset).symbol));
    const multiplier = text(p.contract_value);
    positive(multiplier);
    return {currency, multiplier};
  } catch { return null; }
}
type Fraction = { n: bigint; d: bigint };
function gcd(a: bigint, b: bigint): bigint {
  while (b) [a,b] = [b,a%b];
  return abs(a);
}
function rat(n: bigint, d = 1n): Fraction {
  requireProof(d > 0n);
  const g = gcd(n,d);
  const r = {n:n/g,d:d/g};
  // Pathological histories must fail closed, not exhaust the worker.
  requireProof(r.n.toString().length < 1024 && r.d.toString().length < 1024);
  return r;
}
const add = (a: Fraction,b: Fraction) => rat(a.n*b.d+b.n*a.d,a.d*b.d);
const neg = (a: Fraction) => ({n:-a.n,d:a.d});
const mul = (a: Fraction,n: bigint,d=1n) => rat(a.n*n,a.d*d);
const monetary = (value: unknown) => rat(amount(value),SCALE);
const sameTerms = (a: ProductTerms,b: ProductTerms) => a.currency===b.currency && amount(a.multiplier)===amount(b.multiplier);
const min = (a: bigint,b: bigint) => a<b?a:b;

// User configuration historically accepted decimal text including leading
// zeros and excess fractional places. Normalize only that configuration
// exactly, not venue price/fee/multiplier source fields. Enforce the same
// positive upper limit without binary rounding or a permanently held bot.
export function dailyLossLimit(value: unknown): Fraction {
  const raw=text(value);
  requireProof(/^\d+(?:\.\d+)?$/.test(raw));
  const [whole="",fraction=""]=raw.split(".");
  const integer=whole.replace(/^0+(?=\d)/,"");
  const decimals=fraction.replace(/0+$/,"");
  requireProof(integer.length<=7&&decimals.length<=1000);
  const denominator=10n**BigInt(decimals.length);
  const numerator=BigInt(integer+decimals);
  requireProof(numerator>0n&&numerator<=1_000_000n*denominator);
  return rat(numerator,denominator);
}
function sameLossLimit(a:unknown,b:unknown){
  const x=dailyLossLimit(a),y=dailyLossLimit(b);
  return x.n===y.n&&x.d===y.d;
}

type LossInput = {
  journal: Journal; product: string; venueUserId: string; terms: ProductTerms;
  currentSize: number; mark: string | null; entryPrice: string | null;
  maxLoss: string; now: number; micros: (value: unknown) => number | null;
};
export function evaluateDailyLoss(input: LossInput): { breached: boolean; numerator: string; denominator: string; flatGenesis: boolean; historyStart: number | null } {
  const {journal,product,venueUserId,terms,currentSize,now,micros}=input;
  requireProof(Number.isSafeInteger(currentSize) && Number.isSafeInteger(now) && now>0);
  requireProof(journal.intents.length<=10000 && journal.fills.length<=10000);
  const limit=dailyLossLimit(input.maxLoss), multiplier=positive(terms.multiplier);
  const dayStart=Date.parse(new Date(now).toISOString().slice(0,10))*1000;
  const byClient=new Map<string,JournalFill[]>(), seen=new Set<string>();
  for(const f of journal.fills){
    requireProof(!seen.has(f.venueId)); seen.add(f.venueId);
    const bucket=byClient.get(f.clientId)??[]; bucket.push(f); byClient.set(f.clientId,bucket);
  }
  const ordered: { qty: bigint; price: Fraction; fee: Fraction; time: number; close: boolean }[]=[];
  let hasGenesis=false;
  let historyStart:number|null=null;
  for(const i of journal.intents){
    const t=row(i.terms), first=row(i.submitting), last=row(i.observed);
    const matched=byClient.get(i.clientId)??[]; byClient.delete(i.clientId);
    requireProof(t.product===product && (t.side==="buy"||t.side==="sell") && (t.action==="open"||t.action==="close"));
    // Proven local abort never reached the venue. It cannot establish
    // genesis, contribute fills or reset a previous accounting history.
    if(i.state==="not_dispatched"){
      requireProof(provenLocalAbort(i,matched));
      continue;
    }
    // No-fill legacy insufficient-margin rejection can never contribute P&L.
    // All other terminal orders require immutable, scoped admission and receipt evidence.
    if(i.state==="observed_rejected"){
      requireProof(!i.venueOrderId && !matched.length && last.rawState==="rejected" &&
        last.status===400 && last.code==="insufficient_margin");
      continue;
    }
    const basis=row(first.riskBasis);
    requireProof(basis.venueUserId===venueUserId && typeof basis.generation==="string" && /^\d+$/.test(basis.generation) &&
      typeof basis.admittedAt==="number" && Number.isSafeInteger(basis.admittedAt) && basis.admittedAt>0 && basis.admittedAt<=now &&
      typeof basis.flatGenesis==="boolean" && first.action===t.action && first.side===t.side &&
      first.product===product && lots(first.size)===lots(t.size));
    requireProof(sameTerms({currency:text(basis.currency),multiplier:text(basis.multiplier)},terms));
    if(!hasGenesis){
      requireProof(basis.flatGenesis===true && t.action==="open");
      hasGenesis=true; historyStart=basis.admittedAt;
    } else requireProof(basis.flatGenesis===false);
    requireProof(i.venueOrderId && last.venueId===i.venueOrderId && last.riskVenueUserId===venueUserId &&
      ((i.state==="observed_filled" && ["closed","filled"].includes(String(last.rawState))) ||
       (i.state==="observed_canceled" && ["canceled","cancelled"].includes(String(last.rawState)))));
    const size=lots(t.size), remaining=lots(last.remaining,true);
    requireProof(remaining<=size && (i.state!=="observed_filled"||remaining===0n));
    let filled=0n;
    for(const f of matched){
      const data=row(f.facts), p=qualifiedProduct(data.product,product);
      requireProof(data.id===f.venueId && data.order_id===i.venueOrderId &&
        data.product_id===product && data.side===t.side && p && sameTerms(p,terms) &&
        data.settling_asset_symbol===terms.currency);
      const qty=lots(data.size), time=micros(data.created_at);
      requireProof(time!==null && time>=basis.admittedAt*1000 && time<=now*1000);
      const fee=monetary(row(data.meta_data).total_commission_in_settling_asset);
      // A signed or undocumented fee may be a rebate or a charge; do not
      // guess its meaning, and never credit rebates against a loss.
      requireProof(fee.n>=0n);
      const price=rat(positive(data.price),SCALE);
      ordered.push({qty:t.side==="buy"?qty:-qty, price,fee,time,close:t.action==="close"});
      filled+=qty;
    }
    requireProof(filled===size-remaining);
  }
  requireProof(byClient.size===0);
  ordered.sort((a,b)=>a.time-b.time);
  let qty=0n, basis=rat(0n), loss=rat(0n);
  for(let i=0;i<ordered.length;i++){
    const f=ordered[i]!;
    // No documented stable sequence within equal microsecond timestamps.
    requireProof(i===0||ordered[i-1]!.time!==f.time);
    const same=qty===0n || (qty>0n)===(f.qty>0n);
    if(f.close) requireProof(!same && abs(f.qty)<=abs(qty));
    const next=qty+f.qty;
    if(same){
      basis=mul(add(mul(basis,abs(qty)),mul(f.price,abs(f.qty))),1n,abs(next));
    } else {
      const pnl=mul(add(f.price,neg(basis)),(qty>0n?1n:-1n)*min(abs(qty),abs(f.qty))*multiplier,SCALE);
      if(f.time>=dayStart&&pnl.n<0n)loss=add(loss,neg(pnl));
      if(next===0n)basis=rat(0n);
      else if((next>0n)!==(qty>0n))basis=f.price;
    }
    if(f.time>=dayStart&&f.fee.n>0n)loss=add(loss,f.fee);
    qty=next;
  }
  requireProof(qty===BigInt(currentSize));
  if(qty!==0n){
    // Venue open-position basis must match the replay exactly; do not infer
    // missing costs or round a possibly unrelated venue position into place.
    const entry=rat(positive(input.entryPrice),SCALE);
    requireProof(entry.n*basis.d===basis.n*entry.d);
    const mark=rat(positive(input.mark),SCALE);
    const unrealized=mul(add(mark,neg(basis)),qty*multiplier,SCALE);
    if(unrealized.n<0n)loss=add(loss,neg(unrealized));
  }
  return {breached:loss.n*limit.d>=limit.n*loss.d,numerator:String(loss.n),denominator:String(loss.d),flatGenesis:!hasGenesis,historyStart};
}

// Reconstruct today's pre-close observations from their immutable submitting
// events. A favorable fill after a stop must not erase an observed daily
// breach, including after a crash before the independent day-latch write.
export function replayProtectiveLosses(input: LossInput): {breached: boolean; unavailable: boolean} {
  let breached=false,unavailable=false,checks=0;
  const day=new Date(input.now).toISOString().slice(0,10);
  const {journal}=input;
  if(journal.intents.length>10000||journal.fills.length>10000)return {breached:false,unavailable:true};
  for(let index=0;index<journal.intents.length;index++){
    const intent=journal.intents[index]!;
    try{
      const first=row(intent.submitting);
      if(first.action!=="close" || !first.riskBasis)continue;
      const basis=row(first.riskBasis);
      requireProof(typeof basis.admittedAt==="number" && Number.isSafeInteger(basis.admittedAt) &&
        basis.admittedAt>0 && basis.admittedAt<=input.now);
      // An admission not occurring today cannot refer to an observation
      // today. An old day's latch has already expired.
      if(new Date(basis.admittedAt).toISOString().slice(0,10)!==day)continue;
      requireProof(++checks<=64);
      const observation=row(basis.protectiveObservation);
      requireProof(typeof observation.observedAt==="number" && Number.isSafeInteger(observation.observedAt) &&
        observation.observedAt>0 && observation.observedAt<=basis.admittedAt);
      if(new Date(observation.observedAt).toISOString().slice(0,10)!==day)continue;
      requireProof(basis.venueUserId===input.venueUserId && typeof basis.generation==="string" &&
        /^\d+$/.test(basis.generation) && basis.flatGenesis===false && first.product===input.product &&
        sameTerms({currency:text(basis.currency),multiplier:text(basis.multiplier)},input.terms) &&
        sameLossLimit(observation.maxLoss,input.maxLoss));
      const sizeText=text(observation.positionSize);
      requireProof(/^-?[1-9]\d{0,14}$/.test(sizeText));
      const size=Number(sizeText);
      requireProof(Number.isSafeInteger(size)&&first.side===(size>0?"sell":"buy")&&lots(first.size)===abs(BigInt(size)));
      const prefix=journal.intents.slice(0,index);
      const clients=new Set(prefix.map(i=>i.clientId));
      const proof=evaluateDailyLoss({...input,journal:{intents:prefix,fills:journal.fills.filter(f=>clients.has(f.clientId))},
        now:observation.observedAt,currentSize:size,entryPrice:text(observation.entryPrice),mark:text(observation.mark)});
      breached ||= proof.breached;
    }catch{
      unavailable=true;
      if(checks>64)break; // bounded work, never treat an omitted observation as clear
    }
  }
  return {breached,unavailable};
}
