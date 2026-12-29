import {boundedText} from "../../marketData/public/http.js";
import {readJSON} from "../../marketData/delta/wire.js";
import {retrySeconds} from "../../testnet/quota.js";
import {amount,candles,date,day,instrument,key,quote,text,timing,valid} from "./india.js";

export class Unavailable extends Error {
    constructor(public status:number,public reason:string){super(reason);}
}
const denied=()=>new Unavailable(403,"reauthorization_required");
const origin="https://api.upstox.com";
export const callback="/api/v1/broker-connections/upstox/callback";
export type App={clientId:string;secret:string;origin:string};
export function authorize(app:App,state:string){
    return origin+"/v2/login/authorization/dialog?"+new URLSearchParams({
        client_id:app.clientId,redirect_uri:app.origin+callback,response_type:"code",state});
}
export function expire(now:number){
    // First 03:30 Asia/Kolkata boundary after issue (22:00 UTC).
    return (Math.floor((now+7200000)/86400000)+1)*86400000-7200000;
}
type Budget={take:()=>Promise<void>;block:(seconds:number)=>void};
export function upstoxReads(request:typeof fetch,now:()=>number,budget:Budget){
    async function call(path:string,token?:string,body?:URLSearchParams){
        await budget.take();
        try{
            const response=await request(origin+path,{method:body?"POST":"GET",redirect:"error",credentials:"omit",
                signal:AbortSignal.timeout(4500),headers:{Accept:"application/json",...(token?{Authorization:"Bearer "+token}:{})},body});
            if(!response.ok){
                await response.body?.cancel();
                if(response.status===429){
                    budget.block(retrySeconds(response.headers.get("Retry-After"),now()));
                    throw new Unavailable(429,"broker_rate_limited");
                }
                if([401,403].includes(response.status))throw denied();
                throw Error();
            }
            const reply=readJSON(await boundedText(response,1048576,"upstox")) as any;
            if(path==="/v2/order/retrieve-all"&&Array.isArray(reply))return {data:reply};
            if(!body)valid(reply.status==="success"&&reply.data!=null);
            return reply;
        }catch(error){
            if(error instanceof Unavailable)throw error;
            throw new Unavailable(503,"broker_unavailable");
        }
    }
    async function exchange(app:App,code:string,account:string){
        const expires=expire(now());
        const reply=await call("/v2/login/authorization/token",undefined,new URLSearchParams({
            code,client_id:app.clientId,client_secret:app.secret,redirect_uri:app.origin+callback,grant_type:"authorization_code"}));
        const token=reply.access_token;
        if(typeof token!=="string"||!/^[-.A-Za-z0-9_+=/]{16,8192}$/.test(token)||reply.user_id!==account)throw denied();
        const {data}=await call("/v2/user/profile",token);
        if(data.user_id!==account||data.is_active!==true||data.broker!=="UPSTOX"||expires<=now())throw denied();
        return {token,expires};
    }
    function reader(token:string){
        const get=async(path:string)=>(await call(path,token)).data;
        return {
            async search(query:string,page:number){
                valid(/^[\w &.-]{1,50}$/.test(query)&&Number.isInteger(page)&&page>=1&&page<=20);
                const r=await call("/v2/instruments/search?"+new URLSearchParams({query,page_number:String(page),records:"10"}),token);
                const meta=r.meta_data.page,total=Number(meta.total_pages);
                valid(Number(meta.page_number)===page&&Number.isSafeInteger(total)&&total>=0&&Array.isArray(r.data)&&r.data.length<=10);
                return {items:r.data.map(instrument),page,totalPages:total};
            },
            async quote(id:string){
                return quote(await get("/v2/market-quote/quotes?instrument_key="+encodeURIComponent(key(id))),id,now());
            },
            async history(id:string,dateIST:string,minutes:number){
                const today=day(now());
                valid([1,5,15,30,60].includes(minutes)&&date(dateIST)<=today);
                const series=encodeURIComponent(key(id))+"/minutes/"+minutes;
                const path="/v3/historical-candle/"+(dateIST===today?"intraday/"+series:series+"/"+dateIST+"/"+dateIST);
                return candles((await get(path)).candles,dateIST,minutes,now());
            },
            async calendar(id:string,dateIST:string){
                const segment=key(id).split("|")[0]!;
                const rows=await get("/v2/market/timings/"+date(dateIST));
                const holidays=await get("/v2/market/holidays/"+dateIST);
                valid(Array.isArray(rows)&&Array.isArray(holidays));
                return timing(segment,dateIST,rows,holidays,now());
            },
            async account(){
                const observedAt=now();
                const funds=await get("/v3/user/get-funds-and-margin");
                const [holdings,positions,orders,fills]=await Promise.all([
                    "/v2/portfolio/long-term-holdings","/v2/portfolio/short-term-positions",
                    "/v2/order/retrieve-all","/v2/order/trades/get-trades-for-day"
                ].map(get));
                for(const list of [holdings,positions,orders,fills])valid(Array.isArray(list)&&list.length<=1000);
                const base=(r:any)=>({instrumentId:text(r.instrument_token),product:text(r.product),quantity:amount(r.quantity)});
                const position=(r:any)=>({...base(r),pnl:r.pnl==null?null:amount(r.pnl),average:r.average_price==null?null:amount(r.average_price)});
                const order=(r:any)=>({...base(r),orderId:text(r.order_id),side:text(r.transaction_type)});
                return {currency:"INR",observedAt,available:amount(funds.available_to_trade.total),
                    holdings:holdings.map(position),positions:positions.map(position),
                    orders:orders.map((r:any)=>({...order(r),state:text(r.status),filled:amount(r.filled_quantity)})),
                    fills:fills.map((r:any)=>({...order(r),tradeId:text(r.trade_id),price:amount(r.average_price)}))};
            },
            async feed(channel:"portfolio"|"market"){
                const market=channel==="market";
                const data=await get(market?"/v3/feed/market-data-feed/authorize":
                    "/v2/feed/portfolio-stream-feed/authorize?update_types=order%2Cposition%2Cholding");
                const url=new URL(data.authorized_redirect_uri);
                valid(url.protocol==="wss:"&&!url.username&&!url.password&&!url.port&&url.hostname.endsWith(".upstox.com")&&
                    url.pathname===(market?"/market-data-feeder/v3/upstox-developer-api/feeds":"/upstox-developer-api/order-updates/feed"));
                return url.href;
            }
        };
    }
    return {exchange,reader};
}
