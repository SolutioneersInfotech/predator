import {createHash} from "node:crypto";
import {amount,candles,date,quote,text,valid} from "../upstox/india.js";
import type {App} from "../upstox/read.js";
import type {master} from "./master.js";

export const fyBase="https://api-t1.fyers.in";
export function fyLogin(app:App,state:string){
    return fyBase+"/api/v3/generate-authcode?"+new URLSearchParams({client_id:app.clientId,
        redirect_uri:app.origin+"/api/v1/broker-connections/fyers/callback",response_type:"code",state});
}
export function fyExchange(app:App,code:string){
    const appIdHash=createHash("sha256").update(app.clientId+":"+app.secret).digest("hex");
    return {grant_type:"authorization_code",appIdHash,code};
}
type Native=ReturnType<ReturnType<typeof master>["resolve"]>;
type Read=(path:string,body?:object,category?:string)=>Promise<any>;
const intervals:Record<number,string>={1:"ONE_MINUTE",5:"FIVE_MINUTE",15:"FIFTEEN_MINUTE",30:"THIRTY_MINUTE",60:"ONE_HOUR"};
function smartTime(value:unknown){
    const stamp=text(value);
    const parts=/^(\d\d)-([A-Za-z]{3})-(\d{4}) (\d\d:\d\d:\d\d)$/.exec(stamp);
    valid(parts);
    const month="JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ").indexOf(parts[2]!.toUpperCase())+1;
    return date(parts[3]+"-"+String(month).padStart(2,"0")+"-"+parts[1])+"T"+parts[4]+"+05:30";
}
function epoch(v:unknown){
    valid(/^\d{10}$/.test(text(v)));
    return new Date(Number(v)*1000+19800000).toISOString().replace("Z","+05:30");
}
export async function marketQuote(angel:boolean,read:Read,{exchange,token,item}:Native,now:()=>number){
    const id=item.id;
    if(angel){
        const data=await read("/market/v1/quote",{mode:"FULL",exchangeTokens:{[exchange]:[token]}},"quote");
        valid(data.fetched.length===1&&!data.unfetched?.length);
        const q=data.fetched[0];
        valid(q.symbolToken===token&&q.exchange===exchange&&q.tradingSymbol===item.symbol);
        return quote({q:{instrument_token:id,timestamp:smartTime(q.exchFeedTime),last_price:q.ltp,
            volume:q.tradeVolume,oi:q.opnInterest,depth:q.depth}},id,now());
    }
    const reply=await read("/data/quotes?"+new URLSearchParams({symbols:item.symbol}),undefined,"quote");
    valid(reply.d.length===1&&reply.d[0].s==="ok"&&reply.d[0].n===item.symbol);
    const v=reply.d[0].v;
    valid(v.fyToken===token);
    return quote({q:{instrument_token:id,timestamp:epoch(v.tt),last_price:v.lp,volume:v.volume,oi:v.oi,
        depth:{buy:[{price:v.bid}],sell:[{price:v.ask}]}}},id,now());
}
export async function historyRead(angel:boolean,read:Read,{exchange,token,item}:Native,d:string,minutes:number,now:()=>number){
    const rows=angel?await read("/historical/v1/getCandleData",{exchange,symboltoken:token,interval:intervals[minutes],
        fromdate:d+" 00:00",todate:d+" 23:59"},"history"):
        (await read("/data/history?"+new URLSearchParams({symbol:item.symbol,resolution:String(minutes),date_format:"1",
            range_from:d,range_to:d,cont_flag:"0"}),undefined,"history")).candles;
    valid(Array.isArray(rows)&&rows.length<=1440);
    return candles(angel?rows:rows.map(([ts,...rest])=>[epoch(ts),...rest]),d,minutes,now());
}
function optional(value:unknown){return value==null?null:amount(value);}
export async function inventory(angel:boolean,read:Read,observedAt:number){
    const paths=angel?["/user/v1/getRMS","/portfolio/v1/getHolding","/order/v1/getPosition","/order/v1/getOrderBook","/order/v1/getTradeBook"]:
        ["funds","holdings","positions","orders","tradebook"].map(p=>"/api/v3/"+p);
    const [funds,h,p,o,f]=await Promise.all(paths.map(path=>read(path)));
    const holdings=angel?h:h.holdings,positions=angel?p:p.netPositions,orders=angel?o:o.orderBook,fills=angel?f:f.tradeBook;
    for(const rows of [holdings,positions,orders,fills])valid(Array.isArray(rows)&&rows.length<=1000);
    const available=angel?funds.availablecash:funds.fund_limit.find((r:any)=>r.title==="Available Balance")?.equityAmount;
    function base(r:any,qty:unknown,holding=false){
        let instrumentId:string;
        if(angel)instrumentId=text(r.exchange)+"|"+text(r.symboltoken);
        else{
            const exchange=text(r.symbol).split(":")[0];
            valid(["NSE","BSE","MCX"].includes(exchange!));
            instrumentId=exchange+"|"+text(r.fyToken);
        }
        return {instrumentId,product:holding?"holding":text(angel?r.producttype:r.productType),quantity:amount(qty)};
    }
    function order(r:any,fill=false){
        const qty=angel?(fill?r.fillsize:r.quantity):fill?r.tradedQty:r.qty;
        const side=angel?r.transactiontype:r.side==="1"?"BUY":r.side==="-1"?"SELL":null;
        valid(side==="BUY"||side==="SELL");
        return {...base(r,qty),side,orderId:text(angel?r.orderid:fill?r.orderNumber:r.id)};
    }
    return {currency:"INR",observedAt,available:amount(available),
        holdings:holdings.map((r:any)=>({...base(r,r.quantity,true),
            average:optional(angel?r.averageprice:r.costPrice),pnl:optional(angel?r.profitandloss:r.pl)})),
        positions:positions.map((r:any)=>({...base(r,angel?r.netqty:r.netQty),
            average:optional(angel?r.netprice:r.netAvg),pnl:optional(angel?r.pnl:r.pl)})),
        orders:orders.map((r:any)=>({...order(r),state:text(r.status),filled:amount(angel?r.filledshares:r.filledQty)})),
        fills:fills.map((r:any)=>({...order(r,true),tradeId:text(angel?r.fillid:r.tradeNumber),price:amount(angel?r.fillprice:r.tradePrice)}))};
}
