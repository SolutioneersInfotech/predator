import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtempSync,writeFileSync,chmodSync,symlinkSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {validateGrantPlan,normalizeDirectDeltaEvidence,broadScannerBudget,BlockedGrantPlan} from "../src/picks/intelligence/grantPlan.ts";
const hash=x=>createHash("sha256").update(x).digest("hex");
const buf=x=>Buffer.from(JSON.stringify(x));
const day=86400000,now=Date.UTC(2026,5,30,12),iso=x=>new Date(x).toISOString();
const env="india-testnet",symbol="BTCUSD",venueId="9990001";
const RIGHTS=["strategyUse","derivedDisplay","permanentRetention","allAuthenticated","metadataUse","linearPayoff","catalogueMetadataUse","shortCacheUse","aggregateHistoryDisplay","retentionAfterExpiry","noRawRedistribution","otherProviderTrafficReviewed","territoryAllAuthenticatedReviewed","attributionReviewed"];
// All values below are deliberately artificial offline test fixtures,
// never a provider approval, live response or usable operator candidate.
function fixture(at=now){
 const raw={id:Number(venueId),symbol,state:"live",contract_type:"perpetual_futures",notional_type:"vanilla",is_inverse:false,is_quanto:false,
  contract_unit_currency:"BTC",underlying_asset:{symbol:"BTC"},quoting_asset:{symbol:"USD"},settling_asset:{symbol:"USD"},
  tick_size:"0.5",contract_value:"0.001",lot_size:1};
 const cataloguePage=buf({success:true,result:[raw]}),detail=buf({success:true,result:raw});
 const proof=normalizeDirectDeltaEvidence(detail,symbol,venueId);
 const approval={schema:"tradeastra-intelligence-approval-attestation.1",provider:"delta-india",environment:env,target:"testing",application:"TradeAstra",
  licensee:"Solutioneers Infotech Pvt. Ltd.",approvalReference:"disposable-fixture",approvalEvidenceHash:hash("mock-not-an-approval"),
  reviewerReference:"disposable-reviewer",reviewedAt:iso(at-1000),validFrom:iso(at-day),validUntil:iso(at+60*day),symbol,venueId,resolution:"1h",
  rights:Object.fromEntries(RIGHTS.map(x=>[x,true])),budget:{...broadScannerBudget,allocationEvidenceHash:hash("mock-budget")},maxHistoryBarsPerRequest:192,
  approvedHost:"https://cdn-ind.testnet.deltaex.org",approvedEndpointPaths:["/v2/products","/v2/indices","/v2/products/"+venueId,"/v2/products/"+symbol,"/v2/history/candles"],approvedDataBasis:"traded_closed_candles"};
 const metadata={schema:"tradeastra-intelligence-metadata.1",environment:env,symbol,venueId,catalogueAt:iso(at-2000),detailAt:iso(at-1000),
  catalogueURL:"https://cdn-ind.testnet.deltaex.org/v2/products?page_size=100&states=live&contract_types=spot%2Cperpetual_futures%2Cfutures",
  detailURL:"https://cdn-ind.testnet.deltaex.org/v2/products/BTCUSD",catalogueHash:hash(cataloguePage),detailHash:hash(detail)};
 const cost={schema:"tradeastra-intelligence-cost.1",environment:env,symbol,venueId,productRevision:proof.product.revision,
  reviewerReference:"mock-cost-review",reviewedAt:iso(at-1000),feeEvidenceHash:hash("mock-fee"),fundingEvidenceHash:hash("mock-funding"),
  priceBoundsEvidenceHash:hash("mock-price"),minPrice:"1",maxPrice:"100000",maxFundingMarkUSD:"120000",
  maxTakerFeeRateInclTax:"0.0006",maxFundingAbsRate:"0.001",minFundingIntervalSeconds:28800,researchEquityUSD:"1000",maxLots:1};
 return {raw,approval,metadata,cost,cataloguePage,detail,proof};
}
function inputs(f,patch={}){
 return {approval:buf(f.approval),metadata:buf(f.metadata),cost:buf(f.cost),cataloguePage:f.cataloguePage,detail:f.detail,...patch};
}
function denied(f,reason,patch={}){assert.throws(()=>validateGrantPlan(inputs(f,patch),now),e=>e instanceof BlockedGrantPlan&&e.reason===reason);}
test("offline valid reviewed fixture produces disabled scoped plan, no external auth or runtime assertion, exact costs and hashes",()=>{
 const f=fixture(),previous=globalThis.fetch;globalThis.fetch=()=>{assert.fail("offline validator made a request");};
 try{
  const p=validateGrantPlan(inputs(f),now);
  assert.equal(p.status,"dry_run_only");assert.equal(p.enabled,false);assert.equal(p.executionAuthority,"NONE");
  assert.equal(p.documentaryAuthorizationVerifiedByTool,false);assert.equal(p.runtimeActivationVerified,false);
  assert.equal(p.terms.feeCeilingPerLot,"0.3");assert.equal(p.terms.reference,"sha256:"+f.approval.approvalEvidenceHash);
  assert.equal(p.terms.linearTermsHash,f.proof.proof.evidence);assert.equal(p.terms.instrumentKey,f.proof.product.instrumentKey);
  assert.equal(p.terms.revision,f.proof.product.revision);assert.equal(p.terms.resolution,"1h");
  assert.equal(p.candidateValidUntil,iso(now-1000+30*day));assert.equal(p.planExpiresAt,iso(now+178000));
  assert.deepEqual(p.budget.minimumAllocationForCurrentBroadWorker,broadScannerBudget);assert.equal(p.budget.approvalSpecificLimitEnforcedByWorker,false);
  assert.equal(validateGrantPlan(inputs(f),now).planHash,p.planHash);
  assert.doesNotMatch(JSON.stringify(p),/disposable-fixture|disposable-reviewer|mock-cost-review|catalogueURL|detailURL|licensee/);
 }finally{globalThis.fetch=previous;}
});
test("authorization explicitly fails for missing/false rights, wrong licensee/environment/audience/timeframe, expiry and narrow budgets",()=>{
 for(const k of RIGHTS){const f=fixture();f.approval.rights[k]=false;denied(f,"missing_approved_rights");}
 const missing=fixture();delete missing.approval.rights.derivedDisplay;denied(missing,"missing_approved_rights");
 for(const [key,val,reason] of [["licensee","Unrelated company","invalid_licensee"],["environment","india-production","unsupported_approval_scope"],
  ["target","production","unsupported_approval_scope"],["resolution","5m","unsupported_approval_scope"],
  ["validUntil",iso(now-1),"approval_not_current"],["validFrom",iso(now+1),"approval_not_current"],["reviewedAt",iso(now-31*day),"approval_not_current"],
  ["approvalEvidenceHash","0".repeat(64),"invalid_approval_evidence"],["maxHistoryBarsPerRequest",191,"insufficient_history_permission"],
  ["approvedHost","https://api.india.delta.exchange","unsupported_endpoint_scope"],["approvedEndpointPaths",["/v2/products/BTCUSD"],"unsupported_endpoint_scope"],["approvedDataBasis","mark","unsupported_endpoint_scope"]]){
  const f=fixture();f.approval[key]=val;denied(f,reason);
 }
 for(const [k,n] of Object.entries(broadScannerBudget)){const f=fixture();f.approval.budget[k]=n-1;denied(f,"current_scanner_budget_exceeds_approval");}
 const f=fixture();f.approval.extra=true;denied(f,"invalid_approval_attestation");
 const g=fixture();denied(g,"invalid_approval_attestation",{approval:Buffer.from(JSON.stringify(g.approval).replace('"derivedDisplay":true','"derivedDisplay":false,"derivedDisplay":true'))});
});
test("candidate expiry is anchored to the human review, not a new validator run",()=>{
 const old=fixture();old.approval.reviewedAt=iso(now-29*day);
 const result=validateGrantPlan(inputs(old),now);assert.equal(result.candidateValidUntil,iso(now+day));
 assert.equal(result.planExpiresAt,iso(now+178000));
 const nearlyEnded=fixture();nearlyEnded.approval.reviewedAt=iso(now-30*day+1);
 const near=validateGrantPlan(inputs(nearlyEnded),now);assert.equal(near.candidateValidUntil,iso(now+1));assert.equal(near.planExpiresAt,iso(now+1));
 const ended=fixture();ended.approval.reviewedAt=iso(now-30*day);denied(ended,"approval_not_current");
 const short=fixture();short.approval.reviewedAt=iso(now-29*day);short.approval.validUntil=iso(now+20);
 const licensed=validateGrantPlan(inputs(short),now);assert.equal(licensed.candidateValidUntil,iso(now+20));assert.equal(licensed.planExpiresAt,iso(now+20));
 const costs=fixture();costs.cost.reviewedAt=iso(now-day+50);assert.equal(validateGrantPlan(inputs(costs),now).planExpiresAt,iso(now+50));
 const meta=fixture();meta.metadata.catalogueAt=iso(now-180000+50);assert.equal(validateGrantPlan(inputs(meta),now).planExpiresAt,iso(now+50));
});
test("product normalization demands explicit strict raw inverse/quanto/lot proof, identity, no duplicate keys",()=>{
 for(const k of ["is_inverse","is_quanto","lot_size"]){
  const f=fixture();delete f.raw[k];assert.throws(()=>normalizeDirectDeltaEvidence(buf({success:true,result:f.raw}),symbol,venueId),/unqualified_linear_metadata/);
 }
 for(const p of [{is_inverse:true},{is_quanto:true},{lot_size:2},{notional_type:"inverse"},{contract_unit_currency:"ETH"},{settling_asset:{symbol:"INR"}},{underlying_asset:{symbol:"USD"}}]){
  const f=fixture();Object.assign(f.raw,p);assert.throws(()=>normalizeDirectDeltaEvidence(buf({success:true,result:f.raw}),symbol,venueId),/unqualified_linear_metadata/);
 }
 const f=fixture();assert.throws(()=>normalizeDirectDeltaEvidence(f.detail,symbol,"9990002"),/product_identity_mismatch/);
 assert.throws(()=>normalizeDirectDeltaEvidence(Buffer.from(f.detail.toString().replace('"is_inverse":false','"is_inverse":true,"is_inverse":false')),symbol,venueId),/invalid_detail_evidence/);
});
test("metadata exact TESTNET URL, digest, time, current catalogue/detail revision and unique product all enforced",()=>{
 for(const [key,val,reason] of [["detailAt",iso(now+1),"metadata_stale"],["catalogueAt",iso(now-180000),"metadata_stale"],
  ["detailURL","https://api.india.delta.exchange/v2/products/BTCUSD","invalid_metadata_attestation"],
  ["detailURL","https://cdn-ind.testnet.deltaex.org/v2/products/BTCUSD?other=x","invalid_metadata_attestation"],
  ["catalogueURL","https://cdn-ind.testnet.deltaex.org/v2/indices","invalid_metadata_attestation"],
  ["detailHash","a".repeat(64),"metadata_digest_mismatch"]]){
  const f=fixture();f.metadata[key]=val;denied(f,reason);
 }
 const f=fixture();f.cataloguePage=buf({success:true,result:[{...f.raw,tick_size:"1"}]});f.metadata.catalogueHash=hash(f.cataloguePage);
 denied(f,"catalogue_detail_revision_mismatch");
 const d=fixture();d.cataloguePage=buf({success:true,result:[d.raw,d.raw]});d.metadata.catalogueHash=hash(d.cataloguePage);denied(d,"catalogue_identity_mismatch");
});
test("exact cost scope, current fee and funding evidence, decimal quantities, mark cap and limits",()=>{
 for(const [key,val,reason] of [["productRevision","a".repeat(64),"cost_scope_mismatch"],["reviewedAt",iso(now-day),"cost_evidence_stale"],
  ["feeEvidenceHash","0".repeat(64),"invalid_cost_evidence"],["maxTakerFeeRateInclTax","0","unqualified_cost_bounds"],
  ["maxFundingAbsRate","0","unqualified_cost_bounds"],["maxFundingMarkUSD","99999","unqualified_cost_bounds"],
  ["minFundingIntervalSeconds",0,"invalid_funding_interval"],["maxLots",10001,"invalid_research_lots"],["researchEquityUSD",1000,"invalid_research_equity"]]){
  const f=fixture();f.cost[key]=val;denied(f,reason);
 }
});
test("CLI accepts only private regular files and no apply option; rejects without printing evidence",t=>{
 const f=fixture(Date.now()),dir=mkdtempSync(join(tmpdir(),"ta-plan-fixture-"));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const fields=inputs(f),files={};for(const [k,v] of Object.entries(fields)){const p=join(dir,k);writeFileSync(p,v,{mode:0o600});files[k]=p;}
 const args=["--approval",files.approval,"--metadata",files.metadata,"--catalogue-page",files.cataloguePage,"--detail",files.detail,"--cost",files.cost];
 const run=a=>spawnSync(process.execPath,["--import","tsx","scripts/validate-intelligence-grant-plan.mjs",...a],{encoding:"utf8"});
 const res=run(args);assert.equal(res.status,0,res.stderr);assert.equal(JSON.parse(res.stdout).enabled,false);
 const deny=run([...args,"--apply"]);assert.equal(deny.status,1);assert.equal(JSON.parse(deny.stderr).reason,"invalid_offline_arguments");assert.equal(deny.stdout,"");
 chmodSync(files.approval,0o644);const publicFile=run(args);assert.equal(publicFile.status,1);assert.equal(JSON.parse(publicFile.stderr).reason,"invalid_private_evidence_file");
 chmodSync(files.approval,0o600);const alias=join(dir,"alias");symlinkSync(files.approval,alias);
 const symlink=run(["--approval",alias,...args.slice(2)]);assert.equal(symlink.status,1);
 assert.doesNotMatch(publicFile.stderr+symlink.stderr,/mock-not-an-approval|disposable|ta-plan-fixture/);
});
