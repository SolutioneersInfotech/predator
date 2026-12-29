import type {Candle,Resolution} from "../marketData/public/provider.js";
import {cadence} from "../derivatives/continuous/config.js";
import type {Variant} from "../derivatives/futuresProfiles.js";
import {evaluateFutures,projectFuturesFeatures} from "../derivatives/futuresSignals.js";
import {digest} from "../derivatives/futuresRunner.js";
import {decimal,format} from "../quantitative/decimal.js";
import {known,score} from "./plans.js";

type Terms={instrumentKey:string;revision:string;strategy:Variant;resolution:Resolution;reference:string;
 environment:string;strategyUse:boolean;publication:boolean;permanentRetention:boolean;linear:boolean;
 minPrice:string;maxPrice:string;equityUSD:string;feeCeilingPerLot:string;maxLots:number};
type Bar=Pick<Candle,"opensAt"|"closesAt"|"availableAt"|"high"|"low"|"close">;
type PickDoc={scanId:string;pickId:string;revision:number;origin:"DELTA_INDIA_TESTNET";hypothetical:true;
 symbol:string;instrumentKey:string;productRevision:string;strategy:Variant;timeframe:Resolution;featureVersion:string;
 manifestHash:string;bars:Bar[];cut:number;publishedAt:number;expiresAt:number;at:number;
 direction:"BUY"|"SELL";entryRange:{low:string;high:string};stop:string;targets:string[];
 score:{kind:"HEURISTIC";points:number;eligible:boolean;normalVolatility:boolean};
 event:string;status:string;reason:string;entered:boolean;targetsSeen:number;observationHash:string|null};
type State={cut?:number;armed?:boolean;active?:PickDoc;lastHash?:string};
export type Job={id:string;terms:Terms;lease:string;until:number;checkpoint:State};
export function qualify({terms:t,until}:Job,now:number){
 if(!(until>now&&t.environment==="india-testnet"&&t.strategyUse===true&&t.permanentRetention===true&&
 t.publication===true&&t.linear===true&&t.reference.trim()&&[t.instrumentKey,t.revision].every(x=>/^[a-f0-9]{64}$/.test(x))&&
 decimal(t.minPrice)>0n&&decimal(t.maxPrice)>decimal(t.minPrice)&&decimal(t.equityUSD)>0n&&
 decimal(t.feeCeilingPerLot)>=0n&&Number.isSafeInteger(t.maxLots)&&t.maxLots>0))throw Error("Unqualified scan");
 return cadence(t.strategy,t.resolution);
}
export function expire(job:Job,now:number){
 const checkpoint=structuredClone(job.checkpoint),events:PickDoc[]=[];
 const pick=checkpoint.active;
 if(pick&&now>=pick.expiresAt){
  events.push({...pick,revision:pick.revision+1,status:"EXPIRED",event:"EXPIRED",reason:"elapsed",at:now,observationHash:null});
  delete checkpoint.active;
 }
 return {checkpoint,events};
}
const priceHash=(b:Bar)=>digest([b.opensAt,b.high,b.low,b.close]);
export function advance(job:Job,data:readonly Candle[],now:number){
 const t=job.terms,{step,annual,window,variantRevision}=qualify(job,now);
 const cut=data.at(-1)?.closesAt??0,p=data[0]?.product;
 if(!p||p.provider!=="delta-india"||p.environment!==t.environment||p.instrumentKey!==t.instrumentKey||p.revision!==t.revision||
 p.kind!=="perpetual"||p.market!=="crypto"||p.calendar!=="utc-24x7"||p.priceDomain!=="positive"||!p.historyEligible||
 p.quoteCurrency!=="USD"||p.settlementCurrency!=="USD"||!p.tick||!p.lotStep||!p.multiplier||
 data.length!==window||!Number.isSafeInteger(cut)||cut%step||now-cut<2000||now-cut>30000||cut<(job.checkpoint.cut??0))
  throw Error("Unsupported or stale window");
 const tick=decimal(p.tick),min=decimal(t.minPrice),max=decimal(t.maxPrice);
 const bars=data.map(({product,resolution,basis,finality,opensAt,closesAt,availableAt,receivedAt,open,high,low,close},i)=>{
  const h=decimal(high),l=decimal(low);
  if(product.environment!==p.environment||product.provider!==p.provider||product.revision!==p.revision||product.instrumentKey!==p.instrumentKey||resolution!==t.resolution||basis!=="traded"||
   finality!=="closed_at_retrieval"||opensAt!==cut-(window-i)*step||closesAt!==opensAt+step||
   !Number.isSafeInteger(availableAt)||availableAt!==receivedAt||availableAt<closesAt+2000||availableAt>now||
   l<min||h>max||[l,h,decimal(open),decimal(close)].some(x=>x%tick!==0n||x<l||x>h))throw Error("Incomplete observation");
  return {opensAt,closesAt,availableAt,high,low,close};
 });
 const result=expire(job,now),{checkpoint:s,events}=result;
 const last=bars.at(-1)!,lastHash=priceHash(last);
 if(s.cut===cut){
  if(s.lastHash!==lastHash)throw Error("Conflicting cut");
  return result;
 }
 const contiguous=s.cut===cut-step&&s.lastHash===priceHash(bars.at(-2)!);
 const spec={priceDomain:p.priceDomain,tick:p.tick,lot:p.lotStep,multiplier:p.multiplier,minPrice:t.minPrice,maxPrice:t.maxPrice,
  usdPolicy:"usd-18.1" as const,margin:{maxLots:t.maxLots,feeCeilingPerLot:t.feeCeilingPerLot}};
 const frame=projectFuturesFeatures(t.strategy,{...spec,revision:t.revision,annual},bars,now,step);
 const evaluate=(held:number,age:number)=>evaluateFutures(t.strategy,spec,frame,{held,age,rearm:0},t.equityUSD).target;
 const active=s.active;
 if(active){
  const straddles=last.opensAt<active.publishedAt;
  const open=data.at(-1)!.open;
  // Preserve the historical HLC cursor hash. Bind outcome evidence to the samples actually used.
  const observationHash=digest([last.opensAt,...(straddles?[]:[bars.at(-2)!.close,open,last.low,last.high]),last.close]);
  const revise=(event:string,status="ACTIVE",reason=event)=>{
   Object.assign(active,{event,status,reason,at:now,revision:active.revision+1,observationHash});
   events.push({...active});
   if(status!=="ACTIVE")delete s.active;
  };
  if(!contiguous)revise("INVALIDATED","INVALIDATED","gap_or_correction");
  else{
   // Only the final close is guaranteed post-publication in a straddling candle.
   const low=decimal(straddles?last.close:last.low);
   const high=decimal(straddles?last.close:last.high);
   const buy=active.direction==="BUY";
   const stop=buy?low<=decimal(active.stop):high>=decimal(active.stop);
   const reached=active.targets.filter(x=>buy?high>=decimal(x):low<=decimal(x)).length;
   const bottom=decimal(active.entryRange.low),top=decimal(active.entryRange.high);
   const samples=straddles?[decimal(last.close)]:[decimal(open),low,high,decimal(last.close)];
   const entry=!active.entered&&samples.some(price=>bottom<=price&&price<=top);
   const previous=decimal(bars.at(-2)!.close);
   const crossed=!active.entered&&!entry&&!straddles&&
    ((low<bottom&&high>top)||(previous<bottom&&low>top)||(previous>top&&high<bottom));
   if(crossed)revise("AMBIGUOUS","AMBIGUOUS","crossed_unconfirmed");
   else if((entry&&(stop||reached))||(active.entered&&stop&&reached>active.targetsSeen))revise("AMBIGUOUS","AMBIGUOUS");
   else if(entry){active.entered=true;revise("ENTRY_ZONE");}
   else if(active.entered&&stop)revise("STOP_OBSERVED","COMPLETED");
   else if(active.entered&&reached>active.targetsSeen){
    active.targetsSeen=reached;revise("TARGET_OBSERVED",reached===3?"COMPLETED":"ACTIVE");
   }else if(!active.entered&&stop)revise("INVALIDATED","INVALIDATED","stop_before_entry");
   const held=evaluate(buy?1:-1,(cut-active.cut)/step);
   if(s.active&&held.kind==="target"&&!held.lots)revise("INVALIDATED","INVALIDATED",held.reason);
  }
 }
 const armed=contiguous&&s.armed&&!active;
 Object.assign(s,{cut,lastHash,armed:false});
 if(!known(frame,t.strategy))return result;
 const decision=evaluate(0,0);
 if(decision.kind!=="target"||!decision.lots||!decision.atr){s.armed=true;return result;}
 if(!armed)return result;
 const side=decision.lots>0?1n:-1n,ref=decimal(last.close);
 const distance=(decimal(decision.atr)*2n+tick-1n)/tick*tick+2n*tick;
 const stop=ref-side*distance,targets=[1n,2n,3n].map(n=>ref+n*side*distance);
 if([stop,...targets].some(x=>x<min||x>max))return result;
 const eligible=frame.regime.quality==="eligible",normalVolatility=frame.regime.volatility!=="high";
 s.active={scanId:job.id,pickId:digest([job.id,cut,variantRevision]),revision:1,origin:"DELTA_INDIA_TESTNET",hypothetical:true,
  symbol:p.symbol,instrumentKey:p.instrumentKey,productRevision:p.revision,strategy:t.strategy,timeframe:t.resolution,
  featureVersion:"TA.std.1",manifestHash:digest(["market.1",variantRevision,t,bars]),bars,cut,publishedAt:now,at:now,
  expiresAt:cut+5*step,direction:side===1n?"BUY":"SELL",entryRange:{low:format(ref-tick),high:format(ref+tick)},
  stop:format(stop),targets:targets.map(x=>format(x)),score:{kind:"HEURISTIC",eligible,normalVolatility,points:score([eligible,normalVolatility],0)},
  event:"PICK_NEW",status:"ACTIVE",reason:decision.reason,entered:false,targetsSeen:0,observationHash:null};
 events.push(s.active);
 return result;
}
