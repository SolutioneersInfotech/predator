import {endpoints} from "../../marketData/delta/public.js";
import {object} from "../../marketData/delta/wire.js";
import {boundedDeltaResponse,deltaHmac} from "../deltaRead.js";
import {balance,position,rows} from "../deltaWire.js";
import type {BrokerOffering} from "../registry.js";
import type {Access} from "../india/read.js";
import {valid} from "../upstox/india.js";
import {Unavailable} from "../upstox/read.js";
import {retrySeconds} from "../../testnet/quota.js";

export const deltaIndia:BrokerOffering={
    provider:"delta-india",environment:"india-production",label:"Delta Exchange India",markets:["crypto"],
    access:"production-read",mode:"READ_ONLY",authentication:"access-token",synthetic:false,execution:false,
    instruments:[],documented:["balances","positions"],enabled:[],
    restriction:"Live balances and open positions only. Trading and bot execution are disabled."
};
const denied=()=>new Unavailable(403,"reauthorization_required");
type Budget={take:()=>Promise<void>;block:(seconds:number)=>void};
export function deltaIndiaReads(accountId:string,request:typeof fetch,now:()=>number,budget:Budget){
    // No URL, query, method or body is supplied by the workspace or credential.
    async function get(path:"/v2/users/trading_preferences"|"/v2/wallet/balances"|"/v2/positions/margined",access:Access){
        await budget.take();
        if(access.expires<=now()||!access.feedToken)throw denied();
        const timestamp=String(Math.floor(now()/1000));
        const response=await request(endpoints["india-production"].http+path,{
            method:"GET",redirect:"error",credentials:"omit",cache:"no-store",signal:AbortSignal.timeout(5000),
            headers:{"User-Agent":"TradeAstra-Read/1",Accept:"application/json","api-key":access.token,
                timestamp,signature:deltaHmac(access.feedToken,timestamp,path)}
        });
        if(response.status!==200){
            void response.body?.cancel();
            if(response.status===401||response.status===403)throw denied();
            if(response.status===429){
                budget.block(Math.max(60,retrySeconds(response.headers.get("retry-after"),now())));
                throw new Unavailable(429,"broker_rate_limited");
            }
            throw new Unavailable(503,"broker_unavailable");
        }
        const body=await boundedDeltaResponse(response);
        valid(body.success===true);
        if(body.meta!=null)valid(object(body.meta).after==null);
        return body.result;
    }
    function owned(value:unknown){
        const r=object(value);
        if(r.user_id!==accountId)throw denied();
        return r;
    }
    async function wallets(access:Access){
        owned(await get("/v2/users/trading_preferences",access));
        const items=rows(await get("/v2/wallet/balances",access)).map(owned).map(balance);
        if(!items.length||access.expires<=now())throw denied();
        valid(new Set(items.map(b=>b.asset)).size===items.length);
        return items;
    }
    return {
        async verify(access:Access){await wallets(access);return access;},
        async account(access:Access){
            const observedAt=now();
            const balances=await wallets(access);
            const positions=rows(await get("/v2/positions/margined",access)).map(owned).map(r=>{
                const p=position(r);
                const symbol=r.product_symbol;
                valid(typeof symbol==="string"&&/^[A-Za-z0-9._-]{1,64}$/.test(symbol));
                if(r.product!=null){
                    const product=object(r.product);
                    valid(product.id===p.productId&&product.symbol===symbol);
                }
                return {productId:p.productId,symbol,size:p.size,entryPrice:p.entryPrice};
            });
            valid(new Set(positions.map(p=>p.productId)).size===positions.length);
            if(access.expires<=now())throw denied();
            return {observedAt,data:{balances,positions}};
        }
    };
}
