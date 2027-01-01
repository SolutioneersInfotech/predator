import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {fork} from "node:child_process";
import {fileURLToPath} from "node:url";
import {admin} from "../db/scripts/admin.mjs";
import {scenario} from "../tests/fixtures/staged-protection-episode.mjs";
import {latchStagedProtection} from "../src/testnet/stagedProtectionEpisode.ts";

test("disposable PG durable episode and child-process lost ACK/owner replacement, late fill and mock reduce",async t=>{
 assert.equal(process.env.B03_HOST,"127.0.0.1");
 const db=await admin("ta_paper");
 const schema="b29_episode_"+randomUUID().replaceAll("-","");
 const children=new Set();
 const gate="b".repeat(40);
 const reset=()=>db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
 t.after(async()=>{
   for(const child of children)child.kill();
   await db.query("update ta_testnet.release_admission set attempt_sha=null,requested_at=null where singleton and attempt_sha=$1",[gate]);
   await reset();await db.query(`drop schema if exists ${schema} cascade`);await db.end();
 });
 await db.query(`create schema ${schema};
 create table ${schema}.episode(id uuid primary key,owner uuid not null,episode jsonb not null,cut jsonb not null,breach_cut jsonb not null);
 create unique index one_entry_episode on ${schema}.episode ((episode->'scope'->>'tenantId'),(episode->'scope'->>'memberId'),
   (episode->'scope'->>'venueUserId'),(episode->'scope'->>'generation'),(episode->>'entryClientId'));
 create unique index one_active_product_episode on ${schema}.episode ((episode->'scope'->>'tenantId'),(episode->'scope'->>'memberId'),
   (episode->'scope'->>'venueUserId'),(episode->'scope'->>'generation'),(episode->>'product')) where episode->>'phase'<>'complete';
 create table ${schema}.effect(id uuid references ${schema}.episode(id),kind text not null,payload jsonb not null,
   owner uuid not null,claim_version integer not null,primary key(id,kind))`);
 const make=async options=>{
   const f=scenario(options),episode=latchStagedProtection(f.cut("partial"),f.episodeId),owner=randomUUID();
   assert.ok(episode);await db.query(`insert into ${schema}.episode values($1,$2,$3,$4,$4)`,[episode.id,owner,episode,f.cut("partial")]);
   return {...f,owner};
 };
 const cut=(f,value)=>db.query(`update ${schema}.episode set cut=$2 where id=$1`,[f.episodeId,value]);
 const owner=(f,value)=>db.query(`update ${schema}.episode set owner=$2 where id=$1`,[f.episodeId,value]);
 const row=async f=>(await db.query(`select episode from ${schema}.episode where id=$1`,[f.episodeId])).rows[0].episode;
 const effects=async f=>(await db.query(`select kind,payload from ${schema}.effect where id=$1 order by kind`,[f.episodeId])).rows;
 const launch=(f,at=f.owner,mode="normal")=>{
   const child=fork(fileURLToPath(new URL("./fixtures/staged-protection-episode-process.mjs",import.meta.url)),
      [schema,f.episodeId,at,f.closeClientId,mode],{execArgv:["--import","tsx"],env:{...process.env,B29_STAGED_EPISODE_FIXTURE:"1"},stdio:["ignore","ignore","pipe","ipc"]});
   children.add(child);let stderr="",last;
   child.stderr.on("data",x=>stderr+=String(x).slice(0,1000));
   child.on("message",x=>{last=x;});
   const done=new Promise((resolve,reject)=>{child.once("error",reject);child.once("exit",(code,signal)=>{
     children.delete(child);if(signal||![0,23,24].includes(code))reject(Error("fixture child failed "+code+" "+stderr));else resolve({code,message:last});
   });});
   return {child,done};
 };
 const run=async(f,at=f.owner,mode="normal")=>(await launch(f,at,mode).done);
 const expectWait=async(f,reason,at=f.owner)=>assert.deepEqual((await run(f,at)).message,{kind:"wait",reason});

 const f=await make({totalLots:10,initialLots:3,lateLots:[1,1],closePartialLots:2});
 // A second episode for the same exact entry/product cannot acquire a
 // second simulated claim, even with a different process owner.
 const duplicate=latchStagedProtection(f.cut("partial"),randomUUID());
 await assert.rejects(db.query(`insert into ${schema}.episode values($1,$2,$3,$4,$4)`,
   [duplicate.id,randomUUID(),duplicate,f.cut("partial")]),{code:"23505"});
 await cut(f,f.cut("partial",{authorized:false}));await expectWait(f,"authority");
 await cut(f,f.cut("partial",{peerExists:true}));await expectWait(f,"unverified");
 const stale=f.cut("partial");stale.now+=15000;await cut(f,stale);await expectWait(f,"unverified");
 await cut(f,f.cut("recovered"));
 await db.query("update ta_testnet.release_admission set attempt_sha=$1,requested_at=now() where singleton",[gate]);
 await expectWait(f,"gate");assert.equal((await row(f)).phase,"latched");
 await db.query("update ta_testnet.release_admission set attempt_sha=null,requested_at=null where singleton and attempt_sha=$1",[gate]);
 await db.query("update ta_testnet.request_budget set blocked_until='infinity'");
 await expectWait(f,"quota");await reset();assert.deepEqual(await effects(f),[]);
 // Loss of cancel ACK after one fake exact single-order admission.
 assert.equal((await run(f,f.owner,"lost-ack")).code,24);
 assert.equal((await row(f)).phase,"cancel_claimed");assert.deepEqual(await effects(f),[{kind:"cancel",payload:{kind:"cancel",venueOrderId:f.entryVenueId}}]);
 const replacement=randomUUID();await owner(f,replacement);
 await expectWait(f,"owner");await expectWait(f,"already_claimed",replacement);
 // Two late entry fills before terminal cancellation mean exact residual five lots,
 // not the original three. Recovered mark does not erase the latch.
 await cut(f,f.cut("entry-canceled-zero"));await expectWait(f,"unverified",replacement);
 await cut(f,f.cut("entry-terminal",{firstPrice:"99",secondPrice:"103"}));await expectWait(f,"unverified",replacement);
 await cut(f,f.cut("entry-terminal",{positionLots:3}));await expectWait(f,"unverified",replacement);
 assert.equal((await row(f)).phase,"cancel_claimed");assert.equal((await effects(f)).length,1);
 await cut(f,f.cut("entry-terminal"));assert.equal((await run(f,replacement)).message.phase,"entry_terminal");
 await expectWait(f,"unverified",replacement); // same cut not independent corroboration
 await cut(f,f.cut("entry-terminal",{step:5100,foreignPosition:true}));await expectWait(f,"unverified",replacement);
 await cut(f,f.cut("entry-terminal",{step:5100,positionLots:3}));await expectWait(f,"unverified",replacement);
 await cut(f,f.cut("entry-terminal",{step:5100,productPositionLots:3}));await expectWait(f,"unverified",replacement);
 await cut(f,f.cut("entry-terminal",{step:5100}));
 assert.equal((await run(f,replacement,"lost-ack")).code,24);
 assert.equal((await row(f)).phase,"close_claimed");
 assert.deepEqual(await effects(f),[{kind:"cancel",payload:{kind:"cancel",venueOrderId:f.entryVenueId}},
   {kind:"reduce_only",payload:{kind:"reduce_only",clientId:f.closeClientId,side:"sell",lots:"5"}}]);
 const third=randomUUID();await owner(f,third);await expectWait(f,"owner",replacement);
 await expectWait(f,"already_claimed",third); // no exact close lookup yet
 await cut(f,f.cut("close-working"));assert.equal((await run(f,third)).message.phase,"close_claimed");
 assert.equal((await row(f)).closeReceipts.length,1);assert.equal((await effects(f)).length,2);
 await cut(f,f.cut("close-terminal-zero"));await expectWait(f,"unverified",third);
 await cut(f,f.cut("close-terminal",{productPositionLots:1}));await expectWait(f,"unverified",third);
 await cut(f,f.cut("close-terminal"));assert.equal((await run(f,third)).message.phase,"complete");
 assert.equal((await effects(f)).length,2);

 // A process killed after durable claim but before fake venue admission
 // cannot resend simply because the mock venue has no matching response.
 const g=await make();assert.equal((await run(g,g.owner,"crash-after-claim")).code,23);
 assert.equal((await row(g)).phase,"cancel_claimed");assert.deepEqual(await effects(g),[]);
 const next=randomUUID();await owner(g,next);await expectWait(g,"already_claimed",next);
 // An old process resumes after its owner epoch was replaced. The simulated
 // effect CAS fences the stale owner even though it committed the claim.
 const h=await make(),hold=launch(h,h.owner,"hold-after-claim");
 const claimed=await new Promise((resolve,reject)=>{hold.child.once("message",resolve);hold.done.catch(reject);});
 assert.deepEqual(claimed,{kind:"claimed",phase:"cancel_claimed"});
 const newOwner=randomUUID();await owner(h,newOwner);hold.child.send("resume");
 assert.equal((await hold.done).message.admitted,false);assert.deepEqual(await effects(h),[]);
 await expectWait(h,"already_claimed",newOwner);
 // A changed or revoked evidence cut after claim cannot be admitted by
 // the current owner either, even though the durable claim remains.
 const j=await make(),changed=launch(j,j.owner,"hold-after-claim");
 assert.deepEqual(await new Promise((resolve,reject)=>{changed.child.once("message",resolve);changed.done.catch(reject);}),
   {kind:"claimed",phase:"cancel_claimed"});
 await cut(j,j.cut("partial",{authorized:false}));changed.child.send("resume");
 assert.equal((await changed.done).message.admitted,false);assert.deepEqual(await effects(j),[]);
 await expectWait(j,"authority");
 // Independent connection cannot commit an owner/cut replacement between
 // the locked current-authority check and fake effect commit.
 const k=await make(),lock=launch(k,k.owner,"hold-after-effect-lock");
 assert.deepEqual(await new Promise((resolve,reject)=>{lock.child.once("message",resolve);lock.done.catch(reject);}),
   {kind:"effect_locked",current:true});
 const rival=await admin("ta_paper"),rivalOwner=randomUUID();
 try{
   await rival.query("set lock_timeout='200ms'");
   await assert.rejects(rival.query(`update ${schema}.episode set owner=$2,cut=$3 where id=$1`,
     [k.episodeId,rivalOwner,k.cut("partial",{authorized:false})]),{code:"55P03"});
   assert.deepEqual(await effects(k),[]);
 }finally{await rival.end();lock.child.send("resume");}
 assert.equal((await lock.done).message.admitted,true);
 await owner(k,rivalOwner);
 await expectWait(k,"already_claimed",rivalOwner);
 assert.equal((await effects(k)).length,1);
 // A different isolated entry is entirely filled in the cancellation race;
 // no canceled assumption, protect only the independently confirmed 10.
 const race=await make({totalLots:10,initialLots:3,lateLots:[2,5],closePartialLots:2});
 assert.equal((await run(race,race.owner,"lost-ack")).code,24);
 await cut(race,race.cut("entry-terminal",{positionLots:3}));await expectWait(race,"unverified");
 await cut(race,race.cut("entry-terminal"));assert.equal((await run(race)).message.phase,"entry_terminal");
 await cut(race,race.cut("entry-terminal",{step:5100}));assert.equal((await run(race)).message.phase,"close_claimed");
 assert.equal((await effects(race))[1].payload.lots,"10");await expectWait(race,"already_claimed");
});
