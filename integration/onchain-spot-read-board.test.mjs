import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {fixtureTerms,header,hash,meta} from "../tests/fixtures/onchain-prospective.mjs";
import {hourSliceVersion,hourSlicePolicyDigest} from "../src/marketData/onchain/hourSlice.ts";
import {spotEvaluationStore} from "../src/picks/intelligence/onchain/evaluationStore.ts";
import {computeSpot} from "../src/picks/intelligence/onchain/evaluation.ts";
import {readSpotBoard} from "../src/picks/intelligence/onchain/board.ts";

test("stored spot board remains unavailable without rights and quality, then publishes only fenced fresh descriptive research",{timeout:60000},async t=>{
 const env={...process.env,TA_ONCHAIN_SPOT_PICKS:"1"},db=await admin("ta_paper"),a=spotEvaluationStore(env),b=spotEvaluationStore(env);
 const linear=new pg.Client({host:env.B03_HOST,port:Number(env.B03_PORT),database:"ta_paper",user:"ta_paper_linear",password:env.B12_LINEAR_PAPER_PASSWORD});
 const backtest=new pg.Client({host:env.B03_HOST,port:Number(env.B03_PORT),database:"ta_backtest",user:"ta_backtest_linear",password:env.B12_LINEAR_BACKTEST_PASSWORD});
 await linear.connect();await backtest.connect();const id=randomUUID(),qid=randomUUID();
 t.after(async()=>{try{await db.query("delete from ta.onchain_spot_quality where scan_id=$1",[id]);
 await db.query("delete from ta.onchain_spot_bar where scan_id=$1",[id]);await db.query("delete from ta.onchain_spot_scan where id=$1",[id]);}
 finally{await Promise.all([a.close(),b.close(),db.end(),linear.end(),backtest.end()]);}});
 assert.equal((await readSpotBoard({},a)).status,"disabled");
 assert.equal((await readSpotBoard(env,a)).status,"unconfigured");assert.deepEqual(await a.claim(),{});
 await assert.rejects(linear.query("select * from ta.onchain_spot_quality"),{code:"42501"});
 await assert.rejects(backtest.query("select ta.onchain_spot_eval_job('read','{}')"),{code:"42501"});
 const now=Date.now(),H=3600000,cut=Math.floor(now/H)*H,from=cut-192*H,pool="0xd0b53d9277642d899df5c87a3966a349a798f224";
 const hourPolicy={version:hourSliceVersion,qualificationEvidenceHash:"e".repeat(64),maxBlocks:4096,maxLogs:1000,metadataAgeMs:900000};
 const terms={...fixtureTerms(from,142,3000),wireMode:hourSliceVersion,hourSlicePolicy:hourPolicy,
   hourSlicePolicyHash:hourSlicePolicyDigest(hourPolicy),capacityEvidenceHash:"f".repeat(64)};
 const identity=terms.identity;
 // Disposable fixture only, representing 192 retained synthetic test candles
 // under explicit mock source mode. No real data grants or network access.
 const prior=header(99,cut-1000),cached=meta(header(100,Math.floor(now/1000)*1000),now);
 await db.query("insert into ta.onchain_spot_scan(id,terms,valid_from,valid_until,next_block,prior_hash,prior_at,open_hour,enabled,last_success,health,last_finalized,last_metadata_evidence,chunk_blocks,last_header,cached_metadata,phase) values($1,$2,to_timestamp($3/1000.0),clock_timestamp()+interval '20 minutes',100,$4,$5,$6,true,clock_timestamp(),'ready',$7,$8,4096,$9,$10,'[0,199]')",
 [id,JSON.stringify(terms),terms.reviewedAt,prior.hash,prior.timestamp,cut,JSON.stringify(prior),cached.evidenceHash,JSON.stringify(prior),JSON.stringify(cached)]);
 const bars=Array.from({length:192},(_,i)=>{
  const opensAt=from+i*H,price=1000+i;
  return {identity,termsEvidenceHash:terms.termsEvidenceHash,poolEvidenceHash:terms.poolEvidenceHash,chainId:8453,pool,opensAt,
   closesAt:opensAt+H,availableAt:now,open:String(price),high:String(price+1),low:String(price-1),close:String(price),
   trades:3,volume:"1",quoteVolume:"1000",base:"WETH",quote:"USDC",basis:"finalized_pool_swap_average",
   receipt:(i+1).toString(16).padStart(64,"0"),executionAuthority:"NONE"};
 });
 for(const [i,v] of bars.entries())await db.query("insert into ta.onchain_spot_bar(scan_id,opens_at,candle,proof) values($1,$2,$3,$4)",[id,v.opensAt,i===0?null:JSON.stringify(v),v.receipt]);
 let board=await readSpotBoard(env,a);assert.equal(board.status,"warming");assert.equal(board.coverage.missingHours,1);
 assert.equal(board.instrument.evidence,"finalized-hour-range-sampled-hashes");
 assert.equal(board.coverage.completeHours,191);assert.equal(board.coverage.unscannedHours,0);assert.equal(board.coverage.qualifiedHours,null);
 assert.deepEqual(await a.claim(),{});
 await db.query("update ta.onchain_spot_bar set candle=$3 where scan_id=$1 and opens_at=$2",[id,bars[0].opensAt,JSON.stringify(bars[0])]);
 board=await readSpotBoard(env,a);assert.equal(board.reason,"quality_policy_required");assert.equal(board.coverage.completeHours,192);
 await db.query("update ta.onchain_spot_scan set health='degraded',reason='source_capacity_insufficient' where id=$1",[id]);
 board=await readSpotBoard(env,a);assert.equal(board.status,"degraded");assert.equal(board.reason,"source_capacity_insufficient");assert.equal(board.observation,null);
 assert.deepEqual(await a.claim(),{});
 await db.query("update ta.onchain_spot_scan set health='ready',reason=null where id=$1",[id]);
 const policy={qualityEvidenceHash:"e".repeat(64),reviewedAt:now-1000,minTradesPerHour:3,minQuoteVolume:"100",maxHourlyRangeRatio:"0.2"};
 await db.query("insert into ta.onchain_spot_quality(id,scan_id,policy,valid_from,valid_until) values($1,$2,$3,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes')",[qid,id,JSON.stringify(policy)]);
 assert.deepEqual(await a.claim(),{});
 await assert.rejects(linear.query("update ta.onchain_spot_quality set enabled=true where id=$1",[qid]),{code:"42501"});
 await db.query("update ta.onchain_spot_quality set enabled=true where id=$1",[qid]);
 board=await readSpotBoard(env,a);assert.equal(board.reason,"awaiting_evaluation");assert.equal(board.coverage.qualifiedHours,192);
 await db.query("update ta.onchain_spot_bar set candle=jsonb_set(candle,'{quoteVolume}','\"1\"'::jsonb) where scan_id=$1 and opens_at=$2",[id,bars[0].opensAt]);
 board=await readSpotBoard(env,a);assert.equal(board.status,"degraded");assert.equal(board.reason,"insufficient_quality");assert.equal(board.coverage.qualifiedHours,191);
 assert.deepEqual(await a.claim(),{});
 await db.query("update ta.onchain_spot_bar set candle=$3 where scan_id=$1 and opens_at=$2",[id,bars[0].opensAt,JSON.stringify(bars[0])]);
 const claims=await Promise.all([a.claim(),b.claim()]),job=claims.find(x=>x.lease);assert.equal(claims.filter(x=>x.lease).length,1);
 assert.ok(job);assert.equal(job.bars.length,192);assert.equal(await a.valid(job),true);
 // Even a privileged fixture correction preserving an old receipt must fence
 // evaluation of the earlier exact candle snapshot. Restore before compute.
 const changed={...bars[0],open:"1000.1"};
 await db.query("update ta.onchain_spot_bar set candle=$3 where scan_id=$1 and opens_at=$2",[id,bars[0].opensAt,JSON.stringify(changed)]);
 assert.equal(await a.valid(job),false);
 await db.query("update ta.onchain_spot_bar set candle=$3 where scan_id=$1 and opens_at=$2",[id,bars[0].opensAt,JSON.stringify(bars[0])]);
 assert.equal(await a.valid(job),true);
 await assert.rejects(db.query("update ta.onchain_spot_quality set policy=policy||'{\"minTradesPerHour\":1}' where id=$1",[qid]),{code:"42501"});
 const o=await computeSpot(job,Date.now(),new AbortController().signal);assert.equal(o.direction,"bullish");
 await assert.rejects(a.commit(job,{...o,confidencePct:99}),{code:"22023"});
 await assert.rejects(a.commit(job,{...o,direction:"bearish"}),{code:"22023"});
 assert.equal(await a.commit(job,o),true);
 board=await readSpotBoard(env,a);assert.equal(board.status,"ready");assert.equal(board.coverage.qualifiedHours,192);
 assert.equal(board.observation.referencePrice,"1191");assert.equal(board.observation.confidencePct,null);assert.equal(board.historyAvailable,false);
 assert.equal(board.observation.termsEvidenceHash,undefined);assert.equal(board.observation.receipt,undefined);
 assert.deepEqual(await a.claim(),{});
 await db.query("update ta.onchain_spot_bar set candle=$3 where scan_id=$1 and opens_at=$2",[id,bars[0].opensAt,JSON.stringify(changed)]);
 board=await readSpotBoard(env,a);assert.equal(board.status,"warming");assert.equal(board.observation,null);
 const corrected=await a.claim();assert.ok(corrected.lease);
 await db.query("update ta.onchain_spot_scan set revoked=true where id=$1",[id]);
 board=await readSpotBoard(env,a);assert.equal(board.status,"unconfigured");assert.equal(board.observation,null);
 const stored=await db.query("select observation from ta.onchain_spot_quality where id=$1",[qid]);assert.equal(stored.rows[0].observation,null);
});

test("strict capacity-blocked grant reports exact evidence mode without an observation",async t=>{
 const db=await admin("ta_paper"),store=spotEvaluationStore(process.env),id=randomUUID(),H=3600000,from=Math.floor(Date.now()/H)*H-H;
 t.after(async()=>{try{await db.query("delete from ta.onchain_spot_scan where id=$1",[id]);}finally{await store.close();await db.end();}});
 const terms=fixtureTerms(from,142,3000);
 await db.query("insert into ta.onchain_spot_scan(id,terms,valid_from,valid_until,next_block,prior_hash,prior_at,open_hour,last_finalized,enabled,health,reason) values($1,$2,to_timestamp($3/1000.0),clock_timestamp()+interval '20 minutes',2,$4,$5,$6,$7,true,'degraded','source_capacity_insufficient')",
 [id,JSON.stringify(terms),terms.reviewedAt,terms.anchorHash,terms.anchorAt,from,JSON.stringify(terms.poolProspective.finalized)]);
 const board=await readSpotBoard({TA_ONCHAIN_SPOT_PICKS:"1"},store);
 assert.equal(board.status,"degraded");assert.equal(board.reason,"source_capacity_insufficient");
 assert.equal(board.instrument.evidence,"finalized-per-swap-block-headers");assert.equal(board.observation,null);
 assert.equal(board.coverage.completeHours,0);assert.equal(board.coverage.unscannedHours,192);
 assert.equal(board.historyAvailable,false);assert.deepEqual(await store.claim(),{});
});
