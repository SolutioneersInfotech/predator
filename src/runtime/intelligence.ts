import {sentimentHistory} from "./sentiment-history.js";
import {catalogueRights,entitlements} from "./intelligence-rights.js";
import {newsIdentity} from "../marketData/public/classification.js";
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

// Process-local suppression by fixed reason only. No request fields or identity in the journal.
export function intelligenceDiagnostics(now=Date.now){
    const messages={
        ingress_denied:()=>console.warn("intelligence_denied ingress_denied"),
        origin_denied:()=>console.warn("intelligence_denied origin_denied"),
        binding_missing:()=>console.warn("intelligence_denied binding_missing"),
        account_read_required:()=>console.warn("intelligence_denied account_read_required"),
        missing_policy:()=>console.warn("intelligence_denied missing_policy"),
        tenant_mismatch:()=>console.warn("intelligence_denied tenant_mismatch"),
        expired_policy:()=>console.warn("intelligence_denied expired_policy"),
        frame_not_covered:()=>console.warn("intelligence_denied frame_not_covered"),
        rights_missing:()=>console.warn("intelligence_denied rights_missing"),
        explicit_grant_conflict:()=>console.warn("intelligence_denied explicit_grant_conflict"),
        explicit_grant_expired:()=>console.warn("intelligence_denied explicit_grant_expired"),
        explicit_grant_restricted:()=>console.warn("intelligence_denied explicit_grant_restricted"),
        catalogue_mismatch:()=>console.warn("intelligence_denied catalogue_mismatch"),
        duplicate_policy:()=>console.warn("intelligence_denied duplicate_policy"),
        asset_not_covered:()=>console.warn("intelligence_denied asset_not_covered"),
        session_revalidation_failed:()=>console.warn("intelligence_denied session_revalidation_failed"),
    };
    const next=new Map<keyof typeof messages,number>();
    return (reason:keyof typeof messages)=>{
        const at=now();
        if(!Object.hasOwn(messages,reason)||at<(next.get(reason)??0))return;
        next.set(reason,at+60000);
        messages[reason]();
    };
}

const environment="india-testnet",windowSize=80;
type Grant={tenantId:string;memberId:string;symbol:string;instrumentKey:string;revision:string;underlying:string;
    frames:Resolution[];expiresAt:number;analysis:boolean;display:boolean;retention:boolean;
    newsKind?:"crypto"|"equity"|"index"|"commodity"|"etf"|"forex";aiProviders?:string[];
    newsName?:string;newsDisplay?:boolean;aiProcessing?:boolean};
function grants(env:NodeJS.ProcessEnv):Grant[]{
    let raw:unknown;
    try{raw=JSON.parse(env.TA_INTELLIGENCE_GRANTS??"[]");}
    catch{throw Error("Invalid intelligence grants");}
    if(!Array.isArray(raw)||raw.length>128||raw.some(g=>!g||!Number.isSafeInteger(g.expiresAt)||
        typeof g.tenantId!=="string"||!g.tenantId||typeof g.memberId!=="string"||!g.memberId||
        typeof g.symbol!=="string"||!symbolPattern.test(g.symbol)||
        !/^[a-f0-9]{64}$/.test(g.instrumentKey)||!/^[a-f0-9]{64}$/.test(g.revision)||
        (g.newsKind!==undefined&&!["crypto","equity","index","commodity","etf","forex"].includes(g.newsKind))||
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
    request:typeof fetch=fetch,now=Date.now,authorizeOutput?:(token:string,session:Session)=>Promise<boolean>){
    const router=Router(),rights=grants(env),policies=entitlements(env),cache=scopedCache(env,"intelligence",now);
    let news:ReturnType<typeof newsReader>|undefined;
    try{news=newsReader(env,request,now,cache);}catch{/* Invalid news configuration cannot disable technical reads. */}
    router.get("/intelligence/cache-health",async(_req,res)=>{
        res.set("Cache-Control","private, no-store");
        const permissions=res.locals.session?.permissions;
        if(!permissions?.includes("operation.read")||!permissions.includes("audit.read"))return res.sendStatus(403);
        if(authorizeOutput&&!await authorizeOutput(res.locals.token,res.locals.session))return res.sendStatus(403);
        return res.json(cache.health());
    });
    const diagnostic=intelligenceDiagnostics(now);
    let running=0;
    router.get("/intelligence",async(req,res)=>{
        res.set("Cache-Control","private, no-store");
        const result=await evaluate(res.locals.session,res.locals.token,req.query,req.get("X-News-Display"));
        if(typeof result==="number")return res.sendStatus(result);
        return res.json(result.body);
    });
    async function evaluate(session:Session,token:string,query:Record<string,unknown>,header?:string,technicalOnly=false){
        const reject=(reason:Parameters<typeof diagnostic>[0])=>{
            diagnostic(reason);
            return 403;
        };
        if(!session?.permissions.includes("account.read"))return reject("account_read_required");
        const {symbol,frame}=query,v2=query.availability==="v2",details=v2||query.availability==="v1";
        const display=v2&&header==="google-search-v2"?"google-search-v2":v2&&header==="google-search-v1";
        if(query.provider!==provider||query.environment!==environment||Object.keys(query).length!==(details?5:4)||
            typeof symbol!=="string"||!symbolPattern.test(symbol)||typeof frame!=="string"||!Object.hasOwn(intervals,frame))
            return 422;
        const resolution=frame as Resolution,step=intervals[resolution];
        // An explicit member policy shadows tenant defaults even when expired or pinned to an old revision.
        const pinned=rights.filter(g=>g.tenantId===session.tenantId&&g.memberId===session.userId&&g.symbol===symbol);
        const active=(g:Pick<Grant,"frames"|"expiresAt"|"display"|"retention">)=>g.frames.includes(resolution)&&
            g.expiresAt>now()&&g.display===true&&g.retention===true;
        const matching=pinned.filter(active);
        const exact=matching[0];
        const tenant=policies.filter(g=>g.tenantId===session.tenantId);
        const broad=tenant.filter(g=>active(g)&&(g.analysis||g.newsDisplay));
        if(pinned.length&&matching.length!==1){
            if(matching.length>1)return reject("explicit_grant_conflict");
            return reject(pinned.every(g=>g.expiresAt<=now())?"explicit_grant_expired":"explicit_grant_restricted");
        }
        if(!pinned.length&&!broad.length){
            if(!tenant.length)return reject(policies.length?"tenant_mismatch":"missing_policy");
            const framed=tenant.filter(g=>g.frames.includes(resolution));
            if(!framed.length)return reject("frame_not_covered");
            return reject(framed.every(g=>g.expiresAt<=now())?"expired_policy":"rights_missing");
        }
        const scope=[session.tenantId,session.userId,provider,environment];
        if(running>=6)return 429;
        running++;
        try{
            if(!await cache.allow(["discovery",...scope],60,60000))return 429;
            const entries=await source.discover();
            const candidates=exact?[exact]:entries.filter(p=>p.provider===provider&&p.environment===environment&&
                p.segment==="products"&&p.kind==="perpetual"&&p.symbol===symbol);
            const pin=candidates[0];
            if(!pin||candidates.length!==1)return reject("catalogue_mismatch");
            if(exact&&!entries.some(p=>p.instrumentKey===pin.instrumentKey&&p.revision===pin.revision))
                return reject("explicit_grant_conflict");
            const product=source.resolve(pin.instrumentKey,pin.revision);
            if(product.provider!==provider||product.environment!==environment||product.symbol!==symbol||
               !product.underlying||product.instrumentKey!==pin.instrumentKey||product.revision!==pin.revision||
               product.underlying!==pin.underlying)return reject(exact?"explicit_grant_conflict":"catalogue_mismatch");
            const grant=exact??catalogueRights(broad,product);
            if(typeof grant==="string")return reject(grant);
            if(!grant)return reject("catalogue_mismatch");
            if(grant.expiresAt<=now())return reject("expired_policy");
            if(grant.analysis!==true&&grant.newsDisplay!==true)return reject("rights_missing");
            if(!await cache.allow(["requests",...scope,product.instrumentKey],20,60000))return 429;
            const identity=newsIdentity(product);
            const kind=grant.newsKind??identity.kind;
            const technicalEligible=grant.analysis===true&&product.kind==="perpetual"&&product.historyEligible&&identity.kind==="crypto";
            const newsEligible=grant.newsDisplay===true&&(!identity.kind||identity.kind===kind)&&
                ["future","perpetual","index"].includes(product.kind);
            let technicalReason=grant.analysis!==true?"permission_denied":!technicalEligible?"unsupported_instrument":"upstream_failure";
            const cut=Math.floor((now()-2000)/step)*step;
            const until=Math.min(grant.expiresAt,cut+step+2000,now()+900000);
            const technicalKey=["technical",...scope,product.instrumentKey,product.revision,product.symbol,
                algorithm,resolution,cut,grant.expiresAt];
            const [cached,articles]=await Promise.all([
                !technicalEligible?null:cache.get(technicalKey,until,async()=>{
                    const h=await sentimentHistory(source,product,resolution,cut,step,windowSize,until,now);
                    try{return {until,analysis:technical(h,product,resolution,cut,now())};}
                    catch{
                        if(h.missing.length||h.candles.length<windowSize)technicalReason="insufficient_candles";
                        throw Error("Unqualified technical window");
                    }
                }).catch(()=>null),
                technicalOnly?unavailable("no_evidence"):!newsEligible?unavailable(grant.newsDisplay?"unsupported_instrument":"permission_denied"):
                news&&kind&&identity.code&&grant.newsName?news(JSON.stringify([...scope,identity.scope]),
                    grant.newsName,grant.aiProcessing===true,grant.expiresAt,{kind,code:identity.code},grant.aiProviders,display)
                    :unavailable("missing_configuration")
            ]);
            const current=await read(token).catch(error=>{diagnostic("session_revalidation_failed");throw error;});
            if(!current||current.userId!==session.userId||current.tenantId!==session.tenantId||
                current.sessionRevision!==session.sessionRevision||!current.permissions.includes("account.read"))return reject("session_revalidation_failed");
            // Staged final current authority uses a short local fence after
            // provider I/O; compute expiry and attribution cut only afterward.
            if(authorizeOutput&&!await authorizeOutput(token,session))return reject("session_revalidation_failed");
            const asOf=now();
            if(asOf>=grant.expiresAt)return reject("expired_policy");
            const analysis=cached?.analysis?.observedAt===cut&&cached.until>asOf?cached.analysis:null;
            const {reason,aiReason,...published}=currentNews(articles,asOf);
            const availability={technical:analysis?null:technicalReason,news:!v2&&reason?.startsWith("grounding_")?"no_evidence":reason??null,ai:aiReason??null};
            const body={provider,environment,symbol,frame,underlying:product.underlying,revision:product.revision,asOf,
                algorithm,technical:analysis,technicalState:!analysis?"unavailable":asOf>=cut+step+2000?"stale":"fresh",
                news:published,...(details?{availability}:{})};
            if(!futuresValid("MarketIntelligence",body))return 503;
            return {body,until};
        }catch{return 503;}
        finally{running--;}
    }
    async function research(session:Session,token:string,symbol:string,frame:Resolution){
        const result=await evaluate(session,token,{provider,environment,symbol,frame,availability:"v2"},undefined,true);
        if(typeof result==="number")return result;
        const {technical,availability,revision}=result.body;
        return {technical,reason:availability?.technical,revision,until:result.until};
    }
    return {router,research,close(){cache.close();source.close();}};
}
