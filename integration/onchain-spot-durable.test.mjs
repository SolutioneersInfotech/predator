import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {onchainSpotStore} from "../src/picks/intelligence/onchain/store.ts";
import {fixtureTerms,hash,header,meta} from "../tests/fixtures/onchain-prospective.mjs";
import {advanceSpotCursor} from "../src/picks/intelligence/onchain/ingestion.ts";

test("spot migration seeds no grants; immutable source, rolling quota, cursor fencing, bounded aggregates and revocation",{timeout:60000},async t=>{
 const env=process.env,db=await admin("ta_paper"),a=onchainSpotStore(env),b=onchainSpotStore(env);
 const linear=new pg.Client({host:env.B03_HOST,port:Number(env.B03_PORT),database:"ta_paper",user:"ta_paper_linear",password:env.B12_LINEAR_PAPER_PASSWORD});
 const backtest=new pg.Client({host:env.B03_HOST,port:Number(env.B03_PORT),database:"ta_backtest",user:"ta_backtest_linear",password:env.B12_LINEAR_BACKTEST_PASSWORD});
 await linear.connect();await backtest.connect();
 const id=randomUUID();
 t.after(async()=>{try{
  await db.query("delete from ta.onchain_spot_bar where scan_id=$1",[id]);
  await db.query("delete from ta.onchain_spot_scan where id=$1",[id]);
  await db.query("delete from ta.onchain_spot_request where endpoint='base-publicnode-keyless.1'");
 }finally{await Promise.all([a.close(),b.close(),linear.end(),backtest.end(),db.end()]);}});
 assert.deepEqual(await a.claim(),{});
 assert.equal((await a.status()).sourceCount,0);
 await assert.rejects(linear.query("select * from ta.onchain_spot_scan"),{code:"42501"});
 await assert.rejects(linear.query("select * from ta.onchain_spot_bar"),{code:"42501"});
 await assert.rejects(linear.query("select * from ta.onchain_spot_request"),{code:"42501"});
 await assert.rejects(backtest.query("select ta.onchain_spot_job('status','{}')"),{code:"42501"});
 const now=Date.now(),H=3600000,from=Math.floor(now/H)*H-2*H;
 const terms=fixtureTerms(from,16,20);
 await db.query("insert into ta.onchain_spot_scan(id,terms,valid_from,valid_until,next_block,prior_hash,prior_at,open_hour,last_finalized) values($1,$2,to_timestamp($3/1000.0),clock_timestamp()+interval '20 minutes',2,$4,$5,$6,$7)",[id,JSON.stringify(terms),terms.reviewedAt,terms.anchorHash,terms.anchorAt,from,JSON.stringify(terms.poolProspective.finalized)]);
 assert.deepEqual(await a.claim(),{});
 await assert.rejects(linear.query("update ta.onchain_spot_scan set enabled=true where id=$1",[id]),{code:"42501"});
 await db.query("update ta.onchain_spot_scan set enabled=true where id=$1",[id]);
 await assert.rejects(db.query("update ta.onchain_spot_scan set terms=terms||'{\"reviewedAt\":0}' where id=$1",[id]),{code:"42501"});
 const claims=await Promise.all([a.claim(),b.claim()]),l=claims.find(x=>x.id);
 assert.equal(claims.filter(x=>x.id).length,1);assert.ok(l);
 for(let i=0;i<16;i++)assert.equal(await (i%2?a:b).consume(l),true);assert.equal(await a.consume(l),false);
 await db.query("update ta.onchain_spot_scan set lease_until=clock_timestamp()-interval '1 second' where id=$1",[id]);
 const r=await a.claim();assert.ok(r.lease);assert.notEqual(r.lease,l.lease);
 assert.equal(await b.valid(l),false);assert.equal(await b.consume(l),false);assert.equal(await a.consume(r),false);
 const h=header;
 const c={identity:terms.identity,chainId:terms.chainId,pool:terms.pool,termsEvidenceHash:terms.termsEvidenceHash,poolEvidenceHash:terms.poolEvidenceHash,
  first:h(2,from-1000),last:h(6,from+2*H),finalized:h(6,from+2*H),receivedAt:Date.now(),
  metadataObservation:meta(h(100,Math.floor(now/1000)*1000),now),
  swaps:[{block:4,blockHash:hash(4),logIndex:0,time:from+1000,price:"2100",baseAtoms:"1000000000000000000",quoteAtoms:"2100000000"}]};
 const first=advanceSpotCursor(terms,r,{...c,last:h(4,from+1000)},Date.now());
 await assert.rejects(a.commit(r,{...first,metadataEvidenceHash:null}),{code:"22023"});
 await assert.rejects(a.commit(r,{...first,metadataBlock:0}),{code:"22023"});
 await assert.rejects(a.commit(r,{...first,metadataBlock:String(first.metadataBlock)}),{code:"22023"});
 await assert.rejects(a.commit(r,{...first,metadataBlockAt:first.metadataBlockAt+1}),{code:"22023"});
 await assert.rejects(a.commit(r,{...first,firstAt:first.firstAt+1}),{code:"22023"});
 await assert.rejects(a.commit(r,{...first,finalizedBlock:Number.MAX_SAFE_INTEGER+1,metadataBlock:Number.MAX_SAFE_INTEGER+1}),{code:"22023"});
 assert.equal(first.bars.length,0);
 for(const patch of [{open:"0001"},{open:"1".repeat(21)},{trades:10000001},{receipt:1e63},{baseAtoms:"9".repeat(39)},{quoteAtoms:"9".repeat(27)}])
  await assert.rejects(a.commit(r,{...first,partial:{...first.partial,...patch}}),{code:"22023"});
 assert.equal(await a.commit(r,first),true);
 assert.equal((await a.status()).lastSealedCut,null);
 await db.query("update ta.onchain_spot_scan set due=clock_timestamp() where id=$1",[id]);
 const follow=await a.claim();assert.equal(follow.nextBlock,5);assert.equal(follow.partial.trades,1);
 const commit=advanceSpotCursor(terms,follow,{...c,first:h(5,from+2000),swaps:[]},Date.now());
 assert.equal(commit.bars.length,2);assert.equal(commit.bars[1].candle,null);
 await assert.rejects(b.commit(l,commit),{code:"42501"});
 await assert.rejects(a.commit(follow,{...commit,firstParentHash:hash(9)}),{code:"22023"});
 await assert.rejects(a.commit(follow,{...commit,bars:commit.bars.slice(1)}),{code:"22023"});
 await assert.rejects(a.commit(follow,{...commit,lastBlock:follow.nextBlock+follow.chunkBlocks,finalizedBlock:follow.nextBlock+follow.chunkBlocks}),{code:"22023"});
 await assert.rejects(a.commit(follow,{...commit,partial:null}),{code:"22023"});
 await assert.rejects(a.commit(follow,{...commit,partial:{...commit.partial,rawLogs:[]}}),{code:"22023"});
 assert.equal(await a.commit(follow,commit),true);
 const persisted=await db.query("select opens_at,candle,proof from ta.onchain_spot_bar where scan_id=$1 order by opens_at",[id]);
 assert.equal(persisted.rows.length,2);assert.equal(persisted.rows[0].candle.quote,"USDC");assert.equal(persisted.rows[1].candle,null);
 assert.equal((await a.status()).health,"warming");assert.equal((await a.status()).lastSealedCut,from+2*H);
 await db.query("update ta.onchain_spot_scan set due=clock_timestamp() where id=$1",[id]);
 const x=await b.claim();assert.equal(x.nextBlock,7);assert.equal(x.priorHash,hash(6));assert.equal(x.openHour,from+2*H);assert.equal(x.lastMetadataEvidence,c.metadataObservation.evidenceHash);
 assert.equal((await b.window(x)).length,2);
 // Adaptive block limits persist through restart; a minimum-size claim
 // that cannot fit one reviewed budget is blocked rather than looping.
 let current=x;
 while(current.chunkBlocks>16){
  assert.equal(await b.fail(current,300000,true,false),true);
  await db.query("update ta.onchain_spot_scan set due=clock_timestamp() where id=$1",[id]);
  current=await b.claim();
 }
 assert.equal(await b.fail(current,300000,false,true),true);
 assert.deepEqual(await b.claim(),{});assert.equal((await b.status()).reason,"minimum_chunk_budget_insufficient");
 await db.query("update ta.onchain_spot_scan set enabled=false where id=$1",[id]);
 await db.query("update ta.onchain_spot_scan set enabled=true where id=$1",[id]);
 const restarted=await b.claim();assert.ok(restarted.lease);assert.equal((await b.status()).reason,null);
 assert.equal(await b.blockCapacity(restarted),true);assert.equal((await b.status()).reason,"source_capacity_insufficient");
 assert.deepEqual(await a.claim(),{});
 // Revocation fences the active lease and purges retained research.
 await db.query("update ta.onchain_spot_scan set revoked=true where id=$1",[id]);
 assert.equal(await b.valid(restarted),false);assert.equal((await a.status()).sourceCount,0);
 assert.equal((await db.query("select count(*)::int as n from ta.onchain_spot_bar where scan_id=$1",[id])).rows[0].n,0);
 assert.deepEqual(await a.claim(),{});
});
