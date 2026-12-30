import { abs, decimal, format, round, SCALE } from "../quantitative/decimal.js";
import { qualifiedProduct, provenLocalAbort, type Journal, type ProductTerms } from "./dailyLoss.js";

type Row=Record<string,unknown>;
type Reason="available"|"snapshot_unavailable"|"missing_evidence"|"unverified_currency"|"missing_mark"|"inventory_mismatch"|"incomplete_journal";
type Value={value:string|null;reason:Reason};
export type AccountPerformance={currency:string;realizedOpen:Value;unrealized:Value};
export const positionPnlRevision="verified-position-pnl.1" as const;
export type PositionPnlFact={productId:string;size:string;amount:string;currency:string;method:"venue_reported"|"linear_mark";symbol:string;multiplier:string};
export type PositionPnlEvidence=Omit<PositionPnlFact,"symbol"|"multiplier">&{revision:typeof positionPnlRevision;observedAt:string};
export type BotPerformance={id:string;revision:string;currency:string|null;realized:Value;unrealized:Value;fees:Value};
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
function consistentPositionFacts(p:Row,id:string,symbol:string,unit:string,t:ProductTerms,venueUserId?:string){
    if(Object.hasOwn(p,"user_id")&&(!venueUserId||!/^[1-9]\d{0,19}$/.test(text(p.user_id)??"")||text(p.user_id)!==venueUserId))return false;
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

type BotInput={id:string;revision:string;product:string;terms:ProductTerms|undefined;venueUserId:string;now:number;
    journal:Journal;position:{size:string;markPrice:string|null;entryPrice:string|null}|null;exclusive:boolean;historyVerified:boolean;micros:(x:unknown)=>number|null};

// FIFO confirmed-lot attribution, separate from venue pooled position P&L.
// Require authenticated admission genesis and terminal reconciliation proof;
// legacy or manually resolved execution histories cannot be guessed.
export function botPerformance(input:BotInput):BotPerformance{
    const {id,revision,product,terms,venueUserId,journal,now,micros,position,exclusive,historyVerified}=input;
    if(!terms||!currency(terms.currency)||positive(terms.multiplier)===null)return noBot(id,revision,"unverified_currency");
    const invalid=()=>({...noBot(id,revision,"incomplete_journal"),currency:terms.currency});
    const multiplier=positive(terms.multiplier)!;
    if(journal.intents.length>10000||journal.fills.length>10000)return invalid();
    const byClient=new Map<string,Journal["fills"]>(),seen=new Set<string>(),clients=new Set<string>();
    for(const f of journal.fills){
        if(seen.has(f.venueId))return invalid();
        seen.add(f.venueId);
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
            if(!p||!termsEqual(p,terms)||r.id!==f.venueId||r.order_id!==i.venueOrderId||r.product_id!==product||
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
