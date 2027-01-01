// Disposable loopback PostgreSQL test fixture only. The effects table is the
// simulated venue, not an order adapter. No network other than fixture DB.
import {canonical} from "../../src/backtest/manifest.ts";
import {admin} from "../../db/scripts/admin.mjs";
import {latchStagedProtection,decideStagedProtection} from "../../src/testnet/stagedProtectionEpisode.ts";
const [schema,id,owner,closeId,mode]=process.argv.slice(2);
if(process.env.B03_HOST!=="127.0.0.1"||process.env.B29_STAGED_EPISODE_FIXTURE!=="1"||
  !/^b29_episode_[a-f0-9]{32}$/.test(schema)||!["normal","lost-ack","crash-after-claim","hold-after-claim"].includes(mode))
  throw Error("disposable fixture required");
const db=await admin("ta_paper");
try{
 await db.query("begin");
 const {rows:[row]}=await db.query(`select * from ${schema}.episode where id=$1 for update`,[id]);
 if(!row||row.owner!==owner){
   await db.query("rollback");process.send?.({kind:"wait",reason:"owner"});await db.end();process.disconnect();process.exit(0);
 }
 // Recompute the original immutable breach receipt rather than trusting
 // a later mutable mark or a proposed episode from a caller.
 const original=latchStagedProtection(row.breach_cut,id);
 const {phase,version,close,...immutable}=row.episode;
 const {phase:_p,version:_v,close:_c,...initial}=original??{};
 if(!original||canonical(immutable)!==canonical(initial))throw Error("invalid original fixture breach");
 const {rows:[gate]}=await db.query("select ta_testnet.release_entry_allowed() as open");
 const cut={...row.cut,ownerCurrent:true,gateOpen:row.cut.gateOpen&&gate.open};
 let decision=decideStagedProtection(row.episode,cut,closeId);
 if(decision.kind==="advance"&&decision.simulatedEffect){
   const {rows:[quota]}=await db.query("select ta_testnet.admit_request('emergency',0) as allowed");
   if(!quota.allowed)decision={kind:"wait",reason:"quota"};
 }
 if(decision.kind==="wait"){
   await db.query("rollback");process.send?.(decision);await db.end();process.disconnect();process.exit(0);
 }
 const changed=await db.query(`update ${schema}.episode set episode=$4
  where id=$1 and owner=$2 and (episode->>'version')::int=$3`,[id,owner,row.episode.version,decision.episode]);
 if(changed.rowCount!==1)throw Error("lost fixture claim");
 await db.query("commit");
 if(decision.simulatedEffect){
   // Crash before fake external admission must not permit blind replay.
   if(mode==="crash-after-claim"){await db.end();process.exit(23);}
   if(mode==="hold-after-claim"){
     process.send?.({kind:"claimed",phase:decision.episode.phase});
     await new Promise(resolve=>process.once("message",resolve));
   }
   // Mock venue admission binds current owner+revision atomically. No
   // production side-effect guarantee is inferred from this synthetic fence.
   await db.query("begin");
   const admitted=await db.query(`insert into ${schema}.effect(id,kind,payload,owner,claim_version)
     select id,$3,$4,owner,(episode->>'version')::int from ${schema}.episode
     where id=$1 and owner=$2 and (episode->>'version')::int=$5
     and cut is not distinct from $6::jsonb
     and cut->>'authorized'='true' and cut->>'policyAuthorized'='true' and cut->>'gateOpen'='true'
     and ta_testnet.release_entry_allowed() on conflict(id,kind) do nothing returning 1`,
     [id,owner,decision.simulatedEffect.kind,decision.simulatedEffect,decision.episode.version,row.cut]);
   await db.query("commit");
   if(mode==="lost-ack"){await db.end();process.exit(24);}
   process.send?.({kind:"advance",phase:decision.episode.phase,admitted:admitted.rowCount===1});
 }else process.send?.({kind:"advance",phase:decision.episode.phase,admitted:false});
 await db.end();process.disconnect();
}catch(e){await db.query("rollback").catch(()=>{});await db.end();throw e;}
