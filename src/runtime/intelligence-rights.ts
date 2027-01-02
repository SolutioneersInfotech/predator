import {classify,newsIdentity,type AssetClass} from "../marketData/public/classification.js";
import type {Listed} from "../marketData/public/catalogue.js";
import {intervals,type Resolution} from "../marketData/public/provider.js";
import {provider} from "../marketData/delta/wire.js";

export type Entitlement={
    tenantId?:string;audience?:"authenticated";provider:string;environment:"india-testnet";assetClasses:AssetClass[];
    frames:Resolution[];expiresAt:number;analysis:boolean;display:boolean;retention:boolean;
    newsDisplay:boolean;aiProcessing:boolean;aiProviders:string[];
};

export function entitlements(env:NodeJS.ProcessEnv):Entitlement[]{
    const invalid=()=>Error("Invalid intelligence entitlements");
    let rows:unknown;
    try{rows=JSON.parse(env.TA_INTELLIGENCE_ENTITLEMENTS??"[]");}catch{throw invalid();}
    const fields=["tenantId","audience","provider","environment","assetClasses","frames","expiresAt","analysis","display",
        "retention","newsDisplay","aiProcessing","aiProviders"];
    if(!Array.isArray(rows)||rows.length>128||rows.some(g=>!g||Object.keys(g).some(k=>!fields.includes(k))||
        (Object.hasOwn(g,"audience")
            ? g.audience!=="authenticated"||Object.hasOwn(g,"tenantId")
            : typeof g.tenantId!=="string"||!g.tenantId||g.tenantId==="*")||
        g.provider!==provider||g.environment!=="india-testnet"||
        !Number.isSafeInteger(g.expiresAt)||!["analysis","display","retention","newsDisplay","aiProcessing"].every(k=>typeof g[k]==="boolean")||
        !Array.isArray(g.frames)||!g.frames.length||g.frames.some((f:string)=>typeof f!=="string"||!Object.hasOwn(intervals,f))||
        !Array.isArray(g.assetClasses)||!g.assetClasses.length||g.assetClasses.some((a:string)=>
            !["crypto","metal","energy","equity","index","etf","forex"].includes(a))||
        !Array.isArray(g.aiProviders)||g.aiProviders.some((p:string)=>!["openai","gemini","anthropic","perplexity"].includes(p))))
        throw invalid();
    return rows;
}

// Audited underlying codes, never a broker symbol suffix or an LLM guess.
const names=new Map(Object.entries({
    BTC:"Bitcoin",ETH:"Ethereum",XRP:"XRP",SOL:"Solana",DOGE:"Dogecoin",BNB:"BNB",ADA:"Cardano",
    USDT:"Tether",USDC:"USD Coin",LTC:"Litecoin",AVAX:"Avalanche",BCH:"Bitcoin Cash",DOT:"Polkadot",
    LINK:"Chainlink",TRX:"Tron",XAU:"Gold",GOLD:"Gold",XAG:"Silver",SILVER:"Silver",WTI:"WTI",BRENT:"Brent",
    SPX:"S&P 500",SP500:"S&P 500",SENSEX:"Sensex",NVDA:"Nvidia",SNDK:"SanDisk",SPY:"SPY",QQQ:"QQQ"
}));

export function catalogueRights(rows:Entitlement[],product:Listed){
    const c=classify(product),identity=newsIdentity(product);
    if(product.segment!=="products"||product.kind!=="perpetual"||!product.quoteEligible||!identity.kind||!identity.code)return;
    const matches=rows.filter(g=>g.assetClasses.includes(c.assetClass)&&g.assetClasses.includes(c.exposureClass));
    if(matches.length!==1)return matches.length?"duplicate_policy":"asset_not_covered";
    return {...matches[0]!,newsName:names.get(identity.code),newsKind:identity.kind};
}
