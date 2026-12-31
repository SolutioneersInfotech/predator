import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {spotSourceIdentity} from "../src/marketData/onchain/uniswapV3.ts";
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
 const identity=spotSourceIdentity(8453,pool),hash=n=>"0x"+BigInt(n).toString(16).padStart(64,"0");
 const terms={chainId:8453,pool,identity,endpoint:"base-publicnode-keyless.1",termsEvidenceHash:"a".repeat(64),
  poolEvidenceHash:"b".repeat(64),budgetEvidenceHash:"c".repeat(64),anchorEvidenceHash:"d".repeat(64),
  anchorBlock:0,anchorHash:hash(0),anchorAt:from-2000,startHour:from,maxRequestsPer5m:100,maxRequestsPerDay:1000,
  reviewedAt:now-1000,automatedRead:true,derivedDisplay:true,internalRetention:true,authenticatedAudience:true,completenessReviewed:true};
 await db.query("insert into ta.onchain_spot_scan(id,terms,valid_from,valid_until,next_block,prior_hash,prior_at,open_hour,enabled,last_success,health) values($1,$2,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '20 minutes',100,$3,$4,$5,true,clock_timestamp(),'ready')",
 [id,JSON.stringify(terms),hash(99),cut,cut]);
 const bars=Array.from({length:192},(_,i)=>{
  const opensAt=from+i*H,price=1000+i;
  return {identity,termsEvidenceHash:terms.termsEvidenceHash,poolEvidenceHash:terms.poolEvidenceHash,chainId:8453,pool,opensAt,
   closesAt:opensAt+H,availableAt:now,open:String(price),high:String(price+1),low:String(price-1),close:String(price),
   trades:3,volume:"1",quoteVolume:"1000",base:"WETH",quote:"USDC",basis:"finalized_pool_swap_average",
   receipt:(i+1).toString(16).padStart(64,"0"),executionAuthority:"NONE"};
 });
 for(const [i,v] of bars.entries())await db.query("insert into ta.onchain_spot_bar(scan_id,opens_at,candle,proof) values($1,$2,$3,$4)",[id,v.opensAt,i===0?null:JSON.stringify(v),v.receipt]);
 let board=await readSpotBoard(env,a);assert.equal(board.status,"warming");assert.equal(board.coverage.missingHours,1);
 assert.equal(board.coverage.completeHours,191);assert.equal(board.coverage.unscannedHours,0);assert.equal(board.coverage.qualifiedHours,null);
 assert.deepEqual(await a.claim(),{});
 await db.query("update ta.onchain_spot_bar set candle=$3 where scan_id=$1 and opens_at=$2",[id,bars[0].opensAt,JSON.stringify(bars[0])]);
 board=await readSpotBoard(env,a);assert.equal(board.reason,"quality_policy_required");assert.equal(board.coverage.completeHours,192);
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
