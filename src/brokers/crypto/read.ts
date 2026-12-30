import {object} from "../../marketData/delta/wire.js";
import {decimal,format} from "../../quantitative/decimal.js";
import {amount,text,valid} from "../upstox/india.js";
import {Unavailable} from "../upstox/read.js";
import type {Access} from "../india/read.js";
import {transport} from "./transport.js";

type Connection=ReturnType<typeof transport>;
type Get=ReturnType<Connection["signed"]>["get"];
const denied=()=>new Unavailable(403,"reauthorization_required");
export function rows(data:unknown,max=1000){
    valid(Array.isArray(data)&&data.length<=max);
    return data.map(object);
}
function unique<T extends {id:string}>(items:T[]){
    valid(new Set(items.map(x=>x.id)).size===items.length);
    return items;
}
export function privateReads(connection:Connection,accountId:string,now:()=>number){
    const {bybit,spot,prefix,signed}=connection;
    async function identify(get:Get,expires:number){
        if(bybit){
            const info=object(await get("/v5/user/query-api"));
            if(info.userID!==accountId||info.readOnly!=="1")throw denied();
            const raw=text(info.expiredAt);
            if(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(raw))throw denied();
            const at=Date.parse(raw);
            if(!Number.isSafeInteger(at)||at<0)throw denied();
            return {expires:at===0?expires:Math.min(expires,at),wallet:undefined};
        }
        if(spot){
            const info=object(await get(prefix+"account",{omitZeroBalances:"true"}));
            if(info.uid!==accountId||info.accountType!=="SPOT")throw denied();
            return {expires,wallet:rows(info.balances)};
        }
        const wallet=rows(await get("/fapi/v3/balance"));
        if(!wallet.length||wallet.some(r=>r.accountAlias!==accountId))throw denied();
        return {expires,wallet};
    }
    async function verify(access:Access){
        if(access.expires<=now()||!access.feedToken)throw denied();
        const {expires}=await identify(signed(access.token,access.feedToken).get,access.expires);
        if(expires<=now())throw denied();
        return {...access,expires};
    }
    function reader(key:string,secret:string){
        const {get,feed}=signed(key,secret);
        async function account(symbol:string,expires:number){
            const observedAt=now();
            const identity=await identify(get,expires);
            if(identity.expires<expires||expires<=now())throw denied();
            let truncated=false;
            async function page(path:string,limit:number){
                const result=object(await get(path,{category:"linear",symbol,limit:String(limit)}));
                valid(result.category==="linear");
                const list=rows(result.list,limit);
                if(result.nextPageCursor!==""||list.length===limit)truncated=true;
                return list;
            }
            let coins;
            if(bybit){
                const list=rows(object(await get("/v5/account/wallet-balance",{accountType:"UNIFIED"})).list,1);
                valid(list[0]?.accountType==="UNIFIED");
                coins=rows(list[0].coin);
            }else coins=identity.wallet!;
            const balances=coins.map(r=>({asset:text(bybit?r.coin:r.asset),
                balance:spot?format(decimal(amount(r.free))+decimal(amount(r.locked))):amount(bybit?r.walletBalance:r.balance),available:bybit?null:amount(spot?r.free:r.availableBalance),
                locked:spot?amount(r.locked):null}));
            const positions=spot?[]:(bybit?await page("/v5/position/list",20):rows(await get("/fapi/v3/positionRisk",{symbol})));
            const args={symbol,limit:"50"};
            const orders=bybit?await page("/v5/order/history",50):rows(await get(prefix+"allOrders",args),50);
            const fills=bybit?await page("/v5/execution/list",50):rows(await get(prefix+(spot?"myTrades":"userTrades"),args),50);
            if(orders.length===50||fills.length===50)truncated=true;
            valid([...positions,...orders,...fills].every(r=>r.symbol===symbol));
            function side(value:unknown){
                const s=text(value).toLowerCase();valid(s==="buy"||s==="sell");return s;
            }
            return {observedAt,data:{symbol,balances,positions:positions.map(r=>({
                side:bybit?r.side===""?null:side(r.side):text(r.positionSide),
                quantity:amount(bybit?r.size:r.positionAmt),entry:r.avgPrice===""?null:amount(bybit?r.avgPrice:r.entryPrice)})),
                orders:unique(orders.map(r=>{
                    const quantity=amount(bybit?r.qty:r.origQty),filled=amount(bybit?r.cumExecQty:r.executedQty);
                    valid(decimal(quantity)>=0n&&decimal(filled)>=0n&&decimal(filled)<=decimal(quantity));
                    return {id:text(r.orderId),side:side(r.side),status:text(bybit?r.orderStatus:r.status),quantity,filled};
                })),
                fills:unique(fills.filter(r=>!bybit||r.execType==="Trade").map(r=>{
                    if(spot)valid(typeof r.isBuyer==="boolean");
                    const quantity=amount(bybit?r.execQty:r.qty),price=amount(bybit?r.execPrice:r.price);
                    const time=text(bybit?r.execTime:r.time);
                    valid(decimal(quantity)>0n&&decimal(price)>0n&&/^[1-9]\d{12}$/.test(time)&&Number(time)<=now());
                    return {id:text(bybit?r.execId:r.id),orderId:text(r.orderId),quantity,price,
                        side:spot?r.isBuyer?"buy":"sell":side(r.side),fee:amount(bybit?r.execFee:r.commission),
                        feeAsset:bybit?r.feeCurrency?text(r.feeCurrency):null:text(r.commissionAsset),
                        time};
                })),truncated,history:"recent-only",executionEligible:false}};
        }
        return {account,feed};
    }
    return {reader,verify};
}
