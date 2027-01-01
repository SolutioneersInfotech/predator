import type {RetirementWitness} from "./store.js";
import {createHash,createHmac} from "node:crypto";
import {canonical} from "../backtest/manifest.js";
import {decimal} from "../quantitative/decimal.js";
import type {StoredBotRecord,StoredBrokerRecord,TestnetStore} from "./store.js";
import type {TestnetScope,TestnetBrokerStatus} from "./service.js";

type Row=Record<string,unknown>;
type Facts={
  emergency_complete:boolean;admin:boolean;legacy:boolean;valid:boolean;used:boolean;busy:boolean;pending:boolean;shared:boolean;
  decisions:{kind:string;at:string;generation:string;venue:string;revision:number;instrument:string}[]|null;
  intents:{client:string;order:string|null;state:string;terms:Row;owned:boolean;localAbort?:Row|null}[]|null;
  fills:{id:string;client:string;facts:Row}[]|null;
};
type Action="discover"|"archive"|"delete"|"preview"|"confirm";
export type RetirementInput={id:string;revision:string;generation:string;orderId?:string;confirmation?:string;
  disposition?:"manual_close"|"quarantine";expiresAt?:number;token?:string};
export type Fence=<T>(work:()=>Promise<T>)=>Promise<T>;
export class RetirementError extends Error{
  constructor(readonly status:number,readonly code:string,message:string){super(message);}
}
function check(ok:unknown,reason:string):asserts ok{
  if(!ok)throw new RetirementError(409,reason,"TESTNET retirement blocked. Refresh lifecycle and verify "+reason.replaceAll("_"," ")+".");
}
const hash=(v:unknown)=>createHash("sha256").update(canonical(v)).digest("hex");
const lots=(v:unknown)=>/^[1-9]\d{0,8}$/.test(String(v))?BigInt(String(v)):null;

function inventory(f:Facts,b:StoredBotRecord){
  const intents=f.intents??[], fills=f.fills??[];
  let net=0n;
  for(const i of intents){
    const size=lots(i.terms.size);
    if(i.state==="not_dispatched"){
      if(!i.owned||!size||i.order!==null||!["open","close"].includes(String(i.terms.action))||
         i.terms.product!==b.instrumentId||!Number.isSafeInteger(i.terms.candleClose)||
         i.localAbort?.localOutcome!=="not_dispatched"||
         !["expired_before_dispatch","authorization_revoked"].includes(String(i.localAbort?.reason))||
         fills.some(x=>x.client===i.client))return null;
      continue;
    }
    if(i.state==="observed_rejected"){
      if(!i.owned||!size||i.order!==null||i.terms.action!=="open"||i.terms.product!==b.instrumentId||
         fills.some(x=>x.client===i.client))return null;
      continue;
    }
    if(!i.owned||!size||!i.order||String(i.terms.product)!==b.instrumentId||
       !["buy","sell"].includes(String(i.terms.side)))return null;
    let total=0n;
    for(const {id,client,facts:r} of fills.filter(x=>x.client===i.client)){
      const qty=lots(r.size);
      if(!qty||!client||String(r.id)!==id||String(r.order_id)!==i.order||r.side!==i.terms.side||
         String(r.product_id)!==b.instrumentId)return null;
      total+=qty;
    }
    if(total>size||(i.state==="observed_filled"?total!==size:i.state!=="observed_canceled"))return null;
    net+=i.terms.side==="buy"?total:-total;
  }
  return fills.every(x=>intents.some(i=>i.client===x.client))?net:null;
}
function stopped(b:StoredBotRecord,f:Facts){
  return !b.stopPending&&(b.state==="stopped"||(b.state==="emergency_stopped"&&f.emergency_complete===true));
}
function describe(b:StoredBotRecord,a:StoredBrokerRecord|null,f:Facts,fresh:boolean){
  const history=f.decisions??[],archived=history.find(d=>d.kind==="archive");
  const resolved=history.find(d=>d.kind==="manual_close"||d.kind==="quarantine");
  const quarantined=f.legacy||resolved?.kind==="quarantine";
  const net=inventory(f,b);
  const flat=fresh&&a?.snapshot&&a.snapshot.positions.every(p=>/^0(?:\.0+)?$/.test(p.size));
  const reason=archived?"archived":!stopped(b,f)?(b.state==="emergency_stopped"?"emergency_pending":"not_stopped"):f.busy?"account_busy":
    !fresh?"refresh_required":a?.snapshot?.orders.length?"outstanding_orders":!flat?"account_not_flat":
    (f.legacy&&!f.valid)||(resolved&&(resolved.generation!==a?.generation||resolved.venue!==a?.venueUserId||
      resolved.revision!==b.revision||resolved.instrument!==b.instrumentId))?"invalid_disposition":
    f.pending?"pending_execution":quarantined?"quarantined":
    resolved?"manual_close":net===null?"incomplete_inventory":net!==0n?"inventory_mismatch":"flat";
  const actions:string[]=[];
  if(["flat","manual_close","quarantined"].includes(reason))actions.push("archive");
  if(b.state==="stopped"&&reason==="flat"&&b.revision===1&&!b.lastSignal&&!f.used&&!f.intents&&!f.fills)actions.push("delete");
  if(reason==="inventory_mismatch"&&(!f.shared||f.admin))actions.push("preview");
  return {id:b.id,symbol:b.symbol,instrumentId:b.instrumentId,revision:String(b.revision),generation:a?.generation??null,
    lifecycle:archived?"archived":quarantined?"quarantined":resolved?"reconciled":b.state,
    quarantined,archivedAt:archived?.at??null,disposition:f.legacy?"owner_flat_attribution_unknown":resolved?.kind??null,
    confirmedLots:net?.toString()??null,reason,actions,snapshotFresh:fresh,verifiedAt:a?.lastVerifiedAt??null};
}

type Evidence={fills:Row[];order:Row|null};
// A history match is a suggestion only. Preview and confirmation independently
// re-read the venue order and apply proveClose, including intervening fills.
export function closureCandidates(fills:Row[],instrument:string,net:bigint,local:Row[],micros:(v:unknown)=>number|null){
  const tracked=new Set(local.map(f=>String(f.id)));
  const history=new Map<string,Row>();
  const totals=new Map<string,bigint>();
  let last=0;
  for(const r of fills){
    const id=String(r.id),t=micros(r.created_at);
    check(t&&r.id!=null&&!history.has(id)&&String(r.product_id)===instrument,"invalid_history");
    history.set(id,r);
    if(tracked.delete(id))last=Math.max(last,t);
  }
  check(last>0&&!tracked.size,"incomplete_close_history");
  for(const r of history.values()){
    if(micros(r.created_at)!<=last||r.side!==(net>0n?"sell":"buy"))continue;
    const order=String(r.order_id),qty=lots(r.size);
    check(/^[1-9]\d{0,14}$/.test(order)&&qty,"invalid_history");
    totals.set(order,(totals.get(order)??0n)+qty);
  }
  const ids=[...totals].filter(([,qty])=>qty===(net>0n?net:-net)).map(([id])=>id);
  return {candidates:ids.slice(0,10),truncated:ids.length>10};
}
// New accounting receipts preserve JSON number source text, unlike legacy
// display/retirement reads. Compare equivalent decimal values exactly only
// for revalidated new-format histories; never round away a changed price.
function exactPricesMatch(a:unknown,b:unknown){
  try{return decimal(String(a))===decimal(String(b));}catch{return false;}
}
export function proveClose(b:StoredBotRecord,f:Facts,net:bigint,e:Evidence,orderId:string,asOf:number,micros:(v:unknown)=>number|null){
  const exact=f.intents?.some(i=>!!i.terms.riskBasis)??false;
  const o=e.order;
  check(!f.shared&&o&&String(o.id)===orderId&&String(o.product_id)===b.instrumentId&&o.state==="closed"&&
    o.reduce_only===true&&!o.client_order_id&&String(o.unfilled_size)==="0"&&
    o.side===(net>0n?"sell":"buy")&&lots(o.size)===(net>0n?net:-net),"manual_order_unverified");
  const local=new Map((f.fills??[]).map(x=>[x.id,x.facts]));
  const owned=new Set(local.keys());
  const ids:string[]=[];
  let earliest=Infinity,last=0,first=Infinity,quantity=0n;
  for(const r of e.fills){
    const t=micros(r.created_at),id=String(r.id);
    check(t&&t<=asOf*1000&&/^[A-Za-z0-9_-]{1,100}$/.test(id)&&r.id!=null&&
      /^\d+(\.\d+)?$/.test(String(r.price))&&/[1-9]/.test(String(r.price))&&String(r.product_id)===b.instrumentId,"invalid_history");
    if(String(r.order_id)===orderId){
      const q=lots(r.size);
      check(!local.has(id)&&q&&r.side===o.side,"ambiguous_close");
      quantity+=q;first=Math.min(first,t);ids.push(id);
    }else if(local.has(id)){
      const prior=local.get(id)!;
      check((prior.created_at==null||micros(prior.created_at)===t)&&["order_id","product_id","price","side","size"].every(k=>k==="price"&&exact?exactPricesMatch(prior[k],r[k]):String(prior[k])===String(r[k])),"history_conflict");
      earliest=Math.min(earliest,t);last=Math.max(last,t);local.delete(id);
    }
  }
  check(!local.size&&last>0&&first>last&&quantity===lots(o.size),"incomplete_close_history");
  check(e.fills.every(r=>String(r.order_id)===orderId||owned.has(String(r.id))||micros(r.created_at)!<earliest),"intervening_fills");
  return {orderId,fillIds:ids.sort(),lots:quantity.toString(),side:o.side};
}

export function retirement(store:TestnetStore,now:()=>number,key:Buffer,
  fresh:(s?:TestnetBrokerStatus|null)=>boolean,
  inspect:(scope:TestnetScope,a:StoredBrokerRecord,b:StoredBotRecord,history:boolean,order?:string|((fills:Row[])=>string|undefined),exact?:boolean)=>Promise<Evidence>,
  micros:(v:unknown)=>number|null){
  const visible=(a:StoredBrokerRecord|null)=>a?.state==="connected"&&!!a.venueUserId&&
    !!a.lastVerifiedAt&&a.lastVerifiedAt===a.snapshot?.lastVerifiedAt&&fresh(a.snapshot);
  return {
    async list(scope:TestnetScope,filter:"active"|"archived"|"all"){
      const account=await store.getBroker(scope),items=[];
      for(const bot of await store.listBots(scope,filter)){
        const facts=await store.retirementFacts(scope,bot.id);
        if(facts)items.push(describe(bot,account,facts,visible(account)));
      }
      return {mode:"TESTNET",items};
    },
    async apply(scope:TestnetScope,action:Action,input:RetirementInput,request:string,fence:Fence,witness?:RetirementWitness){
      const fingerprint=hash({action,input,scope,version:"retire.1"});
      let account:StoredBrokerRecord,bot:StoredBotRecord,evidence:Evidence,prior:string;
      let discovery:ReturnType<typeof closureCandidates>|undefined;
      let orderId=input.orderId;
      const prepare=async()=>{
        const found=await store.getBot(scope,input.id);
        if(!found)throw new RetirementError(404,"not_found","TESTNET bot unavailable.");
        const a=await store.getBroker(scope);
        check(a?.venueUserId&&a.generation===input.generation&&a.state!=="disconnected","account_changed");
        const facts=await store.retirementFacts(scope,found.id);
        check(String(found.revision)===input.revision&&facts&&stopped(found,facts),"revision_or_state");
        account=a;bot=found;
        prior=hash(facts);
        const exact=facts.intents?.some(i=>!!i.terms.riskBasis)??false;
        if(action==="discover"){
          const net=inventory(facts,bot);
          check(!facts.shared,"ambiguous_close");
          check(net!==null&&net!==0n,"incomplete_inventory");
          evidence=await inspect(scope,a,bot,true,fills=>{
            discovery=closureCandidates(fills,bot.instrumentId,net,
              (facts.fills??[]).map((f:{facts:Row})=>f.facts),micros);
            orderId=discovery.candidates.length===1?discovery.candidates[0]:undefined;
            return orderId;
          },exact);
        }else evidence=await inspect(scope,a,bot,action==="preview"||action==="confirm",input.orderId,exact);
      };
      return store.withCommand(scope,request,fingerprint,()=>store.withLock(scope,bot.instrumentId,async()=>{
        const facts:Facts=await store.retirementFacts(scope,bot.id,true);
        const current=await store.getBot(scope,bot.id),a=await store.getBroker(scope);
        check(current&&String(current.revision)===input.revision&&facts&&hash(facts)===prior,"evidence_changed");
        check(a?.venueUserId===account.venueUserId&&a?.generation===account.generation&&visible(a),"account_changed");
        const info=describe(current,a,facts,true);
        check(info.actions.includes(action==="discover"||action==="confirm"?"preview":action),info.reason);
        if(action==="discover"&&!orderId)return {id:bot.id,...discovery};
        let kind:string=action;
        let proof:Row={scope,id:bot.id,revision:input.revision,generation:input.generation,confirmation:input.confirmation,previewToken:input.token,verifiedAt:a.lastVerifiedAt,localDigest:prior,request:witness?request.toLowerCase():request};
        if(action==="discover"||action==="preview"||action==="confirm"){
          kind=orderId?"manual_close":"quarantine";
          if(kind==="quarantine")check(facts.admin,"administrative_grant_required");
          const attribution=orderId?proveClose(bot,facts,BigInt(info.confirmedLots!),evidence,orderId,now(),micros):null;
          const expiresAt=action!=="confirm"?now()+60000:input.expiresAt!;
          const decision={scope,id:bot.id,revision:input.revision,generation:input.generation,localDigest:prior,
            historyDigest:hash(evidence),disposition:kind,attribution,expiresAt};
          const token=createHmac("sha256",key).update("retirement-v1:"+canonical(decision)).digest("hex");
          if(action!=="confirm"){
            const preview={id:bot.id,disposition:kind,token,expiresAt,confirmedLots:info.confirmedLots};
            return action==="discover"?{...discovery,...preview}:preview;
          }
          check(input.token===token&&input.disposition===kind&&expiresAt>now(),"preview_expired_or_changed");
          proof={...proof,...decision,...attribution};
        }
        check(input.confirmation===kind,"explicit_confirmation_required");
        if(witness)await store.retire(scope,bot.id,input.revision,input.generation,kind,proof,witness);
        else await store.retire(scope,bot.id,input.revision,input.generation,kind,proof);
        return {id:bot.id,disposition:kind};
      },account.venueUserId!),prepare,fence);
    }
  };
}
