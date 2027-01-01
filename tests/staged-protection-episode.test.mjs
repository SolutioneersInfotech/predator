import test from "node:test";
import assert from "node:assert/strict";
import {latchStagedProtection,decideStagedProtection} from "../src/testnet/stagedProtectionEpisode.ts";
import {scenario} from "./fixtures/staged-protection-episode.mjs";

test("simulated breach latch, one cancel, late fill, one exact reduce-only, terminal receipt",()=>{
 const f=scenario(),episode=latchStagedProtection(f.cut("partial"),f.episodeId);
 assert.ok(episode);assert.equal(episode.breachLots,"1");
 const cancel=decideStagedProtection(episode,f.cut("recovered"),f.closeClientId);
 assert.deepEqual(cancel.simulatedEffect,{kind:"cancel",venueOrderId:f.entryVenueId});assert.equal(cancel.episode.phase,"cancel_claimed");
 assert.deepEqual(decideStagedProtection(cancel.episode,f.cut("recovered"),f.closeClientId),{kind:"wait",reason:"already_claimed"});
 assert.deepEqual(decideStagedProtection(cancel.episode,f.cut("entry-canceled-zero"),f.closeClientId),{kind:"wait",reason:"unverified"});
 // Even a newly self-consistent cut with matching aggregate basis
 // cannot rewrite the price of an earlier immutable receipt.
 assert.deepEqual(decideStagedProtection(cancel.episode,f.cut("entry-terminal",{firstPrice:"99",secondPrice:"101"}),f.closeClientId),{kind:"wait",reason:"unverified"});
 const one=decideStagedProtection(cancel.episode,f.cut("entry-canceled-partial",{step:5000}),f.closeClientId);
 assert.equal(one.episode.phase,"entry_terminal");
 assert.deepEqual(decideStagedProtection(one.episode,f.cut("entry-terminal",{step:6000}),f.closeClientId),{kind:"wait",reason:"unverified"});
 const confirmed=decideStagedProtection(cancel.episode,f.cut("entry-terminal"),f.closeClientId);
 assert.equal(confirmed.episode.phase,"entry_terminal");assert.equal(confirmed.simulatedEffect,null);
 const close=decideStagedProtection(confirmed.episode,f.cut("entry-terminal"),f.closeClientId);
 assert.deepEqual(close.simulatedEffect,{kind:"reduce_only",clientId:f.closeClientId,side:"sell",lots:"2"});
 assert.deepEqual(decideStagedProtection(close.episode,f.cut("entry-terminal"),f.closeClientId),{kind:"wait",reason:"already_claimed"});
 const observed=decideStagedProtection(close.episode,f.cut("close-working"),f.closeClientId);
 assert.equal(observed.episode.phase,"close_claimed");assert.equal(observed.simulatedEffect,null);
 assert.equal(observed.episode.closeReceipts.length,1);
 assert.equal(decideStagedProtection(observed.episode,f.cut("close-terminal-zero"),f.closeClientId).kind,"wait");
 assert.deepEqual(decideStagedProtection(observed.episode,f.cut("close-terminal",{firstClosePrice:"99"}),f.closeClientId),{kind:"wait",reason:"unverified"});
 const done=decideStagedProtection(observed.episode,f.cut("close-terminal"),f.closeClientId);
 assert.equal(done.episode.phase,"complete");assert.equal(done.simulatedEffect,null);
 const residual=decideStagedProtection(close.episode,f.cut("close-partial-terminal"),f.closeClientId);
 assert.equal(residual.episode.phase,"residual_requires_review");assert.equal(residual.simulatedEffect,null);
 assert.equal(decideStagedProtection(residual.episode,f.cut("close-partial-terminal"),f.closeClientId).kind,"wait");
});

test("staged cut denies stale, changed owner/generation/revision, ambiguity, revoked gate and quota",()=>{
 const f=scenario(),e=latchStagedProtection(f.cut("partial"),f.episodeId);assert.ok(e);
 for(const [changes,reason] of [[{authorized:false},"authority"],[{ownerCurrent:false},"authority"],
   [{policyAuthorized:false},"authority"],[{peerExists:true},"unverified"],[{gateOpen:false},"gate"],[{quotaAdmitted:false},"quota"],
   [{authenticatedScope:{...f.scope,generation:"2"}},"unverified"],[{bot:{...f.bot,revision:2}},"unverified"]]){
   assert.deepEqual(decideStagedProtection(e,f.cut("partial",changes),f.closeClientId),{kind:"wait",reason});
 }
 for(const mutate of [c=>{c.now+=15000;},c=>{c.snapshot.sync.resumeProof.fillHistoryComplete=false;},
   c=>{c.journal.fills.push({...c.journal.fills[0]});},c=>{c.snapshot.sync.orderEvidence.orders[0].user_id="999";},
   c=>{c.snapshot.positions[0].size="2";},c=>{c.snapshot.positions[0].entryPrice="99";},
   c=>{c.index=[];},c=>{c.journal.intents[0].observed.orderEvidence=null;}]) {
   const cut=f.cut("partial");mutate(cut);
   assert.equal(decideStagedProtection(e,cut,f.closeClientId).kind,"wait");
   assert.equal(latchStagedProtection(cut,f.episodeId),null);
 }
 assert.equal(latchStagedProtection(f.cut("recovered"),f.episodeId),null);
});
