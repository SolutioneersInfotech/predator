import test from "node:test";
import assert from "node:assert/strict";
import {captureStagedProductPosition,latchStagedProtection,decideStagedProtection} from "../src/testnet/stagedProtectionEpisode.ts";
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
 assert.deepEqual(decideStagedProtection(confirmed.episode,f.cut("entry-terminal"),f.closeClientId),{kind:"wait",reason:"unverified"});
 const close=decideStagedProtection(confirmed.episode,f.cut("entry-terminal",{step:5100}),f.closeClientId);
 assert.deepEqual(close.simulatedEffect,{kind:"reduce_only",clientId:f.closeClientId,side:"sell",lots:"2"});
 assert.deepEqual(decideStagedProtection(close.episode,f.cut("entry-terminal",{step:5100}),f.closeClientId),{kind:"wait",reason:"already_claimed"});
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

test("fresh HTTP with stale margined position cannot permit protect5; complete later cut confirms late fills",()=>{
 const f=scenario({totalLots:10,initialLots:3,lateLots:[1,1],closePartialLots:2});
 const e=latchStagedProtection(f.cut("partial"),f.episodeId);
 assert.equal(e.breachLots,"3");assert.equal(e.entryLots,"10");
 const cancel=decideStagedProtection(e,f.cut("recovered"),f.closeClientId);
 assert.equal(cancel.simulatedEffect.kind,"cancel");
 // Full signed synthetic snapshot/capture is coherent in its own terms;
 // provider's position field nevertheless lags two complete late fills.
 const stale=f.cut("entry-terminal",{positionLots:3});
 assert.equal(stale.journal.fills.length,3);
 assert.equal(stale.journal.intents[0].observed.remaining,5);
 assert.deepEqual(decideStagedProtection(cancel.episode,stale,f.closeClientId),{kind:"wait",reason:"unverified"});
 const terminal=decideStagedProtection(cancel.episode,f.cut("entry-terminal"),f.closeClientId);
 assert.equal(terminal.episode.phase,"entry_terminal");assert.equal(terminal.simulatedEffect,null);
 assert.deepEqual(decideStagedProtection(terminal.episode,f.cut("entry-terminal"),f.closeClientId),{kind:"wait",reason:"unverified"});
 assert.deepEqual(decideStagedProtection(terminal.episode,f.cut("entry-terminal",{step:5100,foreignPosition:true}),f.closeClientId),{kind:"wait",reason:"unverified"});
 assert.deepEqual(decideStagedProtection(terminal.episode,f.cut("entry-terminal",{step:5100,positionLots:3}),f.closeClientId),{kind:"wait",reason:"unverified"});
 assert.deepEqual(decideStagedProtection(terminal.episode,f.cut("entry-terminal",{step:5100,productPositionLots:3}),f.closeClientId),{kind:"wait",reason:"unverified"});
 assert.deepEqual(decideStagedProtection(terminal.episode,f.cut("entry-terminal",{step:5100,productPositionEntryPrice:"99"}),f.closeClientId),{kind:"wait",reason:"unverified"});
 const missing=f.cut("entry-terminal",{step:5100});delete missing.productPosition;
 const forged=f.cut("entry-terminal",{step:5100});forged.productPosition.scope.venueUserId="999";
 assert.deepEqual(decideStagedProtection(terminal.episode,forged,f.closeClientId),{kind:"wait",reason:"unverified"});
 const staleProof=f.cut("entry-terminal",{step:5100});
 const before=Date.parse(staleProof.accountStamp)-1;
 staleProof.productPosition=captureStagedProductPosition(f.scope,"84",{started:before-1,ended:before},{size:"5",entry_price:"100"});
 assert.deepEqual(decideStagedProtection(terminal.episode,staleProof,f.closeClientId),{kind:"wait",reason:"unverified"});
 assert.deepEqual(decideStagedProtection(terminal.episode,missing,f.closeClientId),{kind:"wait",reason:"unverified"});
 const close=decideStagedProtection(terminal.episode,f.cut("entry-terminal",{step:5100}),f.closeClientId);
 assert.deepEqual(close.simulatedEffect,{kind:"reduce_only",clientId:f.closeClientId,side:"sell",lots:"5"});
 assert.deepEqual(decideStagedProtection(close.episode,f.cut("entry-terminal",{step:5100}),f.closeClientId),{kind:"wait",reason:"already_claimed"});
 assert.deepEqual(decideStagedProtection(close.episode,f.cut("close-terminal",{productPositionLots:1}),f.closeClientId),{kind:"wait",reason:"unverified"});
 assert.equal(decideStagedProtection(close.episode,f.cut("close-terminal"),f.closeClientId).episode.phase,"complete");
});

test("cancel race filled every remaining lot: later confirmed residual, never infer canceled",()=>{
 const f=scenario({totalLots:10,initialLots:3,lateLots:[2,5],closePartialLots:2});
 const e=latchStagedProtection(f.cut("partial"),f.episodeId);
 const cancel=decideStagedProtection(e,f.cut("recovered"),f.closeClientId);
 assert.equal(f.cut("entry-terminal").journal.intents[0].state,"observed_filled");
 const terminal=decideStagedProtection(cancel.episode,f.cut("entry-terminal"),f.closeClientId);
 assert.equal(terminal.episode.phase,"entry_terminal");
 assert.deepEqual(decideStagedProtection(terminal.episode,f.cut("entry-terminal",{step:5100,positionLots:3}),f.closeClientId),{kind:"wait",reason:"unverified"});
 const close=decideStagedProtection(terminal.episode,f.cut("entry-terminal",{step:5100}),f.closeClientId);
 assert.equal(close.simulatedEffect.lots,"10");assert.equal(close.simulatedEffect.side,"sell");
});

test("independent staged exact-product capture validates explicit response identity and canonical lots",()=>{
 const f=scenario(),n=Date.now(),interval={started:n,ended:n+1};
 assert.ok(captureStagedProductPosition(f.scope,"84",interval,{size:"5",entry_price:"100"}));
 for(const raw of [{size:"5",entry_price:"100",user_id:"999"},{size:"5",entry_price:"100",product_id:"85"},
   {size:"1.5",entry_price:"100"},{size:"5",entry_price:null},{size:"0",entry_price:"100"}]){
   assert.equal(captureStagedProductPosition(f.scope,"84",interval,raw),null);
 }
});
