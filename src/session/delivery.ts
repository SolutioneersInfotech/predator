import {createHash,randomUUID} from "node:crypto";
import {validateContract} from "../contracts/validation.js";
import {symbolPattern} from "../marketData/public/catalogue.js";
import type {botRouter} from "../derivatives/api/bots.js";
import type {marketRouter} from "../runtime/market.js";
import type {Session} from "./authority.js";

type Scope={tenantId:string;accountId:string;mode:"PAPER"};
type Request={type:"watch.v1";requestId:string;scope:Scope};
export type Watch=Request & ({topic:"notifications.changed"}|{topic:"testnet.changed"}|{topic:"paper.account"}|{topic:"market.tickers";symbols:string[]});
export type ScopedWatchProof={token:string;session:Session;origin:string;fetchSite:string|null};
export type DeliverySource={
    notifications?:(scope:Scope & {memberId:string},permissions:readonly string[])=>Promise<string>;
    watermark?:(scope:{tenantId:string;memberId:string})=>Promise<string>;
    scopedWatermark?:(scope:Scope,proof:ScopedWatchProof)=>Promise<string>;
    committed:ReturnType<typeof botRouter>["committed"];
    select?:ReturnType<typeof marketRouter>["select"];
};
type Selection=Awaited<ReturnType<NonNullable<DeliverySource["select"]>>>;
export type DeliveryFrame={
    type:"snapshot.v1"|"update.v1";subscriptionId:string;requestId:string;
    eventId:string;scope:Scope;sequence:number;observedAt:string;
} & ({topic:"notifications.changed";data:string}|{topic:"testnet.changed";data:string}|{topic:"paper.account";data:Awaited<ReturnType<DeliverySource["committed"]>>}
    |{topic:"market.tickers";data:Awaited<ReturnType<Selection["read"]>>});

export function validWatch(value:unknown):value is Watch {
    if(!value||typeof value!=="object")return false;
    const w=value as Watch;
    if(w.type!=="watch.v1"||!validateContract("Id",w.requestId)||
       !validateContract("Scope",w.scope)||w.scope.mode!=="PAPER")return false;
    if(w.topic==="notifications.changed"||w.topic==="paper.account"||w.topic==="testnet.changed")return Object.keys(w).length===4;
    return w.topic==="market.tickers"&&Object.keys(w).length===5&&Array.isArray(w.symbols)&&
        w.symbols.length>0&&w.symbols.length<=8&&new Set(w.symbols).size===w.symbols.length&&
        w.symbols.every(s=>typeof s==="string"&&symbolPattern.test(s));
}

// One in-flight poll per socket. Replace the entire projection on changes.
// A new subscription always starts at sequence 1, including after reconnect.
export async function openWatch(w:Watch,source:DeliverySource,memberId:string){
    if(w.topic==="notifications.changed"&&!source.notifications)throw Error("unsupported_combination");
    const watermark=source.watermark,scopedWatermark=source.scopedWatermark;
    if(w.topic==="testnet.changed"&&!watermark&&!scopedWatermark||w.topic==="market.tickers"&&!source.select)throw Error("unsupported_combination");
    const changes=async(proof?:ScopedWatchProof)=>{
        if(scopedWatermark){
            if(!proof||proof.session.tenantId!==w.scope.tenantId||proof.session.userId!==memberId)throw Error("permission_denied");
            const result=await scopedWatermark({...w.scope},proof);
            if(typeof result!=="string"||!/^[a-f0-9]{64}$/.test(result))throw Error("invalid_projection");
            return result;
        }
        if(!watermark)throw Error("unsupported_combination");
        return watermark({tenantId:w.scope.tenantId,memberId});
    };
    const selection=w.topic==="market.tickers"?await source.select!(w.symbols):undefined;
    const subscriptionId=randomUUID();
    let sequence=0,last="";
    return {
        subscriptionId,request:w,release:()=>selection?.release(),
        async next(permissions:readonly string[]=[],proof?:ScopedWatchProof):Promise<DeliveryFrame|undefined>{
            const payload=w.topic==="notifications.changed"?
                {topic:w.topic,data:await source.notifications!({...w.scope,memberId},permissions)}:w.topic==="testnet.changed"?
                {topic:w.topic,data:await changes(proof)}:selection?
                {topic:"market.tickers" as const,data:await selection.read()}:
                {topic:"paper.account" as const,data:await source.committed({...w.scope,memberId})};
            const hash=createHash("sha256").update(JSON.stringify(payload)).digest("hex");
            if(hash===last)return;
            last=hash;
            sequence++;
            return {...payload,type:sequence===1?"snapshot.v1":"update.v1",scope:w.scope,
                subscriptionId,requestId:w.requestId,sequence,eventId:subscriptionId+":"+sequence,
                observedAt:new Date().toISOString()};
        }
    };
}
export function withinBudget(buffered:number,bytes:number){
    return bytes>0&&buffered>=0&&buffered+bytes<=256*1024;
}
