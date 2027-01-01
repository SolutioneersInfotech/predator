import {createHash} from "node:crypto";
import {canonical} from "../backtest/manifest.js";
import type {TestnetBrokerStatus,TestnetPosition,TestnetBalance,TestnetInstrument} from "./service.js";
import { abs, decimal, format, round, SCALE } from "../quantitative/decimal.js";
import { qualifiedProduct, provenLocalAbort, type Journal, type ProductTerms } from "./dailyLoss.js";

type Row=Record<string,unknown>;
type Reason="available"|"snapshot_unavailable"|"missing_evidence"|"unverified_currency"|"missing_mark"|"inventory_mismatch"|"incomplete_journal";
type Value={value:string|null;reason:Reason};
export type AccountPerformance={currency:string;realizedOpen:Value;unrealized:Value};
export const positionPnlRevision="verified-position-pnl.1" as const;
export type PositionPnlFact={productId:string;size:string;amount:string;currency:string;method:"venue_reported"|"linear_mark";symbol:string;multiplier:string};
export type PositionPnlEvidence=Omit<PositionPnlFact,"symbol"|"multiplier">&{revision:typeof positionPnlRevision;observedAt:string};
export const botPnlRevision="verified-bot-pnl.1" as const;
export type BotPerformance={id:string;revision:string;currency:string|null;realized:Value;unrealized:Value;fees:Value;pnlEvidence?:{revision:typeof botPnlRevision;observedAt:string}};
const absent=(reason:Reason):Value=>({value:null,reason});
const present=(value:string):Value=>({value,reason:"available"});
const row=(x:unknown):Row=>x&&typeof x==="object"&&!Array.isArray(x)?x as Row:{};
const currency=(x:unknown):string|null=>typeof x==="string"&&/^[A-Z0-9]{1,12}$/.test(x)?x:null;
const text=(x:unknown)=>typeof x==="string"?x:typeof x==="number"&&Number.isSafeInteger(x)?String(x):null;
function amount(x:unknown):bigint|null{try{return decimal(text(x)??"");}catch{return null;}}
const positive=(x:unknown)=>{const v=amount(x);return v!==null&&v>0n?v:null;};
// Persisted catalogue lot and qualified multiplier must be the same exact, positive
// decimal in source units. Do not accept malformed values or silently coerce numbers.
export function samePositionMultiplier(a:unknown,b:unknown){
    if(typeof a!=="string"||typeof b!=="string")return false;
    const first=positive(a);
    return first!==null&&first===positive(b);
}
const lots=(x:unknown)=>{const v=text(x);return v&&/^-?(0|[1-9]\d{0,14})$/.test(v)?BigInt(v):null;};
function money(v:bigint|null):Value{if(v===null)return absent("missing_evidence");try{return present(format(v));}catch{return absent("missing_evidence");}}
const noBot=(id:string,revision:string,reason:Reason):BotPerformance=>({id,revision,currency:null,realized:absent(reason),unrealized:absent(reason),fees:absent(reason)});

function termsEqual(a:ProductTerms,b:ProductTerms){return a.currency===b.currency&&positive(a.multiplier)!==null&&positive(a.multiplier)===positive(b.multiplier);}
// Venue mark, entry and lot multiplier are in source units. Round once to the
// established 18-decimal output quantum, never at each lot.
function linear(size:bigint,entry:bigint,mark:bigint,multiplier:bigint){return size*(mark-entry)*multiplier;}

// Legacy snapshot totals/rows intentionally preserve their established
// interpretation. A new verified proof must never silently replace an
// explicit contradictory or malformed venue fact with catalog metadata.
// Currency names are exact uppercase source units. A present alias is
// evidence, not a fallback; malformed/null or contradictory aliases fail closed.
const settlementAliases=["settlement_currency","settling_asset_symbol","settlement_asset_symbol","settling_currency"] as const;
function hasSettlementAlias(r:Row){return Object.hasOwn(r,"settling_asset")||settlementAliases.some(name=>Object.hasOwn(r,name));}
export function settlementAliasesAgree(value:unknown,unit:string){
    const r=row(value);
    return (!Object.hasOwn(r,"settling_asset")||currency(row(r.settling_asset).symbol)===unit)&&
      settlementAliases.every(name=>!Object.hasOwn(r,name)||currency(r[name])===unit);
}
const scopedOwner=(r:Row,owner:string|undefined)=>!Object.hasOwn(r,"user_id")||
    !!owner&&/^[1-9]\d{0,19}$/.test(text(r.user_id)??"")&&text(r.user_id)===owner;
function consistentPositionFacts(p:Row,id:string,symbol:string,unit:string,t:ProductTerms,venueUserId?:string){
    if(!scopedOwner(p,venueUserId))return false;
    if(p.product_symbol!=null&&p.product_symbol!==symbol)return false;
    if(!settlementAliasesAgree(p,unit))return false;
    if(p.product==null)return true;
    if(typeof p.product!=="object"||Array.isArray(p.product))return false;
    const nested=row(p.product),bound=text(nested.id)===id;
    if(Object.hasOwn(nested,"id")&&!bound)return false;
    if(hasSettlementAlias(nested)&&(!bound||!settlementAliasesAgree(nested,unit)))return false;
    if(Object.hasOwn(nested,"symbol")&&(!bound||nested.symbol!==symbol))return false;
    if(Object.hasOwn(nested,"contract_value")&&(!bound||positive(nested.contract_value)!==positive(t.multiplier)))return false;
    for(const [name,value] of [["contract_type","perpetual_futures"],["notional_type","vanilla"]] as const)
        if(Object.hasOwn(nested,name)&&(!bound||nested[name]!==value))return false;
    for(const name of ["is_inverse","is_quanto"])
        if(Object.hasOwn(nested,name)&&(!bound||nested[name]!=null&&nested[name]!==false))return false;
    if(Object.hasOwn(nested,"quoting_asset")&&(!bound||currency(row(nested.quoting_asset).symbol)!==unit))return false;
    if(Object.hasOwn(nested,"underlying_asset")||Object.hasOwn(nested,"contract_unit_currency")){
        const underlying=currency(row(nested.underlying_asset).symbol),contract=currency(nested.contract_unit_currency);
        if(!bound||Object.hasOwn(nested,"underlying_asset")&&!underlying||Object.hasOwn(nested,"contract_unit_currency")&&!contract||underlying&&contract&&underlying!==contract)return false;
    }
    return true;
}

// Margined positions contain *open-position* realized results, not historical
// account realized returns. Do not replace absent provider fields with zero or
// sum unrelated currencies. Product metadata may qualify a linear mark fallback.
export function snapshotPerformance(raw:unknown[],instruments:{id:string;settlementCurrency:string|null;symbol?:string;lot?:string}[],terms:Record<string,ProductTerms>,venueUserId?:string,proofTerms:Record<string,ProductTerms>=terms){
    const buckets=new Map<string,{realized:bigint|null;unrealized:bigint|null;markMissing:boolean}>();
    let unknownCurrency=false;
    const products=new Set<string>();
    const positionPnl=new Map<string,string>();
    const positionPnlFacts=new Map<string,PositionPnlFact>();
    for(const item of raw){
        const p=row(item),id=text(p.product_id),size=lots(p.size);
        if(!id){unknownCurrency=true;continue;}
        if(products.has(id)){positionPnl.delete(id);positionPnlFacts.delete(id);unknownCurrency=true;continue;}
        products.add(id);
        if(size===0n||/^-?0+(?:\.0+)?$/.test(text(p.size)??""))continue;
        const nested=row(p.product);
        if(nested.id!=null&&text(nested.id)!==id){unknownCurrency=true;continue;}
        const venueCurrency=text(nested.id)===id?currency(row(nested.settling_asset).symbol):null;
        const catalogRows=instruments.filter(i=>i.id===id);
        const catalogCurrency=currency(catalogRows[0]?.settlementCurrency);
        const unit=(venueCurrency&&catalogCurrency&&venueCurrency!==catalogCurrency)?null:venueCurrency??catalogCurrency;
        if(!unit){unknownCurrency=true;continue;}
        const b=buckets.get(unit)??{realized:0n,unrealized:0n,markMissing:false};
        const realized=amount(p.realized_pnl);
        b.realized=realized!==null&&size!==null&&b.realized!==null?b.realized+realized:null;
        let marked=amount(p.unrealized_pnl);
        const method=marked!==null?"venue_reported":"linear_mark";
        if(marked!==null)marked*=SCALE;
        if(marked===null&&p.unrealized_pnl==null&&id&&size!==null){
            const t=terms[id],entry=positive(p.entry_price),mark=positive(p.mark_price),multiplier=positive(t?.multiplier);
            if(t?.currency===unit&&entry!==null&&mark!==null&&multiplier!==null)
                marked=linear(size,entry,mark,multiplier);
            else if(mark===null)b.markMissing=true;
        }
        // Project each verified mark independently. Sum the unrounded marks
        // below, never the rounded display rows or another position’s P&L.
        if(marked!==null&&size!==null){
            const value=money(round(marked,SCALE)).value;
            if(value!==null){
                positionPnl.set(id,value);
                // New evidence is deliberately stricter than the legacy value:
                // the same qualified product/settlement used for fallback must
                // also be present for venue-reported amounts. No promotion of
                // ambiguous or unsupported product metadata.
                const t=terms[id],qualified=proofTerms[id],symbol=catalogRows[0]?.symbol;
                if(/^[1-9]\d{0,19}$/.test(id)&&catalogRows.length===1&&catalogCurrency===unit&&typeof symbol==="string"&&symbol.length>0&&symbol.length<=64&&
                   t?.currency===unit&&qualified?.currency===unit&&samePositionMultiplier(qualified.multiplier,t.multiplier)&&
                   samePositionMultiplier(catalogRows[0]?.lot,t.multiplier)&&consistentPositionFacts(p,id,symbol,unit,t,venueUserId))
                    positionPnlFacts.set(id,{productId:id,size:size.toString(),amount:value,currency:unit,method,symbol,multiplier:t.multiplier});
            }
        }
        b.unrealized=marked!==null&&size!==null&&b.unrealized!==null?b.unrealized+marked:null;
        buckets.set(unit,b);
    }
    const byCurrency=[...buckets].sort(([a],[b])=>a.localeCompare(b)).map(([currency,b]):AccountPerformance=>({
        currency,realizedOpen:unknownCurrency?absent("unverified_currency"):money(b.realized),
        unrealized:unknownCurrency?absent("unverified_currency"):b.unrealized===null&&b.markMissing?absent("missing_mark"):money(b.unrealized===null?null:round(b.unrealized,SCALE)),
    }));
    return {account:{unknownCurrency,byCurrency},positionPnl,positionPnlFacts};
}

// Display-only strict account projection. The legacy snapshot function and
// execution evidence are unchanged. All aggregate amounts are withheld on
// contradictory/incomplete scope, never inferred from a position total.
type Instrument=Pick<TestnetInstrument,"id"|"symbol"|"lot"|"settlementCurrency">;
type AccountDisplay={state:"flat"|"open_positions"|"unverified_currency";byCurrency:AccountPerformance[]};
export const accountPnlRevision="verified-account-pnl.1" as const;
export type AccountPnlProof={revision:typeof accountPnlRevision;observedAt:string;venueUserId:string;digest:string;
    account:AccountDisplay;qualifiedPositions:string[];fillHistoryComplete:boolean;history?:ClosureHistory|null};
type PerformanceProjection={
    positions:TestnetPosition[];balances:TestnetBalance[];fills:TestnetBrokerStatus["fills"];
    instruments:Instrument[];riskProducts?:Record<string,ProductTerms>;positionPnlProducts?:Record<string,ProductTerms>;metadataAt:number;
};
const zeroSize=(v:unknown)=>/^-?0+(?:\.0+)?$/.test(text(v)??"");
const canonicalId=(v:unknown)=>/^[1-9]\d{0,19}$/.test(text(v)??"");
const positionCurrency=(p:Row,catalog:Pick<Instrument,"settlementCurrency">|undefined)=>{
    const nested=row(p.product),units:unknown[]=[];
    if(catalog?.settlementCurrency!=null)units.push(catalog.settlementCurrency);
    for(const r of [p,nested]){
        if(Object.hasOwn(r,"settling_asset"))units.push(row(r.settling_asset).symbol);
        for(const alias of settlementAliases)if(Object.hasOwn(r,alias))units.push(r[alias]);
    }
    return units.every(v=>currency(v)!==null&&v===units[0]);
};
function qualifiedRow(p:Row,id:string,instruments:Instrument[],terms:Record<string,ProductTerms>,
    proofTerms:Record<string,ProductTerms>,owner:string):boolean{
    const rows=instruments.filter(i=>i.id===id),i=rows[0],t=terms[id],proof=proofTerms[id],unit=currency(i?.settlementCurrency);
    return rows.length===1&&!!unit&&typeof i?.symbol==="string"&&i.symbol.length>0&&i.symbol.length<=64&&
        t?.currency===unit&&proof?.currency===unit&&samePositionMultiplier(t.multiplier,proof.multiplier)&&
        samePositionMultiplier(i.lot,t.multiplier)&&consistentPositionFacts(p,id,i.symbol,unit,t,owner);
}
export function accountDisplayProjection(raw:unknown[],wallet:unknown[],instruments:Instrument[],terms:Record<string,ProductTerms>,
    proofTerms:Record<string,ProductTerms>,owner:string|undefined,legacy:ReturnType<typeof snapshotPerformance>["account"]){
    const bad:AccountDisplay={state:"unverified_currency",byCurrency:[]};
    if(!owner||!canonicalId(owner)||!wallet.length||wallet.some(w=>text(row(w).user_id)!==owner))
        return {account:bad,qualifiedPositions:[] as string[]};
    const seen=new Set<string>(),qualified=new Set<string>();
    let invalid=false,open=false;
    for(const item of raw){
        const p=row(item),id=text(p.product_id);
        if(!id||!canonicalId(id)||!scopedOwner(p,owner)){invalid=true;continue;}
        if(seen.has(id)){qualified.delete(id);invalid=true;continue;}
        seen.add(id);
        if(zeroSize(p.size)){
            // Flat inventory needs exact position identity and zero/absent
            // open amounts, but not linear terms for a delisted zero row.
            const rows=instruments.filter(i=>i.id===id),catalog=rows[0],nested=row(p.product),symbol=p.product_symbol??nested.symbol;
            const aliases=[p.product_symbol,nested.symbol].filter(x=>x!=null);
            if(rows.length>1||p.product!=null&&(typeof p.product!=="object"||Array.isArray(p.product))||
               (Object.hasOwn(nested,"id")||hasSettlementAlias(nested)||Object.hasOwn(nested,"symbol"))&&text(nested.id)!==id||
               catalog&&Object.hasOwn(nested,"contract_value")&&positive(nested.contract_value)!==positive(catalog.lot)||
               catalog&&terms[id]&&!consistentPositionFacts(p,id,catalog.symbol,terms[id]!.currency,terms[id]!,owner)||
               aliases.some(x=>typeof x!=="string"||!x||catalog&&x!==catalog.symbol)||aliases.length===2&&aliases[0]!==aliases[1]||
               typeof symbol==="string"&&instruments.some(i=>i.symbol===symbol&&i.id!==id)||
               !positionCurrency(p,catalog)||["realized_pnl","unrealized_pnl"].some(k=>p[k]!=null&&amount(p[k])!==0n))invalid=true;
            continue;
        }
        open=true;
        const size=lots(p.size);
        if(size===null||size===0n||!qualifiedRow(p,id,instruments,terms,proofTerms,owner)){invalid=true;continue;}
        qualified.add(id);
    }
    const qualifiedPositions=[...qualified].sort();
    if(invalid||legacy.unknownCurrency)return {account:bad,qualifiedPositions};
    if(open)return {account:{state:"open_positions",byCurrency:legacy.byCurrency} as AccountDisplay,qualifiedPositions};
    // A valid scoped flat inventory is zero open P&L. Only one *fully*
    // identified settlement wallet permits a scalar denomination.
    const assets=wallet.map(x=>currency(row(x).asset_symbol));
    const unique=[...new Set(assets)];
    const unit=assets.length&&assets.every(Boolean)&&unique.length===1?unique[0]:null;
    return {account:{state:"flat",byCurrency:unit?[{currency:unit,realizedOpen:present("0"),unrealized:present("0")}]:[]} as AccountDisplay,qualifiedPositions};
}
// Current raw fill-page identity/currency review for presentation only. Do
// not change reconciliation or risk proof; optional absent fields remain
// compatible with signed scoped responses, explicit contradictions do not.
// UUID spellings are one receipt for presentation purposes. Do not
// rewrite identities or change legacy non-UUID receipt matching.
const displayFillKey=(id:string)=>/^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(id)
    ?"uuid:"+id.replaceAll("-","").toLowerCase():"raw:"+id;
export function uniqueDisplayFillIds(ids:readonly unknown[]):boolean{
    const keys=new Set<string>();
    for(const value of ids){
        const id=text(value);if(!id)return false;
        const key=displayFillKey(id);if(keys.has(key))return false;keys.add(key);
    }
    return true;
}
export function displayFillPageQualified(raw:unknown[],instruments:Instrument[],terms:Record<string,ProductTerms>,owner:string|undefined){
    if(!owner||!canonicalId(owner)||!uniqueDisplayFillIds(raw.map(x=>row(x).id)))return false;
    return raw.every(item=>{
        const p=row(item),id=text(p.product_id);
        if(!id||!canonicalId(id)||!scopedOwner(p,owner))return false;
        const i=instruments.find(i=>i.id===id),t=terms[id],nested=row(p.product);
        if(((hasSettlementAlias(nested)||Object.hasOwn(nested,"symbol"))&&text(nested.id)!==id)||!positionCurrency(p,i))return false;
        return !i||!t||consistentPositionFacts(p,id,i.symbol,t.currency,t,owner);
    });
}
const digest=(x:unknown)=>createHash("sha256").update(canonical(x)).digest("hex");
function projection(p:PerformanceProjection){
    const ids=new Set(p.positions.map(x=>x.productId));
    return {positions:p.positions,assets:p.balances.map(x=>x.asset),fills:p.fills,metadataAt:p.metadataAt,
        instruments:p.instruments.filter(i=>ids.has(i.id)).map(i=>({id:i.id,symbol:i.symbol,lot:i.lot,settlementCurrency:i.settlementCurrency})),
        terms:[...ids].sort().map(id=>[id,p.riskProducts?.[id]??null,p.positionPnlProducts?.[id]??null])};
}
export function sealAccountPnl(p:PerformanceProjection,observedAt:string,owner:string,
    evidence:{account:AccountDisplay;qualifiedPositions:string[]},fillHistoryComplete:boolean,history?:ClosureHistory|null):AccountPnlProof{
    const body={revision:accountPnlRevision,observedAt,venueUserId:owner,...evidence,fillHistoryComplete,...(fillHistoryComplete&&history!==undefined?{history}:{})};
    return {...body,digest:digest([body,projection(p)])};
}
export function verifiedAccountPnl(s:TestnetBrokerStatus|null|undefined,owner:string|undefined):AccountPnlProof|null{
    try{
        const proof=s?.sync?.accountPnlProof;
        if(!s||!proof||!owner||!canonicalId(owner)||proof.revision!==accountPnlRevision||proof.venueUserId!==owner||
           s.sync?.riskVenueUserId!==owner||s.provider!=="delta-india"||s.environment!=="india-testnet"||s.mode!=="TESTNET"||
           proof.observedAt!==s.lastVerifiedAt||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(proof.observedAt)||
           new Date(proof.observedAt).toISOString()!==proof.observedAt||typeof proof.fillHistoryComplete!=="boolean")return null;
        const {digest:expected,...body}=proof;
        const {account,qualifiedPositions}=body;
        if(!account||!["flat","open_positions","unverified_currency"].includes(account.state)||!Array.isArray(account.byCurrency)||
           !Array.isArray(qualifiedPositions)||new Set(qualifiedPositions).size!==qualifiedPositions.length||
           qualifiedPositions.some(id=>!canonicalId(id)||!s.positions.some(p=>p.productId===id&&!zeroSize(p.size)))||
           new Set(account.byCurrency.map(r=>r.currency)).size!==account.byCurrency.length||
           account.byCurrency.some(r=>!currency(r.currency)||[r.realizedOpen,r.unrealized].some(v=>!v||
               (v.reason==="available"?typeof v.value!=="string"||amount(v.value)===null:
                 v.value!==null||!["missing_evidence","missing_mark","unverified_currency"].includes(v.reason))))||
           account.state==="unverified_currency"&&account.byCurrency.length!==0||
           account.state==="flat"&&(s.positions.some(p=>!zeroSize(p.size))||account.byCurrency.length>1||
             account.byCurrency.some(r=>[r.realizedOpen,r.unrealized].some(v=>v.reason!=="available"||v.value!=="0")))||
           account.state==="open_positions"&&(!s.positions.some(p=>!zeroSize(p.size))||!account.byCurrency.length))return null;
        const age=Date.parse(proof.observedAt)-s.sync.metadataAt;
        if(body.account.state==="open_positions"&&(!Number.isSafeInteger(age)||age<0||age>=300000))return null;
        if(expected!==digest([body,projection({...s,metadataAt:s.sync.metadataAt,riskProducts:s.sync.riskProducts,positionPnlProducts:s.sync.positionPnlProducts})]))return null;
        return proof;
    }catch{return null;}
}
// Separate display term lookup; riskProducts are never altered.
export function qualifiedBotDisplayTerms(s:TestnetBrokerStatus,product:string,symbol:string):ProductTerms|undefined{
    const age=Date.parse(s.lastVerifiedAt??"")-(s.sync?.metadataAt??NaN);
    if(!Number.isSafeInteger(age)||age<0||age>=300000)return undefined;
    const matches=s.instruments.filter(i=>i.id===product),i=matches[0],t=s.sync?.riskProducts?.[product],q=s.sync?.positionPnlProducts?.[product];
    return matches.length===1&&i?.symbol===symbol&&currency(i.settlementCurrency)!==null&&t?.currency===i.settlementCurrency&&q?.currency===t.currency&&
        samePositionMultiplier(t.multiplier,q.multiplier)&&samePositionMultiplier(i.lot,t.multiplier)?t:undefined;
}
export function legacyAccountPnl(account:AccountDisplay|undefined){
    const one=account?.state!=="unverified_currency"&&account?.byCurrency.length===1?account.byCurrency[0]:undefined;
    return {realized:null,unrealized:one?.unrealized.value??null,currency:one?.currency??null};
}

type BotInput={id:string;revision:string;product:string;symbol?:string;terms:ProductTerms|undefined;venueUserId:string;now:number;
    journal:Journal;position:{size:string;markPrice:string|null;entryPrice:string|null}|null;exclusive:boolean;historyVerified:boolean;micros:(x:unknown)=>number|null};

// FIFO confirmed-lot attribution, separate from venue pooled position P&L.
// Require authenticated admission genesis and terminal reconciliation proof;
// legacy or manually resolved execution histories cannot be guessed.
export function botPerformance(input:BotInput):BotPerformance{
    const {id,revision,product,symbol,terms,venueUserId,journal,now,micros,position,exclusive,historyVerified}=input;
    if(!terms||!currency(terms.currency)||positive(terms.multiplier)===null||!/^[1-9]\d{0,19}$/.test(venueUserId))return noBot(id,revision,"unverified_currency");
    const invalid=()=>({...noBot(id,revision,"incomplete_journal"),currency:terms.currency});
    const multiplier=positive(terms.multiplier)!;
    if(journal.intents.length>10000||journal.fills.length>10000)return invalid();
    const byClient=new Map<string,Journal["fills"]>(),seen=new Set<string>(),clients=new Set<string>();
    for(const f of journal.fills){
        if(typeof f.venueId!=="string"||!f.venueId||seen.has(displayFillKey(f.venueId)))return invalid();
        seen.add(displayFillKey(f.venueId));
        const group=byClient.get(f.clientId)??[];group.push(f);byClient.set(f.clientId,group);
    }
    const ordered:{size:bigint;price:bigint;fee:bigint|null;time:number;close:boolean}[]=[];
    let genesis=false;
    for(const i of journal.intents){
        if(clients.has(i.clientId))return invalid();clients.add(i.clientId);
        const t=row(i.terms),first=row(i.submitting),last=row(i.observed),matched=byClient.get(i.clientId)??[];
        byClient.delete(i.clientId);
        const size=lots(t.size);
        if(t.product!==product||!size||size<0n||!["buy","sell"].includes(String(t.side))||!["open","close"].includes(String(t.action)))return invalid();
        if(i.state==="not_dispatched"){
            if(!provenLocalAbort(i,matched))return invalid();
            continue;
        }
        if(i.state==="observed_rejected"){
            if(i.venueOrderId||matched.length||last.rawState!=="rejected"||last.status!==400||last.code!=="insufficient_margin")return invalid();
            continue;
        }
        const basis=row(first.riskBasis);
        const admitted=basis.admittedAt;
        if(basis.venueUserId!==venueUserId||typeof admitted!=="number"||!Number.isSafeInteger(admitted)||admitted<=0||admitted>now||
           typeof basis.generation!=="string"||!/^\d+$/.test(basis.generation)||
           basis.flatGenesis!==!genesis||(!genesis&&t.action!=="open")||
           first.product!==product||first.side!==t.side||first.action!==t.action||lots(first.size)!==size||
           !termsEqual({currency:String(basis.currency),multiplier:String(basis.multiplier)},terms))return invalid();
        genesis=true;
        const remaining=lots(last.remaining);
        if(!i.venueOrderId||last.venueId!==i.venueOrderId||last.riskVenueUserId!==venueUserId||remaining===null||remaining<0n||remaining>size||
          !(i.state==="observed_filled"&&remaining===0n&&["filled","closed"].includes(String(last.rawState))||
            i.state==="observed_canceled"&&["cancelled","canceled"].includes(String(last.rawState))))return invalid();
        let total=0n;
        for(const f of matched){
            const r=row(f.facts),p=qualifiedProduct(r.product,product),q=lots(r.size),price=positive(r.price),time=micros(r.created_at);
            if(!p||!termsEqual(p,terms)||!scopedOwner(r,venueUserId)||!settlementAliasesAgree(r,terms.currency)||!settlementAliasesAgree(r.product,terms.currency)||
               (r.client_order_id!=null&&r.client_order_id!==i.clientId)||
               (symbol!==undefined&&(r.product_symbol!=null&&r.product_symbol!==symbol||row(r.product).symbol!=null&&row(r.product).symbol!==symbol))||r.id!==f.venueId||r.order_id!==i.venueOrderId||r.product_id!==product||
               r.side!==t.side||r.settling_asset_symbol!==terms.currency||!q||q<0n||price===null||time===null||time<admitted*1000||time>now*1000||
               (r.fill_type!=null&&r.fill_type!=="normal"))return invalid();
            // Explicit settling-asset commission only; the generic commission
            // can have different semantics. Unknown fees stay unknown.
            const signedFee=amount(row(r.meta_data).total_commission_in_settling_asset);
            // Negative generic commissions may be rebates, but the signed
            // settling-asset total has no verified credit semantics here.
            const fee=signedFee!==null&&signedFee>=0n?signedFee:null;
            ordered.push({size:t.side==="buy"?q:-q,price,fee,time,close:t.action==="close"});total+=q;
        }
        if(total!==size-remaining)return invalid();
    }
    if(byClient.size)return invalid();
    ordered.sort((a,b)=>a.time-b.time);
    const queue:{size:bigint;price:bigint}[]=[];
    let head=0,net=0n,realized=0n,fees:bigint|null=0n;
    // Independent pooled basis is compared against Delta's reported entry;
    // the realized/marked attribution itself remains FIFO, as designed.
    let basisN=0n,basisD=1n;
    const gcd=(a:bigint,b:bigint)=>{while(b)[a,b]=[b,a%b];return abs(a);};
    for(let j=0;j<ordered.length;j++){
        const f=ordered[j]!;
        if(j&&ordered[j-1]!.time===f.time)return invalid();
        const same=net===0n||(net>0n)===(f.size>0n);
        if(f.close&&(same||abs(f.size)>abs(net)))return invalid();
        if(!f.close&&!same)return invalid();
        if(same){
            basisN=basisN*abs(net)+f.price*abs(f.size)*basisD;
            basisD*=abs(net+f.size);
            const g=gcd(basisN,basisD);basisN/=g;basisD/=g;
            if(basisN.toString().length>1024||basisD.toString().length>1024)return invalid();
            queue.push({size:f.size,price:f.price});
        }
        else{
            let left=abs(f.size);
            while(left){
                const open=queue[head];if(!open)return invalid();
                const count=left<abs(open.size)?left:abs(open.size),signed=open.size>0n?count:-count;
                realized+=linear(signed,open.price,f.price,multiplier);
                open.size-=signed;left-=count;if(open.size===0n)head++;
            }
        }
        net+=f.size;if(net===0n){basisN=0n;basisD=1n;}
        fees=fees===null||f.fee===null?null:fees+f.fee;
    }
    const result:BotPerformance={id,revision,currency:terms.currency,realized:fees===null?absent("missing_evidence"):money(round(realized-fees*SCALE,SCALE)),fees:money(fees),unrealized:absent("inventory_mismatch")};
    // Confirmed flat bot history has no open inventory to value; for open
    // lots require exclusive account position evidence, never attribute a
    // different bot's or manual position's mark/P&L to this bot.
    if(net===0n)result.unrealized=present("0");
    else if(exclusive&&historyVerified&&position&&lots(position.size)===net&&positive(position.entryPrice)!==null&&positive(position.entryPrice)!*basisD===basisN){
        const mark=positive(position.markPrice);
        result.unrealized=mark===null?absent("missing_mark"):money(round(queue.slice(head).reduce((n,q)=>n+linear(q.size,q.price,mark,multiplier),0n),SCALE));
    }
    return result;
}
export {noBot};

// The existing account fill snapshot carries the complete retained history
// only below its 1,000-row cap. Match every venue fill since the bot's proved
// flat admission; any unknown/missing timestamp, extra fill, duplicate or
// conflict may be manual activity and invalidates current mark attribution.
export function verifyBotHistory(journal:Journal,product:string,history:{id:string;productId:string;side:string|null;size:string;price:string;createdAt:string|null}[],micros:(x:unknown)=>number|null,asOf:number):boolean{
    if(history.length>=1000||journal.fills.length>10000||journal.intents.length>10000)return false;
    // A local non-send is never the start of actual venue history; reject
    // contradictory proof before looking for the first dispatched genesis.
    const filledClients=new Set(journal.fills.map(f=>f.clientId));
    if(journal.intents.some(i=>i.state==="not_dispatched"&&(filledClients.has(i.clientId)||!provenLocalAbort(i,[]))))return false;
    const genesis=journal.intents.find(i=>i.state!=="not_dispatched"&&row(row(i.submitting).riskBasis).flatGenesis===true);
    const admitted=row(row(genesis?.submitting).riskBasis).admittedAt;
    if(typeof admitted!=="number"||!Number.isSafeInteger(admitted)||admitted<=0||admitted>asOf)return false;
    const expected=new Map(journal.fills.map(f=>[f.venueId,row(f.facts)]));
    if(expected.size!==journal.fills.length)return false;
    for(const f of history){
        if(f.productId!==product)continue;
        const time=micros(f.createdAt);
        if(time===null||time>asOf*1000)return false;
        if(time<admitted*1000)continue;
        const r=expected.get(f.id);
        if(!r||r.side!==f.side||lots(r.size)!==lots(f.size)||positive(r.price)!==positive(f.price)||micros(r.created_at)!==time)return false;
        expected.delete(f.id);
    }
    return expected.size===0;
}

// Exchange position P&L is cumulative since opening. Only a flat transition
// supplies a final amount. Never add interim snapshots or reconstruct from fees.
type ClosingFact={id:string;after:string;unit:string;amount:string|null};
type ClosureHistory={facts:ClosingFact[];summary?:{
    from:string;observedAt:string;byCurrency:{currency:string;value:string;closes:number}[]
}};
export function closureHistory(raw:unknown[],prior:ClosureHistory|undefined,
    fills:TestnetBrokerStatus["fills"],positions:TestnetPosition[],instruments:Instrument[],
    observedAt:string,owner:string,micros:(v:unknown)=>number|null):ClosureHistory|undefined{
    try{
        const retained=new Map(fills.map(f=>[f.id,f]));
        const facts=new Map(prior?.facts.map(f=>[f.id,f]));
        for(const item of raw){
            const r=row(item),id=text(r.id),post=row(row(r.meta_data).new_position);
            const fill=id&&retained.get(id);
            if(!id||!fill||text(r.product_id)!==fill.productId)return;
            const unit=currency(r.settling_asset_symbol??row(row(r.product).settling_asset).symbol??
                instruments.find(i=>i.id===fill.productId)?.settlementCurrency);
            if(!unit||!scopedOwner(post,owner)||(Object.hasOwn(post,"product_id")&&text(post.product_id)!==fill.productId)||!positionCurrency(post,{settlementCurrency:unit}))return;
            const after=format(decimal(text(post.size)??""));
            const amount=after==="0"?format(decimal(text(post.realized_pnl)??"")):null;
            const fact={id,after,amount,unit};
            if(facts.has(id)&&canonical(facts.get(id))!==canonical(fact))return;
            facts.set(id,fact);
        }
        const ordered=fills.map(f=>({f,time:micros(f.createdAt)??0})).sort((a,b)=>a.time-b.time);
        const inventory=new Map<string,{size:bigint;time:number;unit:string}>();
        const totals=new Map<string,{sum:bigint;closes:number}>();
        for(const {f,time} of ordered){
            const fact=facts.get(f.id),prev=inventory.get(f.productId);
            if(!fact||time<=0||time>Date.parse(observedAt)*1000||!f.side||
                (prev&&(prev.time===time||prev.unit!==fact.unit)))return;
            const before=prev?.size??0n,size=decimal(f.size),after=decimal(fact.after);
            if(size<=0n||before+(f.side==="buy"?size:-size)!==after||before*after<0n)return;
            inventory.set(f.productId,{size:after,time,unit:fact.unit});
            if(after===0n){
                const total=totals.get(fact.unit)??{sum:0n,closes:0};
                total.sum+=decimal(fact.amount??"");
                total.closes++;
                totals.set(fact.unit,total);
            }
        }
        const open=new Map(positions.map(p=>[p.productId,decimal(p.size)]));
        if(open.size!==positions.length)return;
        for(const [id,{size}] of inventory){
            if(size!==(open.get(id)??0n))return;
            open.delete(id);
        }
        if([...open.values()].some(size=>size!==0n))return;
        const history:ClosureHistory={facts:[...facts.values()]};
        if(totals.size)history.summary={observedAt,from:new Date(ordered[0].time/1000).toISOString(),
            byCurrency:[...totals].map(([currency,{sum,closes}])=>({currency,value:format(sum),closes}))};
        return history;
    }catch{return undefined;}
}
