import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {execFileSync} from "node:child_process";
import {admin} from "../db/scripts/admin.mjs";
import {fixtureTerms} from "../tests/fixtures/onchain-prospective.mjs";
import {hourSlicePolicyDigest,hourSliceVersion} from "../src/marketData/onchain/hourSlice.ts";
import {onchainSpotStore} from "../src/picks/intelligence/onchain/store.ts";
import {onchainSpotScheduler} from "../src/picks/intelligence/onchain/scheduler.ts";

// Evaluate the Python helper's exact SQL predicates against real disposable
// PostgreSQL via its already-authorized DBA test connection. No live provider.
const condition=(id,digest,stage)=>execFileSync("python3",["-B","-c",
  "import sys;sys.path.insert(0,'deploy/gcp');import activate;print(activate.spot_source_condition(*sys.argv[1:]))",id,digest,stage],{encoding:"utf8"}).trim();

test("root config temporary source fence prevents actual DB claim/RPC until verified enable",{timeout:60000},async t=>{
 const db=await admin("ta_paper"),id=randomUUID(),store=onchainSpotStore(process.env);
 t.after(async()=>{try{
   await db.query("delete from ta.onchain_spot_quality where scan_id=$1",[id]);
   await db.query("delete from ta.onchain_spot_bar where scan_id=$1",[id]);
   await db.query("delete from ta.onchain_spot_scan where id=$1",[id]);
 }finally{await store.close();await db.end();}});
 const now=Date.now(),H=3600000,cut=Math.floor(now/H)*H,from=cut-2*H,policy={version:hourSliceVersion,qualificationEvidenceHash:"f".repeat(64),maxBlocks:4096,maxLogs:1000,metadataAgeMs:900000},
  terms={...fixtureTerms(from,142,3000),reviewedAt:now-1000,startHour:cut+2*H,wireMode:hourSliceVersion,hourSlicePolicy:policy,hourSlicePolicyHash:hourSlicePolicyDigest(policy),capacityEvidenceHash:"e".repeat(64)};
 await db.query("insert into ta.onchain_spot_scan(id,terms,valid_from,valid_until,next_block,prior_hash,prior_at,open_hour,last_finalized,chunk_blocks,enabled) values($1,$2,to_timestamp($3/1000.0),to_timestamp($4/1000.0),2,$5,$6,$7,$8,4096,true)",
   [id,JSON.stringify(terms),terms.reviewedAt,now+14*24*H,terms.anchorHash,terms.anchorAt,terms.startHour,JSON.stringify(terms.poolProspective.finalized)]);
 const {digest}=(await db.query("select encode(sha256(convert_to(terms::text,'UTF8')),'hex') as digest from ta.onchain_spot_scan where id=$1",[id])).rows[0];
 const eligible=async(stage,d=digest)=>(await db.query("select count(*)=1 as yes from ta.onchain_spot_scan where "+condition(id,d,stage))).rows[0].yes;
 const toggle=async(stage,enable,d=digest)=>{
   const sql=execFileSync("python3",["-B","-c",
     "import sys;sys.path.insert(0,'deploy/gcp');import activate;print(activate.spot_source_change_sql(activate.spot_source_condition(*sys.argv[1:4]),sys.argv[4]=='true'))",
     id,d,stage,String(enable)],{encoding:"utf8"});
   const results=await db.query(sql);
   return Object.values(results.find(r=>r.rows?.length===1&&typeof Object.values(r.rows[0])[0]==="boolean").rows[0])[0];
 };
 assert.equal(await eligible("initial"),true);assert.equal(await eligible("initial","0".repeat(64)),false);
 assert.equal(await toggle("initial",false,"0".repeat(64)),false);
 // Active lease must reject initial config fence, not interrupt an active scan.
 const lease=await store.claim();assert.ok(lease.lease);
 assert.equal(await eligible("initial"),false);assert.equal(await toggle("initial",false),false);
 await store.defer(lease);
 assert.equal(await toggle("initial",false),true);assert.equal(await eligible("fenced"),true);
 assert.equal(await eligible("activate"),true);
 let rpcConstructed=0;
 const sched=onchainSpotScheduler({TA_ONCHAIN_SPOT_PICKS:"1"},new AbortController().signal,store,()=>{rpcConstructed++;throw Error("must not construct RPC while fenced");});
 await sched.poll();
 assert.equal(rpcConstructed,0);
 // No actual provider read and no lease. The config helper's verified step
 // controls when this exact disabled source may be reenabled.
 assert.deepEqual(await store.claim(),{});
 assert.equal(await toggle("activate",true),true);
 assert.equal(await eligible("active"),true);
 assert.equal(await eligible("activate"),false);
 // Recovery can fence the exact source again even with a subsequent lease.
 const later=await store.claim();assert.ok(later.lease);
 await db.query("update ta.onchain_spot_scan set health='degraded' where id=$1",[id]);
 assert.equal(await toggle("recovery-active",false),true);
 assert.equal(await store.valid(later),false);
 assert.equal(await eligible("recovery-fenced"),true);
 assert.equal(await toggle("restore",true),true);
 const retained=(await db.query("select encode(sha256(convert_to(terms::text,'UTF8')),'hex') as digest,last_success,partial,lease from ta.onchain_spot_scan where id=$1",[id])).rows[0];
 assert.equal(retained.digest,digest);assert.equal(retained.last_success,null);assert.equal(retained.partial,null);assert.equal(retained.lease,null);
});
