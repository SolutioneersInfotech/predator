import type {LinearProof} from "./linear.js";
import {createHash} from "node:crypto";
import {intervals,type Candle,type Resolution} from "../../marketData/public/provider.js";
import type {Listed} from "../../marketData/public/catalogue.js";
import {variants,type Variant} from "../../derivatives/futuresProfiles.js";
import {evaluateFutures,projectFuturesFeatures} from "../../derivatives/futuresSignals.js";
import {decimal,format,SCALE} from "../../quantitative/decimal.js";
import {known} from "../plans.js";

export const model="tradeastra-consensus.1" as const;
export const horizon=5;
export const window=192;
export const minSamples=30;
const sha=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const hashPattern=/^[a-f0-9]{64}$/;
const allowedResolutions=["5m","15m","30m","1h","1d"] as const;
export type Terms=Readonly<{
 provider:string;environment:string;instrumentKey:string;revision:string;resolution:Resolution;
 reference:string;strategyUse:true;derivedDisplay:true;permanentRetention:true;allAuthenticated:true;metadataUse:true;linearPayoff:true;linearTermsHash:string;
 minPrice:string;maxPrice:string;researchEquityUSD:string;feeCeilingPerLot:string;maxLots:number;
 // Fee ceiling includes provider trading fees and worst-case funding over
 // the evaluation horizon. This is a qualification, not a claim of actual fees.
 costEvidence:string;
}>;
export type Direction="BUY"|"SELL";
type Vote={strategy:Variant;direction:Direction|"NONE";reason:string};
type Pending={direction:Direction;entryOpenAt:number;exitCut:number;costPerUnit:string;manifest:string};
export type Counts={sample:number;success:number;missing:number};
export type Checkpoint={policy:typeof model;cut:number;buy:Counts;sell:Counts;pending:Pending|null};
export type Confidence={kind:"prospective_net_directional_frequency";samples:number;successes:number;missing:number;
 ratePct:number|null;confidencePct:number|null;intervalPct:[number,number]|null;reason:"insufficient_prospective_samples"|"insufficient_observation_coverage"|null};
export type Pick={id:string;model:typeof model;provider:string;environment:string;instrumentKey:string;productRevision:string;
 symbol:string;quoteCurrency:"USD";timeframe:Resolution;cut:number;publishedAt:number;expiresAt:number;
 direction:Direction;votes:Vote[];entryRange:{low:string;high:string};stop:string;targets:string[];
 costPerUnit:string;confidence:Confidence;leverageSuggestion:null;leverageReason:"venue_margin_and_liquidation_model_required";
 llmValidation:"disabled";hypothetical:true;executionAuthority:"NONE"};
export type Outcome={manifest:string;direction:Direction;entryOpenAt:number;exitCut:number;observedAt:number;
 kind:"success"|"failure"|"missing";entry:string|null;exit:string|null;costPerUnit:string;observationHash:string|null};
export type Snapshot={cut:number;item:Pick|null;state:Checkpoint;health:"ready";outcome:Outcome|null};
export type Job={id:string;lease:string;until:number;cut:number;terms:Terms;state:Checkpoint|null};

function assert(condition:unknown):asserts condition{if(!condition)throw Error("Unqualified intelligence input");}
const codePattern=/^[a-z0-9-]{1,40}$/;
const evidence=(v:unknown)=>typeof v==="string"&&v.trim()===v&&v.length>0&&v.length<=128;
export function qualify(t:Terms,until:number,now:number){
 assert(t&&until>now&&Number.isSafeInteger(until)&&Number.isSafeInteger(now)&&
   codePattern.test(t.provider)&&codePattern.test(t.environment)&&t.environment!=="simulation"&&t.provider!=="fixture"&&
   hashPattern.test(t.instrumentKey)&&hashPattern.test(t.revision)&&allowedResolutions.includes(t.resolution as typeof allowedResolutions[number])&&
   t.strategyUse===true&&t.derivedDisplay===true&&t.permanentRetention===true&&t.allAuthenticated===true&&t.metadataUse===true&&t.linearPayoff===true&&hashPattern.test(t.linearTermsHash)&&evidence(t.reference)&&evidence(t.costEvidence)&&
   decimal(t.minPrice)>0n&&decimal(t.maxPrice)>decimal(t.minPrice)&&decimal(t.researchEquityUSD)>0n&&
   decimal(t.feeCeilingPerLot)>=0n&&Number.isSafeInteger(t.maxLots)&&t.maxLots>0&&t.maxLots<=10000);
 return intervals[t.resolution];
}

export function confidence(s:Counts):Confidence{
 assert([s.sample,s.success,s.missing].every(x=>Number.isSafeInteger(x)&&x>=0)&&s.success<=s.sample);
 const base={kind:"prospective_net_directional_frequency" as const,samples:s.sample,successes:s.success,missing:s.missing};
 if(s.sample<minSamples)return {...base,ratePct:null,confidencePct:null,intervalPct:null,reason:"insufficient_prospective_samples"};
 if(s.missing>s.sample/4)return {...base,ratePct:null,confidencePct:null,intervalPct:null,reason:"insufficient_observation_coverage"};
 const n=s.sample,p=s.success/n,z=1.959963984540054,z2=z*z,denom=1+z2/n;
 const mid=(p+z2/(2*n))/denom,half=z*Math.sqrt((p*(1-p)+z2/(4*n))/n)/denom;
 const lower=Math.max(0,Math.floor(100*(mid-half))),upper=Math.min(100,Math.ceil(100*(mid+half)));
 // Wilson interval is descriptive sampling uncertainty, not a proven calibrated probability.
 return {...base,ratePct:Math.round(p*100),confidencePct:lower,intervalPct:[lower,upper],reason:null};
}
function productTerms(p:Listed,t:Terms,proof:LinearProof){
 assert(p.provider===t.provider&&p.environment===t.environment&&p.instrumentKey===t.instrumentKey&&p.revision===t.revision&&
  p.segment!=="synthetic"&&p.kind==="perpetual"&&p.market==="crypto"&&p.calendar==="utc-24x7"&&p.priceDomain==="positive"&&
  p.historyEligible===true&&p.executionEligible===false&&p.quoteCurrency==="USD"&&p.settlementCurrency==="USD"&&
  p.tick&&p.lotStep&&p.multiplier&&p.underlying&&p.contractUnit===p.underlying&&p.quantityUnit==="contract"&&
  proof&&proof.payoff==="linear"&&proof.evidence===t.linearTermsHash&&proof.provider===p.provider&&proof.environment===p.environment&&
  proof.instrumentKey===p.instrumentKey&&proof.revision===p.revision&&proof.symbol===p.symbol&&proof.venueId===p.venueId&&
  proof.contractUnit===p.contractUnit&&proof.underlying===p.underlying&&proof.quoteCurrency==="USD"&&proof.settlementCurrency==="USD"&&
  proof.tick===p.tick&&proof.lotStep===p.lotStep&&proof.multiplier===p.multiplier);
 const tick=decimal(p.tick),point=decimal(p.lotStep)*decimal(p.multiplier)/SCALE;
 assert(tick>0n&&point>0n);
 // Adverse 3 ticks for spread + slippage, plus both qualified per-lot fee ceilings.
 const cost=3n*tick+(2n*decimal(t.feeCeilingPerLot)*SCALE+point-1n)/point;
 assert(cost>=0n);
 return {tick,point,cost,spec:{priceDomain:p.priceDomain,tick:p.tick,lot:p.lotStep,multiplier:p.multiplier,
  minPrice:t.minPrice,maxPrice:t.maxPrice,usdPolicy:"usd-18.1" as const,margin:{maxLots:t.maxLots,feeCeilingPerLot:t.feeCeilingPerLot}}};
}
export function advanceIntelligence(job:Job,bars:readonly Candle[],now:number,proof:LinearProof):Snapshot{
 const t=job.terms,step=qualify(t,job.until,now),cut=job.cut,p=bars[0]?.product;
 assert(p&&bars.length===window&&Number.isSafeInteger(cut)&&cut%step===0&&cut<=now-2000&&now<cut+step-5000&&
   (!job.state||job.state.cut<cut));
 const {tick,cost,spec}=productTerms(p,t,proof),lo=decimal(t.minPrice),hi=decimal(t.maxPrice);
 const inputs=bars.map((b,i)=>{
  assert(b.product.provider===t.provider&&b.product.environment===t.environment&&b.product.instrumentKey===t.instrumentKey&&
   b.product.revision===t.revision&&b.resolution===t.resolution&&b.basis==="traded"&&b.finality==="closed_at_retrieval"&&
   b.opensAt===cut-(window-i)*step&&b.closesAt===b.opensAt+step&&Number.isSafeInteger(b.availableAt)&&
   b.availableAt===b.receivedAt&&b.availableAt>=b.closesAt+2000&&b.availableAt<=now);
  const h=decimal(b.high),l=decimal(b.low);
  assert(l>=lo&&h<=hi&&h>=l&&[l,h,decimal(b.open),decimal(b.close)].every(x=>x>=l&&x<=h&&x%tick===0n));
  return {opensAt:b.opensAt,closesAt:b.closesAt,availableAt:b.availableAt,high:b.high,low:b.low,close:b.close};
 });
 const state:Checkpoint=job.state?structuredClone(job.state):{policy:model,cut:0,buy:{sample:0,success:0,missing:0},sell:{sample:0,success:0,missing:0},pending:null};
 assert(state.policy===model);
 confidence(state.buy);confidence(state.sell); // enforce stored counter integrity
 let outcome:Outcome|null=null;
 const pending=state.pending;
 if(pending){
  assert(hashPattern.test(pending.manifest)&&["BUY","SELL"].includes(pending.direction)&&Number.isSafeInteger(pending.entryOpenAt)&&
   pending.entryOpenAt%step===0&&pending.exitCut===pending.entryOpenAt+horizon*step&&pending.entryOpenAt>state.cut-((horizon+1)*step)&&
   decimal(pending.costPerUnit)===cost);
  if(pending.exitCut<=cut){
   const entry=bars.find(b=>b.opensAt===pending.entryOpenAt),exit=bars.find(b=>b.closesAt===pending.exitCut);
   const bucket=pending.direction==="BUY"?state.buy:state.sell;
   const facts={manifest:pending.manifest,direction:pending.direction,entryOpenAt:pending.entryOpenAt,exitCut:pending.exitCut,
       observedAt:now,costPerUnit:pending.costPerUnit};
   if(entry&&exit){
    ++bucket.sample;
    const net=(pending.direction==="BUY"?1n:-1n)*(decimal(exit.close)-decimal(entry.open))-cost;
    if(net>0n)++bucket.success;
    outcome={...facts,kind:net>0n?"success":"failure",entry:entry.open,exit:exit.close,
     observationHash:sha([model,t.instrumentKey,t.revision,pending.manifest,entry.opensAt,entry.open,exit.closesAt,exit.close,pending.costPerUnit])};
   }else{
    ++bucket.missing;
    outcome={...facts,kind:"missing",entry:null,exit:null,observationHash:null};
   }
   state.pending=null;
  }
 }
 state.cut=cut;
 const votes:Vote[]=[],atrs:bigint[]=[];
 for(const strategy of variants){
  const frame=projectFuturesFeatures(strategy,{...spec,revision:t.revision,annual:365*86_400_000/step},inputs,now,step);
  const target=evaluateFutures(strategy,spec,frame,{held:0,age:0,rearm:0},t.researchEquityUSD).target;
  const direction=known(frame,strategy)&&target.kind==="target"&&target.lots!==0&&target.atr?
    target.lots>0?"BUY":"SELL":"NONE";
  votes.push({strategy,direction,reason:target.reason});
  if(direction!=="NONE"&&target.kind==="target"&&target.atr)atrs.push(decimal(target.atr));
 }
 const buy=votes.filter(v=>v.direction==="BUY").length,sell=votes.filter(v=>v.direction==="SELL").length;
 if(!(buy>=2&&sell===0||sell>=2&&buy===0))return {cut,item:null,state,health:"ready",outcome};
 const direction:Direction=buy>=2?"BUY":"SELL",sign=direction==="BUY"?1n:-1n;
 const ref=decimal(bars.at(-1)!.close),atr=atrs.reduce((a,b)=>a>b?a:b,0n);
 // Conservative level spacing + tick and cost margin. No size/position/order authority.
 const distance=((2n*atr+cost+tick-1n)/tick)*tick+2n*tick;
 const entryLow=ref-tick,entryHigh=ref+tick,stop=ref-sign*distance,targets=[1n,2n,3n].map(n=>ref+sign*n*distance);
 if([entryLow,entryHigh,stop,...targets].some(x=>x<lo||x>hi)||distance<=cost)return {cut,item:null,state,health:"ready",outcome};
 const manifest=sha([model,t,cut,inputs.map(({opensAt,closesAt,high,low,close})=>[opensAt,closesAt,high,low,close]),votes]);
 if(!state.pending){
  // Prospective, non-overlapping: actual first full candle opens AFTER publish.
  const entryOpenAt=(Math.floor(now/step)+1)*step;
  state.pending={direction,entryOpenAt,exitCut:entryOpenAt+horizon*step,costPerUnit:format(cost),manifest};
 }
 const item:Pick={id:manifest,model,provider:p.provider,environment:p.environment,instrumentKey:p.instrumentKey,productRevision:p.revision,
  symbol:p.symbol,quoteCurrency:"USD",timeframe:t.resolution,cut,publishedAt:now,expiresAt:cut+step,direction,votes,
  entryRange:{low:format(entryLow),high:format(entryHigh)},stop:format(stop),targets:targets.map(format),costPerUnit:format(cost),
  confidence:confidence(direction==="BUY"?state.buy:state.sell),leverageSuggestion:null,leverageReason:"venue_margin_and_liquidation_model_required",
  llmValidation:"disabled",hypothetical:true,executionAuthority:"NONE"};
 return {cut,item,state,health:"ready",outcome};
}
