// Bounded, deterministic incremental accumulation. Persist aggregates, not logs.
import {createHash} from "node:crypto";
import {decimal,format,round,SCALE} from "../../../quantitative/decimal.js";
import {spotSourceIdentity,type Chunk,type SpotAuthorization,type SpotBar} from "../../../marketData/onchain/uniswapV3.js";

const HOUR=3600000;
const hash=/^[0-9a-f]{64}$/,blockHash=/^0x[0-9a-f]{64}$/;
const atoms=/^(?:0|[1-9][0-9]{0,85})$/;
const int=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0;
const sha=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
function must(ok:unknown):asserts ok{if(!ok)throw Error("Invalid spot cursor or chunk");}
export type GrantTerms=Readonly<Omit<SpotAuthorization,"validUntil">&{
 identity:string;endpoint:"base-publicnode-keyless.1";budgetEvidenceHash:string;
 maxRequestsPer5m:number;maxRequestsPerDay:number;
 anchorBlock:number;anchorHash:string;anchorAt:number;startHour:number;anchorEvidenceHash:string;
}>;
export type Partial=Readonly<{opensAt:number;receivedAt:number;receipt:string;trades:number;
 open:string|null;high:string|null;low:string|null;close:string|null;baseAtoms:string;quoteAtoms:string}>;
export type Cursor=Readonly<{nextBlock:number;priorHash:string;priorAt:number;openHour:number;partial:Partial|null}>;
export type Sealed={opensAt:number;proof:string;candle:SpotBar|null};
export type Commit={firstBlock:number;firstParentHash:string;firstAt:number;lastBlock:number;lastHash:string;lastAt:number;
 finalizedBlock:number;identity:string;termsEvidenceHash:string;poolEvidenceHash:string;bars:Sealed[];partial:Partial|null};
export function qualifySpotGrant(t:GrantTerms,until:number,now:number){
 must(t&&t.chainId===8453&&t.pool==="0xd0b53d9277642d899df5c87a3966a349a798f224"&&
  t.identity===spotSourceIdentity(t.chainId,t.pool)&&t.endpoint==="base-publicnode-keyless.1"&&
  hash.test(t.termsEvidenceHash)&&hash.test(t.poolEvidenceHash)&&hash.test(t.budgetEvidenceHash)&&hash.test(t.anchorEvidenceHash)&&blockHash.test(t.anchorHash)&&
  int(t.anchorBlock)&&int(t.anchorAt)&&int(t.startHour)&&t.startHour%HOUR===0&&t.anchorAt<t.startHour&&
  int(t.reviewedAt)&&t.reviewedAt<=now&&now-t.reviewedAt<30*24*HOUR&&int(until)&&until>now&&until<=t.reviewedAt+30*24*HOUR&&
  t.automatedRead===true&&t.derivedDisplay===true&&t.internalRetention===true&&
  t.authenticatedAudience===true&&t.completenessReviewed===true&&int(t.maxRequestsPer5m)&&t.maxRequestsPer5m>=16&&t.maxRequestsPer5m<=142&&
  int(t.maxRequestsPerDay)&&t.maxRequestsPerDay>=t.maxRequestsPer5m&&t.maxRequestsPerDay<=3000);
}
const empty=(hour:number,t:GrantTerms,priorHash:string):Partial=>({opensAt:hour,receivedAt:0,trades:0,
 receipt:sha(["spot-hour-coverage.1",t.identity,t.termsEvidenceHash,t.poolEvidenceHash,hour,priorHash]),
 open:null,high:null,low:null,close:null,baseAtoms:"0",quoteAtoms:"0"});
function checkPartial(p:Partial,hour:number,now:number){
 must(p.opensAt===hour&&hash.test(p.receipt)&&int(p.receivedAt)&&p.receivedAt<=now&&int(p.trades)&&p.trades<=10_000_000&&
  atoms.test(p.baseAtoms)&&atoms.test(p.quoteAtoms)&&BigInt(p.baseAtoms)<10n**38n&&BigInt(p.quoteAtoms)<10n**26n);
 const fields=[p.open,p.high,p.low,p.close];
 if(!p.trades)must(fields.every(x=>x===null)&&p.baseAtoms==="0"&&p.quoteAtoms==="0");
 else{
  must(fields.every(x=>typeof x==="string"&&decimal(x)>0n)&&BigInt(p.baseAtoms)>0n&&BigInt(p.quoteAtoms)>0n);
  const [o,h,l,c]=fields.map(x=>decimal(x!));must(l!<=o!&&l!<=c!&&h!>=o!&&h!>=c!);
 }
}
/** Revalidate adjacency and scope before calculating a bounded atomic commit. */
export function advanceSpotCursor(t:GrantTerms,cursor:Cursor,chunk:Chunk,now:number):Commit{
 must(t.chainId===8453&&t.pool==="0xd0b53d9277642d899df5c87a3966a349a798f224"&&t.identity===spotSourceIdentity(t.chainId,t.pool)&&
   hash.test(t.termsEvidenceHash)&&hash.test(t.poolEvidenceHash)&&
   chunk.identity===t.identity&&chunk.chainId===t.chainId&&chunk.pool===t.pool&&
   chunk.termsEvidenceHash===t.termsEvidenceHash&&chunk.poolEvidenceHash===t.poolEvidenceHash);
 must(int(cursor.nextBlock)&&cursor.nextBlock>0&&blockHash.test(cursor.priorHash)&&int(cursor.priorAt)&&int(cursor.openHour)&&
   cursor.openHour%HOUR===0&&(!cursor.partial?cursor.priorAt<cursor.openHour:cursor.priorAt<cursor.openHour+HOUR));
 must(int(now)&&int(chunk.receivedAt)&&chunk.receivedAt<=now&&chunk.receivedAt>=chunk.finalized.timestamp&&
   int(chunk.first.number)&&int(chunk.last.number)&&int(chunk.finalized.number)&&int(chunk.first.timestamp)&&int(chunk.last.timestamp)&&
   chunk.first.number===cursor.nextBlock&&chunk.first.parentHash===cursor.priorHash&&chunk.first.timestamp>=cursor.priorAt&&
   chunk.first.number<=chunk.last.number&&chunk.last.number-chunk.first.number<10000&&
   chunk.last.number<=chunk.finalized.number&&chunk.first.timestamp<=chunk.last.timestamp&&chunk.last.timestamp<=chunk.finalized.timestamp&&
   blockHash.test(chunk.first.hash)&&blockHash.test(chunk.last.hash)&&blockHash.test(chunk.finalized.hash)&&
   (!cursor.partial||cursor.partial.receivedAt<=chunk.receivedAt)&&chunk.swaps.length<1000);
 if(cursor.partial)checkPartial(cursor.partial,cursor.openHour,now);
 const nextHour=Math.max(cursor.openHour,Math.floor(chunk.last.timestamp/HOUR)*HOUR);
 must(nextHour-cursor.openHour<=24*HOUR);
 let previous:Chunk["swaps"][number]|undefined;
 const buckets=new Map<number,Chunk["swaps"][number][]>();
 for(const s of chunk.swaps){
  must(int(s.block)&&s.block>=chunk.first.number&&s.block<=chunk.last.number&&blockHash.test(s.blockHash)&&int(s.logIndex)&&
    int(s.time)&&s.time>=chunk.first.timestamp&&s.time<=chunk.last.timestamp&&
    (!previous||s.time>=previous.time&&(s.block>previous.block||s.block===previous.block&&s.logIndex>previous.logIndex))&&
    atoms.test(s.baseAtoms)&&atoms.test(s.quoteAtoms)&&BigInt(s.baseAtoms)>0n&&BigInt(s.quoteAtoms)>0n&&decimal(s.price)>0n&&
    decimal(s.price)===round(BigInt(s.quoteAtoms)*10n**18n*SCALE,BigInt(s.baseAtoms)*10n**6n));
  previous=s;
  if(s.time<cursor.openHour)continue;
  const hour=Math.floor(s.time/HOUR)*HOUR,b=buckets.get(hour)??[];b.push(s);buckets.set(hour,b);
 }
 const bars:Sealed[]=[];
 let partial=cursor.partial;
 if(chunk.last.timestamp>=cursor.openHour)for(let hour=cursor.openHour;hour<=nextHour;hour+=HOUR){
  const base=hour===cursor.openHour&&partial?partial:empty(hour,t,cursor.priorHash);
  const swaps=buckets.get(hour)??[];
  let o=base.open,h=base.high,l=base.low,c=base.close,v=BigInt(base.baseAtoms),q=BigInt(base.quoteAtoms);
  for(const s of swaps){o??=s.price;c=s.price;h=h===null||decimal(s.price)>decimal(h)?s.price:h;
    l=l===null||decimal(s.price)<decimal(l)?s.price:l;v+=BigInt(s.baseAtoms);q+=BigInt(s.quoteAtoms);}
  const receipt=sha(["spot-hour-coverage.1",base.receipt,hour,chunk.first.number,chunk.first.hash,chunk.last.number,chunk.last.hash,
    chunk.finalized.number,chunk.finalized.hash,swaps.map(s=>[s.block,s.blockHash,s.logIndex,s.time,s.baseAtoms,s.quoteAtoms])]);
  const updated:Partial={opensAt:hour,receivedAt:chunk.receivedAt,receipt,trades:base.trades+swaps.length,
    open:o,high:h,low:l,close:c,baseAtoms:String(v),quoteAtoms:String(q)};
  checkPartial(updated,hour,now);
  if(hour===nextHour){partial=updated;break;}
  const candle:SpotBar|null=updated.trades?{identity:t.identity,termsEvidenceHash:t.termsEvidenceHash,poolEvidenceHash:t.poolEvidenceHash,
    opensAt:hour,closesAt:hour+HOUR,availableAt:chunk.receivedAt,open:o!,high:h!,low:l!,close:c!,
    volume:format(v),quoteVolume:format(q*10n**12n),trades:updated.trades,receipt,
    chainId:t.chainId,pool:t.pool,base:"WETH",quote:"USDC",basis:"finalized_pool_swap_average",executionAuthority:"NONE"}:null;
  bars.push({opensAt:hour,proof:receipt,candle});
  partial=null;
 }
 return {firstBlock:chunk.first.number,firstParentHash:chunk.first.parentHash,firstAt:chunk.first.timestamp,
   lastBlock:chunk.last.number,lastHash:chunk.last.hash,lastAt:chunk.last.timestamp,finalizedBlock:chunk.finalized.number,
   identity:t.identity,termsEvidenceHash:t.termsEvidenceHash,poolEvidenceHash:t.poolEvidenceHash,bars,partial};
}
