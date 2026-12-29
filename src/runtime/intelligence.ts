import {scopedCache} from "../infrastructure/scopedCache.js";
import type {Session} from "../session/authority.js";
import {Router} from "express";
import {futuresValid} from "../derivatives/api/validation.js";
import {symbolPattern,type Listed} from "../marketData/public/catalogue.js";
import {intervals,type MarketDataProvider,type Resolution,type History} from "../marketData/public/provider.js";
import {deltaPublic} from "../marketData/delta/public.js";
import {provider} from "../marketData/delta/wire.js";
import {algorithm,createTrendFeatures,dailyCrypto} from "../quantitative/trendFeatures.js";
import {decimal} from "../quantitative/decimal.js";
import {newsReader,unavailable,currentNews} from "./intelligence-news.js";

const environment="india-testnet",windowSize=80;
type Grant={tenantId:string;memberId:string;symbol:string;instrumentKey:string;revision:string;underlying:string;
    frames:Resolution[];expiresAt:number;analysis:boolean;display:boolean;retention:boolean;
    newsKind?:"crypto"|"equity"|"index"|"commodity";aiProviders?:string[];
    newsName?:string;newsDisplay?:boolean;aiProcessing?:boolean};
function grants(env:NodeJS.ProcessEnv):Grant[]{
    let raw:unknown;
    try{raw=JSON.parse(env.TA_INTELLIGENCE_GRANTS??"[]");}
    catch{throw Error("Invalid intelligence grants");}
    if(!Array.isArray(raw)||raw.length>128||raw.some(g=>!g||!Number.isSafeInteger(g.expiresAt)||
        typeof g.tenantId!=="string"||typeof g.memberId!=="string"||
        !/^[a-f0-9]{64}$/.test(g.instrumentKey)||!/^[a-f0-9]{64}$/.test(g.revision)||
        (g.newsKind!==undefined&&!["crypto","equity","index","commodity"].includes(g.newsKind))||
        (g.aiProviders!==undefined&&(!Array.isArray(g.aiProviders)||g.aiProviders.length>4||
            !g.aiProviders.every((id:string)=>["gemini","openai","anthropic","perplexity"].includes(id))))||
        (g.newsName!==undefined&&typeof g.newsName!=="string")||
        !Array.isArray(g.frames)||!g.frames.every((f:string)=>Object.hasOwn(intervals,f))))
        throw Error("Invalid intelligence grants");
    return raw;
}

export function technical(history:History,product:Listed,frame:Resolution,cut:number,now:number){
    const step=intervals[frame];
    if(history.missing.length||history.candles.length!==windowSize)throw Error("Incomplete window");
    const features=createTrendFeatures(product.revision,step,{...dailyCrypto,annualObservations:String(31536000000/step)});
    let latest;
    for(const [i,c] of history.candles.entries()){
        if(c.product.revision!==product.revision||c.product.instrumentKey!==product.instrumentKey||
           c.resolution!==frame||c.basis!=="traded"||c.finality!=="closed_at_retrieval"||
           c.opensAt!==cut-(windowSize-i)*step||c.closesAt>now-2000)throw Error("Unqualified candle");
        latest=features.advance(c,now);
    }
    const {emaFast,emaSlow,momentumLog,barLog}=latest!.features;
    if(emaFast.kind!=="known"||emaSlow.kind!=="known"||momentumLog.kind!=="known"||
       barLog.kind!=="known"||latest!.regime.breakout===null)throw Error("Insufficient features");
    const sign=(v:bigint)=>v>0n?1:v<0n?-1:0;
    const votes={
        ema10vs40:sign(decimal(emaFast.value)-decimal(emaSlow.value)),
        closeVsEma40:sign(decimal(history.candles.at(-1)!.close)-decimal(emaSlow.value)),
        momentum20:sign(decimal(momentumLog.value)),change1:sign(decimal(barLog.value)),
        channel20:latest!.regime.breakout
    };
    const values=Object.values(votes),bullish=values.filter(v=>v===1).length,bearish=values.filter(v=>v===-1).length;
    const net=bullish-bearish;
    return {observedAt:cut,votes,bullish,bearish,neutral:values.length-bullish-bearish,
        classification:net>=4?"Strong Bullish":net>0?"Bullish":net<=-4?"Strong Bearish":net<0?"Bearish":"Neutral"};
}

export function intelligenceRouter(env:NodeJS.ProcessEnv,read:(token:string)=>Promise<Session|null>,
    source:MarketDataProvider=deltaPublic(environment),
    request:typeof fetch=fetch,now=Date.now){
    const router=Router(),rights=grants(env),cache=scopedCache(env,"intelligence",now);
    const news=newsReader(env,request,now,cache);
    router.get("/intelligence/cache-health",(_req,res)=>{
        res.set("Cache-Control","private, no-store");
        const permissions=res.locals.session?.permissions;
        if(!permissions?.includes("operation.read")||!permissions.includes("audit.read"))return res.sendStatus(403);
        return res.json(cache.health());
    });
    let running=0;
    router.get("/intelligence",async(req,res)=>{
        res.set("Cache-Control","private, no-store");
        const session=res.locals.session;
        if(!session?.permissions.includes("account.read"))return res.sendStatus(403);
        const {symbol,frame}=req.query;
        if(req.query.provider!==provider||req.query.environment!==environment||Object.keys(req.query).length!==4||
            typeof symbol!=="string"||!symbolPattern.test(symbol)||typeof frame!=="string"||!Object.hasOwn(intervals,frame))
            return res.sendStatus(422);
        const resolution=frame as Resolution,step=intervals[resolution];
        const matching=rights.filter(g=>g.tenantId===session.tenantId&&g.memberId===session.userId&&
            g.symbol===symbol&&g.frames.includes(resolution)&&g.expiresAt>now()&&
            g.analysis===true&&g.display===true&&g.retention===true);
        const grant=matching[0];
        if(!grant||matching.length!==1)return res.sendStatus(403);
        const scope=[grant.tenantId,grant.memberId,provider,environment];
        if(running>=6)return res.sendStatus(429);
        running++;
        try{
            if(!await cache.allow(["requests",...scope,grant.instrumentKey],20,60000))return res.sendStatus(429);
            await source.discover();
            const product=source.resolve(grant.instrumentKey,grant.revision);
            if(product.provider!==provider||product.environment!==environment||product.symbol!==symbol||
               !product.underlying||product.instrumentKey!==grant.instrumentKey||product.revision!==grant.revision||
               product.underlying!==grant.underlying||grant.expiresAt<=now())return res.sendStatus(403);
            const knownKind=product.market==="metals"||product.market==="oil"?"commodity":
                product.market==="sp500"||product.market==="sensex"||product.kind==="index"?"index":
                product.market==="crypto"?"crypto":undefined;
            const kind=grant.newsKind??knownKind??"crypto";
            const technicalEligible=product.kind==="perpetual"&&product.historyEligible&&kind==="crypto";
            if((knownKind&&knownKind!==kind)||(!technicalEligible&&(!grant.newsKind||!grant.newsName||
                grant.newsDisplay!==true||!["future","perpetual","index"].includes(product.kind))))return res.sendStatus(403);
            const cut=Math.floor((now()-2000)/step)*step;
            const until=Math.min(grant.expiresAt,cut+step+2000,now()+900000);
            const technicalKey=["technical",...scope,product.instrumentKey,product.revision,product.symbol,
                algorithm,resolution,cut,grant.expiresAt];
            const [cached,articles]=await Promise.all([
                !technicalEligible?null:cache.get(technicalKey,until,async()=>{
                    const h=await source.history(product,resolution,cut-windowSize*step,cut);
                    return {until,analysis:technical(h,product,resolution,cut,now())};
                }).catch(()=>null),
                grant.newsDisplay===true&&grant.newsName?news(JSON.stringify([...scope,product.underlying,product.underlyingAssetId]),
                    grant.newsName,grant.aiProcessing===true,grant.expiresAt,{kind,code:product.underlying},grant.aiProviders):unavailable()
            ]);
            const current=await read(res.locals.token);
            const asOf=now();
            if(!current||current.userId!==session.userId||current.tenantId!==session.tenantId||
                current.sessionRevision!==session.sessionRevision||!current.permissions.includes("account.read")||asOf>=grant.expiresAt)return res.sendStatus(403);
            const analysis=cached?.analysis?.observedAt===cut&&cached.until>asOf?cached.analysis:null;
            const body={provider,environment,symbol,frame,underlying:product.underlying,revision:product.revision,asOf,
                algorithm,technical:analysis,technicalState:!analysis?"unavailable":asOf>=cut+step+2000?"stale":"fresh",
                news:currentNews(articles,asOf)};
            if(!futuresValid("MarketIntelligence",body))return res.sendStatus(503);
            return res.json(body);
        }catch{return res.sendStatus(503);}
        finally{running--;}
    });
    return {router,close(){cache.close();source.close();}};
}
