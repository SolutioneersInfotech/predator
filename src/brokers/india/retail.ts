import {createHash} from "node:crypto";
import {request as httpsRequest} from "node:https";
import {Readable} from "node:stream";
import {object,readJSON} from "../../marketData/delta/wire.js";
import {boundedText} from "../../marketData/public/http.js";
import {retrySeconds} from "../../testnet/quota.js";
import type {BrokerOffering} from "../registry.js";
import {amount,day,text,valid} from "../upstox/india.js";
import {Unavailable} from "../upstox/read.js";
import type {Access} from "./read.js";

export type RetailReadFlags=Readonly<{groww?:boolean;breeze?:boolean}>;
// Explicit independent production activation, never inferred from vault readiness,
// an account token, or another broker's setting. Unrecognized values stay off.
export function retailReadFlags(env:NodeJS.ProcessEnv):RetailReadFlags{
    return Object.freeze({groww:env.TA_GROWW_PRODUCTION_READ==="1",breeze:env.TA_BREEZE_PRODUCTION_READ==="1"});
}
export function retailReadAllowed(environment:string,flags:RetailReadFlags={}){
    return environment==="groww-read"?flags.groww===true:environment==="breeze-read"?flags.breeze===true:true;
}

export const retailProfiles:BrokerOffering[]=["groww","breeze"].map(provider=>({
    provider,label:provider==="groww"?"Groww":"ICICI Direct Breeze",environment:provider+"-read",
    markets:["NSE","BSE"],access:"production-read",mode:"READ_ONLY",authentication:"access-token",
    synthetic:false,execution:false,instruments:[],documented:["balances","holdings"],enabled:[],
    restriction:"INR funds and demat holdings only. No trading, automation or sandbox connection."
}));

// Bound personal access at save time. Reconnecting cannot extend it past the daily reset.
export function dailyExpiry(environment:string,at:number){
    const cutoff=Date.parse(day(at)+(environment==="groww-read"?"T06:00:00":"T00:00:00")+"+05:30");
    return cutoff>at?cutoff:cutoff+86400000;
}

type BreezePath="customerdetails"|"funds"|"dematholdings";
// Breeze requires a JSON body on GET, including the exact signed bytes for funds and holdings.
// Fetch forbids GET bodies. Node HTTPS does not follow redirects.
export function breezeGet(path:BreezePath,body:string,headers:Record<string,string>){
    return new Promise<Response>((resolve,reject)=>{
        const req=httpsRequest("https://api.icicidirect.com/breezeapi/api/v1/"+path,{
            method:"GET",signal:AbortSignal.timeout(5000),
            headers:{...headers,"Content-Type":"application/json","Content-Length":Buffer.byteLength(body)}
        },res=>{
            const status=res.statusCode;
            if(status!==200){
                res.destroy();
                resolve(new Response(null,{status:status&&status>=200&&status<=599?status:502,
                    headers:{"Retry-After":res.headers["retry-after"]??""}}));
                return;
            }
            resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>));
        });
        req.on("error",reject);
        req.end(body);
    });
}

const denied=()=>new Unavailable(403,"reauthorization_required");
type Budget={take:()=>Promise<void>;block:(seconds:number)=>void};
export function retailReads(provider:string,accountId:string,app:{clientId:string;secret:string},
    request:typeof fetch,now:()=>number,budget:Budget,send:typeof breezeGet){
    valid(provider==="groww"||provider==="breeze");
    const groww=provider==="groww";
    async function payload(response:Response,customer=false){
        if(response.status!==200){
            void response.body?.cancel();
            if(response.status===403||response.status===401)throw denied();
            if(response.status===429){
                budget.block(Math.max(60,retrySeconds(response.headers.get("retry-after"),now())));
                throw new Unavailable(429,"broker_rate_limited");
            }
            throw new Unavailable(503,"broker_unavailable");
        }
        const json=object(readJSON(await boundedText(response,1048576,provider)));
        if(groww){
            valid(json.status==="SUCCESS");
            return json.payload;
        }
        if(customer&&(json.Error==="Resource not available."||json.Error==="Public Key does not exist."))throw denied();
        if(typeof json.Error==="string"&&/invalid session|session expired|session key expired/i.test(json.Error))throw denied();
        valid(json.Status==="200"&&json.Error==null);
        return json.Success;
    }
    async function check(access:Access){
        await budget.take();
        if(access.expires<=now())throw denied();
    }
    async function growwRead(path:"user/detail"|"margins/detail/user"|"holdings/user",access:Access){
        await check(access);
        return object(await payload(await request("https://api.groww.in/v1/"+path,{
            method:"GET",redirect:"error",credentials:"omit",cache:"no-store",signal:AbortSignal.timeout(5000),
            headers:{Accept:"application/json",Authorization:"Bearer "+access.token,"X-API-VERSION":"1.0"}
        })));
    }
    async function signed(path:"funds"|"dematholdings",access:Access){
        await check(access);
        const timestamp=new Date(now()).toISOString().slice(0,19)+".000Z",body="{}";
        const checksum=createHash("sha256").update(timestamp+body+app.secret).digest("hex");
        return payload(await send(path,body,{"X-Checksum":"token "+checksum,"X-Timestamp":timestamp,
            "X-AppKey":app.clientId,"X-SessionToken":access.token}));
    }
    async function funds(access:Access){
        if(groww)return amount((await growwRead("margins/detail/user",access)).clear_cash);
        return amount(object(await signed("funds",access)).unallocated_balance);
    }
    return {
        async verify(access:Access){
            if(groww){
                if((await growwRead("user/detail",access)).ucc!==accountId)throw denied();
                return access;
            }
            await check(access);
            const customer=object(await payload(await send("customerdetails",
                JSON.stringify({SessionToken:access.token,AppKey:app.clientId}),{}),true));
            const token=customer.session_token;
            if(customer.idirect_userid!==accountId||typeof token!=="string"||!/^[-A-Za-z0-9_+/=]{8,4096}$/.test(token))throw denied();
            const verified={token,expires:access.expires};
            // Prove the app secret before binding the account to this workspace.
            await funds(verified);
            return verified;
        },
        async account(access:Access){
            const observedAt=now(),balance=await funds(access);
            const rows=groww?(await growwRead("holdings/user",access)).holdings:await signed("dematholdings",access);
            valid(Array.isArray(rows)&&rows.length<=2000);
            const holdings=rows.map(value=>{
                const r=object(value),rawIsin=text(groww?r.isin:r.stock_ISIN);
                // Official Breeze demat example uses grouped ASCII ISIN
                // (INE 694 A 01020). Accept that exact 3-3-1-5 grouping only
                // for Breeze; preserve strict compact validation and dedupe
                // after canonicalization. Never strip arbitrary whitespace.
                const isin=!groww&&/^[A-Z]{2}[A-Z0-9] [A-Z0-9]{3} [A-Z0-9] [A-Z0-9]{4}[0-9]$/.test(rawIsin)?rawIsin.replaceAll(" ",""):rawIsin;
                const symbol=text(groww?r.trading_symbol:r.stock_code),quantity=amount(r.quantity);
                valid(/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin)&&/^[A-Za-z0-9&. _-]{1,64}$/.test(symbol)&&/^\d+$/.test(quantity));
                return {isin,symbol,quantity};
            });
            valid(new Set(holdings.map(h=>h.isin)).size===holdings.length);
            if(access.expires<=now())throw denied();
            return {observedAt,data:{currency:"INR",balance,holdings}};
        }
    };
}
