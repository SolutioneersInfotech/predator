import test from "node:test";
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import pg from "pg";
import {admin} from "../db/scripts/admin.mjs";
import {manageSpot} from "../db/scripts/configure-onchain-spot.mjs";
import {readSpotBoard} from "../src/picks/intelligence/onchain/board.ts";
import {onchainSpotStore} from "../src/picks/intelligence/onchain/store.ts";
import {fixtureTerms,header,hash,meta} from "../tests/fixtures/onchain-prospective.mjs";
import {hourSliceVersion,hourSlicePolicyDigest,readFinalizedHourSlice,readFinalizedHourSliceV2} from "../src/marketData/onchain/hourSlice.ts";
import {spotIdentity,SWAP_TOPIC} from "../src/marketData/onchain/uniswapV3.ts";
import {advanceHourSlice,advanceHourSliceV2} from "../src/picks/intelligence/onchain/ingestion.ts";

// Disposable SQL boundary fixtures only. Synthetic canonical geometry and actual
// .2 decoder/adapter/accumulator exercise the worker DB contract. No live RPC.
const H=3600000,V2="base-finalized-hour-slice.2",semantics="pool-positive-input-or-zero-deltas.1";
const sha=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex");
const policy1={version:hourSliceVersion,qualificationEvidenceHash:"d".repeat(64),maxBlocks:4096,maxLogs:1000,metadataAgeMs:900000};
const policy2={...policy1,version:V2,qualificationEvidenceHash:"e".repeat(64),nonpriceSemantics:semantics};
const terms1=from=>({...fixtureTerms(from,142,3000),wireMode:hourSliceVersion,hourSlicePolicy:policy1,hourSlicePolicyHash:hourSlicePolicyDigest(policy1),capacityEvidenceHash:"f".repeat(64)});
const terms2=from=>({...terms1(from),termsEvidenceHash:"b".repeat(64),wireMode:V2,hourSlicePolicy:policy2,
 hourSlicePolicyHash:sha([V2,policy2.qualificationEvidenceHash,4096,1000,900000,semantics])});
const insert=(db,id,t,enabled=true)=>db.query(
 "insert into ta.onchain_spot_scan(id,terms,valid_from,valid_until,next_block,prior_hash,prior_at,open_hour,last_finalized,chunk_blocks,enabled) values($1,$2,to_timestamp($3/1000.0),clock_timestamp()+interval '20 minutes',$4,$5,$6,$7,$8,4096,$9)",
 [id,JSON.stringify(t),t.reviewedAt,t.anchorBlock+1,t.anchorHash,t.anchorAt,t.startHour,JSON.stringify(t.poolProspective.finalized),enabled]);
const audit=(receipt,priced,zeroOutput,zeroDeltas)=>({version:"spot-hour-event-audit.1",eventCount:priced+zeroOutput+zeroDeltas,pricedCount:priced,
 positiveInputZeroOutputCount:zeroOutput,zeroDeltasCount:zeroDeltas,receipt});
const partialAudit=(p,zeroOutput,zeroDeltas)=>({...p,eventCount:p.trades+zeroOutput+zeroDeltas,positiveInputZeroOutputCount:zeroOutput,zeroDeltasCount:zeroDeltas});
const snapshot=async(db,id)=>(await db.query("select next_block,partial,open_hour,lease,last_success from ta.onchain_spot_scan where id=$1",[id])).rows[0];
const cleanup=async(db,ids)=>{
 await db.query("delete from ta.onchain_spot_quality where scan_id=any($1::uuid[])",[ids]);
 await db.query("delete from ta.onchain_spot_bar where scan_id=any($1::uuid[])",[ids]);
 await db.query("delete from ta.onchain_spot_scan where id=any($1::uuid[])",[ids]);
 await db.query("delete from ta.onchain_spot_request where endpoint='base-publicnode-keyless.1'");
};
function linearClient(database="ta_paper"){
 const paper=database==="ta_paper";return new pg.Client({host:process.env.B03_HOST,port:Number(process.env.B03_PORT),database,
 user:paper?"ta_paper_linear":"ta_backtest_linear",password:paper?process.env.B12_LINEAR_PAPER_PASSWORD:process.env.B12_LINEAR_BACKTEST_PASSWORD});
}

test("versioned .2 grant, atomic replacement rollback, old fenced lease and shared quota survive; .2 capped commits persist all-event audit", {timeout:60000},async t=>{
 const db=await admin("ta_paper"),old=randomUUID(),fresh=randomUUID(),bad=randomUUID();let store=onchainSpotStore(process.env);
 t.after(async()=>{try{await cleanup(db,[old,fresh,bad]);}finally{await store.close();await db.end();}});
 const from=Math.floor(Date.now()/H)*H-3*H,prior=terms1(from),terms=terms2(from),legacy={...terms,...{wireMode:hourSliceVersion,hourSlicePolicy:policy1,hourSlicePolicyHash:hourSlicePolicyDigest(policy1)}};
 await assert.rejects(insert(db,bad,{...terms,hourSlicePolicy:{...policy2,nonpriceSemantics:"unknown"}}),{code:"23514"});
 await assert.rejects(insert(db,bad,{...terms,hourSlicePolicy:policy1}),{code:"23514"});
 await insert(db,old,prior);const oldLease=await store.claim();assert.equal(oldLease.id,old);assert.equal(await store.consume(oldLease),true);
 const oldState=await snapshot(db,old);
 await db.query("begin");
 try{
  await db.query("update ta.onchain_spot_scan set revoked=true,enabled=false where id=$1",[old]);
  await assert.rejects(insert(db,bad,{...terms,hourSlicePolicy:{...policy2,nonpriceSemantics:"unknown"}}),{code:"23514"});
 }finally{await db.query("rollback");}
 assert.deepEqual(await snapshot(db,old),oldState);assert.equal(await store.valid(oldLease),true);
 // Test the database fence even against a snapshot of a formerly active lease;
 // the separately tested root operator also requires no live lease at apply.
 await db.query("begin");
 try{await db.query("update ta.onchain_spot_scan set revoked=true,enabled=false where id=$1",[old]);await insert(db,fresh,terms);await db.query("commit");}
 catch(e){await db.query("rollback");throw e;}
 assert.equal(await store.valid(oldLease),false);assert.equal(await store.consume(oldLease),false);
 assert.equal((await db.query("select count(*)::int n from ta.onchain_spot_request")).rows[0].n,1);
 await assert.rejects(db.query("update ta.onchain_spot_scan set terms=terms||'{\"maxRequestsPerDay\":2999}' where id=$1",[fresh]),{code:"42501"});
 let lease=await store.claim();assert.equal(lease.id,fresh);assert.equal(lease.terms.wireMode,V2);
 await assert.rejects(store.blockCapacity(lease),{code:"22023"});
 assert.equal(await store.fail(lease,300000,true,false),true);
 await db.query("update ta.onchain_spot_scan set due=clock_timestamp() where id=$1",[fresh]);
 lease=await store.claim();assert.equal(lease.chunkBlocks,4096);await store.defer(lease);
 // Exercise reserve (41 requests) and exact shared rolling window; no grant resets debt.
 await db.query("insert into ta.onchain_spot_request(endpoint,requested_at) select 'base-publicnode-keyless.1',clock_timestamp() from generate_series(1,101)");
 await db.query("update ta.onchain_spot_scan set due=clock_timestamp() where id=$1",[fresh]);
 assert.deepEqual(await store.claim(),{});
 await db.query("update ta.onchain_spot_request set requested_at=clock_timestamp()-interval '6 minutes'");
 await db.query("insert into ta.onchain_spot_request(endpoint,requested_at) select 'base-publicnode-keyless.1',clock_timestamp()-interval '6 minutes' from generate_series(1,2858)");
 assert.deepEqual(await store.claim(),{}); // 2960 debt +41 >3000
 await db.query("delete from ta.onchain_spot_request where requested_at<=clock_timestamp()-interval '5 minutes'");
 // Actual versioned adapter decodes canonical synthetic nonprice logs and
 // persists its exact receipt through the real worker DB boundary.
 const now=Date.now(),h=n=>header(n,terms.anchorAt+Math.floor((n-1)/5)*1000),qty=n=>"0x"+n.toString(16),atTime=t=>1+Math.floor((t-terms.anchorAt)/1000)*5;
 const canonical=n=>({number:qty(n),hash:hash(n),parentHash:hash(n-1),timestamp:qty(h(n).timestamp/1000)}),
 words=n=>BigInt.asUintN(256,BigInt(n)).toString(16).padStart(64,"0"),market=spotIdentity(8453);
 const rpc=async(m,p)=>{
  if(m==="eth_chainId")return qty(8453);
  if(m==="eth_getBlockByNumber")return canonical(p[0]==="finalized"?atTime(now-1200000):p[0]==="latest"?atTime(now):Number(BigInt(p[0])));
  if(m==="eth_call")return p[0].to===market.factory?"0x"+terms.pool.slice(2).padStart(64,"0"):"0x"+words(p[0].to===market.baseToken?18:6);
  if(m==="eth_getLogs"){
   const first=Number(BigInt(p[0].fromBlock)),last=Number(BigInt(p[0].toBlock));
   return [first,first+1,first+2].filter(n=>n<=last).map((n,i)=>({address:terms.pool,removed:false,blockNumber:qty(n),blockHash:hash(n),transactionHash:hash(n+1000000),transactionIndex:qty(0),logIndex:qty(i),topics:[SWAP_TOPIC,hash(1),hash(2)],data:"0x"+[i===0?1n:i===2&&h(n).timestamp>=from+H?10n**18n:0n,i===2&&h(n).timestamp>=from+H?-2000n*10n**6n:0n,2n**96n,123n,0n].map(words).join("")}));
  }throw Error("unexpected mock method");
 };
 let sealed=0,rejected=0;
 for(let i=0;i<13&&sealed<2;i++){
  if(i===3||i===8){await store.close();store=onchainSpotStore(process.env);}
  // Disposable clock fixtures simulate elapsed burst windows without changing
  // the 24-hour debt or touching a real provider. Retain all request rows.
  if(i>0&&i%4===0)await db.query("update ta.onchain_spot_request set requested_at=requested_at-interval '6 minutes'");
  await db.query("update ta.onchain_spot_scan set due=clock_timestamp() where id=$1",[fresh]);
  lease=await store.claim();assert.equal(lease.id,fresh);
  const slice=await readFinalizedHourSliceV2({...terms,validUntil:lease.until},policy2,lease.nextBlock,lease.nextBlock+4095,lease.priorHash,rpc,
   async()=>assert.equal(await store.valid(lease),true),()=>store.consume(lease),Date.now,lease.cachedMetadata??undefined);
  const commit=advanceHourSliceV2(terms,lease.until,lease,slice,Date.now());
  const saved=await snapshot(db,fresh);
  const invalid=[];
  invalid.push({...commit,slice:{...commit.slice,version:"base-finalized-hour-slice.1"}});
  if(commit.partial){
   invalid.push({...commit,partial:{...commit.partial,eventCount:commit.partial.eventCount+1}});
   invalid.push({...commit,partial:{...commit.partial,eventCount:String(commit.partial.eventCount)}});
   invalid.push({...commit,partial:{...commit.partial,eventCount:10000001,positiveInputZeroOutputCount:10000001,zeroDeltasCount:0}});
   invalid.push({...commit,partial:{...commit.partial,eventCount:commit.partial.eventCount+1000,positiveInputZeroOutputCount:commit.partial.positiveInputZeroOutputCount+1000}});
   if(lease.partial)invalid.push({...commit,partial:{...commit.partial,eventCount:0,positiveInputZeroOutputCount:0,zeroDeltasCount:0}});
  }
  if(commit.bars.length){
   const b=commit.bars[0];invalid.push({...commit,bars:[{opensAt:b.opensAt,candle:b.candle,proof:b.proof}]});
   invalid.push({...commit,bars:[{...b,eventAudit:{...b.eventAudit,receipt:"0".repeat(64)}}]});
   invalid.push({...commit,bars:[{...b,eventAudit:{...b.eventAudit,pricedCount:1,eventCount:b.eventAudit.eventCount+1}}]});
  }
  for(const v of invalid){await assert.rejects(store.commit(lease,v),{code:"22023"});assert.deepEqual(await snapshot(db,fresh),saved);rejected++;}
  assert.equal(await store.commit(lease,commit),true);sealed+=commit.bars.length;
  assert.equal(await store.valid(lease),false);
 }
 assert.ok(rejected>=20);assert.equal(sealed,2);
 const rows=(await db.query("select candle,proof,event_audit from ta.onchain_spot_bar where scan_id=$1 order by opens_at",[fresh])).rows;
 assert.equal(rows.length,2);assert.equal(rows[0].candle,null);assert.equal(rows[0].event_audit.receipt,rows[0].proof);assert.ok(rows[0].event_audit.eventCount>0);
 assert.equal(rows[0].event_audit.pricedCount,0);assert.equal((await store.status()).lastSealedCut,from+2*H);
 assert.ok(rows[1].event_audit.pricedCount>0&&rows[1].event_audit.positiveInputZeroOutputCount>0&&rows[1].event_audit.zeroDeltasCount>0);
 assert.equal(rows[1].candle.trades,rows[1].event_audit.pricedCount);assert.equal(rows[1].candle.volume,String(rows[1].event_audit.pricedCount));assert.equal(rows[1].candle.open,"2000");assert.equal(rows[1].event_audit.receipt,rows[1].proof);
 const view=await manageSpot(db,{version:"tradeastra-spot-operator.1",action:"inspect",identity:terms.identity,sourceId:fresh},{},sha("fixture-read"));
 assert.equal(view.maxObservedNonpriceBps,Math.ceil((rows[1].event_audit.eventCount-rows[1].event_audit.pricedCount)*10000/rows[1].event_audit.eventCount));
 await db.query("update ta.onchain_spot_scan set due=clock_timestamp() where id=$1",[fresh]);lease=await store.claim();
 const stored=await store.window(lease);assert.equal(stored[0].eventAudit.eventCount,rows[0].event_audit.eventCount);assert.deepEqual(stored[1].eventAudit,rows[1].event_audit);
 assert.equal(await store.defer(lease),true);
 await db.query("update ta.onchain_spot_scan set revoked=true,enabled=false where id=$1",[fresh]);
 assert.equal((await db.query("select count(*)::int n from ta.onchain_spot_bar where scan_id=$1",[fresh])).rows[0].n,0);
 assert.equal((await snapshot(db,fresh)).partial,null);
});

test("v2 quality threshold and exact event audit digest fence read board and candidate lease; restricted grants unchanged",{timeout:60000},async t=>{
 const db=await admin("ta_paper"),linear=linearClient(),backtest=linearClient("ta_backtest"),id=randomUUID(),qid=randomUUID(),qid2=randomUUID(),qid3=randomUUID();
 await linear.connect();await backtest.connect();t.after(async()=>{try{await cleanup(db,[id]);}finally{await Promise.all([db.end(),linear.end(),backtest.end()]);}});
 const evalOp=async(op,p={})=>(await linear.query("select ta.onchain_spot_eval_job($1,$2) as value",[op,JSON.stringify(p)])).rows[0].value;
 const now=Date.now(),cut=Math.floor(now/H)*H,from=cut-192*H,terms=terms2(from);
 const prior=header(99,cut-1000),cached=meta(header(100,Math.floor(now/1000)*1000),now);
 await db.query("insert into ta.onchain_spot_scan(id,terms,valid_from,valid_until,next_block,prior_hash,prior_at,open_hour,enabled,last_success,health,last_finalized,last_metadata_evidence,chunk_blocks,last_header,cached_metadata,phase) values($1,$2,to_timestamp($3/1000.0),clock_timestamp()+interval '20 minutes',100,$4,$5,$6,true,clock_timestamp(),'ready',$7,$8,4096,$9,$10,'[0,199]')",
 [id,JSON.stringify(terms),terms.reviewedAt,prior.hash,prior.timestamp,cut,JSON.stringify(prior),cached.evidenceHash,JSON.stringify(prior),JSON.stringify(cached)]);
 const bars=Array.from({length:192},(_,i)=>{const opensAt=from+i*H,price=1000+i;return {identity:terms.identity,termsEvidenceHash:terms.termsEvidenceHash,poolEvidenceHash:terms.poolEvidenceHash,chainId:8453,pool:terms.pool,opensAt,
  closesAt:opensAt+H,availableAt:now,open:String(price),high:String(price+1),low:String(price-1),close:String(price),trades:3,volume:"1",quoteVolume:"1000",base:"WETH",quote:"USDC",basis:"finalized_pool_swap_average",
  receipt:sha(["fixture.2.hour",i]),executionAuthority:"NONE"};});
 for(const [i,c] of bars.entries())await db.query("insert into ta.onchain_spot_bar(scan_id,opens_at,candle,proof,event_audit) values($1,$2,$3,$4,$5)",
 [id,c.opensAt,JSON.stringify(c),c.receipt,JSON.stringify(audit(c.receipt,3,1,i===0?1:0))]);
 let board=await evalOp("read");assert.equal(board.instrument.evidence,"finalized-hour-range-all-events");assert.equal(board.coverage.completeHours,192);assert.equal(board.reason,"quality_policy_required");
 const projected=await readSpotBoard({TA_ONCHAIN_SPOT_PICKS:"1"},{read:()=>evalOp("read")});assert.equal(projected.instrument.evidence,"finalized-hour-range-all-events");assert.equal(projected.observation,null);
 const policy={qualityEvidenceHash:"f".repeat(64),reviewedAt:now-1000,minTradesPerHour:3,minQuoteVolume:"100",maxHourlyRangeRatio:"0.2"};
 const install=async (qid,p)=>db.query("insert into ta.onchain_spot_quality(id,scan_id,policy,valid_from,valid_until,enabled) values($1,$2,$3,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes',true)",[qid,id,JSON.stringify(p)]);
 await install(qid,policy);assert.equal((await evalOp("read")).reason,"quality_policy_required");assert.deepEqual(await evalOp("claim"),{});
 await db.query("update ta.onchain_spot_quality set revoked=true,enabled=false where id=$1",[qid]);
 await assert.rejects(install(qid2,{...policy,maxNonpriceBps:10001}),{code:"23514"});
 await assert.rejects(install(qid2,{...policy,maxNonpriceBps:"4000"}),{code:"23514"});
 await install(qid2,{...policy,maxNonpriceBps:3000});board=await evalOp("read");assert.equal(board.reason,"insufficient_quality");assert.equal(board.coverage.qualifiedHours,191);
 assert.deepEqual(await evalOp("claim"),{});await db.query("update ta.onchain_spot_quality set revoked=true,enabled=false where id=$1",[qid2]);
 await install(qid3,{...policy,maxNonpriceBps:4000});assert.equal((await evalOp("read")).coverage.qualifiedHours,192);
 await db.query("update ta.onchain_spot_bar set event_audit=null where scan_id=$1 and opens_at=$2",[id,bars[1].opensAt]);
 board=await evalOp("read");assert.equal(board.reason,"source_degraded");assert.equal(board.coverage.completeHours,191);assert.equal(board.coverage.missingHours,0);assert.equal(board.coverage.unscannedHours,1);assert.deepEqual(await evalOp("claim"),{});
 await db.query("update ta.onchain_spot_bar set event_audit=$3 where scan_id=$1 and opens_at=$2",[id,bars[1].opensAt,JSON.stringify(audit(bars[1].receipt,3,1,0))]);
 const job=await evalOp("claim");assert.ok(job.lease);assert.equal(job.bars.length,192);assert.equal(await evalOp("valid",job),true);
 // An independently corrected audit still within policy and with same candle
 // and proof must invalidate the previously leased v2 exact window.
 await db.query("update ta.onchain_spot_bar set event_audit=$3 where scan_id=$1 and opens_at=$2",[id,bars[1].opensAt,JSON.stringify(audit(bars[1].receipt,3,0,1))]);
 assert.equal(await evalOp("valid",job),false);
 await db.query("update ta.onchain_spot_bar set event_audit=$3 where scan_id=$1 and opens_at=$2",[id,bars[1].opensAt,JSON.stringify(audit(bars[1].receipt,3,1,0))]);
 assert.equal(await evalOp("valid",job),true);
 await assert.rejects(linear.query("update ta.onchain_spot_scan set terms=terms where id=$1",[id]),{code:"42501"});
 await assert.rejects(linear.query("select ta.onchain_spot_event_audit_valid(null,null,null)"),{code:"42501"});
 await assert.rejects(backtest.query("select ta.onchain_spot_eval_job('read','{}')"),{code:"42501"});
 await db.query("update ta.onchain_spot_scan set revoked=true,enabled=false where id=$1",[id]);
 assert.equal(await evalOp("valid",job),false);assert.equal((await evalOp("read")).status,"unconfigured");
});
