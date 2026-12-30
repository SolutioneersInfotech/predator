import {createHash} from "node:crypto";
import {decimal} from "../../quantitative/decimal.js";
import {syntheticSpot} from "../syntheticSpot.js";

export type Market="crypto"|"metals"|"oil"|"sp500"|"sensex"|"unclassified";
export type ProductKind="spot"|"perpetual"|"future"|"index"|"option"|"unknown";
export type Environment="binance-spot-testnet"|"binance-usdm-demo"|"angel-read"|"fyers-read"|"kite-read"|"dhan-read"|"dhan-sandbox"|"upstox-read"|"simulation"|"bybit-testnet"|"india-production"|"india-testnet";
export type Product=Readonly<{
    provider:string;environment:Environment;segment:"products"|"indices"|"synthetic";venueId:string;symbol:string;
    label:string;market:Market;kind:ProductKind;underlying:string|null;quoteCurrency:string|null;
    settlementCurrency:string|null;quoteAssetId?:string;underlyingAssetId?:string;
    tick:string|null;lotStep:string|null;quantityUnit:string|null;multiplier:string|null;contractUnit:string|null;
    expiry:string|null;calendar:"utc-24x7"|"fixture-weekdays"|"unverified";priceDomain:"positive"|"signed"|"unverified";
    quoteEligible:boolean;historyEligible:boolean;executionEligible:false;
}>;
export type Listed=Product&Readonly<{instrumentKey:string;revision:string}>;

const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const symbolPattern=/^[.A-Z0-9][.A-Z0-9_-]{0,63}$/;
export function catalogue(entries:readonly Product[],previous:readonly Listed[]=[]) {
    const prior=new Map(previous.map(product=>[product.instrumentKey,product]));
    const byKey=new Map<string,Listed>(), routes=new Set<string>();
    for(const entry of entries) {
        if(!(entry.segment==="indices"?/^[.A-Za-z0-9][.A-Za-z0-9_-]{0,63}$/:symbolPattern).test(entry.symbol)||!entry.venueId||entry.executionEligible!==false||
            ![entry.tick,entry.lotStep,entry.multiplier].every(x=>x===null||decimal(x)>0n)||
            (entry.kind==="index"&&[entry.lotStep,entry.quantityUnit,entry.multiplier].some(x=>x!==null)))
            throw Error("Invalid market data catalogue terms");
        const instrumentKey=digest([entry.provider,entry.environment,entry.segment,entry.venueId,entry.kind,entry.underlying,entry.expiry]);
        const route=[entry.provider,entry.environment,entry.segment,entry.symbol].join("/");
        const revision=digest(Object.fromEntries(Object.entries(entry).sort(([a],[b])=>a.localeCompare(b,"en"))));
        if(byKey.get(instrumentKey)?.revision===revision) continue;
        if(byKey.has(instrumentKey)||routes.has(route)) throw Error("Ambiguous market data catalogue");
        routes.add(route);
        const existing=prior.get(instrumentKey);
        byKey.set(instrumentKey,existing?.revision===revision?existing:Object.freeze({...entry,instrumentKey,revision}));
    }
    return Object.freeze({
        entries:Object.freeze([...byKey.values()]),
        resolve(instrumentKey:string,revision:string) {
            const product=byKey.get(instrumentKey);
            if(!product||product.revision!==revision) throw Error("Unknown market data instrument revision");
            return product;
        }
    });
}

const fixture={provider:"fixture",environment:"simulation",segment:"synthetic",quoteCurrency:"SIMUSD",
    settlementCurrency:"SIMUSD",expiry:null,calendar:"fixture-weekdays",priceDomain:"positive",
    quoteEligible:false,historyEligible:false,executionEligible:false} as const;
export const discoveryProfiles=catalogue([
    {...fixture,venueId:syntheticSpot.specId,symbol:"SIM-CRYPTO",label:"Synthetic crypto spot",
        market:"crypto",kind:"spot",underlying:"SIMCOIN",tick:syntheticSpot.tick,lotStep:syntheticSpot.lotStep,
        multiplier:"1",contractUnit:"SIMCOIN",quantityUnit:"base",quoteCurrency:"USD",settlementCurrency:"USD",calendar:"utc-24x7"},
    ...([
        ["SIM-GOLD","metals","Gold","0.1","100","troy_oz","positive"],
        ["SIM-SILVER","metals","Silver","0.005","5000","troy_oz","positive"],
        ["SIM-WTI","oil","WTI","0.01","1000","barrel","signed"],
        ["SIM-BRENT","oil","Brent","0.01","1000","barrel","positive"]
    ] as const).map(([symbol,market,underlying,tick,multiplier,contractUnit,priceDomain])=>({
        ...fixture,venueId:symbol,symbol,market,underlying,label:"Synthetic "+underlying+" contract",kind:"future" as const,
        tick,lotStep:"1",multiplier,contractUnit,quantityUnit:"contract",priceDomain,expiry:"2030-01-02T16:00:00Z"
    })),
    ...(["sp500","sensex"] as const).map(market=>({
        ...fixture,segment:"synthetic" as const,venueId:market,symbol:"SIM-"+market.toUpperCase(),market,
        label:market==="sp500"?"Synthetic S&P 500 reference":"Synthetic SENSEX reference",underlying:null,kind:"index" as const,
        tick:"0.01",lotStep:null,multiplier:null,quantityUnit:null,contractUnit:null,settlementCurrency:null,
        quoteCurrency:market==="sensex"?"SIMINR":"SIMUSD"
    }))
]);
