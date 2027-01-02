// Independent API-only news/technical entitlement projection. Exact fields
// already consumed by the active router; no environment inheritance,
// credential alias, new provider, rights grant, or provider request here.
import {entitlements} from "./intelligence-rights.js";
const unavailable=()=>Error("Installed API news profile unavailable");
const fields=["TA_INTELLIGENCE_ENTITLEMENTS","GEMINI_API_KEY","TA_INTELLIGENCE_AI_PER_HOUR","TA_NEWS_DISCOVERY_PROVIDER","TA_NEWS_ANALYSIS_PROVIDER",
 "TA_NEWS_DISCOVERY_MODEL","TA_NEWS_ANALYSIS_MODEL","TA_NEWS_GEMINI_DISPLAY","TA_NEWS_WEIGHTS","TA_NEWS_FALLBACK"] as const;
const providers=new Set(["gemini","newsapi","openai","anthropic","perplexity","none"]);
function plain(x:unknown,keys:readonly string[]){
 if(!x||typeof x!=="object"||Object.getPrototypeOf(x)!==Object.prototype||Array.isArray(x))throw unavailable();
 const d=Object.getOwnPropertyDescriptors(x);
 if(Reflect.ownKeys(d).length!==keys.length||keys.some(k=>!Object.hasOwn(d,k)||!("value" in d[k]!)||!d[k]!.enumerable))throw unavailable();
 return Object.fromEntries(keys.map(k=>[k,d[k]!.value]));
}
export function validateInstalledApiNewsProfile(value:unknown,apiEnv:Readonly<NodeJS.ProcessEnv>):Readonly<NodeJS.ProcessEnv>{
 try{
  const root=plain(value,["revision","env"]);
  if(root.revision!=="b29-api-news-profile.1")throw unavailable();
  const r=plain(root.env,fields),env:NodeJS.ProcessEnv={};
  for(const key of fields){
   const value=r[key],limit=key==="TA_INTELLIGENCE_ENTITLEMENTS"?65536:key==="GEMINI_API_KEY"?4096:256;
   if(typeof value!=="string"||!value||value.length>limit||value.trim()!==value||/[\x00-\x1f\x7f]/.test(value))throw unavailable();
   env[key]=value;
  }
  const key=env.GEMINI_API_KEY!;
  if(key.length<16||Object.values(apiEnv).includes(key))throw unavailable();
  // Same existing rights parser, not a new grant. Expired entries remain
  // expired at each real router request; this never refreshes or creates one.
  entitlements(env);
  const budget=env.TA_INTELLIGENCE_AI_PER_HOUR!,count=Number(budget);
  if(!/^(0|[1-9][0-9]{0,15})$/.test(budget)||!Number.isSafeInteger(count)||count<0)throw unavailable();
  if(!providers.has(env.TA_NEWS_DISCOVERY_PROVIDER!)||!providers.has(env.TA_NEWS_ANALYSIS_PROVIDER!)||
    !/^[A-Za-z0-9._:/-]{1,128}$/.test(env.TA_NEWS_DISCOVERY_MODEL!)||!/^[A-Za-z0-9._:/-]{1,128}$/.test(env.TA_NEWS_ANALYSIS_MODEL!)||
    !["google-search-v1","google-search-v2"].includes(env.TA_NEWS_GEMINI_DISPLAY!)||!/^[A-Za-z0-9_-]{1,32}$/.test(env.TA_NEWS_FALLBACK!))throw unavailable();
  const w=env.TA_NEWS_WEIGHTS!.split(",");
  if(w.length!==4||w.some(v=>!/^(0|[1-9][0-9]{0,2})$/.test(v)||Number(v)>100)||Number(w[0])<=w.slice(1).reduce((a,b)=>a+Number(b),0))throw unavailable();
  // No external provider key other than existing explicitly protected
  // Gemini is admitted; ranked-feed license, feeds, grants and alternate
  // source config remain absent. Do not forward to any other router.
  return Object.freeze(env);
 }catch{throw unavailable();}
}
