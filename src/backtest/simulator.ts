import {decimal,format,round,SCALE} from "../quantitative/decimal.js";
import type {Profile,Quote} from "./manifest.js";
export type SimOrder = {id:string;logicalId:string;side:"buy"|"sell";lots:string;filled:string;
    acceptedAt:number;until:number;limit:string|null;executions:string[];reason:"entry"|"strategy"|"protective_stop"};
export type Liquidity = Record<string,{buy:string;sell:string}>;
const cent=decimal("0.01");
const tick=decimal("0.01");
export function money(value:bigint):string {return format(round(value,cent)*cent);}

export function match(order:SimOrder,event:Quote,profile:Profile,used:Liquidity) {
    if (event.effectiveAt<=order.acceptedAt+profile.latencyMs||event.availableAt>=order.until||
        event.availableAt-event.effectiveAt>=profile.quoteTtlMs) return null;
    const side=order.side==="buy"?"buy":"sell";
    const depth=BigInt(side==="buy"?event.askLots:event.bidLots);
    const prior=Object.hasOwn(used,event.replenishment)?used[event.replenishment]!:{buy:"0",sell:"0"};
    const cap=depth*decimal(profile.participation)/SCALE;
    let quantity=BigInt(order.lots)-BigInt(order.filled);
    if (quantity>cap-BigInt(prior[side])) quantity=cap-BigInt(prior[side]);
    const quote=decimal(side==="buy"?event.ask:event.bid);
    // Price must remain within the persisted limit. This bounded search
    // handles the fixed participation impact rule without adding liquidity.
    while (quantity>0n) {
        const impact=depth===0n?0n:(BigInt(profile.impactTicks)*quantity+depth-1n)/depth;
        const price=quote+(side==="buy"?1n:-1n)*tick*(BigInt(profile.slippageTicks)+impact);
        if (price>0n&&(order.limit===null||(side==="buy"?price<=decimal(order.limit):price>=decimal(order.limit)))) {
            const fee=format(round(quantity*price*decimal(profile.feeRate)+decimal(profile.fixedFeeUSD)*SCALE*1000n,1000n*SCALE*cent)*cent);
            return {lots:quantity.toString(),price:format(price),fee,
                used:{...used,[event.replenishment]:{...prior,[side]:(BigInt(prior[side])+quantity).toString()}}};
        }
        quantity--;
    }
    return null;
}
