// Independent LAB catalogue screen, not a PAPER or exchange execution engine.
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {candleSignal,candleStrategies} from "../strategy/candleSignals.js";
import {variants} from "../derivatives/futuresProfiles.js";
import {decimal,format,abs,round,SCALE} from "../quantitative/decimal.js";

export const day=86_400_000, warmupBars=22;
export const source=Object.freeze({kind:"synthetic-lab",label:"Synthetic LAB scenario",instrument:"LAB-USD",frame:"1d",version:"strategy-lab.1",feeBpsPerSide:8,positionUnits:3} as const);
export const periodIds=["15d","1m","3m","6m","1y","3y","5y"] as const;
export type PeriodId=typeof periodIds[number];
const months:Record<Exclude<PeriodId,"15d">,number>={"1m":1,"3m":3,"6m":6,"1y":12,"3y":36,"5y":60};
const epoch=Date.UTC(2020,0,1);
export const testnet=[...variants,...candleStrategies.map(s=>s.id)] as const;
export type Mode="PAPER"|"TESTNET";
type Reason="insufficient_history"|"invalid_simulation"|"unsupported_strategy_mode";
type Result={mode:Mode;strategyId:string;status:"ready"|"unavailable";netPct:string|null;drawdownPct:string|null;fills:number|null;reason:Reason|null};
export type Period={id:PeriodId;start:string;end:string;bars:number;warmupBars:number;dataHash:string|null;results:Result[]};
export type Snapshot={cut:string;modelHash:string;periods:Period[]};
export type Board={source:typeof source;status:"warming"|"ready"|"stale"|"degraded"|"disabled";cut:string|null;modelHash:string|null;lastSuccess:string|null;nextRefresh:string|null;marketHistory:{available:false;reason:"historical_source_rights_required"};periods:Period[]};

const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const iso=(ms:number)=>new Date(ms).toISOString();
export function cutoff(value:string){
 const ms=Date.parse(value);if(!Number.isSafeInteger(ms)||ms%day||iso(ms)!==value||ms<=epoch)throw Error("Invalid synthetic UTC cut");
 return ms;
}
export function periodStart(id:PeriodId,end:number){
 if(!Number.isSafeInteger(end)||end%day||!periodIds.includes(id))throw Error("Invalid LAB window");
 if(id==="15d")return end-15*day;
 const d=new Date(end),y=d.getUTCFullYear(),m=d.getUTCMonth()-months[id],n=d.getUTCDate();
 const last=new Date(Date.UTC(y,m+1,0)).getUTCDate();
 return Date.UTC(y,m,Math.min(n,last));
}
// Fixed scenario independent of wall-clock cut: extending tomorrow does not
// rewrite any earlier synthetic bar. Integer modular cycles+seeded jitter;
// deliberately not derived from market prices, calibrated returns or users.
function center(index:number){
 const triangle=(n:number,span:number)=>Math.min(n%span,span-n%span);
 const noise=((Math.imul(index+137,0x45d9f3b)>>>0)%701)-350;
 return 10_000+triangle(index,170)*50-triangle(index+41,109)*38
   +triangle(index+8,31)*75+noise;
}
type Bar={time:number;open:string;high:string;low:string;close:string};
const cents=(n:number)=>format(BigInt(n)*SCALE/100n);
export function syntheticBars(start:number,end:number):Bar[]{
 if(start%day||end%day||end<=start||end-start>day*1860)throw Error("Invalid synthetic range");
 const bars:Bar[]=[];
 for(let t=Math.max(start,epoch+day);t<end;t+=day){
  const i=(t-epoch)/day,open=center(i-1),close=center(i);
  const spread=50+((i*73)%125);
  bars.push({time:t/1000,open:cents(open),close:cents(close),high:cents(Math.max(open,close)+spread),low:cents(Math.min(open,close)-spread)});
 }
 return bars;
}
export type Price=Bar&{o:bigint;c:bigint;h:bigint;l:bigint};
function validateBars(bars:Bar[],start:number,end:number):Price[]|null{
 if(bars.length!==(end-start)/day+warmupBars)return null;
 return bars.map((b,i)=>{
  const o=decimal(b.open),c=decimal(b.close),h=decimal(b.high),l=decimal(b.low);
  if(b.time!==(start-warmupBars*day)/1000+i*86400||l<=0n||l>o||l>c||h<o||h<c||[o,c,h,l].some(p=>p%decimal("0.01")))throw Error("Invalid synthetic observation");
  return {...b,o,c,h,l};
 });
}
const missing=(mode:Mode,strategyId:string,reason:Reason):Result=>({mode,strategyId,status:"unavailable",netPct:null,drawdownPct:null,fills:null,reason});
// Exact decimal arithmetic with final percentage rounded ties-to-even to 2dp;
// no binary floating-point accounting or unproven zero on missing data.
const percent=(n:bigint,d:bigint)=>format(round(n*10000n,d)*SCALE/100n);
export type Replay={step:number;tick:string;costBps:number;equity:bigint[];trades:bigint[]};
export function simulate(prices:Price[],strategyId:string,replay?:Replay):Result{
 const initial=3n*prices[warmupBars]!.o;
 let cash=initial,peak=initial,draw=0n,drawDenom=1n,held=0,basis=0n,fills=0;
 let flatCash=initial;
 const fill=(delta:number,price:bigint)=>{
  const quantity=BigInt(delta);
  cash-=quantity*price+round(abs(quantity)*price*BigInt(replay?.costBps??source.feeBpsPerSide),10000n);
  if(!held||delta*held>0)basis=round(abs(BigInt(held))*basis+abs(quantity)*price,abs(BigInt(held+delta)));
  held+=delta;if(!held){basis=0n;replay?.trades.push(cash-flatCash);flatCash=cash;}fills++;
 };
 const mark=(price:bigint)=>{
  const nav=cash+BigInt(held)*price;
  if(nav<=0n)throw Error("Screen cannot model insolvency");
  replay?.equity.push(nav);
  if(nav>peak)peak=nav;
  const loss=peak-nav;
  if(loss*drawDenom>draw*peak){draw=loss;drawDenom=peak;}
 };
 for(let i=warmupBars;i<prices.length;i++){
  const current=prices[i]!,prior=prices.slice(i-warmupBars,i),last=prior.at(-1)!,prev=prior.at(-2)!;
  const sum=prior.slice(-5).reduce((s,b)=>s+b.c,0n);
  const move=held?BigInt(Math.sign(held))*(last.c-basis)*100n:0n;
  let action:"buy"|"sell"|"exit"|"hold"="hold";
  if(held&&(move<=-2n*basis||move>=4n*basis))action="exit";
  else switch(strategyId){
   case "TA-001.futures@1":action=last.c>prev.c&&5n*last.c>sum?"buy":last.c<prev.c&&5n*last.c<sum?"sell":"hold";break;
   case "TA-002.futures@1":{const channel=prior.slice(-5,-1);action=channel.every(b=>last.c>b.h)?"buy":channel.every(b=>last.c<b.l)?"sell":"hold";break;}
   case "TA-003.futures@1":if((last.h-last.l)*100n<3n*last.c)action=5n*last.c>sum?"buy":5n*last.c<sum?"sell":"hold";break;
   case "TA-004.futures@1":action=1000n*5n*last.c<995n*sum?"buy":1000n*5n*last.c>1005n*sum?"sell":"hold";break;
   default:action=candleSignal(strategyId,prior,replay?.step??86400,current.time,held,1,held?format(basis):null,replay?.tick??"0.01").action;
  }
  const delta=action==="exit"?-held:action==="buy"?1:action==="sell"?-1:0;
  if(delta&&Math.abs(held+delta)<=source.positionUnits)fill(delta,current.o);
  mark(current.c);
 }
 // Predetermined window end liquidation after the final complete bar; not a
 // signal acting on a future price. Explicit sampled reference-price model.
 if(held)fill(-held,prices.at(-1)!.c);
 replay?.equity.pop(); // Replace the last close with its exit-cost-adjusted NAV.
 mark(0n);
 return {mode:"TESTNET",strategyId,status:"ready",netPct:percent(cash-initial,initial),drawdownPct:percent(draw,drawDenom),fills,reason:null};
}
export async function modelDigest(){
 const root=new URL("../../",import.meta.url);
 return digest(await Promise.all(["src/strategyDaily/model.ts","src/strategy/candleSignals.ts","src/quantitative/decimal.ts","src/derivatives/futuresProfiles.ts"]
   .map(async path=>[path,(await readFile(new URL(path,root))).toString("utf8")])));
}
export async function evaluateSnapshot(cut:string,getBars=syntheticBars):Promise<Snapshot>{
 const end=cutoff(cut),modelHash=await modelDigest();
 const earliest=periodStart("5y",end)-warmupBars*day;
 // One immutable common scenario; every lookback slices the same data/cut.
 const all=getBars(earliest,end);
 const periods=periodIds.map(id=>{
  const start=periodStart(id,end);
  const bars=all.filter(b=>b.time>=(start-warmupBars*day)/1000&&b.time<end/1000);
  let prices:Price[]|null=null,reason:Reason="insufficient_history";
  try{prices=validateBars(bars,start,end);}catch{reason="invalid_simulation";}
  const results:Result[]=testnet.map(strategyId=>{
   if(!prices)return missing("TESTNET",strategyId,reason);
   try{return simulate(prices,strategyId);}catch{return missing("TESTNET",strategyId,"invalid_simulation");}
  });
  // Same IDs in PAPER refer to distinct sizing, signals, funding, execution
  // and risk semantics. The fixed catalogue screen is NOT that simulator.
  results.push(...variants.map(strategyId=>missing("PAPER",strategyId,"unsupported_strategy_mode")));
  return {id,start:iso(start),end:cut,bars:prices?prices.length-warmupBars:new Set(bars.filter(b=>b.time>=start/1000&&b.time<end/1000&&b.time%86400===0).map(b=>b.time)).size,
   warmupBars,dataHash:prices?digest(bars):null,results};
 });
 return {cut,modelHash,periods};
}
export function validSnapshot(value:Snapshot){
 if(!value||!/^[a-f0-9]{64}$/.test(value.modelHash)||!Array.isArray(value.periods)||value.periods.length!==periodIds.length)return false;
 try{
  const end=cutoff(value.cut);
  return value.periods.every((p,i)=>{
   const id=periodIds[i]!,start=periodStart(id,end),expected=(end-start)/day;
   if(p.id!==id||p.start!==iso(start)||p.end!==value.cut||p.warmupBars!==warmupBars||!Number.isInteger(p.bars)||p.bars<0||p.bars>expected||
      p.results.length!==testnet.length+variants.length||
      !(p.dataHash===null||/^[a-f0-9]{64}$/.test(p.dataHash)))return false;
   return p.results.every((r,j)=>{
    const paper=j>=testnet.length;
    if(r.mode!==(paper?"PAPER":"TESTNET")||r.strategyId!==(paper?variants[j-testnet.length]:testnet[j]))return false;
    if(r.status==="unavailable")return r.netPct===null&&r.drawdownPct===null&&r.fills===null&&(paper?r.reason==="unsupported_strategy_mode":r.reason==="invalid_simulation"||r.reason==="insufficient_history");
    return !paper&&r.status==="ready"&&p.bars===expected&&p.dataHash!==null&&r.reason===null&&
     typeof r.netPct==="string"&&typeof r.drawdownPct==="string"&&decimal(r.netPct)>=-100n*SCALE&&decimal(r.drawdownPct)>=0n&&decimal(r.drawdownPct)<=100n*SCALE&&
     Number.isInteger(r.fills)&&r.fills!>=0&&r.fills!<=expected+1;
   });
  });
 }catch{return false;}
}
