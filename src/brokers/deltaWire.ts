import {createHash} from "node:crypto";
import {object,numeric} from "../marketData/delta/wire.js";
import {symbolPattern} from "../marketData/public/catalogue.js";
import type {Balance,Fill,Order,Position,PrivateObservation,Terms} from "./registry.js";

export const identifier=(v:unknown)=>typeof v==="string"&&/^\d{1,20}$/.test(v)?v:null;
const requiredId=(v:unknown)=>{const id=identifier(v);if(id===null)throw Error("broker_wire_invalid");return id;};
const code=(v:unknown)=>typeof v==="string"&&/^[A-Za-z0-9_.-]{1,40}$/.test(v)?v:null;
const money=(v:unknown)=>v==null?null:numeric(v);
const side=(v:unknown)=>v==="buy"||v==="sell"?v:null;
export const rows=(v:unknown)=>{if(!Array.isArray(v)||v.length>250)throw Error("broker_wire_invalid");return v;};

export function balance(value:unknown):Balance {
    const r=object(value),asset=code(r.asset_symbol);
    if(!asset)throw Error("broker_wire_invalid");
    return {asset,balance:money(r.balance),available:money(r.available_balance),blockedMargin:money(r.blocked_margin)};
}
export function position(value:unknown):Position {
    const r=object(value);
    return {productId:requiredId(r.product_id),size:numeric(r.size),entryPrice:money(r.entry_price),margin:money(r.margin),
        liquidationPrice:money(r.liquidation_price)};
}
export function order(value:unknown):Order {
    const r=object(value), state=r.state??r.status;
    return {id:requiredId(r.id),productId:requiredId(r.product_id),side:side(r.side),size:money(r.size),
        remaining:money(r.unfilled_size),limit:money(r.limit_price),state:
        state==="open"||state==="pending"||state==="filled"||state==="cancelled"||state==="canceled"||state==="rejected"
            ? state==="cancelled"?"canceled":state : "unknown"};
}
export function fill(value:unknown):Fill {
    const r=object(value);
    return {id:requiredId(r.id),orderId:identifier(r.order_id),productId:requiredId(r.product_id),side:side(r.side),
        size:numeric(r.size),price:numeric(r.price),fee:money(r.commission)};
}
export function productTerms(value:unknown,leverage:unknown):Terms {
    const r=object(value), productId=requiredId(r.id);
    if(typeof r.symbol!=="string"||!symbolPattern.test(r.symbol))throw Error("broker_wire_invalid");
    const specs=r.product_specs?object(r.product_specs):{};
    const settlement=r.settling_asset?code(object(r.settling_asset).symbol):null;
    const term={productId,symbol:r.symbol,kind:code(r.contract_type)??"unknown",
        payoff:r.is_quanto===true?"quanto":r.is_inverse===true?"inverse":code(r.notional_type),
        tick:money(r.tick_size),contractValue:money(r.contract_value),contractUnit:code(r.contract_unit_currency),
        lot:money(r.lot_size),settlementCurrency:settlement,initialMargin:money(r.initial_margin),
        maintenanceMargin:money(r.maintenance_margin),fundingMethod:code(r.funding_method),
        fundingInterval:money(specs.rate_exchange_interval),defaultLeverage:money(r.default_leverage),
        observedLeverage:leverage==null?null:money(object(leverage).leverage)};
    return {...term,evidence:createHash("sha256").update(JSON.stringify(term)).digest("hex"),executionEligible:false};
}
export function privateObservation(value:unknown):PrivateObservation|null {
    const r=object(value), channel=r.type;
    if(channel!=="orders"&&channel!=="positions"&&channel!=="user_trades"&&channel!=="margins")return null;
    const symbol=typeof r.symbol==="string"&&symbolPattern.test(r.symbol)?r.symbol:null;
    const sequence=identifier(r.seq_id), kind=r.action==="snapshot"?"snapshot":"update";
    const base={channel,symbol,sequence,kind} as const;
    if(kind==="snapshot")return base;
    if(channel==="orders")return {...base,order:order(r)};
    if(channel==="positions")return {...base,positions:[position(r)]};
    if(channel==="user_trades")return {...base,fill:fill(r)};
    return {...base,balance:balance(r)};
}
