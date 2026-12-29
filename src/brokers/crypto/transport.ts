import {createHmac} from "node:crypto";
import {boundedText} from "../../marketData/public/http.js";
import {readJSON,object} from "../../marketData/delta/wire.js";
import {retrySeconds} from "../../testnet/quota.js";
import {Unavailable} from "../upstox/read.js";
import {valid,text} from "../upstox/india.js";
import type {HintEndpoint} from "../upstox/hints.js";
import {venues,type Venue} from "./profiles.js";

type Budget={take:(category?:string)=>Promise<void>;block:(seconds:number)=>void};
export function transport(venue:Venue,request:typeof fetch,now:()=>number,budget:Budget){
    const bybit=venue==="bybit-testnet",spot=venue==="binance-spot-testnet";
    const prefix=spot?"/api/v3/":"/fapi/v1/";
    const privatePaths=bybit?["/v5/user/query-api","/v5/account/wallet-balance","/v5/position/list","/v5/order/history","/v5/execution/list"]:
        spot?["/api/v3/account","/api/v3/allOrders","/api/v3/myTrades"]:
        ["/fapi/v3/balance","/fapi/v3/positionRisk","/fapi/v1/allOrders","/fapi/v1/userTrades"];
    const denied=()=>new Unavailable(403,"reauthorization_required");
    function throttle(seconds=60):never{
        budget.block(seconds);
        throw new Unavailable(429,"broker_rate_limited");
    }
    function signed(key:string,secret:string){
        const hmac=(message:string)=>createHmac("sha256",secret).update(message).digest("hex");
        async function get(path:string,params:Record<string,string>={},access:"public"|"private"|"listen"="private"){
            const listen=access==="listen";
            valid(listen?venue==="binance-usdm-demo"&&path==="/fapi/v1/listenKey":
                access==="private"?privatePaths.includes(path):
                !bybit&&["exchangeInfo","ticker/24hr","klines"].some(suffix=>path===prefix+suffix));
            await budget.take(access==="public"?"market":"account");
            const headers:Record<string,string>={};
            const query=new URLSearchParams(params),timestamp=String(now());
            if(bybit){
                headers["X-BAPI-API-KEY"]=key;
                headers["X-BAPI-TIMESTAMP"]=timestamp;
                headers["X-BAPI-RECV-WINDOW"]="5000";
                headers["X-BAPI-SIGN"]=hmac(timestamp+key+"5000"+query);
            }else if(access!=="public"){
                headers["X-MBX-APIKEY"]=key;
                if(!listen){
                    query.set("timestamp",timestamp);query.set("recvWindow","5000");
                    query.set("signature",hmac(String(query)));
                }
            }
            const response=await request(venues[venue].origin+path+(query.size?"?"+query:""),{
                method:listen?"POST":"GET",redirect:"error",credentials:"omit",cache:"no-store",headers,signal:AbortSignal.timeout(5000)});
            if([429,418].includes(response.status)){
                void response.body?.cancel();
                throttle(Math.max(60,retrySeconds(response.headers.get("retry-after"),now())));
            }
            if(response.status===401||response.status===403){void response.body?.cancel();throw denied();}
            const payload=readJSON(await boundedText(response,path.endsWith("exchangeInfo")?12*1024*1024:2*1024*1024,"broker"));
            if(bybit){
                const body=object(payload);
                if(["10006","429"].includes(String(body.retCode)))throttle();
                if(["10003","10004","10005","10007","-2015","33004"].includes(String(body.retCode)))throw denied();
                valid(response.ok&&body.retCode==="0"&&Math.abs(Number(body.time)-now())<15000);
                return body.result;
            }
            if(!response.ok&&["-2014","-2015","-1022"].includes(String(object(payload).code)))throw denied();
            valid(response.ok);
            return payload;
        }
        async function feed():Promise<HintEndpoint>{
            if(bybit){
                await budget.take();
                let auth=false,subscribed=false;
                return {url:"wss://stream-testnet.bybit.com/v5/private",start(send){
                    const expires=now()+10000;
                    send(JSON.stringify({op:"auth",args:[key,expires,hmac("GET/realtime"+expires)]}));
                },heartbeat:send=>send('{"op":"ping"}'),receive(data,send){
                    const m=JSON.parse(String(data));
                    if(m.op==="pong"||m.op==="ping")return false;
                    if(!auth){
                        valid(m.op==="auth"&&m.success===true);auth=true;
                        send(JSON.stringify({op:"subscribe",args:["wallet","position","order","execution"]}));
                        return false;
                    }
                    if(!subscribed){valid(m.op==="subscribe"&&m.success===true);subscribed=true;return true;}
                    return ["wallet","position","order","execution"].includes(m.topic);
                }};
            }
            if(spot){
                await budget.take();
                let subscription:number|undefined;
                return {url:"wss://ws-api.testnet.binance.vision/ws-api/v3",start(send){
                    const timestamp=now(),signature=hmac("apiKey="+key+"&timestamp="+timestamp);
                    send(JSON.stringify({id:1,method:"userDataStream.subscribe.signature",params:{apiKey:key,timestamp,signature}}));
                },receive(data){
                    const m=JSON.parse(String(data));
                    if(subscription===undefined){
                        valid(m.id===1&&m.status===200&&Number.isSafeInteger(m.result?.subscriptionId));
                        subscription=m.result.subscriptionId;return true;
                    }
                    valid(m.subscriptionId===subscription&&m.event?.e&&m.event.e!=="eventStreamTerminated");return true;
                }};
            }
            // POST starts or extends the account lease. Rotate before expiry. DELETE would revoke other subscribers.
            const listen=text(object(await get(prefix+"listenKey",{},"listen")).listenKey);
            valid(/^[a-zA-Z0-9_-]{16,128}$/.test(listen));
            return {url:"wss://fstream.binancefuture.com/private/ws/"+listen,maxAge:45*60000,receive(data){
                const m=JSON.parse(String(data));valid(m.e&&m.e!=="listenKeyExpired");
                return ["ACCOUNT_UPDATE","ORDER_TRADE_UPDATE","TRADE_LITE","MARGIN_CALL","ALGO_UPDATE"].includes(m.e);
            }};
        }
        return {get,feed};
    }
    return {signed,bybit,spot,prefix};
}
