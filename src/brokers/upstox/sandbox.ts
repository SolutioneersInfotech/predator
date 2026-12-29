import {decimal,format,SCALE} from "../../quantitative/decimal.js";
import {valid,key} from "./india.js";

// Pure V3 mapping for conformance. No transport or credentials. Only a separately
// qualified sandbox security master can supply these limits, never a production listing.
type Terms={environment:"upstox-sandbox";id:string;tickINR:string;lot:string;maxQuantity:string;
    products:readonly ("D"|"I")[];orderTypes:readonly string[]};
type Command={action:"cancel";orderId:string}|{action:"place"|"modify";orderId?:string;quantity:string;
    product:"D"|"I";side:"BUY"|"SELL";type:"MARKET"|"LIMIT"|"SL"|"SL-M";price:string;trigger:string};
export function sandboxRequest(terms:Terms,c:Command){
    valid(terms.environment==="upstox-sandbox");
    const url="https://api-sandbox.upstox.com/v3/order/";
    if(c.action!=="place")valid(typeof c.orderId==="string"&&/^\d{1,32}$/.test(c.orderId));
    if(c.action==="cancel")return {method:"DELETE",url:url+"cancel?order_id="+c.orderId};
    valid(["place","modify"].includes(c.action)&&terms.products.includes(c.product)&&["I","D"].includes(c.product)&&
        ["BUY","SELL"].includes(c.side)&&terms.orderTypes.includes(c.type)&&["MARKET","LIMIT","SL","SL-M"].includes(c.type));
    const qty=decimal(c.quantity),lot=decimal(terms.lot),tick=decimal(terms.tickINR);
    valid(qty>0n&&lot>0n&&lot%SCALE===0n&&qty%lot===0n&&qty<=decimal(terms.maxQuantity)&&qty<=2147483647n*SCALE&&tick>0n);
    const price=decimal(c.price),trigger=decimal(c.trigger);
    valid(price%tick===0n&&trigger%tick===0n&&(c.type==="LIMIT"||c.type==="SL"?price>0n:price===0n)&&
        (c.type.startsWith("SL")?trigger>0n:trigger===0n));
    if(c.type==="SL")valid(c.side==="BUY"?price>=trigger:price<=trigger);
    const body={quantity:Number(qty/SCALE),validity:"DAY",order_type:c.type,disclosed_quantity:0,market_protection:-1,
        ...(c.action==="place"?{product:c.product,instrument_token:key(terms.id),transaction_type:c.side,
            is_amo:false,slice:false}:{order_id:c.orderId})};
    return {method:c.action==="place"?"POST":"PUT",url:url+c.action,
        body:JSON.stringify(body).slice(0,-1)+',"price":'+format(price)+',"trigger_price":'+format(trigger)+'}'};
}
