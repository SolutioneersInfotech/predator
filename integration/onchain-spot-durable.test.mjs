import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {onchainSpotStore} from "../src/picks/intelligence/onchain/store.ts";
import {spotSourceIdentity} from "../src/marketData/onchain/uniswapV3.ts";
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
 const now=Date.now(),H=3600000,from=Math.floor(now/H)*H-2*H,hash=n=>"0x"+BigInt(n).toString(16).padStart(64,"0");
 const terms={chainId:8453,pool:"0xd0b53d9277642d899df5c87a3966a349a798f224",identity:spotSourceIdentity(8453,"0xd0b53d9277642d899df5c87a3966a349a798f224"),
  termsEvidenceHash:"2".repeat(64),poolEvidenceHash:"3".repeat(64),budgetEvidenceHash:"4".repeat(64),
  endpoint:"base-publicnode-keyless.1",maxRequestsPer5m:2,maxRequestsPerDay:3,reviewedAt:now-1000,
  automatedRead:true,derivedDisplay:true,internalRetention:true,authenticatedAudience:true,completenessReviewed:true};
 await db.query("insert into ta.onchain_spot_scan(id,terms,valid_from,valid_until,next_block,prior_hash,prior_at,open_hour) values($1,$2,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '20 minutes',1,$3,$4,$5)",[id,JSON.stringify(terms),hash(0),from-2000,from]);
 assert.deepEqual(await a.claim(),{});
 await assert.rejects(linear.query("update ta.onchain_spot_scan set enabled=true where id=$1",[id]),{code:"42501"});
 await db.query("update ta.onchain_spot_scan set enabled=true where id=$1",[id]);
 await assert.rejects(db.query("update ta.onchain_spot_scan set terms=terms||'{\"reviewedAt\":0}' where id=$1",[id]),{code:"42501"});
 const claims=await Promise.all([a.claim(),b.claim()]),l=claims.find(x=>x.id);
 assert.equal(claims.filter(x=>x.id).length,1);assert.ok(l);
 assert.equal(await a.consume(l),true);assert.equal(await b.consume(l),true);assert.equal(await a.consume(l),false);
 await db.query("update ta.onchain_spot_scan set lease_until=clock_timestamp()-interval '1 second' where id=$1",[id]);
 const r=await a.claim();assert.ok(r.lease);assert.notEqual(r.lease,l.lease);
 assert.equal(await b.valid(l),false);assert.equal(await b.consume(l),false);assert.equal(await a.consume(r),false);
 const h=(n,t)=>({number:n,hash:hash(n),parentHash:hash(n-1),timestamp:t});
 const c={identity:terms.identity,chainId:terms.chainId,pool:terms.pool,termsEvidenceHash:terms.termsEvidenceHash,poolEvidenceHash:terms.poolEvidenceHash,
  first:h(1,from-1000),last:h(5,from+2*H),finalized:h(5,from+2*H),receivedAt:Date.now(),
  swaps:[{block:3,blockHash:hash(3),logIndex:0,time:from+1000,price:"2100",baseAtoms:"1000000000000000000",quoteAtoms:"2100000000"}]};
 const commit=advanceSpotCursor(terms,r,c,Date.now());
 assert.equal(commit.bars.length,2);assert.equal(commit.bars[1].candle,null);
 await assert.rejects(b.commit(l,commit),{code:"42501"});
 await assert.rejects(a.commit(r,{...commit,firstParentHash:hash(9)}),{code:"22023"});
 await assert.rejects(a.commit(r,{...commit,bars:commit.bars.slice(1)}),{code:"22023"});
 assert.equal(await a.commit(r,commit),true);
 const persisted=await db.query("select opens_at,candle,proof from ta.onchain_spot_bar where scan_id=$1 order by opens_at",[id]);
 assert.equal(persisted.rows.length,2);assert.equal(persisted.rows[0].candle.quote,"USDC");assert.equal(persisted.rows[1].candle,null);
 assert.equal((await a.status()).health,"warming");
 await db.query("update ta.onchain_spot_scan set due=clock_timestamp() where id=$1",[id]);
 const x=await b.claim();assert.equal(x.nextBlock,6);assert.equal(x.priorHash,hash(5));assert.equal(x.openHour,from+2*H);
 assert.equal((await b.window(x)).length,2);
 // Revocation fences the active lease and purges retained research.
 await db.query("update ta.onchain_spot_scan set revoked=true where id=$1",[id]);
 assert.equal(await b.valid(x),false);assert.equal((await a.status()).sourceCount,0);
 assert.equal((await db.query("select count(*)::int as n from ta.onchain_spot_bar where scan_id=$1",[id])).rows[0].n,0);
 assert.deepEqual(await a.claim(),{});
});
