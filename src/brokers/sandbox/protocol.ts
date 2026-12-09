import {createHash} from "node:crypto";

export type Side = "buy" | "sell";
export type OrderIntent = Readonly<{
    action:"open"|"close"; product:string; side:Side; size:number; limit:string|null;
}>;
export type Receipt = Readonly<{
    id:string; clientId:string; product:string; side:Side; size:number; remaining:number;
    limit:string|null; state:"working"|"filled"|"canceled"|"unknown"; reduceOnly:boolean;
}>;
export type FillFact = Readonly<{id:string; orderId:string; product:string; side:Side; size:number; price:string; fee:string}>;
export interface SandboxExecution {
    submit(intent:OrderIntent,clientId:string):Promise<Receipt>;
    cancel(order:Receipt):Promise<Receipt>;
    lookup(clientId:string):Promise<Receipt>;
    fills(product:string,orderId:string):Promise<readonly FillFact[]>;
    position(product:string):Promise<number>;
}
export const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const clientId=(scope:string,operation:string)=>digest(["delta-india-testnet",scope,operation]).slice(0,32);
export const requireCondition=(value:unknown,reason:string):void=>{if(!value)throw Error(reason);};
export function matches(intent:OrderIntent,id:string,receipt:Receipt){
    return receipt.clientId===id&&receipt.product===intent.product&&receipt.size===intent.size&&receipt.side===intent.side&&
        receipt.limit===intent.limit&&receipt.reduceOnly===(intent.action==="close");
}
