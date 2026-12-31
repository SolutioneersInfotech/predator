// Read-only finalized EVM pool data. Never a broker, execution or USD-perpetual source.
import {createHash} from "node:crypto";
import {compoundProspectiveEvidence,observeProspectivePool,validateProspectiveObservation,verifyProspectiveRange,type ProspectivePoolObservation,type ProspectivePoolAttestation} from "./prospectivePool.js";
import {compoundPoolEvidence,verifyPoolCreation,type PoolCreatedAttestation} from "./poolCreation.js";
import {abs,decimal,format,round,SCALE} from "../../quantitative/decimal.js";

const sha=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const fail=():never=>{throw Error("Unqualified finalized spot data");};
function must(condition:unknown):asserts condition {if(!condition)fail();}
const hash=/^0x[0-9a-f]{64}$/;
const word=/^[0-9a-f]{64}$/;
const address=/^0x[0-9a-f]{40}$/;
const digest=/^[0-9a-f]{64}$/;
const integer=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
const obj=(v:unknown):Record<string,unknown>=>{
 must(v&&typeof v==="object"&&!Array.isArray(v));return v as Record<string,unknown>;
};
const hex=(x:unknown)=>{must(typeof x==="string"&&/^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(x)&&x.length<=16);const n=Number(BigInt(x));must(integer(n));return n;};
const h=(n:number)=>"0x"+n.toString(16);
const w=(n:number)=>n.toString(16).padStart(64,"0");
const checkedHash=(x:unknown)=>{must(typeof x==="string"&&hash.test(x));return x;};
const uint=(s:string)=>{must(word.test(s));return BigInt("0x"+s);};
const signed=(s:string)=>{const x=uint(s);return x>=2n**255n?x-2n**256n:x;};

export const SWAP_TOPIC="0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67";
const ethereum=Object.freeze({
 source:"uniswap-v3-ethereum-finalized",chainId:1,
 factory:"0x1f98431c8ad98523631ae4a59f267346ea31f984",
 baseToken:"0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",quoteToken:"0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",feeTier:3000
});
const base=Object.freeze({
 source:"uniswap-v3-base-finalized",chainId:8453,
 factory:"0x33128a8fc17869897dce68ed026d694621f6fdfd",
 baseToken:"0x4200000000000000000000000000000000000006",quoteToken:"0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",feeTier:500
});
export type ChainId=1|8453;
export function spotIdentity(chainId:ChainId) {
 must(chainId===1||chainId===8453);
 return Object.freeze({...chainId===1?ethereum:base,kind:"spot" as const,base:"WETH",quote:"USDC",baseDecimals:18,quoteDecimals:6,
  executionAuthority:"NONE" as const});
}
export function spotSourceIdentity(chainId:ChainId,pool:string){
 must(typeof pool==="string"&&address.test(pool)&&pool!=="0x"+"0".repeat(40));
 return sha([spotIdentity(chainId),pool]);
}
export const MAX_BLOCKS=10_000,MAX_LOGS=1000,MAX_LOG_BLOCKS=128,MAX_REQUESTS=MAX_LOG_BLOCKS+13;

// Port must be bound by a protected operator to the reviewed host with no redirects,
// bounded response bytes, timeout and the shared distributed provider quota.
// The local adapter cannot authenticate legal permission or RPC completeness itself.
export type ReadRpc=(method:"eth_chainId"|"eth_getBlockByNumber"|"eth_getLogs"|"eth_call"|"eth_getTransactionReceipt",params:readonly unknown[])=>Promise<unknown>;
export type SpotAuthorization=Readonly<{
 chainId:ChainId;pool:string;termsEvidenceHash:string;poolEvidenceHash:string;reviewedAt:number;validUntil:number;
 automatedRead:true;derivedDisplay:true;internalRetention:true;authenticatedAudience:true;completenessReviewed:true;
 poolCreation?:PoolCreatedAttestation;
 poolProspective?:ProspectivePoolAttestation;
}>;
type Guard=()=>Promise<void>;
export type Block=Readonly<{number:number;hash:string;parentHash:string;timestamp:number}>;
export type Swap=Readonly<{block:number;blockHash:string;logIndex:number;time:number;price:string;baseAtoms:string;quoteAtoms:string}>;
export type Chunk=Readonly<{
 identity:string;chainId:ChainId;pool:string;termsEvidenceHash:string;poolEvidenceHash:string;first:Block;last:Block;finalized:Block;
 receivedAt:number;swaps:readonly Swap[];metadataObservation?:ProspectivePoolObservation;
}>;

export function validateSpotAuthorization(a:SpotAuthorization,now:number){
 must(a&&(a.chainId===1||a.chainId===8453)&&address.test(a.pool)&&a.pool!=="0x"+"0".repeat(40)&&digest.test(a.termsEvidenceHash)&&digest.test(a.poolEvidenceHash)&&
  integer(now)&&integer(a.reviewedAt)&&integer(a.validUntil)&&a.reviewedAt<=now&&now-a.reviewedAt<30*86400000&&now<a.validUntil&&
  a.automatedRead===true&&a.derivedDisplay===true&&a.internalRetention===true&&a.authenticatedAudience===true&&a.completenessReviewed===true);
 must(a.poolCreation===undefined||a.poolProspective===undefined);
 if(a.poolCreation!==undefined)must(compoundPoolEvidence(spotIdentity(a.chainId),a.pool,a.poolCreation)===a.poolEvidenceHash);
 if(a.poolProspective!==undefined)must(compoundProspectiveEvidence(spotIdentity(a.chainId),a.pool,a.poolProspective)===a.poolEvidenceHash&&a.poolProspective.confirmedAt<=now);
}
export function validateCurrentSpotMetadata(chainId:ChainId,pool:string,metadata:ProspectivePoolObservation,finalized:Block,receivedAt:number){
 validateProspectiveObservation(spotIdentity(chainId),pool,metadata);
 must(integer(receivedAt)&&integer(finalized.number)&&integer(finalized.timestamp)&&hash.test(finalized.hash)&&hash.test(finalized.parentHash)&&
  metadata.observedAt<=receivedAt&&metadata.block.number>=finalized.number&&
  metadata.block.timestamp>=finalized.timestamp&&
  (metadata.block.number!==finalized.number||
   metadata.block.hash===finalized.hash&&metadata.block.parentHash===finalized.parentHash&&metadata.block.timestamp===finalized.timestamp));
}
function block(raw:unknown,expected?:number):Block {
 const r=obj(raw),number=hex(r.number),timestamp=hex(r.timestamp)*1000;
 must(integer(timestamp)&&(expected===undefined||number===expected));
 return {number,hash:checkedHash(r.hash),parentHash:checkedHash(r.parentHash),timestamp};
}
function wordResult(r:unknown):string {must(typeof r==="string"&&/^0x[0-9a-f]{64}$/.test(r));return r.slice(2);}
export type DecodedPoolSwap=Readonly<{block:number;blockHash:string;transactionIndex:number;logIndex:number;price:string;baseAtoms:string;quoteAtoms:string}>;
export type SwapDecodePhase="swap_decode_scope"|"swap_decode_block_metadata"|"swap_decode_topics"|"swap_decode_abi"|"swap_decode_both_zero"|"swap_decode_zero_side"|"swap_decode_direction"|"swap_decode_state"|"swap_decode_price"|"swap_decode_log_index";
export function decodePoolSwapLog(raw:unknown,pool:string,chainId:ChainId,onPhase:(phase:SwapDecodePhase)=>void=()=>{}):DecodedPoolSwap {
 onPhase("swap_decode_scope");const r=obj(raw);
 must((chainId===1||chainId===8453)&&r.removed===false&&r.address===pool);
 onPhase("swap_decode_block_metadata");
 const block=hex(r.blockNumber),blockHash=checkedHash(r.blockHash),transactionIndex=hex(r.transactionIndex);
 checkedHash(r.transactionHash);
 onPhase("swap_decode_topics");
 must(Array.isArray(r.topics)&&r.topics.length===3&&r.topics[0]===SWAP_TOPIC&&r.topics.slice(1).every(t=>typeof t==="string"&&/^0x0{24}[0-9a-f]{40}$/.test(t)));
 onPhase("swap_decode_abi");
 must(typeof r.data==="string"&&/^0x[0-9a-f]{320}$/.test(r.data));
 const words=r.data.slice(2).match(/.{64}/g)!;
 const quote=signed(words[chainId===1?0:1]!),base=signed(words[chainId===1?1:0]!),sqrt=uint(words[2]!),liquidity=uint(words[3]!),tick=signed(words[4]!);
 // Diagnostic only: zero-side Swap events have no two-sided execution
 // average. Keep rejecting them under this exact reviewed wire mode.
 if(base===0n&&quote===0n)onPhase("swap_decode_both_zero");
 else if(base===0n||quote===0n)onPhase("swap_decode_zero_side");
 must(quote!==0n&&base!==0n);
 onPhase("swap_decode_direction");must((quote>0n)!==(base>0n));
 onPhase("swap_decode_state");must(sqrt>0n&&sqrt<2n**160n&&liquidity<2n**128n&&tick>=-887272n&&tick<=887272n);
 // Trade execution average from actual token amounts, NOT post-swap sqrt spot or oracle price.
 // Both sides include pool swap effects. This is observed USDC per WETH, never USD.
 onPhase("swap_decode_price");
 const quoteAtoms=abs(quote),baseAtoms=abs(base);
 const price=round(quoteAtoms*10n**18n*SCALE,baseAtoms*10n**6n);
 must(price>0n);
 // Retain the same price bound and index checks; only describe which fails.
 onPhase("swap_decode_log_index");const logIndex=hex(r.logIndex);
 onPhase("swap_decode_price");const formattedPrice=format(price);
 return {block,blockHash,transactionIndex,logIndex,price:formattedPrice,baseAtoms:String(baseAtoms),quoteAtoms:String(quoteAtoms)};
}
// Explicit .2 wire evidence only. Signed pool deltas are normalized, not
// interpreted as fee amounts. No address, tx hash or raw log is retained.
export type SwapDispositionV2="priced"|"positive_input_zero_output"|"zero_deltas";
export type PoolSwapEventV2=Readonly<{
 block:number;blockHash:string;transactionIndex:number;logIndex:number;
 baseDeltaAtoms:string;quoteDeltaAtoms:string;sqrtPriceX96:string;liquidity:string;tick:number;
 disposition:SwapDispositionV2;price:string|null;
}>;
const canonicalSignedAtom=/^(?:0|-?[1-9][0-9]{0,76})$/;
const canonicalUintAtom=/^(?:0|[1-9][0-9]{0,76})$/;
function boundedSignedAtom(x:unknown):bigint{
 must(typeof x==="string"&&canonicalSignedAtom.test(x));
 const n=BigInt(x);must(n>=-(2n**255n)&&n<2n**255n);return n;
}
function boundedUintAtom(x:unknown):bigint{
 must(typeof x==="string"&&canonicalUintAtom.test(x));return BigInt(x);
}
function eventDisposition(base:bigint,quote:bigint):SwapDispositionV2{
 if(base===0n&&quote===0n)return "zero_deltas";
 if(base!==0n&&quote!==0n){must((base>0n)!==(quote>0n));return "priced";}
 // Pool input deltas are positive, output deltas negative. A zero output
 // is protocol possible, but an output-only delta is not admitted.
 must(base>0n||quote>0n);return "positive_input_zero_output";
}
function executionAverage(base:bigint,quote:bigint):string{
 const price=round(abs(quote)*10n**18n*SCALE,abs(base)*10n**6n);
 must(price>0n);return format(price);
}
export function validatePoolSwapEventV2(e:PoolSwapEventV2,onPhase:(phase:SwapDecodePhase)=>void=()=>{}){
 onPhase("swap_decode_block_metadata");
 must(e&&typeof e==="object"&&!Array.isArray(e)&&JSON.stringify(Object.keys(e).sort())===JSON.stringify(
 ["block","blockHash","transactionIndex","logIndex","baseDeltaAtoms","quoteDeltaAtoms","sqrtPriceX96","liquidity","tick","disposition","price"].sort())&&
 integer(e.block)&&typeof e.blockHash==="string"&&hash.test(e.blockHash)&&integer(e.transactionIndex)&&integer(e.logIndex));
 onPhase("swap_decode_abi");const base=boundedSignedAtom(e.baseDeltaAtoms),quote=boundedSignedAtom(e.quoteDeltaAtoms);
 onPhase("swap_decode_state");const sqrt=boundedUintAtom(e.sqrtPriceX96),liquidity=boundedUintAtom(e.liquidity);
 must(sqrt>0n&&sqrt<2n**160n&&liquidity<2n**128n&&Number.isSafeInteger(e.tick)&&e.tick>=-887272&&e.tick<=887272);
 onPhase("swap_decode_direction");const disposition=eventDisposition(base,quote);must(e.disposition===disposition);
 onPhase("swap_decode_price");must(disposition==="priced"?e.price===executionAverage(base,quote):e.price===null);
}
export function decodePoolSwapEventV2(raw:unknown,pool:string,chainId:ChainId,onPhase:(phase:SwapDecodePhase)=>void=()=>{}):PoolSwapEventV2{
 onPhase("swap_decode_scope");const r=obj(raw);
 must((chainId===1||chainId===8453)&&r.removed===false&&r.address===pool);
 onPhase("swap_decode_block_metadata");
 const block=hex(r.blockNumber),blockHash=checkedHash(r.blockHash),transactionIndex=hex(r.transactionIndex);
 checkedHash(r.transactionHash);
 onPhase("swap_decode_topics");
 must(Array.isArray(r.topics)&&r.topics.length===3&&r.topics[0]===SWAP_TOPIC&&r.topics.slice(1).every(t=>typeof t==="string"&&/^0x0{24}[0-9a-f]{40}$/.test(t)));
 onPhase("swap_decode_abi");
 must(typeof r.data==="string"&&/^0x[0-9a-f]{320}$/.test(r.data));
 const words=r.data.slice(2).match(/.{64}/g)!;
 const quote=signed(words[chainId===1?0:1]!),base=signed(words[chainId===1?1:0]!),sqrt=uint(words[2]!),liquidity=uint(words[3]!),tick=signed(words[4]!);
 onPhase("swap_decode_state");must(sqrt>0n&&sqrt<2n**160n&&liquidity<2n**128n&&tick>=-887272n&&tick<=887272n);
 onPhase("swap_decode_direction");const disposition=eventDisposition(base,quote);
 onPhase("swap_decode_log_index");const logIndex=hex(r.logIndex);
 onPhase("swap_decode_price");
 // .2 priced events use the exact v1 implementation, preserving all its
 // price/ABI/amount bounds, with no fallback from failed priced evidence.
 const price=disposition==="priced"?decodePoolSwapLog(raw,pool,chainId,onPhase).price:null;
 const event:PoolSwapEventV2={block,blockHash,transactionIndex,logIndex,baseDeltaAtoms:String(base),quoteDeltaAtoms:String(quote),
  sqrtPriceX96:String(sqrt),liquidity:String(liquidity),tick:Number(tick),disposition,price};
 validatePoolSwapEventV2(event,onPhase);return event;
}

function swap(raw:unknown,pool:string,b:Block,chainId:ChainId):Swap {
 const {transactionIndex:_,...value}=decodePoolSwapLog(raw,pool,chainId);
 must(value.block===b.number&&value.blockHash===b.hash);
 return {...value,time:b.timestamp};
}

/** A single bounded, unregistered read. No default endpoint, retries, credentials or writes. */
export async function readFinalizedSwapChunk(a:SpotAuthorization,first:number,last:number,rpc:ReadRpc,guard:Guard,consume:()=>Promise<boolean>,now=Date.now,expectedParentHash?:string):Promise<Chunk>{
 a=structuredClone(a);validateSpotAuthorization(a,now());
 must(integer(first)&&integer(last)&&first>0&&last>=first&&last-first<MAX_BLOCKS);
 if(a.poolProspective!==undefined)must(first>a.poolProspective.observation.block.number&&typeof expectedParentHash==="string"&&hash.test(expectedParentHash));
 let requests=0;
 async function read(method:Parameters<ReadRpc>[0],params:readonly unknown[]){
  validateSpotAuthorization(a,now());await guard();must(++requests<=MAX_REQUESTS&&await consume());
  validateSpotAuthorization(a,now());await guard();const result=await rpc(method,params);await guard();validateSpotAuthorization(a,now());
  return result;
 }
 const market=spotIdentity(a.chainId);
 must(hex(await read("eth_chainId",[]))===market.chainId);
 const finalized=block(await read("eth_getBlockByNumber",["finalized",false]));
 must(finalized.number>=last&&finalized.timestamp<=now());
 const headers=new Map<number,Block>();
 async function header(n:number){
  let b=headers.get(n);if(!b){b=block(await read("eth_getBlockByNumber",[h(n),false]),n);headers.set(n,b);}
  must(b.timestamp<=finalized.timestamp);return b;
 }
 const start=await header(first),end=await header(last);
 must(start.timestamp<=end.timestamp&&(end.number!==finalized.number||end.hash===finalized.hash));
 let metadataObservation:ProspectivePoolObservation|undefined;
 if(a.poolProspective!==undefined){
  verifyProspectiveRange(market,a.pool,a.poolProspective,a.poolEvidenceHash,start,finalized,expectedParentHash,now());
  // Requalify current metadata against a recent canonical state, not the
  // increasingly old historical anchor. Stable original evidence remains bound.
  metadataObservation=await observeProspectivePool(market,a.pool,read,now);
  validateCurrentSpotMetadata(a.chainId,a.pool,metadataObservation,finalized,now());
 }else{
  // Explicit historical alternative: never silently fall back to latest.
  if(a.poolCreation!==undefined)await verifyPoolCreation(market,a.pool,a.poolCreation,a.poolEvidenceHash,start,finalized,read);
  const at=a.poolCreation===undefined?{blockHash:finalized.hash,requireCanonical:true}:"latest";
  const call=async(to:string,data:string)=>wordResult(await read("eth_call",[{to,data},at]));
  const [token0,token1]=[market.baseToken,market.quoteToken].sort();
  const mapping=await call(market.factory,"0x1698ee82"+token0!.slice(2).padStart(64,"0")+token1!.slice(2).padStart(64,"0")+w(market.feeTier));
  must(mapping==="0".repeat(24)+a.pool.slice(2));
  must(uint(await call(market.quoteToken,"0x313ce567"))===6n&&uint(await call(market.baseToken,"0x313ce567"))===18n);
 }
 const raw=await read("eth_getLogs",[{address:a.pool,topics:[SWAP_TOPIC],fromBlock:h(first),toBlock:h(last)}]);
 // Exact reviewed provider must guarantee completeness below this local limit. At/over limit reject rather than truncate.
 must(Array.isArray(raw)&&raw.length<MAX_LOGS);
 const ordered=raw.map(r=>({r,number:hex(obj(r).blockNumber),index:hex(obj(r).logIndex)}))
  .sort((x,y)=>x.number-y.number||x.index-y.index);
 must(new Set(ordered.map(x=>x.number)).size<=MAX_LOG_BLOCKS);
 const swaps:Swap[]=[];
 for(const x of ordered){
  must(x.number>=first&&x.number<=last);
  const prior=swaps.at(-1);must(!prior||x.number!==prior.block||x.index>prior.logIndex);
  const s=swap(x.r,a.pool,await header(x.number),a.chainId);
  must(s.time>=start.timestamp&&s.time<=end.timestamp&&(!prior||s.time>=prior.time));swaps.push(s);
 }
 // Verify observed neighboring block headers and chronological order; sparse ranges rely on the reviewed finalized RPC.
 const sorted=[...headers.values()].sort((x,y)=>x.number-y.number);
 for(let i=1;i<sorted.length;i++){
  const left=sorted[i-1]!,right=sorted[i]!;
  must(right.timestamp>=left.timestamp&&(right.number!==left.number+1||right.parentHash===left.hash));
 }
 const again=block(await read("eth_getBlockByNumber",[h(last),false]),last);
 must(again.hash===end.hash&&again.timestamp===end.timestamp&&again.parentHash===end.parentHash);
 const newFinal=block(await read("eth_getBlockByNumber",["finalized",false]));
 must(newFinal.number>=finalized.number&&newFinal.timestamp>=finalized.timestamp&&newFinal.timestamp<=now()&&
  (newFinal.number!==finalized.number||newFinal.hash===finalized.hash));
 await guard();const receivedAt=now();validateSpotAuthorization(a,receivedAt);
 return {identity:spotSourceIdentity(a.chainId,a.pool),chainId:a.chainId,pool:a.pool,termsEvidenceHash:a.termsEvidenceHash,poolEvidenceHash:a.poolEvidenceHash,first:start,last:end,finalized,receivedAt,swaps,...(metadataObservation?{metadataObservation}:{})};
}

export const HOUR=3600000;
export type SpotBar=Readonly<{identity:string;termsEvidenceHash:string;poolEvidenceHash:string;opensAt:number;closesAt:number;availableAt:number;
 open:string;high:string;low:string;close:string;volume:string;quoteVolume:string;trades:number;receipt:string;
 chainId:ChainId;pool:string;base:"WETH";quote:"USDC";basis:"finalized_pool_swap_average";executionAuthority:"NONE"}>;

/** Assemble complete hourly candle windows only; sparse trade buckets stay missing. */
export function hourlySpotBars(chunks:readonly Chunk[],from:number,to:number):{candles:SpotBar[];missing:number[]} {
 must(chunks.length>0&&chunks.length<=1024&&integer(from)&&integer(to)&&from%HOUR===0&&to%HOUR===0&&to>from&&to-from<=192*HOUR);
 const first=chunks[0]!,last=chunks.at(-1)!;
 must(first.first.timestamp<from&&last.last.timestamp>=to);
 const buckets=new Map<number,Swap[]>();
 let count=0;
 for(let i=0;i<chunks.length;i++){
  const c=chunks[i]!,prior=chunks[i-1];
  must(c.identity===first.identity&&c.pool===first.pool&&c.chainId===first.chainId&&c.identity===spotSourceIdentity(c.chainId,c.pool)&&digest.test(c.termsEvidenceHash)&&
   c.termsEvidenceHash===first.termsEvidenceHash&&digest.test(c.poolEvidenceHash)&&c.poolEvidenceHash===first.poolEvidenceHash&&integer(c.receivedAt)&&c.receivedAt>=c.finalized.timestamp&&
   c.first.number<=c.last.number&&c.last.number<=c.finalized.number&&c.first.timestamp<=c.last.timestamp&&c.last.timestamp<=c.finalized.timestamp&&
   (!prior||prior.last.number+1===c.first.number&&prior.last.hash===c.first.parentHash&&prior.last.timestamp<=c.first.timestamp));
  if(c.metadataObservation!==undefined){
   validateCurrentSpotMetadata(c.chainId,c.pool,c.metadataObservation,c.finalized,c.receivedAt);
  }
  must((c.metadataObservation===undefined)===(first.metadataObservation===undefined));
  count+=c.swaps.length;must(count<=100000);
  let previous:Swap|undefined;
  for(const s of c.swaps){
   must(integer(s.block)&&integer(s.logIndex)&&integer(s.time)&&s.block>=c.first.number&&s.block<=c.last.number&&
    s.time>=c.first.timestamp&&s.time<=c.last.timestamp&&(!previous||s.time>=previous.time&&(s.block>previous.block||s.block===previous.block&&s.logIndex>previous.logIndex))&&
    hash.test(s.blockHash)&&/^[1-9]\d{0,77}$/.test(s.baseAtoms)&&/^[1-9]\d{0,77}$/.test(s.quoteAtoms)&&decimal(s.price)>0n&&
    decimal(s.price)===round(BigInt(s.quoteAtoms)*10n**18n*SCALE,BigInt(s.baseAtoms)*10n**6n));
   previous=s;
   if(s.time<from||s.time>=to)continue;
   const t=Math.floor(s.time/HOUR)*HOUR,b=buckets.get(t)??[];
   b.push(s);buckets.set(t,b);
  }
 }
 // All source chunks must have been available before a candle can be declared complete.
 const availableAt=chunks.reduce((a,c)=>Math.max(a,c.receivedAt),0);
 const candles:SpotBar[]=[],missing:number[]=[];
 for(let t=from;t<to;t+=HOUR){
  const bucket=buckets.get(t);
  if(!bucket){missing.push(t);continue;}
  const trades=bucket,prices=trades.map(s=>decimal(s.price));
  let low=prices[0]!,high=low,base=0n,quote=0n;
  for(let i=0;i<trades.length;i++){const p=prices[i]!;if(p<low)low=p;if(p>high)high=p;const s=trades[i]!;base+=BigInt(s.baseAtoms);quote+=BigInt(s.quoteAtoms);}
  candles.push({identity:first.identity,termsEvidenceHash:first.termsEvidenceHash,poolEvidenceHash:first.poolEvidenceHash,opensAt:t,closesAt:t+HOUR,availableAt,
   open:trades[0]!.price,high:format(high),low:format(low),close:trades.at(-1)!.price,volume:format(base),quoteVolume:format(quote*10n**12n),trades:trades.length,
   receipt:sha([first.identity,first.poolEvidenceHash,first.termsEvidenceHash,t,...(first.metadataObservation?[chunks.map(c=>c.metadataObservation!.evidenceHash)]:[]),trades.map(s=>[s.blockHash,s.logIndex,s.price,s.baseAtoms,s.quoteAtoms])]),
   chainId:first.chainId,pool:first.pool,base:"WETH",quote:"USDC",basis:"finalized_pool_swap_average",executionAuthority:"NONE"});
 }
 return {candles,missing};
}
