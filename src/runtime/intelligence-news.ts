import type {GroundedDisplay} from "./grounded-news.js";
import {scopedCache} from "../infrastructure/scopedCache.js";
import {aiAdapter,categories,groundedSearch,newsAPI,NewsUpstreamError,type Assessment,type Identity,type NewsDiscoveryProvider,type RecordItem,type NativeGroundingFailureReason} from "./news-providers.js";

const day=86400000;
type Tone="positive"|"negative"|"neutral";
type Article=RecordItem & {sentiment:Tone|null;impact:"high"|"medium"|"low"|null;theme:string|null;
    category:string|null;analyzedBy:string|null;score:number};
type Reason="grounding_display_required"|"grounding_evidence_missing"|"permission_denied"|"missing_configuration"|"unsupported_instrument"|"budget_exhausted"|"upstream_failure"|"no_evidence";
export type News={grounding?:GroundedDisplay;reason?:Reason;aiReason?:Reason;state:"available"|"empty"|"unavailable";source:string;observedAt:number|null;
    analysis:string|null;items:Article[];overallSentiment:Tone|null;keyThemes:string[]};
export const unavailable=(reason:Reason="upstream_failure"):News=>({reason,state:"unavailable",source:"unavailable",observedAt:null,
    analysis:null,items:[],overallSentiment:null,keyThemes:[]});

function text(value:unknown,max:number):value is string{
    return typeof value==="string"&&!!value.trim()&&value.length<=max&&!/[\x00-\x1f]/.test(value);
}
function validTime(value:string,now:number){
    if(!text(value,40)||!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value))return false;
    const time=Date.parse(value),date=value.slice(0,10);
    return time<=now&&time>=now-2*day&&new Date(date).toISOString().startsWith(date);
}
function normalized(s:string){return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim();}
function mentions(title:string,name:string){
    return (" "+normalized(title)+" ").includes(" "+normalized(name)+" ");
}
function sameStory(a:Article,b:Article){
    const words=(s:string)=>new Set(normalized(s).split(" "));
    const x=words(a.title),y=words(b.title);
    const common=[...x].filter(w=>y.has(w)).length;
    return a.url===b.url||normalized(a.title)===normalized(b.title)||
        (!!a.summary&&a.summary.length>=60&&a.summary===b.summary)||
        (common>=6&&common/Math.max(x.size,y.size)>=0.85);
}
function article(a:RecordItem,name:string,now:number):Article[]{
    if(!text(a.title,300)||!text(a.source,128)||!text(a.url,2048)||!validTime(a.publishedAt,now)||!mentions(a.title,name))return [];
    try{
        const url=new URL(a.url);
        if(url.protocol!=="https:"||url.username||url.password||!url.hostname.includes(".")||url.pathname==="/")return [];
        url.hash="";
        for(const key of [...url.searchParams.keys()])if(/^(utm_|fbclid$|gclid$)/i.test(key))url.searchParams.delete(key);
        return [{...a,url:url.href,summary:text(a.summary,1000)?a.summary:null,sentiment:null,impact:null,
            category:null,theme:null,analyzedBy:null,score:0}];
    }catch{return [];}
}
function apply(item:Article,row:Assessment|undefined,model:string){
    if(!row||!text(row.summary,400)||!item.summary?.includes(row.summary)||!text(row.theme,70)||
        !item.title.includes(row.theme)||!["positive","negative","neutral"].includes(row.sentiment)||
        !["high","medium","low"].includes(row.impact)||row.category!==undefined&&!categories.includes(row.category))return;
    Object.assign(item,{summary:row.summary,theme:row.theme,sentiment:row.sentiment,impact:row.impact,
        category:row.category??null,analyzedBy:model});
}

export function newsReader(env:NodeJS.ProcessEnv,request:typeof fetch,now:()=>number,cache=scopedCache(env,"intelligence",now)){
    const nextDiagnostic=new Map<string,number>();
    function diagnostic(error:unknown){
        const reason=error instanceof NewsUpstreamError?
            error.status===404?"model_not_found":error.status===429?"rate_limited":
            error.status===401||error.status===403?"access_denied":"http_failure":
            error instanceof Error&&(error.name==="TimeoutError"||error.name==="AbortError")?"timeout":"transport_or_response";
        if((nextDiagnostic.get(reason)??0)>now())return;
        nextDiagnostic.set(reason,now()+60000);
        const messages={
            model_not_found:()=>console.warn("news_upstream_failure model_not_found"),
            rate_limited:()=>console.warn("news_upstream_failure rate_limited"),
            access_denied:()=>console.warn("news_upstream_failure access_denied"),
            http_failure:()=>console.warn("news_upstream_failure http_failure"),
            timeout:()=>console.warn("news_upstream_failure timeout"),
            transport_or_response:()=>console.warn("news_upstream_failure transport_or_response")
        };
        messages[reason]();
    }
    // Literal-only logging is also enforced by the repository containment scan.
    const groundingMessages:Record<NativeGroundingFailureReason,()=>void>={
        candidate_incomplete:()=>console.warn("news_grounding_rejected candidate_incomplete"),
        candidate_parts:()=>console.warn("news_grounding_rejected candidate_parts"),
        answer_invalid:()=>console.warn("news_grounding_rejected answer_invalid"),
        answer_scope_mismatch:()=>console.warn("news_grounding_rejected answer_scope_mismatch"),
        suggestions_missing:()=>console.warn("news_grounding_rejected suggestions_missing"),
        suggestions_unsupported:()=>console.warn("news_grounding_rejected suggestions_unsupported"),
        search_queries_missing:()=>console.warn("news_grounding_rejected search_queries_missing"),
        chunks_missing:()=>console.warn("news_grounding_rejected chunks_missing"),
        chunks_limit:()=>console.warn("news_grounding_rejected chunks_limit"),
        supports_missing:()=>console.warn("news_grounding_rejected supports_missing"),
        supports_limit:()=>console.warn("news_grounding_rejected supports_limit"),
        support_shape:()=>console.warn("news_grounding_rejected support_shape"),
        segment_mismatch:()=>console.warn("news_grounding_rejected segment_mismatch"),
        support_index:()=>console.warn("news_grounding_rejected support_index"),
        coverage_incomplete:()=>console.warn("news_grounding_rejected coverage_incomplete"),
        unreferenced_chunk:()=>console.warn("news_grounding_rejected unreferenced_chunk"),
        citation_metadata:()=>console.warn("news_grounding_rejected citation_metadata"),
        citation_url:()=>console.warn("news_grounding_rejected citation_url"),
        citation_redirect:()=>console.warn("news_grounding_rejected citation_redirect"),
        publication_evidence:()=>console.warn("news_grounding_rejected publication_evidence"),
        citation_title_mismatch:()=>console.warn("news_grounding_rejected citation_title_mismatch"),
        search_not_run:()=>console.warn("news_grounding_rejected search_not_run"),
        publication_time_invalid:()=>console.warn("news_grounding_rejected publication_time_invalid"),
        verification_unspecified:()=>console.warn("news_grounding_rejected verification_unspecified")
    };
    function groundingDiagnostic(reason:NativeGroundingFailureReason){
        // Never log candidate, provider message, URLs, queries, asset, tenant,
        // user, grant, or environment. Bound these fixed codes per process.
        if(!Object.hasOwn(groundingMessages,reason))return;
        const key="grounding:"+reason;
        if((nextDiagnostic.get(key)??0)>now())return;
        nextDiagnostic.set(key,now()+60000);
        groundingMessages[reason]();
    }
    const budget=Number(env.TA_INTELLIGENCE_AI_PER_HOUR??0);
    const traditional=newsAPI(env,request);
    const discovery=env.TA_NEWS_DISCOVERY_PROVIDER??"newsapi",analysis=env.TA_NEWS_ANALYSIS_PROVIDER??"gemini";
    const gemini=env.GEMINI_MODEL?.replace(/^models\//,"")||"gemini-flash-latest";
    const search=aiAdapter(env,request,discovery,env.TA_NEWS_DISCOVERY_MODEL??(discovery==="gemini"?gemini:""));
    const analyzer=aiAdapter(env,request,analysis,env.TA_NEWS_ANALYSIS_MODEL??(analysis==="gemini"?gemini:""))?.analysis;
    const feeds=(env.TA_NEWS_PUBLISHER_FEEDS??"").split(",").filter(Boolean).map(value=>{
        try{
            const url=new URL(value.trim());
            if(url.protocol==="https:"&&!url.username&&!url.password&&!url.port&&!url.search&&!url.hash&&
                /^[a-z0-9.-]+\.[a-z]{2,}$/.test(url.hostname))return url;
        }catch{/* Never echo configuration. */}
        return null;
    });
    const validFeeds=feeds.length<=3&&feeds.every(f=>f!==null)?feeds:[];
    const interactive=search?.interactive?.(validFeeds);
    const nativeInteractive=search?.interactive?.(validFeeds,true);
    // Ranked extraction from Google Search needs separate contractual rights.
    const grounded=search&&validFeeds.length&&(discovery!=="gemini"||env.TA_NEWS_GEMINI_LICENSE==="ranked-feed-v1")
        ?groundedSearch(search,validFeeds,request):undefined;
    const trusted=(env.TA_NEWS_TRUSTED_HOSTS??"").split(",").map(s=>s.trim().toLowerCase());
    const weights=(env.TA_NEWS_WEIGHTS??"10,3,2,1").split(",").map(Number);
    const [impact,relevance,recency,credibility]=weights as [number,number,number,number];
    if(weights.length!==4||weights.some(v=>!Number.isInteger(v)||v<0||v>100)||impact<=relevance+recency+credibility)
        throw Error("Invalid impact-first news weights");

    async function load(asset:Identity,providers:NewsDiscoveryProvider[],canAnalyze:boolean,expiry:number,disabled?:Reason):Promise<News>{
        let aiReason:Reason|undefined=disabled;
        const pay=async()=>{
            if(now()>=expiry)return false;
            if(!await cache.allow(["ai"],budget,3600000)){aiReason="budget_exhausted";return false;}
            aiReason="upstream_failure";
            return now()<expiry;
        };
        for(const provider of providers){
            if(now()>=expiry)break;
            try{
                if(provider.id!=="newsapi"&&!await pay())continue;
                const batch=await provider.discover(asset);
                const observedAt=now(),items:Article[]=[];
                for(const raw of batch.items){
                    const [item]=article(raw,asset.name,observedAt);
                    if(!item||items.some(existing=>sameStory(existing,item)))continue;
                    if(provider.model){
                        const rows=batch.assessments.filter(r=>r.url===raw.url&&r.category);
                        if(rows.length===1)apply(item,rows[0],provider.id+"/"+provider.model);
                    }
                    items.push(item);
                    if(items.length===20)break;
                }
                if(!items.length){
                    if(provider.id==="newsapi"&&!batch.items.length)return {...unavailable("no_evidence"),state:"empty",source:"NewsAPI",observedAt};
                    continue;
                }
                const pending=items.filter(item=>!item.analyzedBy&&item.summary).slice(0,10);
                if(analyzer&&canAnalyze&&pending.length){
                    try{
                        if(await pay()){
                            const rows=await analyzer.analyze(asset,pending);
                            pending.forEach((item,index)=>{
                                const matches=rows.filter(r=>r.index===index);
                                if(matches.length===1)apply(item,matches[0],analyzer.id+"/"+analyzer.model);
                            });
                        }
                    }catch{/* Verified records survive unavailable analysis. */}
                }
                for(const item of items){
                    const level=item.impact==="high"?3:item.impact==="medium"?2:item.impact==="low"?1:0;
                    item.score=Math.round(1000*(impact*level+relevance*Number(mentions(item.summary??"",asset.name))+
                        recency*(1-(observedAt-Date.parse(item.publishedAt))/(2*day))+
                        credibility*Number(trusted.includes(new URL(item.url).hostname))));
                }
                items.sort((a,b)=>b.score-a.score||Date.parse(b.publishedAt)-Date.parse(a.publishedAt)||a.url.localeCompare(b.url));
                const top=items.slice(0,5),classified=top.filter(i=>i.sentiment);
                const net=classified.reduce((n,i)=>n+Number(i.sentiment==="positive")-Number(i.sentiment==="negative"),0);
                return {state:"available",...(classified.length?{}:{aiReason:aiReason??"no_evidence" as const}),source:provider.id==="newsapi"?"NewsAPI":provider.id,observedAt,items:top,
                    analysis:[...new Set(classified.map(i=>i.analyzedBy))].join(", ")||null,
                    keyThemes:[...new Set(classified.map(i=>i.theme!))],
                    overallSentiment:!classified.length?null:net>0?"positive":net<0?"negative":"neutral"};
            }catch{/* At most one configured fallback. */}
        }
        if(aiReason==="budget_exhausted"&&!providers.some(p=>p.id==="newsapi"))return unavailable("budget_exhausted");
        throw Error("No verified news");
    }

    return async(scope:string,name:string,ai:boolean,expiry:number,identity?:Omit<Identity,"name">,approved?:string[],display:boolean|"google-search-v2"=false)=>{
        if(!text(name,80)||!normalized(name)||expiry<=now()||!/^[\p{L}\p{N}][\p{L}\p{N} .&'-]+$/u.test(name))return unavailable();
        const asset:Identity={name,kind:identity?.kind??"crypto",code:identity?.code??name};
        const enabled=ai&&Number.isInteger(budget)&&budget>=1&&budget<=60;
        const providers:NewsDiscoveryProvider[]=[];
        let displayReason:Reason|undefined;
        if(interactive&&enabled&&approved?.includes(discovery)&&!grounded){
            displayReason="grounding_display_required";
            const native=display==="google-search-v2";
            const displayEnabled=env.TA_NEWS_GEMINI_DISPLAY==="google-search-v2"||
                (!native&&env.TA_NEWS_GEMINI_DISPLAY==="google-search-v1");
            if(display&&displayEnabled){
                try{
                    if(!await cache.allow(["ai"],budget,3600000))displayReason="budget_exhausted";
                    else if(now()<expiry){
                        const started=performance.now();
                        const provider=native?nativeInteractive!:interactive;
                        const allowance=()=>Math.floor(Math.min(12000-(performance.now()-started),expiry-now()));
                        let batch=await provider.discover(asset,native?{timeoutMs:Math.max(1,allowance())}:undefined);
                        // Both attempts are charged against the existing hourly
                        // allowance. Retry once only for a native response with
                        // no search grounding at all, within the original 12s
                        // total search window, and never at grant expiry.
                        let remaining=allowance();
                        if(native&&batch.searchNotRun&&remaining>=1000&&now()<expiry&&
                            await cache.allow(["ai"],budget,3600000)){
                            remaining=allowance();
                            if(remaining>=1000&&now()<expiry)
                                batch=await provider.discover(asset,{retry:true,timeoutMs:remaining});
                        }
                        const grounding=batch.display;
                        const observedAt=now();
                        if(observedAt>=expiry)return unavailable("permission_denied");
                        let datesValid:boolean|undefined;
                        try{
                            datesValid=grounding&&grounding.citations.every(c=>c.publishedAt===null?native:validTime(c.publishedAt,observedAt));
                        }catch(error){
                            if(native)groundingDiagnostic("publication_time_invalid");
                            throw error;
                        }
                        if(grounding&&datesValid){
                            const answer:News={source:"gemini",state:"available",observedAt,grounding,
                                items:[],overallSentiment:null,keyThemes:[],analysis:null};
                            return answer;
                        }
                        if(native)groundingDiagnostic(grounding?"publication_time_invalid":batch.groundingFailure??"verification_unspecified");
                        displayReason="grounding_evidence_missing";
                    }
                }catch(error){diagnostic(error);displayReason="upstream_failure";}
            }
        }
        if(grounded&&enabled&&approved?.includes(discovery))providers.push(grounded);
        if(traditional&&(discovery==="newsapi"||env.TA_NEWS_FALLBACK==="newsapi"))providers.push(traditional);
        if(!providers.length&&displayReason)return unavailable(displayReason);
        if(!providers.length)return unavailable(discovery==="newsapi"?"missing_configuration":
            !ai||!approved?.includes(discovery)?"permission_denied":!enabled?"budget_exhausted":"missing_configuration");
        const canAnalyze=enabled&&(approved??["gemini"]).includes(analysis)&&!!analyzer;
        const disabled=!ai?"permission_denied":!enabled?"budget_exhausted":!analyzer?"missing_configuration":
            !canAnalyze?"permission_denied":undefined;
        const key=["news.4",scope,asset,expiry,disabled,budget,providers.map(p=>[p.id,p.model]),canAnalyze&&[analysis,analyzer?.model],
            feeds.map(f=>f?.href??null),trusted,weights,approved];
        return cache.get(key,Math.min(expiry,now()+900000),()=>load(asset,providers,canAnalyze,expiry,disabled)).catch(()=>unavailable());
    };
}

export function currentNews(news:News,now:number){
    if(news?.state==="unavailable")return news;
    if(!news||news.observedAt===null||news.observedAt>now||now-news.observedAt>=900000||
        (news.grounding&&!news.grounding.citations.every(c=>c.publishedAt===null||validTime(c.publishedAt,now)))||
        !news.items.every(i=>validTime(i.publishedAt,now)))return unavailable();
    return news;
}
