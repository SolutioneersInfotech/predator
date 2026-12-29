import {fyBase,fyExchange,marketQuote,historyRead,inventory} from "./smart-fyers.js";
import {smartFeed,fyFeed} from "./feeds.js";
import {createHash} from "node:crypto";
import {boundedText} from "../../marketData/public/http.js";
import {readJSON} from "../../marketData/delta/wire.js";
import {retrySeconds} from "../../testnet/quota.js";
import {amount,candles,date,day,quote,text,valid} from "../upstox/india.js";
import {Unavailable,type App} from "../upstox/read.js";
import type {master,Venue} from "./master.js";

type Budget={take:(category?:string)=>Promise<void>;block:(seconds:number)=>void};
export type Access={token:string;expires:number;feedToken?:string};
const origins={"angel-read":"https://apiconnect.angelone.in/rest/secure/angelbroking","fyers-read":fyBase,"kite-read":"https://api.kite.trade","dhan-read":"https://api.dhan.co/v2","dhan-sandbox":"https://sandbox.dhan.co/v2"};
const denied=()=>new Unavailable(403,"reauthorization_required");
export function login(app:App,state:string){
    return "https://kite.zerodha.com/connect/login?"+new URLSearchParams({v:"3",api_key:app.clientId,
        redirect_params:new URLSearchParams({state}).toString()});
}
function checkToken(value:unknown):string{
    if(typeof value!=="string"||!/^[-.A-Za-z0-9_+=/]{16,8192}$/.test(value))throw denied();
    return value;
}
function holdingScope(exchange:unknown){
    valid(exchange==="ALL"||exchange==="NSE"||exchange==="BSE");
    return exchange==="ALL"?"ALL":exchange+"_EQ";
}
function istStamp(value:unknown){
    const s=text(value).replace(/^(\d\d)\/(\d\d)\/(\d{4}) /,"$3-$2-$1 ").replace(" ","T");
    valid(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?$/.test(s));
    date(s.slice(0,10));
    return s+"+05:30";
}
export function indiaReads(venue:Venue,app:App,account:string,catalogue:ReturnType<typeof master>,
    request:typeof fetch,now:()=>number,budget:Budget,angelHeaders?:Record<string,string>){
    const angel=venue==="angel-read",fyers=venue==="fyers-read";
    const kite=venue==="kite-read",sandbox=venue==="dhan-sandbox";
    function owned(id:unknown){if(id!==account)throw denied();}
    async function call(path:string,token?:string,body?:URLSearchParams|object,category="account"){
        await budget.take(category);
        const headers:Record<string,string>={Accept:"application/json"};
        if(angel){
            Object.assign(headers,angelHeaders,{"X-PrivateKey":app.clientId,"X-SourceID":"WEB","X-UserType":"USER",
                Authorization:"Bearer "+checkToken(token),"Content-Type":"application/json"});
        }else if(fyers){
            if(token)headers.Authorization=app.clientId+":"+checkToken(token);
            headers.version="3";
            headers["Content-Type"]="application/json";
        }else if(kite){
            headers["X-Kite-Version"]="3";
            if(token)headers.Authorization="token "+app.clientId+":"+checkToken(token);
        }else{
            headers["access-token"]=checkToken(token);
            headers[path==="/RenewToken"?"dhanClientId":"client-id"]=account;
            if(body)headers["Content-Type"]="application/json";
        }
        const response=await request(origins[venue]+path,{method:body?"POST":"GET",headers,redirect:"error",
            credentials:"omit",signal:AbortSignal.timeout(4500),body:body instanceof URLSearchParams?body:JSON.stringify(body)});
        if(!response.ok){
            await response.body?.cancel();
            if(response.status===429){
                budget.block(retrySeconds(response.headers.get("retry-after"),now()));
                throw new Unavailable(429,"broker_rate_limited");
            }
            if([401,403].includes(response.status))throw denied();
            throw new Unavailable(503,"broker_unavailable");
        }
        const json=readJSON(await boundedText(response,1048576,venue)) as any;
        if(angel){
            if(["AG8001","AG8002","AG8003"].includes(json.errorcode))throw denied();
            valid(json.status===true);
            return json.data;
        }
        if(fyers){
            if(["-8","-16","-99"].includes(json.code))throw denied();
            valid(json.s==="ok");
            return json;
        }
        if(kite){valid(json.status==="success"&&json.data!=null);return json.data;}
        valid(json&&json.status!=="failure"&&!json.errorCode);
        return json;
    }
    async function verify(access:Access){
        checkToken(access.token);
        if(!Number.isSafeInteger(access.expires)||access.expires<=now())throw denied();
        // Expiry claims may shorten, never grant, authority. The broker verifies the token.
        if(!kite&&access.token.split(".").length===3){
            const {exp}=JSON.parse(Buffer.from(access.token.split(".")[1]!,"base64url").toString());
            if(!Number.isSafeInteger(exp)||exp*1000<=now())throw denied();
            access.expires=Math.min(access.expires,exp*1000);
        }
        if(angel){
            checkToken(access.feedToken);
            owned((await call("/user/v1/getProfile",access.token)).clientcode);
        }else if(fyers)owned((await call("/api/v3/profile",access.token)).data.fy_id);
        else if(kite)owned((await call("/user/profile",access.token)).user_id);
        else owned((await call("/fundlimit",access.token)).dhanClientId);
        if(access.expires<=now())throw denied();
        return access;
    }
    async function exchange(_app:App,code:string,_account:string){
        if(fyers){
            const start=now();
            const result=await call("/api/v3/validate-authcode",undefined,fyExchange(app,code));
            const token=checkToken(result.access_token);
            valid(token.split(".").length===3);
            return verify({token,expires:start+86400000});
        }
        valid(kite);
        const checksum=createHash("sha256").update(app.clientId+code+app.secret).digest("hex");
        const start=now();
        const result=await call("/session/token",undefined,new URLSearchParams({api_key:app.clientId,request_token:code,checksum}));
        owned(result.user_id);
        // 06:00 IST = 00:30 UTC. Never extend a token across the boundary during exchange.
        return verify({token:checkToken(result.access_token),expires:(Math.floor((start-1800000)/86400000)+1)*86400000+1800000});
    }
    async function renew(access:Access){
        if(venue!=="dhan-read"||access.expires<=now())throw denied();
        const start=now(),result=await call("/RenewToken",access.token);
        owned(result.dhanClientId);
        const expires=Date.parse(istStamp(result.expiryTime));
        return verify({token:checkToken(result.accessToken),expires:Math.min(expires,start+86400000)});
    }
    function reader(token:string,feedToken?:string){
        const read=(path:string,body?:object,category?:string)=>call(path,token,body,category);
        const get=(path:string)=>call(path,token);
        return {
            search:catalogue.search,calendar:catalogue.calendar,
            async quote(id:string){
                if(sandbox)throw new Unavailable(422,"unsupported_profile");
                if(angel||fyers)return marketQuote(angel,read,catalogue.resolve(id),now);
                const {item,exchange,token:securityId}=catalogue.resolve(id);
                if(kite){
                    const name=exchange+":"+item.symbol;
                    const q=(await call("/quote?"+new URLSearchParams({i:name}),token,undefined,"quote"))[name];
                    valid(q.instrument_token===securityId);
                    return quote({q:{...q,instrument_token:id,timestamp:istStamp(q.timestamp)}},id,now());
                }
                const r=await call("/marketfeed/quote",token,{[item.segment]:[Number(securityId)]},"quote");
                valid(r.status==="success");
                const q=r.data[item.segment][securityId];
                return quote({q:{...q,instrument_token:id,timestamp:istStamp(q.last_trade_time)}},id,now());
            },
            async history(id:string,d:string,minutes:number){
                valid(date(d)<=day(now())&&[1,5,15,30,60].includes(minutes));
                if(angel||fyers)return historyRead(angel,read,catalogue.history(id,d),d,minutes,now);
                const {item,type,token:securityId}=catalogue.history(id,d);
                if(kite){
                    const range=new URLSearchParams({from:d+" 00:00:00",to:d+" 23:59:59",oi:"1"});
                    const route="/instruments/historical/"+securityId+"/"+(minutes===1?"":minutes)+"minute?"+range;
                    const data=await call(route,token,undefined,"history");
                    valid(Array.isArray(data.candles)&&data.candles.length<=1440);
                    return candles(data.candles.map(([stamp,...rest]:any[])=>[text(stamp).replace(/\+0530$/,"+05:30"),...rest]),d,minutes,now());
                }
                const next=new Date(Date.parse(d)+86400000).toISOString().slice(0,10);
                const data=await call("/charts/intraday",token,{securityId,exchangeSegment:item.segment,instrument:type,
                    interval:String(minutes),oi:["future","option"].includes(item.classification.contractType),fromDate:d,toDate:next},"history");
                const times=data.timestamp;
                valid(Array.isArray(times)&&times.length<=1440);
                for(const values of [data.open,data.high,data.low,data.close,data.volume,...(data.open_interest==null?[]:[data.open_interest])])
                    valid(Array.isArray(values)&&values.length===times.length);
                return candles(times.map((v:string,i:number)=>{
                    valid(/^\d{10}$/.test(v));
                    const stamp=new Date(Number(v)*1000+19800000).toISOString().replace("Z","+05:30");
                    return [stamp,data.open[i],data.high[i],data.low[i],data.close[i],data.volume[i],data.open_interest?.[i]];
                }),d,minutes,now());
            },
            async account(){
                const observedAt=now();
                if(angel||fyers)return inventory(angel,read,observedAt);
                const funds=await get(kite?"/user/margins/equity":"/fundlimit");
                if(!kite)owned(funds.dhanClientId);
                const [hold,pos,orders,fills]=await Promise.all((kite?
                    ["/portfolio/holdings","/portfolio/positions","/orders","/trades"]:["/holdings","/positions","/orders","/trades"]).map(get));
                const positions=kite?pos.net:pos;
                for(const list of [hold,positions,orders,fills]){
                    valid(Array.isArray(list)&&list.length<=1000);
                    if(!kite)for(const row of list)if(row.dhanClientId!=null)owned(row.dhanClientId);
                }
                const optional=(v:unknown)=>v==null?null:amount(v);
                const base=(r:any,qty:unknown,holding=false)=>({
                    instrumentId:kite?text(r.exchange)+"|"+text(r.instrument_token):
                        (holding?holdingScope(r.exchange):text(r.exchangeSegment))+"|"+text(r.securityId),
                    product:holding?"holding":text(kite?r.product:r.productType),quantity:amount(qty)});
                const order=(r:any,qty:unknown)=>({...base(r,qty),orderId:text(kite?r.order_id:r.orderId),
                    side:text(kite?r.transaction_type:r.transactionType)});
                return {currency:"INR",observedAt,available:amount(kite?funds.net:funds.availabelBalance??funds.availableBalance),
                    holdings:hold.map((r:any)=>({...base(r,kite?r.quantity:r.totalQty,true),
                        average:optional(kite?r.average_price:r.avgCostPrice),pnl:optional(r.pnl)})),
                    positions:positions.map((r:any)=>({...base(r,kite?r.quantity:r.netQty),
                        average:optional(kite?r.average_price:r.costPrice),pnl:optional(r.pnl)})),
                    orders:orders.map((r:any)=>({...order(r,r.quantity),state:text(kite?r.status:r.orderStatus),filled:amount(kite?r.filled_quantity:r.filledQty)})),
                    fills:fills.map((r:any)=>({...order(r,kite?r.quantity:r.tradedQuantity),
                        tradeId:text(kite?r.trade_id:r.exchangeTradeId),price:amount(kite?r.average_price:r.tradedPrice)}))};
            },
            async feed(channel:"market"|"portfolio",id?:string){
                valid(!sandbox);
                await budget.take("stream");
                if(angel||fyers){
                    const entry=channel==="market"?catalogue.resolve(id!):undefined;
                    return angel?smartFeed(account,app.clientId,checkToken(token),checkToken(feedToken),entry):
                        fyFeed(app.clientId+":"+checkToken(token),entry);
                }
                if(kite)return "wss://ws.kite.trade/?"+new URLSearchParams({api_key:app.clientId,access_token:token});
                return channel==="portfolio"?"wss://api-order-update.dhan.co":
                    "wss://api-feed.dhan.co/?"+new URLSearchParams({version:"2",token,clientId:account,authType:"2"});
            }
        };
    }
    return {exchange,reader,verify,renew};
}
