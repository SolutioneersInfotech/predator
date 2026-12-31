// Protected operator-only source review; no provider, broker or execution path.
// Run from the exact built deployed release. Manifest review + approval are separate.
import {createHash} from "node:crypto";
import {open,realpath,stat,lstat} from "node:fs/promises";
import {constants,realpathSync} from "node:fs";
import {dirname,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {admin,migrations} from "./admin.mjs";
import {qualifySpotGrant,qualifySpotGrantV2} from "../../dist/picks/intelligence/onchain/ingestion.js";
import {hourSliceVersion,hourSliceVersionV2,hourSlicePolicyDigest,hourSlicePolicyDigestV2,validateBaseSlotPhase} from "../../dist/marketData/onchain/hourSlice.js";
import {spotIdentity,spotSourceIdentity} from "../../dist/marketData/onchain/uniswapV3.js";
import {canonicalBasePool,compoundProspectiveEvidence} from "../../dist/marketData/onchain/prospectivePool.js";
import {decimal} from "../../dist/quantitative/decimal.js";

const H=3600000,DAY=24*H,chain=8453,pool=canonicalBasePool(),identity=spotSourceIdentity(chain,pool);
const digest=/^[0-9a-f]{64}$/,uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sha=x=>createHash("sha256").update(x).digest("hex");
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==="object"?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const encode=x=>sha(JSON.stringify(canonical(x)));
const integer=x=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0;
const exact=(v,k)=>v&&typeof v==="object"&&!Array.isArray(v)&&JSON.stringify(Object.keys(v).sort())===JSON.stringify([...k].sort());
const check=(condition,code)=>{if(!condition)throw Error(code);};
const validTime=(stamp,review)=>integer(review)&&review<=stamp&&review>stamp-DAY;
const hash=x=>typeof x==="string"&&digest.test(x);
const protectedDir=async path=>{const s=await stat(path);check(s.isDirectory()&&s.uid===process.getuid()&&(s.mode&0o077)===0&&await realpath(path)===path,"PROTECTED_DIRECTORY_REQUIRED");};
async function protectedRead(path,limit=262144){
 const f=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const s=await f.stat();check(s.isFile()&&s.uid===process.getuid()&&(s.mode&0o077)===0&&s.size>0&&s.size<=limit,"PROTECTED_FILE_REQUIRED");
  const bytes=await f.readFile();check(bytes.length<=limit,"PROTECTED_FILE_REQUIRED");return bytes;
 }finally{await f.close();}
}
const parse=bytes=>JSON.parse(bytes.toString("utf8"));
async function refs(dir,records,keys){
 check(exact(records,keys),"EVIDENCE_REFERENCES_REQUIRED");const result={};
 for(const key of keys){
  const ref=records[key];check(exact(ref,["file","sha256"])&&typeof ref.file==="string"&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(ref.file)&&hash(ref.sha256),"EVIDENCE_REFERENCE_INVALID");
  const data=await protectedRead(resolve(dir,ref.file));check(sha(data)===ref.sha256,"EVIDENCE_DIGEST_MISMATCH");
  result[key]={hash:ref.sha256,body:parse(data)};
 }
 check(new Set(Object.values(result).map(v=>v.hash)).size===keys.length,"DISTINCT_EVIDENCE_REQUIRED");return result;
}
function validateReview(e,kind,reviewedAt){
 check(e.body&&e.body.type===kind&&e.body.sourceIdentity===identity&&e.body.reviewedAt===reviewedAt&&e.body.approved===true&&
   typeof e.body.reviewer==="string"&&e.body.reviewer.trim().length>=3&&typeof e.body.rationale==="string"&&e.body.rationale.trim().length>=30,"REVIEW_NOT_ATTESTED");
}
function validateSample(e,size,proof,reviewedAt){
 const s=e.body;
 check(exact(s,["type","chainId","pool","endpoint","first","last","finalized","observedAt","swapCount","leftCount","rightCount","splitAt","distinctLoggedBlocks","sampled","normalizedDigest","splitDigest","normalizedBytes","responseBytes","halfResponseBytes","successfulCalls","callsMs","noRetries"])&&
  s.type==="base-log-split-consistency.1"&&s.chainId===chain&&s.pool===pool&&s.endpoint==="base-publicnode-keyless.1"&&
  s.first.number>proof.observation.block.number&&s.last.number-s.first.number+1===size&&s.finalized.number>=s.last.number&&s.finalized.number>=proof.finalized.number&&s.finalized.timestamp>=proof.finalized.timestamp&&
  (s.finalized.number!==proof.finalized.number||encode(s.finalized)===encode(proof.finalized))&&
  (s.first.number!==proof.observation.block.number+1||s.first.parentHash===proof.observation.block.hash)&&
  Math.floor(s.first.timestamp/H)===Math.floor(s.last.timestamp/H)&&integer(s.observedAt)&&s.observedAt>=s.finalized.timestamp&&s.observedAt>=proof.confirmedAt&&s.observedAt<=reviewedAt&&reviewedAt-s.observedAt<DAY&&
  integer(s.splitAt)&&s.splitAt===s.first.number+size/2-1&&integer(s.distinctLoggedBlocks)&&s.distinctLoggedBlocks>0&&s.distinctLoggedBlocks<=s.swapCount&&
  s.sampled.number>s.first.number&&s.sampled.number<s.last.number&&integer(s.swapCount)&&s.swapCount>0&&s.swapCount<1000&&integer(s.leftCount)&&integer(s.rightCount)&&s.leftCount+s.rightCount===s.swapCount&&
  hash(s.normalizedDigest)&&s.normalizedDigest===s.splitDigest&&integer(s.responseBytes)&&s.responseBytes>0&&s.responseBytes<=1048576&&
  integer(s.normalizedBytes)&&s.normalizedBytes>0&&s.normalizedBytes<=1048576&&Array.isArray(s.halfResponseBytes)&&s.halfResponseBytes.length===2&&s.halfResponseBytes.every(n=>integer(n)&&n>0&&n<=1048576)&&
  (size===1024&&s.successfulCalls===6||size===4096&&s.successfulCalls===7)&&Array.isArray(s.callsMs)&&s.callsMs.length===s.successfulCalls&&s.callsMs.every(n=>integer(n)&&n<=8000)&&s.noRetries===true,"SAMPLE_NOT_QUALIFIED");
 validateBaseSlotPhase([proof.observation.block,proof.finalized,s.first,s.last,s.finalized,s.sampled]);
}
export async function prepareManifest(p,dir,stamp=Date.now()){
 check(p&&p.version==="tradeastra-spot-operator.1"&&uuid.test(p.sourceId)&&p.identity===identity,"MANIFEST_IDENTITY_INVALID");
 const common=["version","action","sourceId","identity"];
 if(["install-source","install-source-v2","replace-source"].includes(p.action)){
  const replacing=p.action==="replace-source",allEvents=replacing||p.action==="install-source-v2";
  check(!replacing||uuid.test(p.previousSourceId)&&p.previousSourceId!==p.sourceId&&hash(p.previousSourceTermsDigest)&&p.resetAcknowledged===true,"EXACT_RESET_REQUIRED");
  check(exact(p,[...common,"reviewedAt","validUntil","dailyCap","proof","evidence",...(replacing?["previousSourceId","previousSourceTermsDigest","resetAcknowledged"]:[])])&&validTime(stamp,p.reviewedAt)&&integer(p.validUntil)&&
   p.validUntil>stamp&&p.validUntil<=p.reviewedAt+30*DAY&&integer(p.dailyCap)&&p.dailyCap>=2700&&p.dailyCap<=3000,"SOURCE_MANIFEST_INVALID");
  const r=await refs(dir,p.evidence,["terms","token","phaseA","phaseB","sample1024","sample4096","capacity","qualification"]);
  for(const [k,kind] of [["terms","base-publicnode-terms-review.1"],["token","base-token-provenance-review.1"],["capacity",allEvents?"base-hour-capacity-review.2":"base-hour-capacity-review.1"],["qualification",allEvents?"base-hour-range-review.2":"base-hour-range-review.1"]])validateReview(r[k],kind,p.reviewedAt);
  const scope=r.terms.body;
  check(scope.endpoint==="base-publicnode-keyless.1"&&scope.publicTermsUrl==="https://publicnode.com/terms"&&scope.automatedRead===true&&scope.derivedDisplay===true&&scope.internalRetention===true&&scope.authenticatedAudience===true&&scope.revocationAndExpiryCleanup===true&&scope.zeroProviderQuotaClaim===true,"TERMS_SCOPE_UNVERIFIED");
  check(r.token.body.chainId===chain&&r.token.body.pool===pool&&r.token.body.base==="WETH"&&r.token.body.quote==="USDC"&&r.token.body.baseDecimals===18&&r.token.body.quoteDecimals===6&&p.proof.tokenProvenanceHash===r.token.hash,"TOKEN_PROVENANCE_UNVERIFIED");
  check(exact(r.phaseA.body,["type","observation"])&&r.phaseA.body.type==="base-current-proof-observation.1"&&encode(r.phaseA.body.observation)===encode(p.proof.observation)&&
   exact(r.phaseB.body,["type","finalized","confirmedAt","finalityEvidenceHash"])&&r.phaseB.body.type==="base-finality-proof.1"&&
   encode(r.phaseB.body.finalized)===encode(p.proof.finalized)&&r.phaseB.body.confirmedAt===p.proof.confirmedAt&&r.phaseB.body.finalityEvidenceHash===p.proof.finalityEvidenceHash,"PHASE_PROOF_MISMATCH");
  const poolEvidenceHash=compoundProspectiveEvidence(spotIdentity(chain),pool,p.proof);
  validateSample(r.sample1024,1024,p.proof,p.reviewedAt);validateSample(r.sample4096,4096,p.proof,p.reviewedAt);
  validateBaseSlotPhase([p.proof.observation.block,p.proof.finalized,...[r.sample1024.body,r.sample4096.body].flatMap(s=>[s.first,s.last,s.finalized,s.sampled])]);
  check(r.qualification.body.sample1024Hash===r.sample1024.hash&&r.qualification.body.sample4096Hash===r.sample4096.hash&&
    r.qualification.body.trustedRpcCompletenessSemantics===true&&r.qualification.body.noIndependentEveryLogProof===true&&r.qualification.body.noSlaClaim===true&&(!allEvents||r.qualification.body.nonpriceSemantics==="pool-positive-input-or-zero-deltas.1"&&r.qualification.body.allEventsCounted===true&&r.qualification.body.noNonpricePriceOrVolume===true&&r.qualification.body.freshWarmup===true),"QUALIFICATION_NOT_ATTESTED");
  const budget=r.capacity.body;
  check(budget.sample1024Hash===r.sample1024.hash&&budget.sample4096Hash===r.sample4096.hash&&budget.dailyCap===p.dailyCap&&budget.rollingFiveMinuteCap===142&&
    budget.mockHoursCovered===30&&budget.mockElapsedHours===24&&(allEvents?budget.mockAllEvents===true&&budget.mockRequestsIncludingHeadAnd429===2251&&budget.mockRequestsIncludingHeadAnd429<=Math.floor(p.dailyCap/1.2)&&budget.mockPeakFiveMinutes===71:budget.mockRequestsIncludingHeadAnd429===2251&&budget.mockPeakFiveMinutes===71)&&
    budget.noProviderQuotaClaim===true&&budget.actualDensityRiskReviewed===true&&budget.pauseOnCapacityFailure===true,"CAPACITY_REVIEW_INVALID");
  const hourSlicePolicy={version:allEvents?hourSliceVersionV2:hourSliceVersion,qualificationEvidenceHash:r.qualification.hash,maxBlocks:4096,maxLogs:1000,metadataAgeMs:900000,...(allEvents?{nonpriceSemantics:"pool-positive-input-or-zero-deltas.1"}:{})};
  const startHour=(Math.floor(p.reviewedAt/H)+1)*H;
  check(stamp<startHour&&p.validUntil>=startHour+193*H&&p.proof.confirmedAt<=p.reviewedAt,"SOURCE_REVIEW_AFTER_PROOF_REQUIRED");
  const terms={chainId:chain,pool,identity,proofMode:"pool-prospective.1",poolProspective:p.proof,endpoint:"base-publicnode-keyless.1",
   termsEvidenceHash:r.terms.hash,poolEvidenceHash,budgetEvidenceHash:r.capacity.hash,capacityEvidenceHash:r.capacity.hash,
   wireMode:hourSlicePolicy.version,hourSlicePolicy,hourSlicePolicyHash:allEvents?hourSlicePolicyDigestV2(hourSlicePolicy):hourSlicePolicyDigest(hourSlicePolicy),
   maxRequestsPer5m:142,maxRequestsPerDay:p.dailyCap,anchorBlock:p.proof.observation.block.number,anchorHash:p.proof.observation.block.hash,
   anchorAt:p.proof.observation.block.timestamp,anchorEvidenceHash:p.proof.finalityEvidenceHash,startHour,reviewedAt:p.reviewedAt,
   automatedRead:true,derivedDisplay:true,internalRetention:true,authenticatedAudience:true,completenessReviewed:true};
  if(allEvents)qualifySpotGrantV2(terms,p.validUntil,stamp);else qualifySpotGrant(terms,p.validUntil,stamp);return {terms,startHour};
 }
 if(p.action==="inspect"){check(exact(p,common),"INSPECT_MANIFEST_INVALID");return {};}
 check(hash(p.sourceTermsDigest),"EXACT_SOURCE_REQUIRED");
 if(p.action==="review-quality"){
  const allEvents=Object.hasOwn(p.thresholds??{},"maxNonpriceBps");
  check(!allEvents||integer(p.thresholds.maxNonpriceBps)&&p.thresholds.maxNonpriceBps<=10000,"QUALITY_NONPRICE_THRESHOLD_INVALID");
  check(exact(p,[...common,"sourceTermsDigest","qualityId","previousQualityId","reviewedAt","validUntil","windowProof","cut","thresholds","evidence"])&&
   uuid.test(p.qualityId)&&(p.previousQualityId===null||uuid.test(p.previousQualityId))&&p.qualityId!==p.previousQualityId&&validTime(stamp,p.reviewedAt)&&
   integer(p.validUntil)&&p.validUntil>stamp&&p.validUntil<=p.reviewedAt+DAY&&hash(p.windowProof)&&p.cut===Math.floor(stamp/H)*H&&
   exact(p.thresholds,["minTradesPerHour","minQuoteVolume","maxHourlyRangeRatio",...(allEvents?["maxNonpriceBps"]:[])])&&integer(p.thresholds.minTradesPerHour)&&
   p.thresholds.minTradesPerHour>0&&p.thresholds.minTradesPerHour<=10000000&&typeof p.thresholds.minQuoteVolume==="string"&&typeof p.thresholds.maxHourlyRangeRatio==="string"&&
   decimal(p.thresholds.minQuoteVolume)>0n&&decimal(p.thresholds.maxHourlyRangeRatio)>0n,"QUALITY_MANIFEST_INVALID");
  const r=await refs(dir,p.evidence,["quality"]);validateReview(r.quality,allEvents?"base-spot-quality-review.2":"base-spot-quality-review.1",p.reviewedAt);
  check(r.quality.body.windowProof===p.windowProof&&r.quality.body.cut===p.cut&&encode(r.quality.body.thresholds)===encode(p.thresholds)&&
   r.quality.body.liquidityAndManipulationReviewed===true&&r.quality.body.noExecutionOrConfidenceClaim===true&&(!allEvents||r.quality.body.nonpriceRatioReviewed===true),"QUALITY_REVIEW_UNVERIFIED");
  return {qualityPolicy:{qualityEvidenceHash:r.quality.hash,reviewedAt:p.reviewedAt,...p.thresholds}};
 }
 check(p.action==="revoke-source"&&exact(p,[...common,"sourceTermsDigest","reason"])&&["expired","rights-changed","capacity-unsustainable","identity-changed","operator-revoked"].includes(p.reason),"ACTION_INVALID");return {};
}

export async function inspectOperatorAction(db,p,prepared,apply=false){
 const {rows:[role]}=await db.query(`select current_database() as database,current_user as actor,
  (select pg_get_userbyid(relowner)=current_user from pg_class where oid='ta.onchain_spot_scan'::regclass) as owns_scan,
  (select pg_get_userbyid(relowner)=current_user from pg_class where oid='ta.onchain_spot_quality'::regclass) as owns_quality,
  has_column_privilege('ta_paper_linear','ta.onchain_spot_scan','enabled','UPDATE') as worker_can_enable,
  has_column_privilege('ta_paper_linear','ta.onchain_spot_scan','terms','UPDATE') as worker_can_grant,
  has_column_privilege('ta_paper_linear','ta.onchain_spot_quality','enabled','UPDATE') as worker_can_quality`);
 check(role.database==="ta_paper"&&role.owns_scan&&role.owns_quality&&!role.worker_can_enable&&!role.worker_can_grant&&!role.worker_can_quality,"DB_ROLE_MISMATCH");
 const files=await migrations(),expected=files.map((f,i)=>({version:i+1,name:f.name,digest:sha(f.sql)}));
 const applied=(await db.query("select version,name,digest from b03_admin.migrations order by version")).rows;
 check(expected.length>=49&&expected[47].name==="048-onchain-spot-research.sql"&&expected[48].name==="049-onchain-spot-read-board.sql"&&encode(expected)===encode(applied),"RELEASE_MIGRATION_MISMATCH");
 const {rows:[clock]}=await db.query("select floor(extract(epoch from clock_timestamp())*1000)::bigint::text as now");
 const stamp=Number(clock.now);check(integer(stamp)&&(!["install-source","install-source-v2","replace-source","review-quality"].includes(p.action)||validTime(stamp,p.reviewedAt)&&p.validUntil>stamp),"REVIEW_EXPIRED");
 const query=`select id,enabled,revoked,health,reason,terms->>'identity' as identity,terms->>'wireMode' as wire_mode,terms->>'startHour' as start_hour,next_block::text,open_hour::text,
    floor(extract(epoch from last_success)*1000)::bigint::text as last_success,encode(sha256(convert_to(terms::text,'UTF8')),'hex') as terms_digest,
    floor(extract(epoch from valid_until)*1000)::bigint::text as valid_until, last_finalized,prior_hash,prior_at::text,terms->>'maxRequestsPerDay' as daily_cap,
    (lease_until>clock_timestamp()) is true as leased,encode(sha256(convert_to(coalesce(partial,'null'::jsonb)::text,'UTF8')),'hex') as partial_digest
    from ta.onchain_spot_scan where not revoked or id=$1 or id=$2 order by id`;
 const sources=(await db.query(query+(apply?" for update":""),[p.sourceId,p.previousSourceId??p.sourceId])).rows,active=sources.filter(s=>!s.revoked),existing=sources.find(s=>s.id===p.sourceId);
 if(p.action==="inspect"){
  check(!apply&&existing&&existing.identity===identity&&[hourSliceVersion,hourSliceVersionV2].includes(existing.wire_mode),"EXACT_SOURCE_REQUIRED");
  const cut=Math.floor(stamp/H)*H,allEvents=existing.wire_mode===hourSliceVersionV2;
  const {rows:[counts]}=await db.query(`select count(*)::int as scanned,count(*) filter(where candle is not null)::int as complete,min((candle->>'trades')::int) as min_trades,min((candle->>'quoteVolume')::numeric)::text as min_quote_volume,
    max(((candle->>'high')::numeric-(candle->>'low')::numeric)/(candle->>'low')::numeric)::text as max_observed_range_ratio,
    ${allEvents?"max(ceil(((event_audit->>'eventCount')::numeric-(event_audit->>'pricedCount')::numeric)*10000/nullif((event_audit->>'eventCount')::numeric,0))) filter(where candle is not null)::int":"NULL::int"} as max_nonprice_bps,
    encode(sha256(convert_to(jsonb_agg(${allEvents?"jsonb_build_array(opens_at,proof,candle,event_audit)":"jsonb_build_array(opens_at,proof,candle)"} order by opens_at)::text,'UTF8')),'hex') as proof
    from ta.onchain_spot_bar where scan_id=$1 and opens_at>=$2::bigint-192*3600000::bigint and opens_at<$2::bigint${allEvents?" and ta.onchain_spot_event_audit_valid(event_audit,candle,proof)":""}`,[p.sourceId,cut]);
  const {rows:[metrics]}=await db.query("select (select max(opens_at+3600000)::text from ta.onchain_spot_bar where scan_id=$1) as last_sealed_cut,count(*)::int as rolling_day,count(*) filter(where requested_at>clock_timestamp()-interval '5 minutes')::int as rolling_five_minutes from ta.onchain_spot_request where endpoint='base-publicnode-keyless.1' and requested_at>clock_timestamp()-interval '24 hours'",[p.sourceId]);
  const {rows:[quality]}=await db.query("select id from ta.onchain_spot_quality where scan_id=$1 and not revoked",[p.sourceId]);
  return {action:"inspect",sourceId:p.sourceId,identity,sourceTermsDigest:existing.terms_digest,enabled:existing.enabled,revoked:existing.revoked,
    health:existing.health,reason:existing.reason,nextBlock:Number(existing.next_block),openHour:Number(existing.open_hour),lastSuccess:existing.last_success===null?null:Number(existing.last_success),
    lastSealedCut:metrics.last_sealed_cut===null?null:Number(metrics.last_sealed_cut),rollingDay:metrics.rolling_day,rollingFiveMinutes:metrics.rolling_five_minutes,validUntil:Number(existing.valid_until),previousQualityId:quality?.id??null,cut,
    completeHours:counts.complete,missingHours:counts.scanned-counts.complete,unscannedHours:192-counts.scanned,
    windowProof:counts.complete===192?counts.proof:null,...(allEvents?{wireMode:hourSliceVersionV2,maxObservedNonpriceBps:counts.max_nonprice_bps}:{}),minTrades:counts.min_trades,minQuoteVolume:counts.min_quote_volume,maxObservedRangeRatio:counts.max_observed_range_ratio};
 }
 if(p.action==="replace-source"){
  check(expected[49]?.name==="050-onchain-spot-all-events.sql"&&stamp<prepared.startHour,"REPLACEMENT_RELEASE_OR_START_INVALID");
  const old=active.find(s=>s.id===p.previousSourceId);
  check(active.length===1&&!existing&&old&&old.enabled&&!old.leased&&old.identity===identity&&old.wire_mode===hourSliceVersion&&old.terms_digest===p.previousSourceTermsDigest&&
    Number(old.valid_until)>stamp&&p.dailyCap<=Number(old.daily_cap)&&prepared.terms.anchorBlock>=Number(old.next_block)&&prepared.terms.anchorBlock>old.last_finalized.number&&prepared.terms.anchorAt>=old.last_finalized.timestamp,"PREVIOUS_SOURCE_CHANGED");
  const {rows:[usage]}=await db.query("select count(*)::int as day_count,count(*) filter(where requested_at>clock_timestamp()-interval '5 minutes')::int as burst_count from ta.onchain_spot_request where endpoint='base-publicnode-keyless.1' and requested_at>clock_timestamp()-interval '24 hours'");
  check(usage.day_count<=p.dailyCap-41&&usage.burst_count<=142-41,"ROLLING_BUDGET_UNAVAILABLE");
  const {rows:[retained]}=await db.query("select count(*)::int as sealed,encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_array(opens_at,proof,candle) order by opens_at),'[]'::jsonb)::text,'UTF8')),'hex') as digest from ta.onchain_spot_bar where scan_id=$1",[old.id]);
  const qualities=(await db.query("select id,encode(sha256(convert_to(policy::text,'UTF8')),'hex') as policy_digest,(lease_until>clock_timestamp()) is true as leased from ta.onchain_spot_quality where scan_id=$1 and not revoked order by id"+(apply?" for update":""),[old.id])).rows;
  check(qualities.every(q=>!q.leased),"PREVIOUS_QUALITY_BUSY");
  return {action:p.action,sourceId:p.sourceId,identity,wireMode:hourSliceVersionV2,previousSource:old,discardedSealedHours:retained.sealed,discardedWindowDigest:retained.digest,discardedQuality:qualities,
    resetAcknowledged:true,startHour:prepared.startHour,validUntil:p.validUntil,dailyCap:p.dailyCap,rollingFiveMinuteCap:142};
 }
 if(p.action==="install-source"||p.action==="install-source-v2"){
  const allEvents=p.action==="install-source-v2";
  check(!allEvents||expected[49]?.name==="050-onchain-spot-all-events.sql","ALL_EVENT_RELEASE_REQUIRED");
  check(stamp<prepared.startHour,"ALIGNED_START_EXPIRED");check(!active.length&&!existing,"SOURCE_CONFLICT");
  // A new .2 grant must not replay any previous terminal source anchor or
  // finalized history. Bind the previous durable frontier to the approved dry run.
  let previousFinalized=null;
  if(allEvents){
   const {rows:[prior]}=await db.query("select max((last_finalized->>'number')::bigint)::text as height,max((last_finalized->>'timestamp')::bigint)::text as stamp from ta.onchain_spot_scan where revoked and terms->>'identity'=$1",[identity]);
   check(prior.height===null||prepared.terms.anchorBlock>Number(prior.height)&&prepared.terms.anchorAt>=Number(prior.stamp),"FRESH_ANCHOR_REQUIRED");
   if(prior.height!==null)previousFinalized={height:Number(prior.height),timestamp:Number(prior.stamp)};
  }
  const {rows:[counts]}=await db.query("select count(*)::int as day_count,count(*) filter(where requested_at>clock_timestamp()-interval '5 minutes')::int as burst_count from ta.onchain_spot_request where endpoint='base-publicnode-keyless.1' and requested_at>clock_timestamp()-interval '24 hours'");
  check(counts.day_count<=p.dailyCap-41&&counts.burst_count<=142-41,"ROLLING_BUDGET_UNAVAILABLE");
  return {action:p.action,sourceId:p.sourceId,identity,wireMode:allEvents?hourSliceVersionV2:hourSliceVersion,priorSource:"none",...(allEvents?{previousFinalized}:{}),startHour:prepared.startHour,validUntil:p.validUntil,dailyCap:p.dailyCap,rollingFiveMinuteCap:142};
 }
 check(existing&&!existing.revoked&&existing.identity===identity&&[hourSliceVersion,hourSliceVersionV2].includes(existing.wire_mode)&&existing.terms_digest===p.sourceTermsDigest,"SOURCE_CHANGED");
 const qualities=(await db.query("select id,enabled,revoked,encode(sha256(convert_to(policy::text,'UTF8')),'hex') as policy_digest from ta.onchain_spot_quality where scan_id=$1 and not revoked order by id"+(apply?" for update":""),[p.sourceId])).rows;
 if(p.action==="review-quality"){
  const allEvents=existing.wire_mode===hourSliceVersionV2;
  check(allEvents===Object.hasOwn(prepared.qualityPolicy,"maxNonpriceBps"),"QUALITY_MODE_MISMATCH");
  check(p.cut===Math.floor(stamp/H)*H&&p.cut>=Number(existing.start_hour)+192*H&&active.length===1&&existing.enabled&&existing.health==="ready"&&p.validUntil<=Number(existing.valid_until)&&qualities.length<=1&&(qualities[0]?.id??null)===p.previousQualityId,"QUALITY_CONFLICT");
  const {rows:[window]}=await db.query(`select count(*)::int as complete,count(*) filter(where ta.onchain_spot_qualifies(candle,$3::jsonb)${allEvents?" AND ta.onchain_spot_v2_qualifies_event_audit(event_audit,candle,proof,$3::jsonb)":""})::int as qualified,
    encode(sha256(convert_to(jsonb_agg(${allEvents?"jsonb_build_array(opens_at,proof,candle,event_audit)":"jsonb_build_array(opens_at,proof,candle)"} order by opens_at)::text,'UTF8')),'hex') as proof
    from ta.onchain_spot_bar where scan_id=$1 and opens_at>=$2::bigint-192*3600000::bigint and opens_at<$2::bigint and candle is not null`,
    [p.sourceId,p.cut,JSON.stringify(prepared.qualityPolicy)]);
  check(window.complete===192&&window.proof===p.windowProof,"QUALIFIED_WINDOW_CHANGED");
  return {action:p.action,sourceId:p.sourceId,identity,sourceTermsDigest:existing.terms_digest,qualityId:p.qualityId,previousQuality:qualities[0]??null,windowProof:window.proof,qualifiedHours:window.qualified,cut:p.cut,validUntil:p.validUntil};
 }
 check(p.reason!=="expired"||Number(existing.valid_until)<=stamp,"SOURCE_NOT_EXPIRED");
 return {action:p.action,sourceId:p.sourceId,identity,sourceTermsDigest:existing.terms_digest,quality:qualities,reason:p.reason};
}
async function execute(db,p,prepared){
 if(["install-source","install-source-v2","replace-source"].includes(p.action)){
  if(p.action==="replace-source"){
   await db.query("update ta.onchain_spot_quality set revoked=true,enabled=false where scan_id=$1 and not revoked",[p.previousSourceId]);
   check((await db.query("update ta.onchain_spot_scan set revoked=true,enabled=false where id=$1 and not revoked",[p.previousSourceId])).rowCount===1,"PREVIOUS_SOURCE_CHANGED");
   const {rows:[old]}=await db.query("select revoked,enabled,partial is null as partial_purged,cached_metadata is null as metadata_purged,(select count(*)::int from ta.onchain_spot_bar where scan_id=$1) as bars from ta.onchain_spot_scan where id=$1",[p.previousSourceId]);
   check(old.revoked&&!old.enabled&&old.partial_purged&&old.metadata_purged&&old.bars===0,"RESET_PURGE_FAILED");
  }
  const t=prepared.terms;
  await db.query(`insert into ta.onchain_spot_scan(id,terms,valid_from,valid_until,next_block,prior_hash,prior_at,open_hour,last_finalized,chunk_blocks,enabled)
    values($1,$2,to_timestamp($3/1000.0),to_timestamp($4/1000.0),$5,$6,$7,$8,$9,4096,true)`,
    [p.sourceId,JSON.stringify(t),p.reviewedAt,p.validUntil,t.anchorBlock+1,t.anchorHash,t.anchorAt,t.startHour,JSON.stringify(t.poolProspective.finalized)]);
 }else if(p.action==="review-quality"){
  if(p.previousQualityId)check((await db.query("update ta.onchain_spot_quality set revoked=true,enabled=false where id=$1 and scan_id=$2 and not revoked",[p.previousQualityId,p.sourceId])).rowCount===1,"QUALITY_CHANGED");
  await db.query("insert into ta.onchain_spot_quality(id,scan_id,policy,valid_from,valid_until,enabled) values($1,$2,$3,to_timestamp($4/1000.0),to_timestamp($5/1000.0),true)",
    [p.qualityId,p.sourceId,JSON.stringify(prepared.qualityPolicy),p.reviewedAt,p.validUntil]);
 }else{
  await db.query("update ta.onchain_spot_quality set revoked=true,enabled=false where scan_id=$1 and not revoked",[p.sourceId]);
  check((await db.query("update ta.onchain_spot_scan set revoked=true,enabled=false where id=$1 and not revoked",[p.sourceId])).rowCount===1,"SOURCE_CHANGED");
  await db.query("delete from ta.onchain_spot_request where endpoint='base-publicnode-keyless.1' and requested_at<=clock_timestamp()-interval '24 hours'");
  const {rows:[remaining]}=await db.query("select count(*)::int as n from ta.onchain_spot_bar where scan_id=$1",[p.sourceId]);check(remaining.n===0,"REVOKE_PURGE_FAILED");
 }
}
// The root config helper writes its private durable marker BEFORE touching
// admission, then shares the DB advisory lock for every source mutation.
// All production apply paths check the actual marker under that same lock;
// a prior dry-run digest cannot authorize a replacement during recovery.
export async function spotConfigFence(path,p){
 if(path===null)return null; // disposable fixtures only; production passes fixed root path
 let st;
 try{st=await lstat(path);}catch(e){if(e?.code==="ENOENT")return null;throw e;}
 check(st.isFile()&&!st.isSymbolicLink()&&st.uid===process.getuid()&&st.nlink===1&&(st.mode&0o077)===0,"CONFIG_MARKER_UNSAFE");
 const bytes=await protectedRead(path),marker=parse(bytes);
 // No new source or quality policy while a config operation/recovery is
 // pending. Emergency revocation is allowed ONLY for this exact source.
 check(p.action==="revoke-source"&&exact(marker,["version","release","source","terms","backup","old","new","old_flag","prior_source_enabled","stage"])&&
   marker.version===1&&marker.prior_source_enabled===true&&marker.source===p.sourceId&&marker.terms===p.sourceTermsDigest&&
   ["intent","backup-verified","enabled-verified","rollback-verified"].includes(marker.stage),"CONFIG_RELOAD_PENDING");
 return sha(bytes);
}
export async function verifyDeployedOperator(script,current="/opt/tradeastra/current"){
 const release=await realpath(current),expected=resolve(release,"db/scripts/configure-onchain-spot.mjs");
 // A retained prior release is not a valid production entry point.
 check(await realpath(script)===expected,"DEPLOYED_OPERATOR_REQUIRED");
 const st=await lstat(expected);check(st.isFile()&&!st.isSymbolicLink()&&st.uid===process.getuid()&&st.nlink===1&&(st.mode&0o022)===0,"DEPLOYED_OPERATOR_UNSAFE");
}
export async function manageSpot(db,p,prepared,manifestDigest,approval=null,configMarker=null,deploymentGuard=null){
 const apply=approval!==null;check(!(apply&&p.action==="inspect"),"INSPECT_READ_ONLY");
 await db.query(apply?"begin isolation level serializable":"begin isolation level repeatable read read only");
 try{
  await db.query("set local lock_timeout='1s'");await db.query("set local statement_timeout='5s'");
  if(apply)await db.query("select pg_advisory_xact_lock(42104859)");
  // Revalidate deployed invocation and pending marker inside the shared lock.
  if(deploymentGuard!==null)await deploymentGuard();
  const configFence=p.action==="inspect"?null:await spotConfigFence(configMarker,p);
  const scope=(await db.query("select encode(sha256(convert_to(system_identifier::text,'UTF8')),'hex') as cluster_fingerprint from pg_control_system()")).rows[0];
  check(hash(scope.cluster_fingerprint),"DB_CLUSTER_UNVERIFIED");
  const state={...await inspectOperatorAction(db,p,prepared,apply),clusterFingerprint:scope.cluster_fingerprint,...(configFence===null?{}:{configFence})},approvalDigest=encode([manifestDigest,state]);
  if(apply){check(approval===approvalDigest,"APPROVAL_OR_STATE_CHANGED");await execute(db,p,prepared);}
  const result={...state,dryRun:!apply,manifestDigest,approvalDigest};
  if(apply&&["install-source","install-source-v2","replace-source"].includes(p.action)){
   const {rows:[source]}=await db.query("select encode(sha256(convert_to(terms::text,'UTF8')),'hex') as digest,enabled from ta.onchain_spot_scan where id=$1",[p.sourceId]);
   check(source.enabled&&hash(source.digest),"SOURCE_VERIFY_FAILED");result.sourceTermsDigest=source.digest;
  }
  if(apply&&p.action==="review-quality"){
   const {rows:[quality]}=await db.query("select enabled,revoked,policy->>'qualityEvidenceHash' as evidence from ta.onchain_spot_quality where id=$1 and scan_id=$2",[p.qualityId,p.sourceId]);
   check(quality.enabled&&!quality.revoked&&quality.evidence===prepared.qualityPolicy.qualityEvidenceHash,"QUALITY_VERIFY_FAILED");
  }
  if(apply&&p.action==="revoke-source"){
   const {rows:[revoked]}=await db.query("select revoked,enabled,partial is null as partial_purged,cached_metadata is null as metadata_purged from ta.onchain_spot_scan where id=$1",[p.sourceId]);
   check(revoked.revoked&&!revoked.enabled&&revoked.partial_purged&&revoked.metadata_purged,"REVOKE_VERIFY_FAILED");
  }
  await db.query("commit");return result;
 }catch(e){await db.query("rollback");throw e;}
}
async function main(){
 const profile=process.env.TA_SPOT_OPERATOR_PROFILE;let deploymentGuard=null;
 if(profile==="gcp-loopback"){
  check(process.getuid()===0,"DEPLOYED_OPERATOR_REQUIRED");
  deploymentGuard=()=>verifyDeployedOperator(fileURLToPath(import.meta.url));
  await deploymentGuard();
  const password=(await protectedRead("/etc/tradeastra/deploy-password",4096)).toString("utf8").trim();
  check(password.length>=24&&!password.includes("\n"),"OPERATOR_CREDENTIAL_INVALID");
  Object.assign(process.env,{B03_HOST:"127.0.0.1",B03_PORT:"5432",B03_ADMIN_USER:"tradeastra_admin",B03_ADMIN_PASSWORD:password});
 }else check(profile==="disposable-loopback"&&process.env.B03_HOST==="127.0.0.1"&&Number(process.env.B03_PORT)!==5432,"EXPLICIT_OPERATOR_PROFILE_REQUIRED");
 check(process.argv.length===2||process.argv.length===3&&process.argv[2]==="--apply","ARGUMENT_INVALID");
 const apply=process.argv.length===3,approval=process.env.TA_SPOT_OPERATOR_APPROVAL;check(!apply||hash(approval),"EXACT_APPROVAL_REQUIRED");
 const path=resolve(process.env.TA_SPOT_OPERATOR_MANIFEST??"/nonexistent"),dir=dirname(path);await protectedDir(dir);
 const raw=await protectedRead(path),p=parse(raw),prepared=await prepareManifest(p,dir);
 const db=await admin("ta_paper");
 try{console.log(JSON.stringify(await manageSpot(db,p,prepared,sha(raw),apply?approval:null,profile==="gcp-loopback"?"/opt/tradeastra/.spot-config":null,deploymentGuard)));}finally{await db.end();}
}
// Native entry detection was added in Node 24.2. Older supported Node 24
// patches use the exact same realpath comparison, not lexical symlink paths.
// The independent deployed root/realpath guard in main still governs access.
function directEntry(){
 if(typeof import.meta.main==="boolean")return import.meta.main;
 if(!process.argv[1])return false;
 try{return realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url));}catch{return false;}
}
if(directEntry())
 main().catch(()=>{console.error("Spot operator action rejected; verify reviewed evidence, exact manifest, migration/role state and approval digest.");process.exitCode=1;});
