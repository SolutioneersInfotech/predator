// Internal, optional capture from *existing* authorized lossless GET responses.
// No transport, credentials, full provider payloads, or public API fields.
import {createHash} from "node:crypto";
import {canonical} from "../backtest/manifest.js";
import type {OrderScope,CandidateIdentity} from "./orderEvidence.js";
type Row=Record<string,unknown>;
type Interval={started:number;ended:number};
export type OpenOrderCapture={revision:"testnet-open-orders.1";scope:OrderScope;interval:Interval;observedAt:string;
    orders:Row[];projectionDigest:string;digest:string};
export type ReconciliationCapture={revision:"testnet-order-reconciliation.1";identity:CandidateIdentity;
    interval:Interval;lookup:Row;fillCount:number;fillDigest:string;digest:string};
const hash=(v:unknown)=>createHash("sha256").update(canonical(v)).digest("hex");
const row=(v:unknown):Row=>{if(!v||typeof v!=="object"||Array.isArray(v))throw Error("evidence");return v as Row;};
function need(v:unknown):asserts v{if(!v)throw Error("evidence");}
const text=(v:unknown,re:RegExp)=>typeof v==="string"&&re.test(v);
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const uint=/^[1-9]\d{0,19}$/;
const lots=/^(0|[1-9]\d{0,14})$/;
const fillId=/^(?:[0-9a-f]{32}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/;
const client=/^[a-f0-9]{32}$/;
const currency=/^[A-Z0-9]{1,12}$/;
const decimal=/^-?(0|[1-9]\d{0,19})(\.\d{1,18})?$/;
const stamp=/^(?:[1-9]\d{15}|\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2}))$/;
const validScope=(s:OrderScope)=>!!s&&text(s.tenantId,uuid)&&text(s.memberId,uuid)&&text(s.venueUserId,uint)&&text(s.generation,/^(0|[1-9]\d{0,19})$/);
export const sameOrderScope=(a:OrderScope,b:OrderScope)=>validScope(a)&&validScope(b)&&a.tenantId===b.tenantId&&a.memberId===b.memberId&&a.venueUserId===b.venueUserId&&a.generation===b.generation;
const scopeCopy=(s:OrderScope):OrderScope=>({tenantId:s.tenantId,memberId:s.memberId,venueUserId:s.venueUserId,generation:s.generation});
const validInterval=(i:Interval)=>!!i&&Number.isSafeInteger(i.started)&&Number.isSafeInteger(i.ended)&&i.started>0&&i.ended>=i.started&&i.ended-i.started<15000;
const sameIdentity=(a:CandidateIdentity,b:CandidateIdentity)=>sameOrderScope(a,b)&&a.botId===b.botId&&a.product===b.product&&a.clientId===b.clientId;
function selected(r:Row,key:string,check:(v:unknown)=>boolean,out:Row,optional=false){
    if(!Object.hasOwn(r,key)&&optional)return;
    need(check(r[key]));out[key]=r[key];
}
const id=(v:unknown)=>text(v,uint);
const side=(v:unknown)=>v==="buy"||v==="sell";
const date=(v:unknown)=>text(v,stamp);
function order(value:unknown):Row{
    const r=row(value),out:Row={};
    // Service also validates against the qualified catalogue, before projection.
    // Never silently discard a contradictory explicit nested identity.
    if(Object.hasOwn(r,"product")){
        const p=row(r.product);need(!Object.hasOwn(p,"id")||p.id===r.product_id);
        if(Object.hasOwn(p,"symbol")&&Object.hasOwn(r,"product_symbol"))need(p.symbol===r.product_symbol);
    }
    for(const k of ["id","product_id"])selected(r,k,id,out);
    selected(r,"client_order_id",v=>text(v,client),out);
    selected(r,"side",side,out);
    selected(r,"order_type",v=>v==="market_order",out);
    for(const k of ["size","unfilled_size"])selected(r,k,v=>text(v,lots),out);
    selected(r,"reduce_only",v=>typeof v==="boolean",out);
    selected(r,"state",v=>typeof v==="string"&&["open","pending","closed","filled","canceled","cancelled"].includes(v),out);
    selected(r,"user_id",id,out,true);
    for(const k of ["created_at","updated_at"])selected(r,k,date,out,true);
    for(const k of ["limit_price","stop_order_type","stop_price","bracket_stop_loss_price","bracket_take_profit_price","bracket_trail_amount",
        "bracket_stop_loss_limit_price","bracket_take_profit_limit_price","trail_amount"])selected(r,k,v=>v===null,out,true);
    selected(r,"bracket_order",v=>v===false,out,true);
    return out;
}
function fill(value:unknown):Row{
    const r=row(value),out:Row={};
    selected(r,"id",v=>text(v,fillId),out);
    for(const k of ["order_id","product_id"])selected(r,k,id,out);
    selected(r,"side",side,out);selected(r,"size",v=>text(v,lots),out);
    selected(r,"price",v=>text(v,decimal),out);selected(r,"created_at",date,out);
    selected(r,"user_id",id,out,true);selected(r,"client_order_id",v=>text(v,client),out,true);
    selected(r,"fill_type",v=>v==="normal",out,true);selected(r,"settling_asset_symbol",v=>text(v,currency),out,true);
    const asset=(v:unknown)=>{const a=row(v),result:Row={};selected(a,"symbol",v=>text(v,currency),result);return result;};
    if(Object.hasOwn(r,"settling_asset"))out.settling_asset=asset(r.settling_asset);
    if(Object.hasOwn(r,"product")){const p=row(r.product),result:Row={};selected(p,"id",id,result);if(Object.hasOwn(p,"settling_asset"))result.settling_asset=asset(p.settling_asset);out.product=result;}
    return out;
}
function fills(values:readonly unknown[]):Row[]{
    need(Array.isArray(values)&&values.length<=1000);
    const result=values.map(fill).sort((a,b)=>String(a.id).localeCompare(String(b.id)));
    need(new Set(result.map(f=>String(f.id).replaceAll("-",""))).size===result.length);
    return result;
}
function orders(values:readonly unknown[]):Row[]{
    need(Array.isArray(values)&&values.length<=100);
    const result=values.map(order).sort((a,b)=>String(a.id).localeCompare(String(b.id)));
    need(new Set(result.map(o=>o.id)).size===result.length&&new Set(result.map(o=>o.client_order_id)).size===result.length);
    return result;
}
// The product page must independently establish unambiguous associations
// before existing reconciliation filters rows by order ID. A malformed row
// outside the matched subset must not be silently dropped by optional proof.
export function completeProductFillIdentities(raw:readonly unknown[],product:string,owner:string,symbol:string):boolean{
    try{
        need(Array.isArray(raw)&&raw.length<=1000&&id(product)&&id(owner)&&typeof symbol==="string"&&symbol.length>0);
        const ids=new Set<string>();
        for(const value of raw){
            const r=row(value);
            need(text(r.id,fillId)&&text(r.order_id,uint)&&r.product_id===product&&
                (!Object.hasOwn(r,"user_id")||r.user_id===owner)&&(!Object.hasOwn(r,"product_symbol")||r.product_symbol===symbol));
            if(Object.hasOwn(r,"product")){
                const nested=row(r.product);
                need((!Object.hasOwn(nested,"id")||nested.id===product)&&(!Object.hasOwn(nested,"symbol")||nested.symbol===symbol));
            }
            const canonicalId=String(r.id).replaceAll("-","");
            need(!ids.has(canonicalId));ids.add(canonicalId);
        }
        return true;
    }catch{return false;}
}
export function captureOpenOrders(scope:OrderScope,interval:Interval,observedAt:string,raw:readonly unknown[],projection:unknown):OpenOrderCapture|undefined{
    try{
        need(validScope(scope)&&validInterval(interval)&&Date.parse(observedAt)===interval.ended);
        const body={revision:"testnet-open-orders.1" as const,scope:scopeCopy(scope),interval:{started:interval.started,ended:interval.ended},observedAt,orders:orders(raw),projectionDigest:hash(projection)};
        need(body.orders.every(o=>!Object.hasOwn(o,"user_id")||o.user_id===scope.venueUserId));
        return {...body,digest:hash(body)};
    }catch{return undefined;}
}
export function captureReconciliation(identity:CandidateIdentity,interval:Interval,rawLookup:unknown,rawFills:readonly unknown[]):ReconciliationCapture|undefined{
    try{
        need(validScope(identity)&&text(identity.botId,uuid)&&text(identity.product,uint)&&text(identity.clientId,client)&&validInterval(interval));
        const lookup=order(rawLookup),matched=fills(rawFills);
        need((!Object.hasOwn(lookup,"user_id")||lookup.user_id===identity.venueUserId)&&
            lookup.client_order_id===identity.clientId&&lookup.product_id===identity.product&&
            matched.every(f=>(!Object.hasOwn(f,"user_id")||f.user_id===identity.venueUserId)&&
                f.order_id===lookup.id&&f.product_id===identity.product&&(!Object.hasOwn(f,"client_order_id")||f.client_order_id===identity.clientId)));
        const body={revision:"testnet-order-reconciliation.1" as const,identity:{...scopeCopy(identity),botId:identity.botId,product:identity.product,clientId:identity.clientId},
            interval:{started:interval.started,ended:interval.ended},lookup,fillCount:matched.length,fillDigest:hash(matched)};
        return {...body,digest:hash(body)};
    }catch{return undefined;}
}
// A GET digest and count committed in the latest observed event independently
// corroborate existing raw journal receipts. Never manufacture lookup facts
// from terms, projected display rows, or an earlier missing event.
export function recoverReconciliation(stored:unknown,identity:CandidateIdentity,journalFills:readonly unknown[],open:OpenOrderCapture,now:number){
    try{
        const r=stored as ReconciliationCapture;
        need(r?.revision==="testnet-order-reconciliation.1"&&sameIdentity(r.identity,identity)&&validInterval(r.interval)&&
            r.interval.ended<=open.interval.started&&now>=open.interval.ended&&now-r.interval.started<15000);
        const reconstructed=captureReconciliation(identity,r.interval,r.lookup,journalFills);
        need(reconstructed&&canonical(reconstructed)===canonical(r));
        return {lookup:reconstructed.lookup,venueFills:fills(journalFills)};
    }catch{return undefined;}
}
export function recoverOpenOrders(stored:unknown,scope:OrderScope,observedAt:string,projection:unknown,now:number){
    try{
        const r=stored as OpenOrderCapture;
        need(r?.revision==="testnet-open-orders.1"&&sameOrderScope(r.scope,scope)&&r.observedAt===observedAt&&
            validInterval(r.interval)&&now>=r.interval.ended&&now-r.interval.started<15000);
        const reconstructed=captureOpenOrders(scope,r.interval,observedAt,r.orders,projection);
        need(reconstructed&&canonical(reconstructed)===canonical(r));
        return reconstructed;
    }catch{return undefined;}
}
