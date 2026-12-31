// Prospective-only metadata proof. An initial current block must be observed and
// independently confirmed finalized; no pre-observation backfill is admitted.
import {createHash} from "node:crypto";
import {keccak_256} from "@noble/hashes/sha3.js";
import type {Block,ReadRpc} from "./uniswapV3.js";

export const prospectivePoolVersion="pool-prospective.1" as const;
const factory="0x33128a8fc17869897dce68ed026d694621f6fdfd";
const weth="0x4200000000000000000000000000000000000006";
const usdc="0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const initCodeHash="e34f199b19b2b4f47f68442619d555527d244f78a3297ea89325f843f87b8b54";
const fee=500;
const hash=/^0x[0-9a-f]{64}$/;
const digest=/^[0-9a-f]{64}$/;
const sha=(x:unknown)=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const keccak=(b:Buffer)=>Buffer.from(keccak_256(b));
const integer=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0;
function must(ok:unknown):asserts ok {if(!ok)throw Error("Unqualified prospective spot metadata");}
const obj=(v:unknown):Record<string,unknown>=>{must(v&&typeof v==="object"&&!Array.isArray(v));return v as Record<string,unknown>;};
const keys=(o:object,expected:readonly string[])=>JSON.stringify(Object.keys(o).sort())===JSON.stringify([...expected].sort());
const number=(v:unknown)=>{must(typeof v==="string"&&/^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(v)&&v.length<=16);const n=Number(BigInt(v));must(integer(n));return n;};
const quantity=(n:number)=>"0x"+n.toString(16);
const addr=(x:string)=>x.slice(2).padStart(64,"0");
const word=(n:number)=>n.toString(16).padStart(64,"0");
type BaseTerms=Readonly<{chainId:number;factory:string;baseToken:string;quoteToken:string;feeTier:number}>;

export function canonicalBasePool():string {
 // Keccak-256 is NOT NIST SHA3-256. Use the explicitly pinned portable
 // implementation, fail closed on a non-Ethereum digest; checked in CI.
 must(keccak(Buffer.alloc(0)).toString("hex")==="c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
 const salt=keccak(Buffer.from(addr(weth)+addr(usdc)+word(fee),"hex"));
 return "0x"+keccak(Buffer.concat([Buffer.from("ff"+factory.slice(2),"hex"),salt,Buffer.from(initCodeHash,"hex")])).subarray(12).toString("hex");
}
function market(m:BaseTerms,pool:string) {
 must(m.chainId===8453&&m.factory===factory&&m.baseToken===weth&&m.quoteToken===usdc&&m.feeTier===fee&&pool===canonicalBasePool());
}
function validateBlock(b:Block){
 must(b&&keys(b,["number","hash","parentHash","timestamp"])&&integer(b.number)&&b.number>0&&typeof b.hash==="string"&&hash.test(b.hash)&&
  typeof b.parentHash==="string"&&hash.test(b.parentHash)&&integer(b.timestamp)&&b.timestamp%1000===0);
}
function readBlock(raw:unknown):Block {
 const b=obj(raw),out={number:number(b.number),hash:b.hash,parentHash:b.parentHash,timestamp:number(b.timestamp)*1000};
 validateBlock(out as Block);return out as Block;
}
function same(a:Block,b:Block){return a.number===b.number&&a.hash===b.hash&&a.parentHash===b.parentHash&&a.timestamp===b.timestamp;}
const blockFacts=(b:Block)=>[b.number,b.hash,b.parentHash,b.timestamp];
export type ProspectivePoolObservation=Readonly<{
 version:typeof prospectivePoolVersion;block:Block;observedAt:number;evidenceHash:string;
}>;
export type ProspectivePoolAttestation=Readonly<{
 version:typeof prospectivePoolVersion;observation:ProspectivePoolObservation;finalized:Block;confirmedAt:number;
 finalityEvidenceHash:string;tokenProvenanceHash:string;
}>;
export function prospectiveObservationDigest(m:BaseTerms,pool:string,block:Block,observedAt:number){
 market(m,pool);validateBlock(block);
 must(integer(observedAt)&&observedAt>=block.timestamp&&observedAt-block.timestamp<120000);
 return sha([prospectivePoolVersion,m.chainId,factory,weth,usdc,fee,initCodeHash,pool,18,6,blockFacts(block),observedAt]);
}
export function validateProspectiveObservation(m:BaseTerms,pool:string,o:ProspectivePoolObservation){
 must(o&&keys(o,["version","block","observedAt","evidenceHash"])&&o.version===prospectivePoolVersion&&digest.test(o.evidenceHash)&&
  o.evidenceHash===prospectiveObservationDigest(m,pool,o.block,o.observedAt));
}
function finalityDigest(m:BaseTerms,pool:string,o:ProspectivePoolObservation,f:Block,confirmedAt:number){
 validateProspectiveObservation(m,pool,o);validateBlock(f);
 must(integer(confirmedAt)&&confirmedAt>=o.observedAt&&confirmedAt>=f.timestamp&&f.number>=o.block.number&&f.timestamp>=o.block.timestamp&&
  (f.number!==o.block.number||same(f,o.block)));
 return sha([prospectivePoolVersion,o.evidenceHash,blockFacts(f),confirmedAt]);
}
export function compoundProspectiveEvidence(m:BaseTerms,pool:string,a:ProspectivePoolAttestation) {
 must(a&&keys(a,["version","observation","finalized","confirmedAt","finalityEvidenceHash","tokenProvenanceHash"])&&a.version===prospectivePoolVersion&&
  digest.test(a.finalityEvidenceHash)&&digest.test(a.tokenProvenanceHash)&&
  a.finalityEvidenceHash===finalityDigest(m,pool,a.observation,a.finalized,a.confirmedAt));
 return sha([prospectivePoolVersion,a.observation.evidenceHash,a.finalityEvidenceHash,a.tokenProvenanceHash]);
}

/** Phase A: five current-only reads. The caller must have already verified chain
 * ID and bind read to the protected lease/authorization and quota. No fallback
 * from hash-pinned calls to the latest tag. This is NOT a finalized proof. */
export async function observeProspectivePool(m:BaseTerms,pool:string,read:ReadRpc,now=Date.now):Promise<ProspectivePoolObservation>{
 market(m,pool);
 const latest=readBlock(await read("eth_getBlockByNumber",["latest",false]));
 must(latest.timestamp<=now()&&now()-latest.timestamp<120000);
 const at={blockHash:latest.hash,requireCanonical:true};
 const mapping=await read("eth_call",[{to:factory,data:"0x1698ee82"+addr(weth)+addr(usdc)+word(fee)},at]);
 must(mapping==="0x"+addr(pool));
 must(await read("eth_call",[{to:weth,data:"0x313ce567"},at])==="0x"+word(18));
 must(await read("eth_call",[{to:usdc,data:"0x313ce567"},at])==="0x"+word(6));
 const again=readBlock(await read("eth_getBlockByNumber",[quantity(latest.number),false]));
 must(same(latest,again));
 const observedAt=now();
 return {version:prospectivePoolVersion,block:latest,observedAt,evidenceHash:prospectiveObservationDigest(m,pool,latest,observedAt)};
}

/** Phase B: only when an independently authorized reviewer checks a recent
 * observation after finality. Two reads, no wait/poll/retry or alternative host.
 * A supplied digest is never itself considered proof that a provider read ran. */
export async function confirmProspectivePool(m:BaseTerms,pool:string,o:ProspectivePoolObservation,tokenProvenanceHash:string,read:ReadRpc,now=Date.now):Promise<ProspectivePoolAttestation>{
 validateProspectiveObservation(m,pool,o);must(digest.test(tokenProvenanceHash)&&o.observedAt<=now());
 const finalized=readBlock(await read("eth_getBlockByNumber",["finalized",false]));
 must(finalized.timestamp<=now()&&finalized.number>=o.block.number&&finalized.timestamp>=o.block.timestamp);
 const exact=readBlock(await read("eth_getBlockByNumber",[quantity(o.block.number),false]));must(same(exact,o.block));
 const confirmedAt=now();
 return {version:prospectivePoolVersion,observation:o,finalized,confirmedAt,
  finalityEvidenceHash:finalityDigest(m,pool,o,finalized,confirmedAt),tokenProvenanceHash};
}

/** Source admission guard. The protected store initializes cursor at the exact
 * confirmed observation block and carries its prior hash through every lease.
 * Subsequent claims need not query the increasingly old observation header. */
export function verifyProspectiveRange(m:BaseTerms,pool:string,a:ProspectivePoolAttestation,poolEvidenceHash:string,
 first:Block,finalized:Block,expectedParentHash:string|undefined,now:number){
 must(compoundProspectiveEvidence(m,pool,a)===poolEvidenceHash&&a.confirmedAt<=now&&first.number>a.observation.block.number&&
  first.timestamp>=a.observation.block.timestamp&&typeof expectedParentHash==="string"&&hash.test(expectedParentHash)&&
  first.parentHash===expectedParentHash&&finalized.number>=a.finalized.number&&finalized.timestamp>=a.finalized.timestamp&&
  (finalized.number!==a.finalized.number||same(finalized,a.finalized)));
 if(first.number===a.observation.block.number+1)must(expectedParentHash===a.observation.block.hash);
}
