// B29 follow-up, pure evidence classifier. Not an execution/admission decision.
// Collector must authenticate the scope and prove complete, coherent GET cuts
// under the canonical venue lock, then persist reconciliation before calling.
// No caller is wired in stage A; all deployment gates remain unchanged.
import {decimal} from "../quantitative/decimal.js";
import type {JournalIntent,JournalFill} from "./dailyLoss.js";

export type OrderScope = {
    tenantId: string; memberId: string; venueUserId: string; generation: string;
};
export type CandidateIdentity = OrderScope & {
    botId:string; product:string; clientId:string;
};
export type OrderCandidate = {
    scope: OrderScope; botId: string; product: string; intent: JournalIntent;
    lookup: unknown; journalFills: readonly JournalFill[]; venueFills: readonly unknown[];
};
export type OrderEvidenceCut = {
    scope: OrderScope; authenticatedScope: OrderScope;
    asOf: number; now: number;
    // Explicit collector facts, not guessed from empty arrays or display projections.
    completeOpenOrders: boolean; completeCandidates: boolean; completeFills: boolean;
    openOrders: readonly unknown[];
    // Independent scoped candidate index from durable query, not inferred from
    // raw working order rows. Every indexed intent must have evidence.
    expectedCandidates: readonly CandidateIdentity[];
    candidates: readonly OrderCandidate[];
};
type Classified = {kind:"terminal"|"attributed_working";clientId:string;venueOrderId:string;
    botId:string;product:string;side:"buy"|"sell";reduceOnly:boolean;size:string;remaining:string};
export type OrderEvidence =
    {kind:"classified";orders:readonly Classified[]} |
    {kind:"unverified";reason:"scope"|"incomplete"|"stale"|"mismatch"|"unowned"};
type Row=Record<string,unknown>;
const row=(value:unknown):Row=>{
    if(!value||typeof value!=="object"||Array.isArray(value))throw Error("row");
    return value as Row;
};
function need(value:unknown):asserts value {if(!value)throw Error("unverified");}
const uint=(value:unknown,max=15)=>typeof value==="string"&&new RegExp("^[1-9]\\d{0,"+(max-1)+"}$").test(value)?value:null;
const uuid=(value:unknown)=>typeof value==="string"&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
// Delta's documented Fill identifier is UUID (both representations).
// Match raw/journal spelling exactly; deduplicate the underlying UUID.
const fillIdentity=(value:unknown)=>typeof value==="string"&&
    (/^[0-9a-f]{32}$/.test(value)||uuid(value))?value.replaceAll("-",""):null;
const generation=(value:unknown)=>typeof value==="string"&&/^(0|[1-9]\d{0,19})$/.test(value);
const validScope=(s:OrderScope)=>s&&uuid(s.tenantId)&&uuid(s.memberId)&&!!uint(s.venueUserId,20)&&generation(s.generation);
const equalScope=(a:OrderScope,b:OrderScope)=>a.tenantId===b.tenantId&&a.memberId===b.memberId&&a.venueUserId===b.venueUserId&&a.generation===b.generation;
function lots(v:unknown,allowZero=false):bigint {
    need(typeof v==="string"&&/^(0|[1-9]\d{0,14})$/.test(v));
    const n=BigInt(v);need(allowZero||n>0n);return n;
}
function positivePrice(v:unknown):bigint {
    need(typeof v==="string");
    const n=decimal(v);need(n>0n);return n;
}
function exactMicros(value:unknown):number {
    need(typeof value==="string");
    if(/^[1-9]\d{15}$/.test(value)){
        const n=Number(value);need(Number.isSafeInteger(n));return n;
    }
    const parts=/^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,6}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
    need(parts);
    const [,date,hour,minute,second,fraction="",zone]=parts;
    const midnight=Date.parse(date!);
    need(Number.isFinite(midnight)&&new Date(midnight).toISOString().slice(0,10)===date);
    const n=Date.parse(`${date}T${hour}:${minute}:${second}${zone}`)*1000+Number(fraction.padEnd(6,"0"));
    need(Number.isSafeInteger(n)&&n>0);return n;
}
function sameOwnerFact(r:Row,scope:OrderScope){
    // If a raw venue receipt supplies an account identifier, it must agree
    // with the independently authenticated account; no coercion or fallback.
    need(!Object.hasOwn(r,"user_id")||r.user_id===scope.venueUserId);
}
function equalJson(a:unknown,b:unknown):boolean {
    if(a===b)return true;
    if(!a||!b||typeof a!=="object"||typeof b!=="object"||Array.isArray(a)||Array.isArray(b))return false;
    const x=row(a),y=row(b),keys=Object.keys(x).sort(),other=Object.keys(y).sort();
    return keys.length===other.length&&keys.every((k,i)=>k===other[i]&&equalJson(x[k],y[k]));
}
function exactOrder(value:unknown,scope:OrderScope,client:string,id:string,product:string,side:"buy"|"sell",size:bigint,reduceOnly:boolean,admittedAt:number,asOf:number) {
    const r=row(value);sameOwnerFact(r,scope);
    for(const name of ["limit_price","stop_order_type","stop_price","bracket_stop_loss_price","bracket_take_profit_price","bracket_trail_amount"])
        need(!Object.hasOwn(r,name)||r[name]===null);
    need(!Object.hasOwn(r,"bracket_order")||r.bracket_order===false);
    const created=Object.hasOwn(r,"created_at")?exactMicros(r.created_at):null;
    const updated=Object.hasOwn(r,"updated_at")?exactMicros(r.updated_at):null;
    for(const time of [created,updated])if(time!==null)need(time>=admittedAt*1000&&time<=asOf*1000);
    need(created===null||updated===null||updated>=created);
    need(r.client_order_id===client&&r.id===id&&r.product_id===product&&r.side===side&&
        r.order_type==="market_order"&&r.reduce_only===reduceOnly&&lots(r.size)===size&&
        typeof r.state==="string"&&["open","pending","closed","filled","cancelled","canceled"].includes(r.state));
    const remaining=lots(r.unfilled_size,true);need(remaining<=size);
    const working=r.state==="open"||r.state==="pending";
    // A remaining-zero working receipt conflicts with filled disposition;
    // closed/filled with remaining quantity is not a proved terminal fill.
    need(working?remaining>0n:(r.state==="closed"||r.state==="filled")?remaining===0n:true);
    return {state:r.state,remaining,working};
}
function classify(scope:OrderScope,c:OrderCandidate,asOf:number,open:Map<string,unknown>,seenFills:Set<string>):Classified {
    need(validScope(c.scope)&&equalScope(c.scope,scope)&&uuid(c.botId)&&uint(c.product));
    const i=c.intent;
    need(typeof i.clientId==="string"&&/^[a-f0-9]{32}$/.test(i.clientId)&&uint(i.venueOrderId));
    const venueOrderId=i.venueOrderId!;
    const t=row(i.terms),first=row(i.submitting),last=row(i.observed),basis=row(first.riskBasis);
    need(equalJson(t,first)&&basis.venueUserId===scope.venueUserId&&basis.generation===scope.generation&&
        typeof basis.admittedAt==="number"&&Number.isSafeInteger(basis.admittedAt)&&basis.admittedAt>0&&basis.admittedAt<=asOf&&
        typeof basis.flatGenesis==="boolean"&&typeof basis.currency==="string"&&/^[A-Z0-9]{1,12}$/.test(basis.currency)&&positivePrice(basis.multiplier)>0n&&
        t.product===c.product&&(t.side==="buy"||t.side==="sell")&&(t.action==="open"||t.action==="close")&&t.limit===null&&
        typeof t.size==="number"&&Number.isSafeInteger(t.size));
    const size=lots(String(t.size)),reduceOnly=t.action==="close",side=t.side;
    const observed=exactOrder(c.lookup,scope,i.clientId,venueOrderId,c.product,side,size,reduceOnly,basis.admittedAt,asOf);
    const state=observed.working?"observed_working":
        observed.state==="closed"||observed.state==="filled"?"observed_filled":"observed_canceled";
    // A matching lookup does NOT repair a stale/unresolved durable intent.
    need(i.state===state&&last.venueId===venueOrderId&&last.rawState===observed.state&&last.riskVenueUserId===scope.venueUserId&&
        typeof last.remaining==="number"&&Number.isSafeInteger(last.remaining)&&lots(String(last.remaining),true)===observed.remaining);
    if(observed.working){
        need(open.has(venueOrderId));
        const listed=exactOrder(open.get(venueOrderId),scope,i.clientId,venueOrderId,c.product,side,size,reduceOnly,basis.admittedAt,asOf);
        need(listed.working&&listed.state===observed.state&&listed.remaining===observed.remaining);
        open.delete(venueOrderId);
    }else need(!open.has(venueOrderId));
    need(c.journalFills.length<=10000&&c.venueFills.length<=10000&&c.journalFills.length===c.venueFills.length);
    const journal=new Map<string,Row>();
    for(const f of c.journalFills){
        const identity=fillIdentity(f.venueId);
        need(identity&&f.clientId===i.clientId&&!seenFills.has(identity));
        seenFills.add(identity);journal.set(f.venueId,row(f.facts));
    }
    let total=0n;
    for(const value of c.venueFills){
        const v=row(value),id=v.id;
        need(typeof id==="string"&&fillIdentity(id)&&journal.has(id));
        const j=journal.get(id)!;journal.delete(id);
        for(const r of [v,j]){
            sameOwnerFact(r,scope);
            need(r.id===id&&r.order_id===venueOrderId&&r.product_id===c.product&&r.side===side);
            need(!Object.hasOwn(r,"client_order_id")||r.client_order_id===i.clientId);
            need(!Object.hasOwn(r,"fill_type")||r.fill_type==="normal");
            need(!Object.hasOwn(r,"settling_asset_symbol")||r.settling_asset_symbol===basis.currency);
            if(Object.hasOwn(r,"product"))need(row(r.product).id===c.product);
            if(Object.hasOwn(r,"settling_asset"))need(row(r.settling_asset).symbol===basis.currency);
            if(Object.hasOwn(r,"product")&&Object.hasOwn(row(r.product),"settling_asset"))
                need(row(row(r.product).settling_asset).symbol===basis.currency);
        }
        const quantity=lots(v.size);
        need(lots(j.size)===quantity&&positivePrice(j.price)===positivePrice(v.price)&&
            exactMicros(v.created_at)===exactMicros(j.created_at));
        // No rounding or implicit timezone: a future/invalid receipt cannot qualify.
        need(exactMicros(v.created_at)>=basis.admittedAt*1000&&exactMicros(v.created_at)<=asOf*1000);
        total+=quantity;
        need(total<=size);
    }
    need(journal.size===0&&total===size-observed.remaining);
    return {kind:observed.working?"attributed_working":"terminal",clientId:i.clientId,venueOrderId,botId:c.botId,
        product:c.product,side,reduceOnly,size:size.toString(),remaining:observed.remaining.toString()};
}
export function classifyOrderEvidence(cut:OrderEvidenceCut):OrderEvidence {
    try{
        const {scope,authenticatedScope,asOf,now}=cut;
        if(!validScope(scope)||!validScope(authenticatedScope)||!equalScope(scope,authenticatedScope))
            return {kind:"unverified",reason:"scope"};
        if(!Number.isSafeInteger(asOf)||!Number.isSafeInteger(now)||!Number.isSafeInteger(asOf*1000)||!Number.isSafeInteger(now*1000)||asOf<=0||now<asOf||now-asOf>=15000)
            return {kind:"unverified",reason:"stale"};
        if(cut.completeOpenOrders!==true||cut.completeCandidates!==true||cut.completeFills!==true||
            !Array.isArray(cut.openOrders)||!Array.isArray(cut.candidates)||!Array.isArray(cut.expectedCandidates)||
            cut.openOrders.length>100||cut.candidates.length>100||cut.expectedCandidates.length>100)
            return {kind:"unverified",reason:"incomplete"};
        const expected=new Map<string,CandidateIdentity>();
        for(const identity of cut.expectedCandidates){
            if(!validScope(identity)||!equalScope(scope,identity)||!uuid(identity.botId)||!uint(identity.product)||
                typeof identity.clientId!=="string"||!/^[a-f0-9]{32}$/.test(identity.clientId)||expected.has(identity.clientId))
                return {kind:"unverified",reason:"incomplete"};
            expected.set(identity.clientId,identity);
        }
        if(expected.size!==cut.candidates.length)return {kind:"unverified",reason:"incomplete"};
        const open=new Map<string,unknown>(),clientIds=new Set<string>(),venueIds=new Set<string>(),fills=new Set<string>();
        for(const value of cut.openOrders){
            const r=row(value),id=uint(r.id);
            need(id&&!open.has(id));open.set(id,r);
        }
        const orders:Classified[]=[];let totalFills=0;
        for(const c of cut.candidates){
            const identity=expected.get(c.intent.clientId);
            need(identity&&equalScope(identity,c.scope)&&identity.botId===c.botId&&identity.product===c.product&&
                !clientIds.has(c.intent.clientId)&&typeof c.intent.venueOrderId==="string"&&!venueIds.has(c.intent.venueOrderId));
            expected.delete(c.intent.clientId);
            totalFills+=c.journalFills.length;need(totalFills<=10000);
            clientIds.add(c.intent.clientId);venueIds.add(c.intent.venueOrderId);
            orders.push(classify(scope,c,asOf,open,fills));
        }
        if(expected.size)return {kind:"unverified",reason:"incomplete"};
        if(open.size)return {kind:"unverified",reason:"unowned"};
        return {kind:"classified",orders};
    }catch{return {kind:"unverified",reason:"mismatch"};}
}
