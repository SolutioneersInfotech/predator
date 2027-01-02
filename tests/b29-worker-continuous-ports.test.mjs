import test from 'node:test';
import assert from 'node:assert/strict';
import {createStagedPaperContinuousPorts,stagedContinuousWorkerRole} from '../src/runtime/stagedPaperContinuousPorts.ts';
import {continuousWorkerOwner,continuousWorkerSignatures,continuousWorkerTargets,continuousWorkerWrappers} from '../src/runtime/stagedPaperContinuousSql.ts';
import {createStagedCombinedPaperWorker} from '../src/runtime/stagedCombinedPaperWorker.ts';
import {workerResearchProfile} from './fixtures/b29-worker-research-profile.mjs';
function fake(){
 const pools=[];let healthy=true;const make=config=>{assert.equal(config.host,'127.0.0.1');assert.equal(config.database,'ta_paper');assert.equal(config.user,'ta_paper_worker_linear');assert.ok(config.max<=2);const p={ended:0,on(){},async query(sql){assert.ok(sql.includes('as ready'));return {rows:[{ready:healthy}]};},async end(){assert.equal(++this.ended,1);}};pools.push(p);return p;};return {pools,make,down:()=>healthy=false};
}
test('staged continuous role only grants reviewed wrappers; explicit opt-in and bounded close',async()=>{
 for(const enabled of [false,true]){
  const {profile,expected,flags}=workerResearchProfile(5432,enabled),f=fake(),role=stagedContinuousWorkerRole(flags);
  assert.equal(continuousWorkerWrappers.length,7);assert.equal(continuousWorkerSignatures.length,6);assert.equal(continuousWorkerOwner,'ta_paper_worker_continuous_definer');
  assert.equal(role.functions.length,enabled?13:7);for(const s of continuousWorkerSignatures)assert.ok(role.functions.includes(s));for(const s of continuousWorkerTargets)assert.ok(!role.functions.includes(s));
  assert.ok(!role.functions.includes('ta.worker_continuous_scope(uuid)'));
  const ports=await createStagedPaperContinuousPorts(profile,expected,f.make);assert.equal(ports.runtimeHealth,'unverified');assert.deepEqual(Object.keys(ports.runtime).sort(),['close','list','pass','status']);
  f.down();await assert.rejects(ports.verify(),/unavailable/);await ports.close();await ports.close();assert.ok(f.pools.every(p=>p.ended===1));
 }
});
test('staged continuous worker fails closed on legacy/TESTNET credentials and ACL verification',async()=>{
 for(const key of ['B12_LINEAR_PAPER_PASSWORD','TA_TESTNET_SECRET_KEY','TA_API_PAPER_LINEAR_PASSWORD']){const {profile,expected}=workerResearchProfile(),f=fake();profile.env[key]='x'.repeat(40);await assert.rejects(createStagedPaperContinuousPorts(profile,expected,f.make));assert.equal(f.pools.length,0);}
 const {profile,expected}=workerResearchProfile(),f=fake();f.down();await assert.rejects(createStagedPaperContinuousPorts(profile,expected,f.make),/unavailable/);assert.ok(f.pools.every(p=>p.ended===1));
});

test("fixed staged worker constructor refuses an injected port or receipt override",()=>{
 const {profile,expected}=workerResearchProfile(5432,false);
 const pin={release:"a".repeat(40),closureDigest:"b".repeat(64),kernelPid:123,kernelStartTime:"1",lockDev:"1",lockInode:"2",paperUid:profile.uid,paperGid:2103};
 const shutdown=new AbortController().signal;
 for(const extra of [{kernelScan:()=>true},{openPorts:()=>({})},{makePoll:()=>({})}]){
  assert.throws(()=>createStagedCombinedPaperWorker({profile,expected,kernelOwner:pin,shutdown,...extra}),/composition unavailable/);
 }
 assert.throws(()=>createStagedCombinedPaperWorker({profile,expected,kernelOwner:{...pin,paperUid:9999},shutdown}),/readiness unavailable/);
 const w=createStagedCombinedPaperWorker({profile,expected,kernelOwner:pin,shutdown});
 assert.equal(w.status.runtimeHealth,"unverified");assert.equal(w.status.stage,"idle");
});
