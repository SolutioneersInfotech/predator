import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {onchainSpotStore} from "../src/picks/intelligence/onchain/store.ts";
import {fixtureTerms,header,hash} from "../tests/fixtures/onchain-prospective.mjs";
import {hourSliceVersion,hourSlicePolicyDigest,readFinalizedHourSlice} from "../src/marketData/onchain/hourSlice.ts";
import {spotIdentity,SWAP_TOPIC} from "../src/marketData/onchain/uniswapV3.ts";
import {advanceHourSlice} from "../src/picks/intelligence/onchain/ingestion.ts";

test("qualified explicit hour-mode SQL fences adjacency, restart, metadata and boundary; no raw swaps",{timeout:60000},async t=>{
 const db=await admin("ta_paper"),id=randomUUID();let store=onchainSpotStore(process.env);
 t.after(async()=>{try{
  await db.query("delete from ta.onchain_spot_bar where scan_id=$1",[id]);
  await db.query("delete from ta.onchain_spot_scan where id=$1",[id]);
  await db.query("delete from ta.onchain_spot_request where endpoint='base-publicnode-keyless.1'");
 }finally{await store.close();await db.end();}});
 const H=3600000,from=Math.floor(Date.now()/H)*H-2*H,policy={version:hourSliceVersion,qualificationEvidenceHash:"d".repeat(64),maxBlocks:4096,maxLogs:1000,metadataAgeMs:900000};
 const terms={...fixtureTerms(from,142,3000),wireMode:hourSliceVersion,hourSlicePolicy:policy,hourSlicePolicyHash:hourSlicePolicyDigest(policy),capacityEvidenceHash:"e".repeat(64)};
 const until=Date.now()+20*60_000;
 await db.query("insert into ta.onchain_spot_scan(id,terms,valid_from,valid_until,next_block,prior_hash,prior_at,open_hour,last_finalized,chunk_blocks) values($1,$2,to_timestamp($3/1000.0),to_timestamp($4/1000.0),2,$5,$6,$7,$8,4096)",[id,JSON.stringify(terms),terms.reviewedAt,until,terms.anchorHash,terms.anchorAt,from,JSON.stringify(terms.poolProspective.finalized)]);
 assert.deepEqual(await store.claim(),{});
 await db.query("update ta.onchain_spot_scan set enabled=true where id=$1",[id]);
 const h=n=>header(n,terms.anchorAt+Math.floor((n-1)/5)*1000),qty=n=>"0x"+n.toString(16);
 const now=Date.now(),atTime=t=>1+Math.floor((t-terms.anchorAt)/1000)*5;
 const canonical=n=>({number:qty(n),hash:hash(n),parentHash:hash(n-1),timestamp:qty(h(n).timestamp/1000)});
 const words=n=>BigInt.asUintN(256,BigInt(n)).toString(16).padStart(64,"0");
 const market=spotIdentity(8453);
 const rpc=async(m,p)=>{
  if(m==="eth_chainId")return qty(8453);
  if(m==="eth_getBlockByNumber")return canonical(p[0]==="finalized"?atTime(now-1200000):p[0]==="latest"?atTime(now):Number(BigInt(p[0])));
  if(m==="eth_call")return p[0].to===market.factory?"0x"+terms.pool.slice(2).padStart(64,"0"):"0x"+words(p[0].to===market.baseToken?18:6);
  if(m==="eth_getLogs"){
    const a=Number(BigInt(p[0].fromBlock)),b=Number(BigInt(p[0].toBlock)),logs=[];
    for(let n=a;n<=b;n++)if(n%20===0)logs.push({address:terms.pool,removed:false,blockNumber:qty(n),blockHash:hash(n),transactionHash:hash(n+1000000),transactionIndex:qty(0),logIndex:"0x0",topics:[SWAP_TOPIC,hash(1),hash(2)],data:"0x"+[10n**18n,-2000n*10n**6n,2n**96n,123n,0n].map(words).join("")});
    return logs;
  }throw Error("unexpected mock method");
 };
 let sealed=0,observedBoundary=false;
 for(let i=0;i<7;i++){
   await db.query("update ta.onchain_spot_scan set due=clock_timestamp() where id=$1",[id]);
   const lease=await store.claim();assert.ok(lease.id);
   const slice=await readFinalizedHourSlice({...terms,validUntil:until},policy,lease.nextBlock,lease.nextBlock+4095,lease.priorHash,rpc,
     async()=>{assert.equal(await store.valid(lease),true);},()=>store.consume(lease),Date.now,lease.cachedMetadata??undefined);
   const commit=advanceHourSlice(terms,until,lease,slice,Date.now());
   await assert.rejects(store.commit(lease,{...commit,slice:{...commit.slice,policyHash:"0".repeat(64)}}),{code:"22023"});
   if(commit.slice.nextBoundary){
     observedBoundary=true;
     await assert.rejects(store.commit(lease,{...commit,slice:{...commit.slice,nextBoundary:{...commit.slice.nextBoundary,parentHash:hash(1)}}}),{code:"22023"});
   }
   assert.equal(await store.commit(lease,commit),true);
   sealed+=commit.bars.length;
   assert.equal(await store.valid(lease),false);
   await store.close();store=onchainSpotStore(process.env);
 }
 assert.ok(observedBoundary);assert.equal(sealed,1);
 const records=await db.query("select opens_at,candle from ta.onchain_spot_bar where scan_id=$1",[id]);
 assert.equal(records.rows.length,1);assert.equal(records.rows[0].candle.trades,900);
 assert.equal((await store.status()).lastSealedCut,from+H);
 const data=await db.query("select partial,cached_metadata,phase,last_header,next_boundary from ta.onchain_spot_scan where id=$1",[id]);
 assert.ok(data.rows[0].cached_metadata.evidenceHash);
 assert.deepEqual(data.rows[0].phase,[0,199]);
 assert.equal(JSON.stringify(data.rows).includes("logIndex"),false);
 await db.query("update ta.onchain_spot_scan set revoked=true where id=$1",[id]);
 assert.equal((await store.status()).sourceCount,0);
 assert.equal((await db.query("select count(*)::int n from ta.onchain_spot_bar where scan_id=$1",[id])).rows[0].n,0);
});
