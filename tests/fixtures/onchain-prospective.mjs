// Deterministic disposable-only proof fixtures. No external RPC, no real authorization.
import {createHash} from "node:crypto";
import {spotIdentity,spotSourceIdentity} from "../../src/marketData/onchain/uniswapV3.ts";
import {compoundProspectiveEvidence,prospectiveObservationDigest} from "../../src/marketData/onchain/prospectivePool.ts";
const sha=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
export const pool="0xd0b53d9277642d899df5c87a3966a349a798f224";
export const hash=n=>"0x"+BigInt(n).toString(16).padStart(64,"0");
export const header=(number,timestamp)=>({number,hash:hash(number),parentHash:hash(number-1),timestamp});
export const meta=(block,observedAt)=>({version:"pool-prospective.1",block,observedAt,evidenceHash:prospectiveObservationDigest(spotIdentity(8453),pool,block,observedAt)});
export function fixtureTerms(from,maxRequestsPer5m=100,maxRequestsPerDay=1000){
 const block=header(1,from-2000),observation=meta(block,from-1000),finalized=block,confirmedAt=from-500;
 const finalityEvidenceHash=sha(["pool-prospective.1",observation.evidenceHash,[block.number,block.hash,block.parentHash,block.timestamp],confirmedAt]);
 const poolProspective={version:"pool-prospective.1",observation,finalized,confirmedAt,finalityEvidenceHash,tokenProvenanceHash:"b".repeat(64)};
 return {chainId:8453,pool,identity:spotSourceIdentity(8453,pool),proofMode:"pool-prospective.1",poolProspective,
  termsEvidenceHash:"a".repeat(64),poolEvidenceHash:compoundProspectiveEvidence(spotIdentity(8453),pool,poolProspective),
  budgetEvidenceHash:"c".repeat(64),anchorEvidenceHash:finalityEvidenceHash,anchorBlock:block.number,anchorHash:block.hash,
  anchorAt:block.timestamp,startHour:from,endpoint:"base-publicnode-keyless.1",maxRequestsPer5m,maxRequestsPerDay,reviewedAt:from-250,
  automatedRead:true,derivedDisplay:true,internalRetention:true,authenticatedAudience:true,completenessReviewed:true};
}
export const initialCursor=t=>({nextBlock:t.anchorBlock+1,priorHash:t.anchorHash,priorAt:t.anchorAt,openHour:t.startHour,
 lastFinalized:t.poolProspective.finalized,lastMetadataEvidence:null,partial:null});
