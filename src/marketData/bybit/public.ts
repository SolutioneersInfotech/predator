import type {BrokerProfile} from "../../brokers/registry.js";
import {decimal,format} from "../../quantitative/decimal.js";
import {catalogue,type Listed,type Product,symbolPattern} from "../public/catalogue.js";
import {boundedText} from "../public/http.js";
import {intervals,type Candle,type History,type MarketDataProvider,type Resolution} from "../public/provider.js";

const identity={provider:"bybit",environment:"bybit-testnet",label:"Bybit TESTNET",execution:false} as const satisfies Pick<BrokerProfile,"provider"|"environment"|"label"|"execution">;
const origin="https://api-testnet.bybit.com";
const resolutions={ "1m":"1","5m":"5","15m":"15","30m":"30","1h":"60","1d":"D" } satisfies Record<Resolution,string>;
type Route="instruments-info"|"tickers"|"kline";
type Transport={fetch:typeof fetch;now:()=>number};
type Row=Record<string,unknown>;
function requireValid(value:unknown):asserts value {
    if(!value)throw Error("Invalid Bybit TESTNET data");
}
function object(value:unknown):Row {
    requireValid(value&&typeof value==="object"&&!Array.isArray(value));
    return value as Row;
}
function amount(value:unknown,zero=false){
    requireValid(typeof value==="string"&&/^\d+(\.\d+)?$/.test(value));
    const n=decimal(value);
    requireValid(zero?n>=0n:n>0n);
    return format(n);
}
function price(value:unknown,tick:string){
    const result=amount(value);
    requireValid(decimal(result)%decimal(tick)===0n);
    return result;
}

function listing(raw:unknown):Product|null {
    const r=object(raw);
    requireValid(typeof r.symbol==="string"&&typeof r.contractType==="string"&&typeof r.status==="string"&&typeof r.quoteCoin==="string");
    if(r.contractType!=="LinearPerpetual"||r.status!=="Trading"||r.quoteCoin!=="USDT")return null;
    requireValid(typeof r.symbolType==="string"&&typeof r.isPreListing==="boolean"&&typeof r.deliveryTime==="string");
    // No assumption of a 24x7 crypto calendar for TradFi, pre-listings or delistings.
    if(r.symbolType!==""||r.isPreListing||r.deliveryTime!=="0")return null;
    requireValid(r.settleCoin==="USDT"&&typeof r.baseCoin==="string"&&/^[A-Z0-9]{1,32}$/.test(r.baseCoin)&&
        r.symbol===r.baseCoin+"USDT"&&symbolPattern.test(r.symbol)&&Number.isSafeInteger(r.symbolId)&&Number(r.symbolId)>0);
    const prices=object(r.priceFilter),lots=object(r.lotSizeFilter);
    const tick=amount(prices.tickSize),lotStep=amount(lots.qtyStep);
    const min=price(prices.minPrice,tick),max=price(prices.maxPrice,tick);
    const minimum=price(lots.minOrderQty,lotStep),maximum=price(lots.maxOrderQty,lotStep);
    requireValid(decimal(min)<=decimal(max)&&decimal(minimum)<=decimal(maximum));
    return {provider:identity.provider,environment:identity.environment,segment:"products",venueId:String(r.symbolId),
        symbol:r.symbol,label:identity.label+" "+r.symbol,kind:"perpetual",market:"crypto",underlying:r.baseCoin,
        quoteCurrency:r.quoteCoin,settlementCurrency:r.settleCoin,tick,lotStep,quantityUnit:"base",multiplier:null,
        contractUnit:null,expiry:null,calendar:"utc-24x7",priceDomain:"positive",
        quoteEligible:false,historyEligible:true,executionEligible:false};
}

// V5 REST time dates the snapshot. It does not date the last trade.
export type BybitTicker=Readonly<{product:Listed;price:string;snapshotAt:number;receivedAt:number;tradeAt:null}>;
export function snapshotFresh(snapshot:BybitTicker,now:number){
    return now>=snapshot.receivedAt&&snapshot.receivedAt>=snapshot.snapshotAt&&now-snapshot.snapshotAt<15000;
}
type PublicReads=Pick<MarketDataProvider,"provider"|"environment"|"resolve"|"discover"|"history"|"close"> & {
    ticker(product:Listed):Promise<BybitTicker>;
};

export function bybitTestnet(transport:Transport={fetch,now:Date.now}):PublicReads {
    const now=transport.now;
    const pending=new Set<AbortController>();
    let closed=false,blockedUntil=0,until=0;
    let inventory:ReturnType<typeof catalogue>|undefined;
    let loading:Promise<readonly Listed[]>|undefined;
    let recent:number[]=[];
    function throttle(response:Response){
        const stamp=now(),reset=Number(response.headers.get("x-bapi-limit-reset-timestamp"));
        const retry=response.headers.get("retry-after");
        const retryAt=retry&&/^\d+$/.test(retry)?stamp+Number(retry)*1000:Date.parse(retry??"");
        blockedUntil=Math.max(blockedUntil,stamp+(response.status===403?600000:5000),
            Number.isSafeInteger(reset)?reset:0,Number.isSafeInteger(retryAt)?retryAt:0);
    }
    async function request(route:Route,params:Record<string,string>){
        const start=now();
        recent=recent.filter(t=>start-t<5000);
        if(closed)throw Error("Bybit adapter closed");
        if(start<blockedUntil||recent.length>=20||pending.size>=2)throw Error("Bybit request budget unavailable");
        recent.push(start);
        const url=new URL("/v5/market/"+route,origin);
        url.search=new URLSearchParams({category:"linear",...params}).toString();
        const controller=new AbortController();
        pending.add(controller);
        const timeout=setTimeout(()=>controller.abort(),5000);
        try{
            const response=await transport.fetch(url,{method:"GET",credentials:"omit",redirect:"error",cache:"no-store",
                headers:{accept:"application/json"},signal:controller.signal});
            if(!response.ok){
                void response.body?.cancel().catch(()=>{});
                if(response.status===429||response.status===403){
                    throttle(response);
                    throw Error("Bybit throttled or denied");
                }
                throw Error("Bybit HTTP failure");
            }
            const body=object(JSON.parse(await boundedText(response,2*1024*1024,"Bybit")));
            if(body.retCode===10006||body.retCode===429||response.headers.get("x-bapi-limit-status")==="0")throttle(response);
            if(body.retCode===10006||body.retCode===429)throw Error("Bybit throttled or denied");
            const receivedAt=now(),at=body.time;
            requireValid(!closed&&body.retCode===0&&typeof at==="number"&&Number.isSafeInteger(at)&&at>0);
            if(receivedAt<start||at>receivedAt||receivedAt-at>=15000)throw Error("Bybit stale snapshot");
            const result=object(body.result);
            requireValid(result.category==="linear"&&Array.isArray(result.list));
            return {result,rows:result.list as unknown[],receivedAt,at};
        }catch(error){
            if(controller.signal.aborted)throw Error(closed?"Bybit adapter closed":"Bybit timeout");
            if(error instanceof Error&&["Bybit throttled or denied","Bybit HTTP failure","Bybit stale snapshot"].includes(error.message))throw error;
            throw Error("Bybit public request failed");
        }finally{clearTimeout(timeout);pending.delete(controller);}
    }
    async function discover(){
        const products:Product[]=[],seen=new Set<string>(),symbols=new Map<string,string>();
        let cursor="";
        for(let page=0;page<8;page++){
            const {result,rows}=await request("instruments-info",{status:"Trading",limit:"500",...(cursor?{cursor}:{})});
            requireValid(rows.length<=500);
            for(const row of rows){
                const product=listing(row);
                if(!product)continue;
                const prior=symbols.get(product.venueId);
                requireValid(!prior||prior===product.symbol);
                symbols.set(product.venueId,product.symbol);
                products.push(product);
            }
            const next=result.nextPageCursor;
            requireValid(typeof next==="string"&&next.length<=2048&&!seen.has(next));
            if(next===""){
                products.sort((a,b)=>a.symbol.localeCompare(b.symbol,"en"));
                inventory=catalogue(products,inventory?.entries);
                until=now()+180000;
                return inventory.entries;
            }
            seen.add(next);cursor=next;
        }
        throw Error("Bybit discovery page limit");
    }
    function resolve(key:string,revision:string){
        if(closed||!inventory||now()>=until)throw Error("Current Bybit discovery required");
        return inventory.resolve(key,revision);
    }
    function bound(product:Listed){
        if(resolve(product.instrumentKey,product.revision)!==product)throw Error("Unbound Bybit product");
    }
    return {
        provider:identity.provider,environment:identity.environment,resolve,
        discover(){
            if(closed)return Promise.reject(Error("Bybit adapter closed"));
            return loading??=discover().finally(()=>{loading=undefined;});
        },
        async ticker(product){
            bound(product);
            const {rows,at,receivedAt}=await request("tickers",{symbol:product.symbol});
            bound(product);
            const row=object(rows[0]);
            requireValid(rows.length===1&&row.symbol===product.symbol);
            return Object.freeze({product,price:price(row.lastPrice,product.tick!),snapshotAt:at,receivedAt,tradeAt:null});
        },
        async history(product,resolution,from,to):Promise<History>{
            bound(product);
            const step=intervals[resolution];
            requireValid(Object.hasOwn(resolutions,resolution)&&Number.isSafeInteger(from)&&Number.isSafeInteger(to)&&
                from>0&&to>from&&from%step===0&&to%step===0&&to<=now()-2000&&(to-from)/step<=1000);
            const {result,rows,at,receivedAt}=await request("kline",{symbol:product.symbol,interval:resolutions[resolution],
                start:String(from),end:String(to-1),limit:String((to-from)/step)});
            bound(product);
            requireValid(result.symbol===product.symbol&&rows.length<=(to-from)/step&&to<=at-2000);
            const bars=new Map<number,Candle>();
            for(const row of rows){
                requireValid(Array.isArray(row)&&row.length===7&&typeof row[0]==="string"&&/^[1-9]\d{12}$/.test(row[0]));
                const opensAt=Number(row[0]);
                requireValid(opensAt>=from&&opensAt<to&&opensAt%step===0&&!bars.has(opensAt));
                const open=price(row[1],product.tick!),high=price(row[2],product.tick!),low=price(row[3],product.tick!),close=price(row[4],product.tick!);
                requireValid([open,close].every(x=>decimal(low)<=decimal(x)&&decimal(x)<=decimal(high)));
                const volume=amount(row[5],true);
                amount(row[6],true);
                bars.set(opensAt,Object.freeze({product,resolution,opensAt,closesAt:opensAt+step,receivedAt,availableAt:receivedAt,
                    open,high,low,close,volume,volumeUnit:"base",basis:"traded",finality:"closed_at_retrieval"}));
            }
            const missing:number[]=[],candles:Candle[]=[];
            for(let t=from;t<to;t+=step){
                const bar=bars.get(t);
                if(bar)candles.push(bar);else missing.push(t);
            }
            return Object.freeze({candles:Object.freeze(candles),missing:Object.freeze(missing)});
        },
        close(){closed=true;inventory=undefined;for(const controller of pending)controller.abort();}
    };
}
