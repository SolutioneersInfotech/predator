import {createHash} from "node:crypto";
import {catalogue,type Listed} from "../../marketData/public/catalogue.js";
import {listing,object,readJSON} from "../../marketData/delta/wire.js";
import {decimal,format,SCALE} from "../../quantitative/decimal.js";
import {qualifyDeltaLinear,type LinearProof} from "./linear.js";
import {model,qualify,type Terms} from "./model.js";

const hour=3_600_000,day=24*hour,metadataTtl=180_000;
const env="india-testnet" as const,origin="https://cdn-ind.testnet.deltaex.org";
const hashPattern=/^(?!0{64}$)[a-f0-9]{64}$/,symbolPattern=/^[A-Z0-9][A-Z0-9_-]{0,63}$/,idPattern=/^[1-9]\d{0,13}$/;
export const grantPlanVersion="tradeastra-intelligence-grant-plan.1";
// One group, 1h, two expired-lease claims per cut, <=12 catalogue pages,
// one indices request, one detail and one history request per claim.
// A rolling day can overlap 25 cuts; a rolling 5m can overlap adjacent cuts.
export const broadScannerBudget=Object.freeze({requestsPerRollingDay:750,requestsPerRollingFiveMinutes:60,weightedPerRollingFiveMinutes:172});
const digest=(v:Buffer|string)=>createHash("sha256").update(v).digest("hex");
export class BlockedGrantPlan extends Error {
 constructor(readonly reason:string){super(reason);}
}
function must(condition:unknown,reason:string):asserts condition{
 if(!condition)throw new BlockedGrantPlan(reason);
}
function record(v:unknown,keys:readonly string[],reason:string){
 must(v!==null&&typeof v==="object"&&!Array.isArray(v),reason);
 const r=v as Record<string,unknown>;
 must(Object.keys(r).length===keys.length&&keys.every(k=>Object.hasOwn(r,k)),reason);
 return r;
}
function text(v:unknown,pattern:RegExp,reason:string):string{
 must(typeof v==="string"&&pattern.test(v),reason);return v;
}
function epoch(v:unknown,reason:string){
 const raw=text(v,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,reason);
 const t=Date.parse(raw);must(Number.isSafeInteger(t)&&t>0&&new Date(t).toISOString()===raw,reason);return t;
}
function exactDecimal(v:unknown,reason:string){
 const s=text(v,/^(?:0|[1-9]\d{0,19})(?:\.\d{1,18})?$/,reason);
 try{return decimal(s);}catch{throw new BlockedGrantPlan(reason);}
}
function safeInt(v:unknown,lo:number,hi:number,reason:string):number{
 must(typeof v==="number"&&Number.isSafeInteger(v)&&v>=lo&&v<=hi,reason);return v;
}
const identifier=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const rights=["strategyUse","derivedDisplay","permanentRetention","allAuthenticated","metadataUse","linearPayoff",
 "catalogueMetadataUse","shortCacheUse","aggregateHistoryDisplay","retentionAfterExpiry","noRawRedistribution","otherProviderTrafficReviewed",
 "territoryAllAuthenticatedReviewed","attributionReviewed"] as const;
type Inputs={approval:Buffer;metadata:Buffer;cataloguePage:Buffer;detail:Buffer;cost:Buffer};
type Metadata={symbol:string;venueId:string;catalogueAt:number;detailAt:number;catalogueHash:string;detailHash:string};
const ceil=(n:bigint,d:bigint)=>(n+d-1n)/d;
// JSON.parse accepts repeated object keys. Once grammar is validated, scan
// string tokens and object boundaries so conflicting evidence cannot be
// silently overwritten. Escaped keys are compared by their decoded text.
function rejectDuplicateKeys(source:string,reason:string){
 const stack:Set<string>[]=[];
 for(let i=0;i<source.length;i++){
  const c=source[i];
  if(c==="{"){stack.push(new Set());must(stack.length<=64,reason);}
  else if(c==="}")stack.pop();
  else if(c==='"'){
   const start=i++;while(i<source.length&&source[i]!=='"'){if(source[i]==="\\")i++;i++;}
   let tail=i+1;while(tail<source.length&&/\s/.test(source[tail]!))tail++;
   if(source[tail]===":"){
    const key=JSON.parse(source.slice(start,i+1)) as string,set=stack.at(-1);
    must(set&&!set.has(key),reason);set.add(key);
   }
  }
 }
}
function evidenceJSON(bytes:Buffer,limit:number,reason:string){
 must(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=limit,reason);
 try{const source=bytes.toString("utf8"),value=JSON.parse(source) as unknown;rejectDuplicateKeys(source,reason);return value;}catch{throw new BlockedGrantPlan(reason);}
}
function response(bytes:Buffer,reason:string){
 must(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=4*1024*1024,reason);
 try{
  const source=bytes.toString("utf8"),raw=object(readJSON(source));rejectDuplicateKeys(source,reason);
  must(raw.success===true&&Object.hasOwn(raw,"result"),reason);return raw.result;
 }catch{throw new BlockedGrantPlan(reason);}
}
function checkURL(u:unknown,path:string,reason:string){
 try{
  must(typeof u==="string"&&u.length<=2048,reason);const parsed=new URL(u);
  must(parsed.origin===origin&&parsed.pathname===path&&!parsed.username&&!parsed.password&&!parsed.hash,reason);
  return parsed;
 }catch{throw new BlockedGrantPlan(reason);}
}
// Pure normalization of *provided* raw authorized detail bytes. The existing
// strict v1 qualifier remains the authority; absolutely no synthesized flags.
export function normalizeDirectDeltaEvidence(detail:Buffer,symbol:string,venueId:string):{product:Listed;proof:LinearProof}{
 try{
  text(symbol,symbolPattern,"invalid_product_identity");text(venueId,idPattern,"invalid_product_identity");
  const raw=object(response(detail,"invalid_detail_evidence"));
  must(raw.symbol===symbol&&raw.id===venueId,"product_identity_mismatch");
  const product=catalogue([listing(raw,env,"products")]).entries[0]!;
  const proof=qualifyDeltaLinear(product,raw);
  must(product.historyEligible&&product.executionEligible===false,"unqualified_product");
  return {product,proof};
 }catch(error){if(error instanceof BlockedGrantPlan)throw error;throw new BlockedGrantPlan("unqualified_linear_metadata");}
}
function metadata(m:unknown,cataloguePage:Buffer,detail:Buffer,symbol:string,venueId:string,now:number):Metadata{
 const reason="invalid_metadata_attestation";
 const r=record(m,["schema","environment","symbol","venueId","catalogueAt","detailAt","catalogueURL","detailURL","catalogueHash","detailHash"],reason);
 must(r.schema==="tradeastra-intelligence-metadata.1"&&r.environment===env&&r.symbol===symbol&&r.venueId===venueId,reason);
 const catAt=epoch(r.catalogueAt,reason),detailAt=epoch(r.detailAt,reason);
 must(catAt<=now&&detailAt<=now&&catAt<=detailAt&&catAt+metadataTtl>now&&detailAt+metadataTtl>now,"metadata_stale");
 const catURL=checkURL(r.catalogueURL,"/v2/products",reason);
 const param=catURL.searchParams;
 must(param.get("page_size")==="100"&&param.get("states")==="live"&&param.get("contract_types")==="spot,perpetual_futures,futures"&&
  [...param.keys()].every(k=>["page_size","states","contract_types","after"].includes(k))&&
  new Set(param.keys()).size===[...param.keys()].length&&(!param.has("after")||!!param.get("after")&&param.get("after")!.length<=1024),reason);
 const detailURL=checkURL(r.detailURL,"/v2/products/"+symbol,reason);must(!detailURL.search,reason);
 const catalogueHash=text(r.catalogueHash,hashPattern,reason),detailHash=text(r.detailHash,hashPattern,reason);
 must(catalogueHash===digest(cataloguePage)&&detailHash===digest(detail),"metadata_digest_mismatch");
 return {symbol,venueId,catalogueAt:catAt,detailAt,catalogueHash,detailHash};
}
// Match the current worker's catalogue normalization exactly. One page only
// cannot establish uniqueness across all pages; runtime still requalifies.
function catalogueEvidence(bytes:Buffer,symbol:string,venueId:string){
 try{
  const rows=response(bytes,"invalid_catalogue_evidence");
  must(Array.isArray(rows)&&rows.length<=100,"invalid_catalogue_evidence");
  const rawMatches=rows.map(object).filter(e=>e.symbol===symbol||e.id===venueId);
  must(rawMatches.length===1,"catalogue_identity_mismatch");
  const entries=catalogue(rows.map(row=>listing(row,env,"products"))).entries;
  const matches=entries.filter(e=>e.symbol===symbol||e.venueId===venueId);
  must(matches.length===1&&matches[0]!.symbol===symbol&&matches[0]!.venueId===venueId,"catalogue_identity_mismatch");
  return matches[0]!;
 }catch(error){if(error instanceof BlockedGrantPlan)throw error;throw new BlockedGrantPlan("invalid_catalogue_evidence");}
}
export function validateGrantPlan(inputs:Inputs,now:number){
 must(Number.isSafeInteger(now)&&now>0,"invalid_clock");
 const approval=record(evidenceJSON(inputs.approval,64*1024,"invalid_approval_attestation"),
 ["schema","provider","environment","target","application","licensee","approvalReference","approvalEvidenceHash","reviewerReference","reviewedAt","validFrom","validUntil","symbol","venueId","resolution","rights","budget","maxHistoryBarsPerRequest","approvedHost","approvedEndpointPaths","approvedDataBasis"],"invalid_approval_attestation");
 must(approval.schema==="tradeastra-intelligence-approval-attestation.1"&&approval.provider==="delta-india"&&approval.environment===env&&
  approval.target==="testing"&&approval.application==="TradeAstra"&&approval.resolution==="1h","unsupported_approval_scope");
 must(approval.licensee==="Solutioneers Infotech Pvt. Ltd."||approval.licensee==="Solutioneers Infotech Private Limited","invalid_licensee");
 text(approval.approvalReference,identifier,"invalid_approval_reference");
 text(approval.reviewerReference,identifier,"invalid_reviewer_reference");
 const approvalEvidenceHash=text(approval.approvalEvidenceHash,hashPattern,"invalid_approval_evidence");
 const reviewedAt=epoch(approval.reviewedAt,"invalid_review_time"),validFrom=epoch(approval.validFrom,"invalid_approval_dates"),validUntil=epoch(approval.validUntil,"invalid_approval_dates");
 const reviewUntil=reviewedAt+30*day;
 must(reviewedAt<=now&&reviewUntil>now&&validFrom<=now&&validUntil>now&&validUntil>validFrom,"approval_not_current");
 const symbol=text(approval.symbol,symbolPattern,"invalid_approved_symbol"),venueId=text(approval.venueId,idPattern,"invalid_approved_venue_id");
 const approvedPaths=approval.approvedEndpointPaths;
 const paths=["/v2/products","/v2/indices","/v2/products/"+venueId,"/v2/products/"+symbol,"/v2/history/candles"];
 must(approval.approvedHost===origin&&approval.approvedDataBasis==="traded_closed_candles"&&Array.isArray(approvedPaths)&&
  approvedPaths.length===paths.length&&paths.every(path=>approvedPaths.includes(path)),"unsupported_endpoint_scope");
 const permissions=record(approval.rights,rights,"missing_approved_rights");
 must(rights.every(k=>permissions[k]===true),"missing_approved_rights");
 must(safeInt(approval.maxHistoryBarsPerRequest,192,1000000,"insufficient_history_permission")>=192,"insufficient_history_permission");
 const budget=record(approval.budget,[...Object.keys(broadScannerBudget),"allocationEvidenceHash"],"invalid_budget_attestation");
 text(budget.allocationEvidenceHash,hashPattern,"invalid_budget_evidence");
 for(const key of Object.keys(broadScannerBudget) as (keyof typeof broadScannerBudget)[]){
  must(safeInt(budget[key],1,1000000000,"invalid_budget_attestation")>=broadScannerBudget[key],"current_scanner_budget_exceeds_approval");
 }
 const exact=metadata(evidenceJSON(inputs.metadata,64*1024,"invalid_metadata_attestation"),inputs.cataloguePage,inputs.detail,symbol,venueId,now);
 const listed=catalogueEvidence(inputs.cataloguePage,symbol,venueId);
 const {product,proof}=normalizeDirectDeltaEvidence(inputs.detail,symbol,venueId);
 must(listed.instrumentKey===product.instrumentKey&&listed.revision===product.revision,"catalogue_detail_revision_mismatch");
 const cost=record(evidenceJSON(inputs.cost,64*1024,"invalid_cost_attestation"),
 ["schema","environment","symbol","venueId","productRevision","reviewerReference","reviewedAt","feeEvidenceHash","fundingEvidenceHash","priceBoundsEvidenceHash","minPrice","maxPrice","maxFundingMarkUSD","maxTakerFeeRateInclTax","maxFundingAbsRate","minFundingIntervalSeconds","researchEquityUSD","maxLots"],"invalid_cost_attestation");
 must(cost.schema==="tradeastra-intelligence-cost.1"&&cost.environment===env&&cost.symbol===symbol&&cost.venueId===venueId&&cost.productRevision===product.revision,
  "cost_scope_mismatch");
 text(cost.reviewerReference,identifier,"invalid_cost_reviewer");
 for(const k of ["feeEvidenceHash","fundingEvidenceHash","priceBoundsEvidenceHash"])text(cost[k],hashPattern,"invalid_cost_evidence");
 const costAt=epoch(cost.reviewedAt,"invalid_cost_review");must(costAt<=now&&now-costAt<day,"cost_evidence_stale");
 const lo=exactDecimal(cost.minPrice,"invalid_price_bounds"),hi=exactDecimal(cost.maxPrice,"invalid_price_bounds"),mark=exactDecimal(cost.maxFundingMarkUSD,"invalid_price_bounds"),
  rate=exactDecimal(cost.maxTakerFeeRateInclTax,"invalid_fee_bound"),fundingRate=exactDecimal(cost.maxFundingAbsRate,"invalid_funding_bound"),
  equity=exactDecimal(cost.researchEquityUSD,"invalid_research_equity");
 must(lo>0n&&hi>lo&&mark>=hi&&equity>0n&&rate>0n&&rate<=SCALE&&fundingRate>0n&&fundingRate<=SCALE,"unqualified_cost_bounds");
 const minFunding=safeInt(cost.minFundingIntervalSeconds,60,86400,"invalid_funding_interval"),maxLots=safeInt(cost.maxLots,1,10000,"invalid_research_lots");
 const point=decimal(proof.lotStep)*decimal(proof.multiplier);
 must(point>0n,"unqualified_contract_point");
 // Exact rational arithmetic: point is in scale^2, price and rate in
 // scale respectively; convert result back to USD scale rounding up.
 const sideFee=ceil(point*hi*rate,SCALE**3n);
 const maxEvents=Math.ceil(5*3600/minFunding)+1; // conservative endpoint/gap buffer
 const fullFunding=BigInt(maxEvents)*ceil(point*mark*fundingRate,SCALE**3n);
 // Current model charges this ceiling twice; include full funding in each
 // side deliberately, making the hypothetical bound conservative.
 let feeCeiling:string;try{feeCeiling=format(sideFee+fullFunding);}catch{throw new BlockedGrantPlan("cost_bound_overflow");}
 // Running this offline tool does not renew the human approval review.
 const candidateUntil=Math.min(validUntil,reviewUntil);
 const terms:Terms={provider:"delta-india",environment:env,instrumentKey:product.instrumentKey,revision:product.revision,
  resolution:"1h",reference:"sha256:"+approvalEvidenceHash,strategyUse:true,derivedDisplay:true,permanentRetention:true,
  allAuthenticated:true,metadataUse:true,linearPayoff:true,linearTermsHash:proof.evidence,minPrice:format(lo),maxPrice:format(hi),
  researchEquityUSD:format(equity),feeCeilingPerLot:feeCeiling,maxLots,costEvidence:"sha256:"+digest(inputs.cost)};
 try{qualify(terms,candidateUntil,now);}catch{throw new BlockedGrantPlan("candidate_qualification_failed");}
 const sanitized={planVersion:grantPlanVersion,model,source:{provider:"delta-india",environment:env,symbol,venueId,resolution:"1h"},
  status:"dry_run_only",enabled:false,executionAuthority:"NONE",documentaryAuthorizationVerifiedByTool:false,runtimeActivationVerified:false,
  planExpiresAt:new Date(Math.min(exact.catalogueAt+metadataTtl,exact.detailAt+metadataTtl,costAt+day,candidateUntil)).toISOString(),
  candidateValidFrom:new Date(now).toISOString(),candidateValidUntil:new Date(candidateUntil).toISOString(),
  evidence:{approvalAttestationHash:digest(inputs.approval),approvalEvidenceHash,metadataAttestationHash:digest(inputs.metadata),
   catalogueHash:exact.catalogueHash,detailHash:exact.detailHash,costAttestationHash:digest(inputs.cost)},
  budget:{minimumAllocationForCurrentBroadWorker:broadScannerBudget,reviewedAllocation:{requestsPerRollingDay:budget.requestsPerRollingDay,
   requestsPerRollingFiveMinutes:budget.requestsPerRollingFiveMinutes,weightedPerRollingFiveMinutes:budget.weightedPerRollingFiveMinutes,allocationEvidenceHash:budget.allocationEvidenceHash},
   approvalSpecificLimitEnforcedByWorker:false,preflightAndOtherTrafficExcluded:true},
  terms};
 return {...sanitized,planHash:digest(JSON.stringify(sanitized))};
}
