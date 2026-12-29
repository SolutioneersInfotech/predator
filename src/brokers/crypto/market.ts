import {bybitTestnet} from "../../marketData/bybit/public.js";
import {object} from "../../marketData/delta/wire.js";
import {intervals,type Resolution} from "../../marketData/public/provider.js";
import {catalogue} from "../../marketData/public/catalogue.js";
import {classify} from "../../marketData/public/classification.js";
import {decimal} from "../../quantitative/decimal.js";
import {amount,text,valid} from "../upstox/india.js";
import {Unavailable} from "../upstox/read.js";
import {rows} from "./read.js";
import {transport} from "./transport.js";

function positive(v:unknown){
    const n=amount(v);valid(decimal(n)>0n);return n;
}
export function market(...args:Parameters<typeof transport>){
    const [venue,request,now,budget]=args;
    const {spot,prefix,signed}=transport(...args);
    const bybit=venue==="bybit-testnet"?bybitTestnet({now,fetch:async(url,init)=>{
        await budget.take("market");return request(url,init);
    }}):undefined;
    async function instruments(symbol:string){
        if(bybit)return (await bybit.discover()).filter(i=>i.symbol===symbol);
        const data=object(await signed("","").get(prefix+"exchangeInfo",spot?{symbol}:{},"public"));
        const items=rows(data.symbols,5000).filter(r=>r.symbol===symbol&&r.status==="TRADING"&&
            (spot?r.isSpotTradingAllowed===true:r.contractType==="PERPETUAL"&&r.marginAsset==="USDT"&&r.quoteAsset==="USDT"));
        valid(items.length<=1);
        return catalogue(items.map(r=>{
            const filters=rows(r.filters,64);
            const tick=positive(filters.find(f=>f.filterType==="PRICE_FILTER")?.tickSize);
            const lotStep=positive(filters.find(f=>f.filterType==="LOT_SIZE")?.stepSize);
            valid(venue!=="bybit-testnet"&&symbol===text(r.baseAsset)+text(r.quoteAsset));
            return {provider:"binance",environment:venue,segment:"products",venueId:symbol,symbol,label:symbol,
                market:spot||r.underlyingType==="COIN"?"crypto":"unclassified",kind:spot?"spot":"perpetual",
                underlying:text(r.baseAsset),quoteCurrency:text(r.quoteAsset),settlementCurrency:spot?null:"USDT",
                tick,lotStep,quantityUnit:"base",multiplier:null,contractUnit:null,expiry:null,calendar:"unverified",
                priceDomain:"positive",quoteEligible:false,historyEligible:true,executionEligible:false};
        })).entries;
    }
    async function load(resource:string,symbol:string,minutes:string,listing?:{key:string;revision:string}){
        const observedAt=now();
        if(resource==="search"){
            const data=(await instruments(symbol)).map(p=>({symbol:p.symbol,key:p.instrumentKey,revision:p.revision,
                classification:classify(p,p.provider==="binance"?{exchange:"Binance",assetClass:p.market==="crypto"?"crypto":"unknown",
                    calendar:p.calendar,isin:null,strike:null,optionType:null}:undefined),tick:p.tick,executionEligible:false}));
            return {observedAt,data};
        }
        const product=bybit&&listing?bybit.resolve(listing.key,listing.revision):undefined;
        if(bybit&&product?.symbol!==symbol)throw new Unavailable(422,"unsupported_profile");
        const {get}=signed("","");
        if(resource==="quote"){
            if(bybit){
                const ticker=await bybit.ticker(product!);
                return {observedAt:ticker.snapshotAt,data:{symbol,price:ticker.price,basis:"snapshot"}};
            }
            const row=object(await get(prefix+"ticker/24hr",{symbol},"public"));
            valid(row.symbol===symbol&&Number.isSafeInteger(Number(row.closeTime))&&Number(row.closeTime)>0);
            return {observedAt:Number(row.closeTime),data:{symbol,price:positive(row.lastPrice),basis:"window-close"}};
        }
        valid(resource==="history");
        const resolution=(minutes==="60"?"1h":minutes+"m") as Resolution;
        const step=intervals[resolution],to=Math.floor((observedAt-2000)/step)*step,from=to-step*100;
        if(bybit){
            const {candles,missing}=await bybit.history(product!,resolution,from,to);
            return {observedAt,data:{symbol,resolution,missing,candles:candles.map(({opensAt,open,high,low,close,volume})=>
                ({opensAt,open,high,low,close,volume}))}};
        }
        const list=await get(prefix+"klines",{symbol,interval:resolution,startTime:String(from),endTime:String(to-1),limit:"100"},"public");
        valid(Array.isArray(list)&&list.length<=100);
        const gaps=new Set(Array.from({length:100},(_,i)=>from+i*step));
        const candles=list.map(r=>{
            valid(Array.isArray(r)&&gaps.delete(Number(r[0]))&&Number(r[6])===Number(r[0])+step-1);
            const open=positive(r[1]),high=positive(r[2]),low=positive(r[3]),close=positive(r[4]),volume=amount(r[5]);
            valid(decimal(volume)>=0n&&[open,close].every(x=>decimal(low)<=decimal(x)&&decimal(x)<=decimal(high)));
            return {opensAt:Number(r[0]),open,high,low,close,volume};
        }).sort((a,b)=>a.opensAt-b.opensAt);
        return {observedAt,data:{symbol,resolution,candles,missing:[...gaps]}};
    }
    return {load,close:()=>bybit?.close()};
}
