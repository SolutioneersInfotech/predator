import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import {mkdtemp,writeFile,readFile,rm,mkdir,symlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {spawnSync} from "node:child_process";
import {admin} from "../db/scripts/admin.mjs";
import {fixtureTerms,header,meta,hash} from "../tests/fixtures/onchain-prospective.mjs";
import {hourSliceVersion,hourSlicePolicyDigest} from "../src/marketData/onchain/hourSlice.ts";
import {onchainSpotStore} from "../src/picks/intelligence/onchain/store.ts";
import {onchainSpotScheduler} from "../src/picks/intelligence/onchain/scheduler.ts";
import {prepareManifest,manageSpot,verifyDeployedOperator} from "../db/scripts/configure-onchain-spot.mjs";
const H=3600000,sha=b=>createHash("sha256").update(b).digest("hex");
test("protected operator manifest, readonly dry run, exact approval, and revoke",{timeout:60000},async t=>{
 const dir=await mkdtemp(join(tmpdir(),"spot-operator-fixture-")),db=await admin("ta_paper"),sourceId=randomUUID(),replacementId=randomUUID(),qualityId=randomUUID();
 t.after(async()=>{try{
  await db.query("delete from ta.onchain_spot_quality where scan_id=$1",[sourceId]);
  await db.query("delete from ta.onchain_spot_bar where scan_id=$1",[sourceId]);await db.query("delete from ta.onchain_spot_scan where id in ($1,$2)",[sourceId,replacementId]);
 }finally{await db.end();await rm(dir,{recursive:true,force:true});}});
 const now=Date.now(),cut=Math.floor(now/H)*H,from=cut-2*H,terms=fixtureTerms(from,142,3000),identity=terms.identity,pool=terms.pool;
 // Keep a full future UTC hour even when test starts at the exact boundary.
 const reviewedAt=now;
 const review=(type,extra={})=>({type,sourceIdentity:identity,reviewedAt,approved:true,reviewer:"disposable fixture",rationale:"Synthetic fixture approval only for local contract verification",...extra});
 const write=async(name,body)=>{const file=name+".json",raw=Buffer.from(JSON.stringify(body));await writeFile(join(dir,file),raw,{mode:0o600});return {file,sha256:sha(raw)};};
 const evidence={terms:await write("terms",review("base-publicnode-terms-review.1",{endpoint:terms.endpoint,publicTermsUrl:"https://publicnode.com/terms",
   automatedRead:true,derivedDisplay:true,internalRetention:true,authenticatedAudience:true,revocationAndExpiryCleanup:true,zeroProviderQuotaClaim:true})),
  token:await write("token",review("base-token-provenance-review.1",{chainId:8453,pool,base:"WETH",quote:"USDC",baseDecimals:18,quoteDecimals:6}))};
 const h=n=>header(n,terms.anchorAt+Math.floor((n-1)/5)*1000),finalized=h(18000),confirmedAt=finalized.timestamp+2000;
 const proof={...terms.poolProspective,tokenProvenanceHash:evidence.token.sha256,finalized,confirmedAt,
   finalityEvidenceHash:sha(JSON.stringify(["pool-prospective.1",terms.poolProspective.observation.evidenceHash,[finalized.number,finalized.hash,finalized.parentHash,finalized.timestamp],confirmedAt]))};
 evidence.phaseA=await write("phaseA",{type:"base-current-proof-observation.1",observation:proof.observation});
 evidence.phaseB=await write("phaseB",{type:"base-finality-proof.1",finalized:proof.finalized,confirmedAt:proof.confirmedAt,finalityEvidenceHash:proof.finalityEvidenceHash});
 for(const size of [1024,4096]){
  evidence["sample"+size]=await write("sample"+size,{type:"base-log-split-consistency.1",chainId:8453,pool,endpoint:terms.endpoint,
    first:h(11),last:h(10+size),finalized:h(18010),observedAt:now-5000,swapCount:10,leftCount:4,rightCount:6,splitAt:10+size/2,distinctLoggedBlocks:10,sampled:h(20),
    normalizedDigest:"d".repeat(64),splitDigest:"d".repeat(64),normalizedBytes:4000,responseBytes:5000,halfResponseBytes:[2500,2500],successfulCalls:size===1024?6:7,callsMs:size===1024?[1,2,3,4,5,6]:[1,2,3,4,5,6,7],noRetries:true});
 }
 const sampleRefs={sample1024Hash:evidence.sample1024.sha256,sample4096Hash:evidence.sample4096.sha256};
 evidence.capacity=await write("capacity",review("base-hour-capacity-review.1",{...sampleRefs,dailyCap:3000,rollingFiveMinuteCap:142,mockHoursCovered:30,mockElapsedHours:24,mockRequestsIncludingHeadAnd429:2251,mockPeakFiveMinutes:71,noProviderQuotaClaim:true,actualDensityRiskReviewed:true,pauseOnCapacityFailure:true}));
 evidence.qualification=await write("qualification",review("base-hour-range-review.1",{...sampleRefs,trustedRpcCompletenessSemantics:true,noIndependentEveryLogProof:true,noSlaClaim:true}));
 const p={version:"tradeastra-spot-operator.1",action:"install-source",sourceId,identity,reviewedAt,validUntil:now+14*24*H,dailyCap:3000,proof,evidence};
 const actualRole=(await db.query("select current_user as actor,has_function_privilege(current_user,'pg_catalog.pg_control_system()','EXECUTE') as allowed")).rows[0];
 assert.equal(actualRole.actor,process.env.B03_ADMIN_USER??"postgres");assert.equal(actualRole.allowed,true);
 const prepared=await prepareManifest(p,dir,now);assert.equal(prepared.startHour,cut+H);
 await assert.rejects(prepareManifest({...p,evidence:{...evidence,token:{...evidence.token,sha256:"0".repeat(64)}}},dir,now));
 await assert.rejects(prepareManifest({...p,dailyCap:2000},dir,now));
 const sample=JSON.parse(await readFile(join(dir,evidence.sample1024.file),"utf8"));
 for(const [i,patch] of [{successfulCalls:1,callsMs:[1]},{successfulCalls:5,callsMs:[1,2,3,4,5]},
    {finalized:h(17999)},{finalized:{...proof.finalized,hash:hash(91)}},{observedAt:proof.confirmedAt-1},{callsMs:[1,2,3,-1,5,6]}].entries()){
   const wrong=await write("wrong-sample-"+i,{...sample,...patch});
   await assert.rejects(prepareManifest({...p,evidence:{...evidence,sample1024:wrong}},dir,now),{message:"SAMPLE_NOT_QUALIFIED"});
 }
 await assert.rejects(prepareManifest(p,dir,cut+H));
 const replacement={...p,sourceId:replacementId},replacementPrepared=await prepareManifest(replacement,dir,now),
   replacementDigest=sha(JSON.stringify(replacement)),replacementPreview=await manageSpot(db,replacement,replacementPrepared,replacementDigest);
 const manifestDigest=sha(JSON.stringify(p)),dry=await manageSpot(db,p,prepared,manifestDigest);assert.equal(dry.dryRun,true);
 assert.equal((await db.query("select count(*)::int n from ta.onchain_spot_scan where id=$1",[sourceId])).rows[0].n,0);
 await assert.rejects(manageSpot(db,p,prepared,manifestDigest,"0".repeat(64)));
 const applied=await manageSpot(db,p,prepared,manifestDigest,dry.approvalDigest);assert.ok(applied.sourceTermsDigest);
 await assert.rejects(manageSpot(db,p,prepared,manifestDigest,dry.approvalDigest));
 const inspect={version:p.version,action:"inspect",identity,sourceId},summary=await manageSpot(db,inspect,{},sha(JSON.stringify(inspect)));
 assert.equal(summary.completeHours,0);assert.equal(summary.windowProof,null);assert.equal(summary.unscannedHours,192);assert.equal(summary.sourceTermsDigest,applied.sourceTermsDigest);
 const badQuality={version:p.version,action:"review-quality",sourceId,identity,sourceTermsDigest:applied.sourceTermsDigest,qualityId,previousQualityId:null,reviewedAt,validUntil:now+H,cut,windowProof:"0".repeat(64),thresholds:{minTradesPerHour:3,minQuoteVolume:"100",maxHourlyRangeRatio:"0.2"}};
 const qualityRef=await write("quality",review("base-spot-quality-review.1",{windowProof:badQuality.windowProof,cut,thresholds:badQuality.thresholds,liquidityAndManipulationReviewed:true,noExecutionOrConfidenceClaim:true}));
 badQuality.evidence={quality:qualityRef};
 const q=await prepareManifest(badQuality,dir,now);await assert.rejects(manageSpot(db,badQuality,q,sha(JSON.stringify(badQuality))));
 const revoke={version:p.version,action:"revoke-source",sourceId,identity,sourceTermsDigest:applied.sourceTermsDigest,reason:"operator-revoked"};
 const r=await prepareManifest(revoke,dir,now),rd=sha(JSON.stringify(revoke)),preview=await manageSpot(db,revoke,r,rd);
 // A crash leaves the protected root config marker present. Simulate actual
 // source temporarily disabled (prior approved exact scope remains immutable).
 const markerPath=join(dir,".spot-config"),release="a".repeat(40);
 const marker={version:1,release,source:sourceId,terms:applied.sourceTermsDigest,backup:"1-"+release,
   old:"1".repeat(64),new:"2".repeat(64),old_flag:"0",prior_source_enabled:true,stage:"backup-verified"};
 await writeFile(markerPath,JSON.stringify(marker),{mode:0o600});
 await db.query("update ta.onchain_spot_scan set enabled=false where id=$1",[sourceId]);
 // Even an approval acquired before the marker cannot be used after it.
 await assert.rejects(manageSpot(db,p,prepared,manifestDigest,dry.approvalDigest,markerPath),{message:"CONFIG_RELOAD_PENDING"});
 await assert.rejects(manageSpot(db,revoke,r,rd,preview.approvalDigest,markerPath),{message:"APPROVAL_OR_STATE_CHANGED"});
 // Emergency exact revoke is independently approved with marker bytes.
 const emergency=await manageSpot(db,revoke,r,rd,null,markerPath);assert.equal(emergency.configFence,sha(JSON.stringify(marker)));
 await manageSpot(db,revoke,r,rd,emergency.approvalDigest,markerPath);
 await assert.rejects(manageSpot(db,replacement,replacementPrepared,replacementDigest,replacementPreview.approvalDigest,markerPath),{message:"CONFIG_RELOAD_PENDING"});
 await assert.rejects(manageSpot(db,replacement,replacementPrepared,replacementDigest,null,markerPath),{message:"CONFIG_RELOAD_PENDING"});
 // Fresh test-only .1 source, then exact .2 reset. Protected manifest uses
 // independently new proof at a greater finalized height; no live provider.
 await rm(markerPath);
 const thirdId=randomUUID(),baseInstall={...p,sourceId:thirdId};
 t.after(async()=>{const cleanup=await admin("ta_paper");try{await cleanup.query("delete from ta.onchain_spot_scan where id=$1",[thirdId]);await cleanup.query("delete from ta.onchain_spot_request where endpoint='base-publicnode-keyless.1'");}finally{await cleanup.end();}});
 const bd=sha(JSON.stringify(baseInstall)),bp=await manageSpot(db,baseInstall,prepared,bd),ba=await manageSpot(db,baseInstall,prepared,bd,bp.approvalDigest);
 const observation2=meta(h(18010),h(18010).timestamp+100),finalized2=h(24000),confirmedAt2=finalized2.timestamp+2000;
 const proof2={...proof,observation:observation2,finalized:finalized2,confirmedAt:confirmedAt2,finalityEvidenceHash:sha(JSON.stringify(["pool-prospective.1",observation2.evidenceHash,[finalized2.number,finalized2.hash,finalized2.parentHash,finalized2.timestamp],confirmedAt2]))};
 const ev2={...evidence};ev2.phaseA=await write("phaseA2",{type:"base-current-proof-observation.1",observation:proof2.observation});
 ev2.phaseB=await write("phaseB2",{type:"base-finality-proof.1",finalized:proof2.finalized,confirmedAt:proof2.confirmedAt,finalityEvidenceHash:proof2.finalityEvidenceHash});
 for(const size of [1024,4096]){
  const prior=JSON.parse(await readFile(join(dir,evidence["sample"+size].file),"utf8"));
  ev2["sample"+size]=await write("sample2-"+size,{...prior,first:h(18020),last:h(18019+size),finalized:h(24001),sampled:h(18030),splitAt:18019+size/2});
 }
 const sr2={sample1024Hash:ev2.sample1024.sha256,sample4096Hash:ev2.sample4096.sha256};
 ev2.capacity=await write("capacity2",review("base-hour-capacity-review.2",{...sr2,dailyCap:3000,rollingFiveMinuteCap:142,mockHoursCovered:30,mockElapsedHours:24,mockRequestsIncludingHeadAnd429:2251,mockPeakFiveMinutes:71,mockAllEvents:true,noProviderQuotaClaim:true,actualDensityRiskReviewed:true,pauseOnCapacityFailure:true}));
 ev2.qualification=await write("qualification2",review("base-hour-range-review.2",{...sr2,trustedRpcCompletenessSemantics:true,noIndependentEveryLogProof:true,noSlaClaim:true,nonpriceSemantics:"pool-positive-input-or-zero-deltas.1",allEventsCounted:true,noNonpricePriceOrVolume:true,freshWarmup:true}));
 const replace={...p,action:"replace-source",sourceId:replacementId,previousSourceId:thirdId,previousSourceTermsDigest:ba.sourceTermsDigest,resetAcknowledged:true,proof:proof2,evidence:ev2};
 await assert.rejects(prepareManifest({...replace,resetAcknowledged:false},dir,now));
 const prep2=await prepareManifest(replace,dir,now),dig2=sha(JSON.stringify(replace));
 // The real worker claim holds lease; operator cannot interrupt it.
 const oldStore=onchainSpotStore(process.env);try{const lease=await oldStore.claim();assert.equal(lease.id,thirdId);assert.equal(await oldStore.consume(lease),true);await assert.rejects(manageSpot(db,replace,prep2,dig2),{message:"PREVIOUS_SOURCE_CHANGED"});await oldStore.defer(lease);}finally{await oldStore.close();}
 const debt=(await db.query("select count(*)::int n from ta.onchain_spot_request")).rows[0].n;
 const prev2=await manageSpot(db,replace,prep2,dig2);assert.equal(prev2.wireMode,"base-finalized-hour-slice.2");
 // Simulate failed insertion at SQL constraint after old revocation; transaction rollback preserves old.
 await assert.rejects(manageSpot(db,replace,{...prep2,terms:{...prep2.terms,hourSlicePolicy:{...prep2.terms.hourSlicePolicy,nonpriceSemantics:"invalid"}}},dig2,prev2.approvalDigest));
 assert.equal((await db.query("select revoked from ta.onchain_spot_scan where id=$1",[thirdId])).rows[0].revoked,false);
 const new2=await manageSpot(db,replace,prep2,dig2,prev2.approvalDigest);assert.ok(new2.sourceTermsDigest);
 assert.equal((await db.query("select revoked from ta.onchain_spot_scan where id=$1",[thirdId])).rows[0].revoked,true);
 assert.equal((await db.query("select count(*)::int n from ta.onchain_spot_request")).rows[0].n,debt);
 const newState=await manageSpot(db,{...inspect,sourceId:replacementId},{},sha("fixture-new-inspect"));assert.equal(newState.completeHours,0);assert.equal(newState.unscannedHours,192);assert.equal(newState.wireMode,"base-finalized-hour-slice.2");
 const revoke2={...revoke,sourceId:replacementId,sourceTermsDigest:new2.sourceTermsDigest},rvd2=sha(JSON.stringify(revoke2)),rvp2=await prepareManifest(revoke2,dir,now),rv2=await manageSpot(db,revoke2,rvp2,rvd2);await manageSpot(db,revoke2,rvp2,rvd2,rv2.approvalDigest);
 // Virgin .2 install action never replaces or reuses previous source evidence.
 const freshId=randomUUID(),expiredId=randomUUID();
 t.after(async()=>{const cleanup=await admin("ta_paper");try{await cleanup.query("delete from ta.onchain_spot_quality where scan_id=any($1::uuid[])",[[freshId,expiredId]]);await cleanup.query("delete from ta.onchain_spot_scan where id=any($1::uuid[])",[[freshId,expiredId]]);}finally{await cleanup.end();}});
 const {previousSourceId,previousSourceTermsDigest,resetAcknowledged,...freshBase}=replace;
 const reused={...freshBase,action:"install-source-v2",sourceId:freshId};
 const reusedPrep=await prepareManifest(reused,dir,now);
 await assert.rejects(manageSpot(db,reused,reusedPrep,sha(JSON.stringify(reused))),{message:"FRESH_ANCHOR_REQUIRED"});
 const observation3=meta(h(24010),h(24010).timestamp+100),finalized3=h(30000),confirmedAt3=finalized3.timestamp+2000;
 const proof3={...proof2,observation:observation3,finalized:finalized3,confirmedAt:confirmedAt3,finalityEvidenceHash:sha(JSON.stringify(["pool-prospective.1",observation3.evidenceHash,[finalized3.number,finalized3.hash,finalized3.parentHash,finalized3.timestamp],confirmedAt3]))};
 const ev3={...ev2};ev3.phaseA=await write("phaseA3",{type:"base-current-proof-observation.1",observation:proof3.observation});ev3.phaseB=await write("phaseB3",{type:"base-finality-proof.1",finalized:proof3.finalized,confirmedAt:proof3.confirmedAt,finalityEvidenceHash:proof3.finalityEvidenceHash});
 for(const size of [1024,4096]){
  const previous=JSON.parse(await readFile(join(dir,ev2["sample"+size].file),"utf8"));
  ev3["sample"+size]=await write("sample3-"+size,{...previous,first:h(24020),last:h(24019+size),finalized:h(30001),sampled:h(24030),splitAt:24019+size/2});
 }
 const sr3={sample1024Hash:ev3.sample1024.sha256,sample4096Hash:ev3.sample4096.sha256};
 for(const key of ["capacity","qualification"])ev3[key]=await write(key+"3",{...JSON.parse(await readFile(join(dir,ev2[key].file),"utf8")),...sr3});
 const virgin={...reused,proof:proof3,evidence:ev3},vp=await prepareManifest(virgin,dir,now),vd=sha(JSON.stringify(virgin));
 await assert.rejects(prepareManifest({...virgin,evidence:{...ev3,qualification:evidence.qualification}},dir,now));
 await assert.rejects(prepareManifest({...virgin,resetAcknowledged:true},dir,now));
 // A real expired but nonrevoked v2 row still occupies the grant; no bypass.
 const oldPolicy={...prep2.terms.hourSlicePolicy},oldTerms={...fixtureTerms(cut-2*H,142,3000),wireMode:"base-finalized-hour-slice.2",hourSlicePolicy:oldPolicy,hourSlicePolicyHash:prep2.terms.hourSlicePolicyHash,capacityEvidenceHash:prep2.terms.capacityEvidenceHash};
 await db.query("insert into ta.onchain_spot_scan(id,terms,valid_from,valid_until,next_block,prior_hash,prior_at,open_hour,last_finalized,chunk_blocks,enabled) values($1,$2,to_timestamp($3/1000.0),to_timestamp($4/1000.0),$5,$6,$7,$8,$9,4096,true)",[expiredId,JSON.stringify(oldTerms),oldTerms.reviewedAt,cut-H,oldTerms.anchorBlock+1,oldTerms.anchorHash,oldTerms.anchorAt,oldTerms.startHour,JSON.stringify(oldTerms.poolProspective.finalized)]);
 await assert.rejects(manageSpot(db,virgin,vp,vd),{message:"SOURCE_CONFLICT"});
 const expiredState=await manageSpot(db,{...inspect,sourceId:expiredId},{},sha("expired-inspect"));
 const expire={...revoke,sourceId:expiredId,sourceTermsDigest:expiredState.sourceTermsDigest,reason:"expired"},ep=await prepareManifest(expire,dir,now),ed=sha(JSON.stringify(expire)),er=await manageSpot(db,expire,ep,ed);await manageSpot(db,expire,ep,ed,er.approvalDigest);
 const freshPreview=await manageSpot(db,virgin,vp,vd);assert.equal(freshPreview.wireMode,"base-finalized-hour-slice.2");assert.ok(freshPreview.previousFinalized.height>=24000);
 const freshApply=await manageSpot(db,virgin,vp,vd,freshPreview.approvalDigest);
 const virginState=await manageSpot(db,{...inspect,sourceId:freshId},{},sha("virgin-inspect"));assert.equal(virginState.completeHours,0);assert.equal(virginState.previousQualityId,null);assert.equal(virginState.maxObservedNonpriceBps,null);assert.equal(virginState.rollingDay,debt);
 await assert.rejects(manageSpot(db,virgin,vp,vd),{message:"SOURCE_CONFLICT"});
 const freshRevoke={...revoke,sourceId:freshId,sourceTermsDigest:freshApply.sourceTermsDigest},frp=await prepareManifest(freshRevoke,dir,now),frd=sha(JSON.stringify(freshRevoke)),fr=await manageSpot(db,freshRevoke,frp,frd);await manageSpot(db,freshRevoke,frp,frd,fr.approvalDigest);
 const {n}=(await db.query("select count(*)::int n from ta.onchain_spot_scan where enabled and not revoked")).rows[0];
 assert.equal(n,0);
 const store=onchainSpotStore(process.env);let rpcConstructed=0;
 try{
   assert.deepEqual(await store.claim(),{});
   const scheduler=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},new AbortController().signal,store,()=>{rpcConstructed++;throw Error("unexpected source");});
   await scheduler.poll();assert.equal(rpcConstructed,0);
 }finally{await store.close();}

 assert.equal((await db.query("select revoked,enabled from ta.onchain_spot_scan where id=$1",[sourceId])).rows[0].revoked,true);
});
test("quality approval binds 192 real fixture window even when stringent threshold fails, renewal and revoke purge",{timeout:60000},async t=>{
 const dir=await mkdtemp(join(tmpdir(),"spot-quality-fixture-")),db=await admin("ta_paper"),sourceId=randomUUID(),qualityId=randomUUID(),renewalId=randomUUID();
 t.after(async()=>{try{
  await db.query("delete from ta.onchain_spot_quality where scan_id=$1",[sourceId]);await db.query("delete from ta.onchain_spot_bar where scan_id=$1",[sourceId]);
  await db.query("delete from ta.onchain_spot_scan where id=$1",[sourceId]);
 }finally{await db.end();await rm(dir,{recursive:true,force:true});}});
 const now=Date.now(),cut=Math.floor(now/H)*H,from=cut-192*H,policy={version:hourSliceVersion,qualificationEvidenceHash:"d".repeat(64),maxBlocks:4096,maxLogs:1000,metadataAgeMs:900000},
  terms={...fixtureTerms(from,142,3000),wireMode:hourSliceVersion,hourSlicePolicy:policy,hourSlicePolicyHash:hourSlicePolicyDigest(policy),capacityEvidenceHash:"e".repeat(64)};
 const identity=terms.identity,prior=header(999,cut-1000),cached=meta(header(1000,Math.floor(now/1000)*1000),now);
 // Privileged synthetic fixture represents already elapsed warmup, never actual activation.
 await db.query("insert into ta.onchain_spot_scan(id,terms,valid_from,valid_until,next_block,prior_hash,prior_at,open_hour,enabled,last_success,health,last_finalized,last_metadata_evidence,chunk_blocks,last_header,cached_metadata,phase) values($1,$2,to_timestamp($3/1000.0),clock_timestamp()+interval '2 hours',1000,$4,$5,$6,true,clock_timestamp(),'ready',$7,$8,4096,$9,$10,'[0,199]')",
 [sourceId,JSON.stringify(terms),terms.reviewedAt,prior.hash,prior.timestamp,cut,JSON.stringify(prior),cached.evidenceHash,JSON.stringify(prior),JSON.stringify(cached)]);
 for(let i=0;i<192;i++){
  const opensAt=from+i*H,price=1000+i,v={identity,termsEvidenceHash:terms.termsEvidenceHash,poolEvidenceHash:terms.poolEvidenceHash,chainId:8453,pool:terms.pool,opensAt,closesAt:opensAt+H,
    availableAt:now,open:String(price),high:String(price+1),low:String(price-1),close:String(price),trades:i===0?1:3,volume:"1",quoteVolume:"1000",base:"WETH",quote:"USDC",
    basis:"finalized_pool_swap_average",receipt:(i+1).toString(16).padStart(64,"0"),executionAuthority:"NONE"};
  await db.query("insert into ta.onchain_spot_bar(scan_id,opens_at,candle,proof) values($1,$2,$3,$4)",[sourceId,opensAt,JSON.stringify(v),v.receipt]);
 }
 const base={version:"tradeastra-spot-operator.1",identity,sourceId},inspect={...base,action:"inspect"};
 const summary=await manageSpot(db,inspect,{},sha(JSON.stringify(inspect)));assert.equal(summary.completeHours,192);assert.equal(summary.minTrades,1);
 const reviewedAt=now,thresholds={minTradesPerHour:3,minQuoteVolume:"100",maxHourlyRangeRatio:"0.2"};
 const evidenceBody={type:"base-spot-quality-review.1",sourceIdentity:identity,reviewedAt,approved:true,reviewer:"disposable fixture",rationale:"Synthetic fixture demonstrates independent thresholds need not be lowered to produce a result.",
  windowProof:summary.windowProof,cut,thresholds,liquidityAndManipulationReviewed:true,noExecutionOrConfidenceClaim:true};
 const raw=Buffer.from(JSON.stringify(evidenceBody));await writeFile(join(dir,"quality.json"),raw,{mode:0o600});
 const p={...base,action:"review-quality",sourceTermsDigest:summary.sourceTermsDigest,qualityId,previousQualityId:null,reviewedAt,validUntil:now+H,cut,windowProof:summary.windowProof,thresholds,evidence:{quality:{file:"quality.json",sha256:sha(raw)}}};
 const q=await prepareManifest(p,dir,now),digest=sha(JSON.stringify(p)),preview=await manageSpot(db,p,q,digest);assert.equal(preview.qualifiedHours,191);
 await db.query("update ta.onchain_spot_bar set candle=jsonb_set(candle,'{open}','\"1000.1\"'::jsonb) where scan_id=$1 and opens_at=$2",[sourceId,from]);
 await assert.rejects(manageSpot(db,p,q,digest,preview.approvalDigest));
 await db.query("update ta.onchain_spot_bar set candle=jsonb_set(candle,'{open}','\"1000\"'::jsonb) where scan_id=$1 and opens_at=$2",[sourceId,from]);
 await manageSpot(db,p,q,digest,preview.approvalDigest);
 const renew={...p,qualityId:renewalId,previousQualityId:qualityId},renewed=await prepareManifest(renew,dir,now),renewDigest=sha(JSON.stringify(renew));
 const renewPreview=await manageSpot(db,renew,renewed,renewDigest);await manageSpot(db,renew,renewed,renewDigest,renewPreview.approvalDigest);
 assert.equal((await db.query("select revoked from ta.onchain_spot_quality where id=$1",[qualityId])).rows[0].revoked,true);
 const revoke={...base,action:"revoke-source",sourceTermsDigest:summary.sourceTermsDigest,reason:"operator-revoked"},r=await prepareManifest(revoke,dir,now),rd=sha(JSON.stringify(revoke)),rp=await manageSpot(db,revoke,r,rd);
 await manageSpot(db,revoke,r,rd,rp.approvalDigest);
 assert.equal((await db.query("select count(*)::int n from ta.onchain_spot_bar where scan_id=$1",[sourceId])).rows[0].n,0);
 assert.equal((await db.query("select revoked from ta.onchain_spot_quality where id=$1",[renewalId])).rows[0].revoked,true);
});

// A retained prior script file cannot satisfy the exact deployed path check.
test("operator rejects a retained older release artifact",async t=>{
 const dir=await mkdtemp(join(tmpdir(),"spot-operator-release-"));t.after(()=>rm(dir,{recursive:true,force:true}));
 const old=join(dir,"old","db","scripts"),active=join(dir,"active","db","scripts");
 await mkdir(old,{recursive:true});await mkdir(active,{recursive:true});
 const name="configure-onchain-spot.mjs",current=join(dir,"current");
 await writeFile(join(old,name),"// old",{mode:0o600});await writeFile(join(active,name),"// current",{mode:0o600});
 await symlink(join(dir,"active"),current);
 await assert.rejects(verifyDeployedOperator(join(old,name),current),{message:"DEPLOYED_OPERATOR_REQUIRED"});
 await verifyDeployedOperator(join(active,name),current);
});

// Exact documented current/db/scripts path must enter main even through a
// symlink. Invalid profile intentionally stops before credentials or DB.
test("operator CLI symlink entry invokes main and module import stays inert",async t=>{
 const dir=await mkdtemp(join(tmpdir(),"spot-operator-cli-"));t.after(()=>rm(dir,{recursive:true,force:true}));
 const release=fileURLToPath(new URL("../",import.meta.url)),current=join(dir,"current");
 await symlink(release,current,"junction");
 const cli=join(current,"db","scripts","configure-onchain-spot.mjs");
 const env={PATH:process.env.PATH,TA_SPOT_OPERATOR_PROFILE:"invalid-entry-test"};
 for(const argv of [[cli],[cli,"--apply"]]){
  const proc=spawnSync(process.execPath,argv,{env,encoding:"utf8",timeout:10000});
  assert.equal(proc.status,1);assert.equal(proc.stdout,"");
  assert.match(proc.stderr,/^Spot operator action rejected; verify reviewed evidence, exact manifest, migration\/role state and approval digest\./);
 }
 const imported=spawnSync(process.execPath,["--input-type=module","-e","await import("+JSON.stringify(pathToFileURL(cli).href)+")"],{env,encoding:"utf8",timeout:10000});
 assert.equal(imported.status,0);assert.equal(imported.stdout,"");assert.equal(imported.stderr,"");
});
