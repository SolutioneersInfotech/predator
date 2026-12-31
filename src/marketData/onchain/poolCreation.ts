// Explicit alternative source qualification for a canonical finalized PoolCreated event.
// No latest-state fallback for the original pinned-state qualifier.
import {createHash} from "node:crypto";
import type {Block,ReadRpc} from "./uniswapV3.js";

export const POOL_CREATED_TOPIC="0x783cca1c0412dd0d695e784568c96da2e9c22ff989357a2e8b1d9b2b4e6b7118";
export const poolCreationVersion="pool-created.1" as const;
export const poolCreationLogVersion="pool-created-log.1" as const;
const sha=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const hash=/^0x[0-9a-f]{64}$/;
const digest=/^[0-9a-f]{64}$/;
const address=/^0x[0-9a-f]{40}$/;
function must(ok:unknown):asserts ok {if(!ok)throw Error("Unqualified canonical pool creation");}
const integer=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
const quantity=(n:number)=>"0x"+n.toString(16);
const word=(n:number)=>n.toString(16).padStart(64,"0");
const addressWord=(a:string)=>a.slice(2).padStart(64,"0");
const obj=(v:unknown):Record<string,unknown>=>{must(v&&typeof v==="object"&&!Array.isArray(v));return v as Record<string,unknown>;};
const number=(v:unknown)=>{must(typeof v==="string"&&/^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(v)&&v.length<=16);const n=Number(BigInt(v));must(integer(n));return n;};

// This metadata proof is only admitted for the Base WETH/native USDC 500 pool.
// The caller may not substitute a contract, fee tier or event selector.
type BaseTerms=Readonly<{chainId:number;factory:string;baseToken:string;quoteToken:string;feeTier:number}>;
const officialFactory="0x33128a8fc17869897dce68ed026d694621f6fdfd";
const officialWeth="0x4200000000000000000000000000000000000006";
const officialUsdc="0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const tickSpacing=10;
export type PoolCreatedAttestation=Readonly<{
 version:typeof poolCreationVersion|typeof poolCreationLogVersion;creationBlock:number;creationTimestamp:number;creationHash:string;
 transactionHash:string;transactionIndex:number;logIndex:number;creationEvidenceHash:string;tokenProvenanceHash:string;
}>;
function validateMarket(m:BaseTerms,pool:string){
 must(m.chainId===8453&&m.factory===officialFactory&&m.baseToken===officialWeth&&m.quoteToken===officialUsdc&&m.feeTier===500&&
  typeof pool==="string"&&address.test(pool)&&pool!=="0x"+"0".repeat(40));
}
const attestationFields=["version","creationBlock","creationTimestamp","creationHash","transactionHash","transactionIndex","logIndex","creationEvidenceHash","tokenProvenanceHash"].sort();
export function poolCreationEventDigest(m:BaseTerms,pool:string,a:Omit<PoolCreatedAttestation,"creationEvidenceHash"|"tokenProvenanceHash">):string {
 validateMarket(m,pool);
 must((a.version===poolCreationVersion||a.version===poolCreationLogVersion)&&integer(a.creationBlock)&&a.creationBlock>0&&integer(a.creationTimestamp)&&a.creationTimestamp%1000===0&&
  hash.test(a.creationHash)&&hash.test(a.transactionHash)&&integer(a.transactionIndex)&&integer(a.logIndex));
 return sha([a.version,m.chainId,m.factory,m.baseToken,m.quoteToken,m.feeTier,tickSpacing,pool,
  a.creationBlock,a.creationTimestamp,a.creationHash,a.transactionHash,a.transactionIndex,a.logIndex]);
}
export function compoundPoolEvidence(m:BaseTerms,pool:string,a:PoolCreatedAttestation):string {
 must(a&&JSON.stringify(Object.keys(a).sort())===JSON.stringify(attestationFields)&&digest.test(a.creationEvidenceHash)&&digest.test(a.tokenProvenanceHash)&&
  a.creationEvidenceHash===poolCreationEventDigest(m,pool,a));
 return sha([a.version,a.creationEvidenceHash,a.tokenProvenanceHash]);
}

function exactLog(raw:unknown,m:BaseTerms,pool:string,a:PoolCreatedAttestation){
 const l=obj(raw);
 const topics=[POOL_CREATED_TOPIC,"0x"+addressWord(m.baseToken),"0x"+addressWord(m.quoteToken),"0x"+word(m.feeTier)];
 // Exact ABI encoding: int24 positive tick spacing then left-padded pool address.
 const data="0x"+word(tickSpacing)+addressWord(pool);
 must(l.address===m.factory&&l.removed===false&&Array.isArray(l.topics)&&JSON.stringify(l.topics)===JSON.stringify(topics)&&l.data===data&&
  number(l.blockNumber)===a.creationBlock&&l.blockHash===a.creationHash&&l.transactionHash===a.transactionHash&&
  number(l.transactionIndex)===a.transactionIndex&&number(l.logIndex)===a.logIndex);
 return topics;
}

/** Two or three bounded reads of a single explicitly reviewed historical creation block.
 *  The parent caller guards and budgets each call. The explicitly selected event-only
 *  qualifier also verifies the event transaction index against the block's complete
 *  transaction hash list. The receipt qualifier additionally checks receipt inclusion.
 *  Neither qualifier is a trustless cryptographic proof of RPC honesty.
 */
export async function verifyPoolCreation(m:BaseTerms,pool:string,a:PoolCreatedAttestation,poolEvidenceHash:string,
 first:Block,finalized:Block,read:ReadRpc):Promise<void>{
 must(compoundPoolEvidence(m,pool,a)===poolEvidenceHash&&a.creationBlock<first.number&&a.creationTimestamp<=first.timestamp&&
  first.number<=finalized.number&&a.creationTimestamp<=finalized.timestamp);
 const header=obj(await read("eth_getBlockByNumber",[quantity(a.creationBlock),false]));
 must(number(header.number)===a.creationBlock&&header.hash===a.creationHash&&number(header.timestamp)*1000===a.creationTimestamp&&
  typeof header.parentHash==="string"&&hash.test(header.parentHash));
 const logs=await read("eth_getLogs",[{address:m.factory,topics:[POOL_CREATED_TOPIC,"0x"+addressWord(m.baseToken),"0x"+addressWord(m.quoteToken),"0x"+word(m.feeTier)],
  fromBlock:quantity(a.creationBlock),toBlock:quantity(a.creationBlock)}]);
 must(Array.isArray(logs)&&logs.length===1);
 exactLog(logs[0],m,pool,a);
 if(a.version===poolCreationLogVersion){
  // Standard eth_getBlockByNumber(false) returns the transaction hashes, not
  // receipts. Bind event transaction position to that canonical block list.
  must(Array.isArray(header.transactions)&&header.transactions.length>0&&header.transactions.length<=20000&&
   header.transactions.every(t=>typeof t==="string"&&hash.test(t))&&
   new Set(header.transactions).size===header.transactions.length&&header.transactions[a.transactionIndex]===a.transactionHash);
  return;
 }
 const receipt=obj(await read("eth_getTransactionReceipt",[a.transactionHash]));
 must(receipt.transactionHash===a.transactionHash&&receipt.blockHash===a.creationHash&&number(receipt.blockNumber)===a.creationBlock&&
  number(receipt.transactionIndex)===a.transactionIndex&&receipt.status==="0x1"&&Array.isArray(receipt.logs)&&receipt.logs.length<=10000);
 const matches=receipt.logs.filter(l=>number(obj(l).logIndex)===a.logIndex);
 must(matches.length===1);exactLog(matches[0],m,pool,a);
}
