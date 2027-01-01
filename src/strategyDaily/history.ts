// Price-only, continuous UTC research. No brokerage, order or credential access.
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {decimal,format,round,SCALE} from "../quantitative/decimal.js";
import {day,simulate,testnet,warmupBars,type Price,type Replay} from "./model.js";

export const hash=(s:string|Buffer)=>createHash("sha256").update(s).digest("hex");
export const version="close-replay.2";
export type Dataset={id:string;tenantId:string;provider:string;instrument:string;quote:string;frame:"1d"|"4h"|"1h";
 tick:string;sha256:string;first:string;end:string;expiresAt:string;feeBps:number;slippageBps:number;
 research:boolean;retain:boolean;display:boolean};
export type Window={sha256:string;id:string;start:string;end:string};
export const seconds={"1d":86400,"4h":14400,"1h":3600};
export const isoDay=(ms:number)=>new Date(ms).toISOString().slice(0,10);
export function utc(date:string){
 const t=Date.parse(date+"T00:00:00Z");
 if(!Number.isSafeInteger(t)||isoDay(t)!==date||t<=0)throw Error("Invalid UTC day");
 return t;
}
export function available(d:Dataset,now:number){
 return d.research===true&&d.retain===true&&d.display===true&&Date.parse(d.expiresAt)>now&&utc(d.end)<=now;
}
export function datasets(env:NodeJS.ProcessEnv):Dataset[]{
 const rows:Dataset[]=JSON.parse(env.TA_STRATEGY_HISTORY??"[]");
 if(!Array.isArray(rows)||rows.length>24)throw Error("Invalid history policy");
 const seen=new Set<string>();
 for(const d of rows){
  if(![d.id,d.instrument,d.provider,d.quote].every(s=>typeof s==="string"&&/^[a-zA-Z0-9_.:-]{1,60}$/.test(s))||
    !/^[0-9a-f-]{36}$/.test(d.tenantId)||seen.has(d.tenantId+":"+d.id)||typeof d.frame!=="string"||!Object.hasOwn(seconds,d.frame)||
    !/^[0-9a-f]{64}$/.test(d.sha256)||decimal(d.tick)<=0n||utc(d.first)>=utc(d.end)||
    ![d.feeBps,d.slippageBps].every(x=>Number.isInteger(x)&&x>=0&&x<=500)||
    utc(d.end)-utc(coverage(d).start)<7*day||!Number.isFinite(Date.parse(d.expiresAt))||!d.expiresAt.endsWith("Z"))throw Error("Invalid history policy");
  seen.add(d.tenantId+":"+d.id);
 }
 return rows;
}
// Fixed running-artifact closure, not Git metadata, mtime, an environment
// claim, or a hash of a source path unrelated to the executed build.
const simulatorFiles=["strategyDaily/model","strategy/candleSignals","quantitative/decimal","derivatives/futuresProfiles","strategy/research/features","quantitative/trendFeatures"] as const;
const replayFiles=[...simulatorFiles,"strategyDaily/history","strategyDaily/compute","strategyDaily/schedule"] as const;
const artifactKind=import.meta.url.endsWith(".ts")?"typescript-source":"compiled-js";
const ext=artifactKind==="typescript-source"?".ts":".js";
export const canonicalHistory=(value:unknown)=>JSON.stringify(value,(_key,item)=>item&&typeof item==="object"&&!Array.isArray(item)?Object.fromEntries(Object.keys(item).sort().map(k=>[k,item[k]])):item);
const manifest=Object.freeze(replayFiles.map(path=>Object.freeze({path:path+ext,sha256:hash(readFileSync(new URL("../"+path+ext,import.meta.url)))})));
const simulatorHash=hash(canonicalHistory(manifest.slice(0,simulatorFiles.length)));
const codeHash=hash(canonicalHistory(manifest));
export const historyProvenance=(d:Dataset)=>({model:version,artifactKind,nodeVersion:process.version,simulatorHash,codeHash,files:manifest,
 datasetId:d.id,provider:d.provider,instrument:d.instrument,quote:d.quote,frame:d.frame,tick:d.tick,feeBps:d.feeBps,slippageBps:d.slippageBps,
 archive:{first:d.first,end:d.end,sha256:d.sha256},warmupBars,initialUnits:3,positionUnits:3});
export const namespace=(d:Dataset)=>hash(canonicalHistory([version,d,historyProvenance(d)]));
// Internal retained-row budget key; never included in public report provenance.
export const historyTenantKey=(d:Dataset)=>hash("strategy-history-tenant.1:"+d.tenantId.toLowerCase());
export const sameHistoryProvenance=(d:Dataset,value:unknown)=>canonicalHistory(value)===canonicalHistory(historyProvenance(d));
export function coverage(d:Dataset){
 return {id:d.id,provider:d.provider,instrument:d.instrument,quote:d.quote,frame:d.frame,
  start:isoDay(utc(d.first)+Math.ceil(warmupBars*seconds[d.frame]/86400)*day),end:d.end,
  feeBps:d.feeBps,slippageBps:d.slippageBps,expiresAt:d.expiresAt,sha256:d.sha256};
}
export function validWindow(d:Dataset,w:Window){
 try{
  const duration=utc(w.end)-utc(w.start);
  return w.sha256===d.sha256&&w.id===d.id&&w.start>=coverage(d).start&&w.end<=d.end&&duration>=7*day&&duration<=366*day;
 }catch{return false;}
}
const pct=(n:bigint,d:bigint)=>format(round(n*10000n,d)*SCALE/100n);
const ratio=(n:number,d:number)=>d>0&&Number.isFinite(n/d)?(n/d).toFixed(2):null;

function metrics(prices:Price[],id:string,d:Dataset){
 const step=seconds[d.frame],costBps=d.feeBps+d.slippageBps;
 const trace:Replay={step,tick:d.tick,costBps,equity:[],trades:[]};
 const full=simulate(prices,id,trace);
 const n=trace.equity.length,initial=3n*prices[warmupBars]!.o;
 const changes:number[]=[],regime={bull:0n,bear:0n,sideways:0n},counts={bull:0,bear:0,sideways:0};
 const curve:{time:number;netPct:string}[]=[];
 for(let i=0;i<n;i++){
  const prior=i?trace.equity[i-1]!:initial,nav=trace.equity[i]!,j=i+warmupBars;
  changes.push(Number(nav-prior)/Number(prior));
  // Classify before the bar using only its preceding 20 intervals.
  const base=prices[j-21]!.c,move=(prices[j-1]!.c-base)*100n;
  const label=move>2n*base?"bull":move< -2n*base?"bear":"sideways";
  regime[label]+=nav-prior;counts[label]++;
  if(i%Math.ceil(n/96)===0||i===n-1)curve.push({time:prices[j]!.time+step,netPct:pct(nav-initial,initial)});
 }
 const mean=changes.reduce((a,b)=>a+b,0)/n;
 const annual=mean*Math.sqrt(365*86400/step);
 const wins=trace.trades.filter(t=>t>0n),gross=wins.reduce((a,b)=>a+b,0n);
 const losses=trace.trades.reduce((a,b)=>b<0n?a-b:a,0n);
 const split=Math.floor(n*0.75);
 // Fixed rules, fresh capital, no inherited positions or fitting on the holdout.
 let holdout:string|null=null;
 if(n-split>=7){
  // Fresh-capital insolvency or an otherwise invalid holdout is missing
  // holdout evidence, not a reason to erase a valid full-window result.
  try{holdout=simulate(prices.slice(split),id,{...trace,equity:[],trades:[]}).netPct;}
  catch{holdout=null;}
 }
 return {strategyId:id,netPct:full.netPct,drawdownPct:full.drawdownPct,trades:trace.trades.length,
   winRate:trace.trades.length?pct(BigInt(wins.length),BigInt(trace.trades.length)):null,
   profitFactor:losses?format(round(gross*100n,losses)*SCALE/100n):null,
   sharpe:n>=30?ratio(annual,Math.sqrt(changes.reduce((s,x)=>s+(x-mean)**2,0)/(n-1))):null,
   sortino:n>=30?ratio(annual,Math.sqrt(changes.reduce((s,x)=>s+Math.min(0,x)**2,0)/n)):null,
   holdout,curve,regimes:(["bull","bear","sideways"] as const).map(name=>({name,bars:counts[name],
     contribution:counts[name]?pct(regime[name],initial):null}))};
}

export function archiveRows(d:Dataset,bytes:Buffer,now:number){
 if(!available(d,now)||bytes.length>4_000_000||hash(bytes)!==d.sha256)throw Error("Invalid history");
 const rows=JSON.parse(bytes.toString()),step=seconds[d.frame],tick=decimal(d.tick);
 const first=utc(d.first)/1000;
 if(!Array.isArray(rows)||rows.length>20000||first+rows.length*step!==utc(d.end)/1000)throw Error("Invalid coverage");
 return rows.map((row,i):Price=>{
  if(!Array.isArray(row)||row.length!==5)throw Error("Invalid observation");
  const [time,open,high,low,close]=row;
  const o=decimal(open),h=decimal(high),l=decimal(low),c=decimal(close);
  if(time!==first+i*step||l<=0n||l>o||l>c||h<c||h<o||[o,h,l,c].some(x=>x%tick))throw Error("Invalid candle");
  return {time,open,high,low,close,o,h,l,c};
 });
}
export function replay(d:Dataset,w:Window,bytes:Buffer,now:number){
 if(!validWindow(d,w))throw Error("Invalid window");
 const first=utc(d.first),step=seconds[d.frame]*1000;
 const prices=archiveRows(d,bytes,now).slice((utc(w.start)-first)/step-warmupBars,(utc(w.end)-first)/step);
 const entry=prices[warmupBars]!.o,exit=prices.at(-1)!.c;
 const fee=(x:bigint)=>round(x*BigInt(d.feeBps+d.slippageBps),10000n);
 const results=testnet.map(strategyId=>{
  try{return {strategyId,metrics:metrics(prices,strategyId,d)};}
  catch{return {strategyId,metrics:null};}
 });
 return {...w,model:version,provenance:historyProvenance(d),generatedAt:new Date(now).toISOString(),bars:prices.length-warmupBars,
  benchmark:pct(exit-entry-fee(entry)-fee(exit),entry),results};
}
