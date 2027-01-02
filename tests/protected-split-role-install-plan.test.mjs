import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {workerResearchFixtureBundle} from './fixtures/b29-worker-research-profile.mjs';
import {attestSplitConfiguration,validateSplitPaperProfile} from '../src/runtime/splitConfigAttestation.ts';
import {stagedSplitRolePlanDigest} from '../src/runtime/stagedSplitRolePlan.ts';
import {bindProtectedSplitRoleInstall,canonicalSplitSetup,protectedSplitClusterFingerprint,splitSetupDigest} from '../src/runtime/protectedSplitRoleInstallPlan.ts';
const now=1798884000000,release='a'.repeat(40),hex='b'.repeat(64),legacyRelease='c'.repeat(40);
function fixture(){
 const profiles=workerResearchFixtureBundle(5432,true);for(const role of ['api','paper']){profiles[role].env.TA_MARKET_PICKS='0';profiles[role].env.TA_INTELLIGENCE_PICKS='0';}delete profiles.paper.env.TA_DELTA_POLL_PASSWORD;
 const expected=attestSplitConfiguration(profiles),flags=validateSplitPaperProfile(profiles.paper,expected).flags;
 const bytes={};for(const role of ['kernel','api','paper'])bytes[role+'.preflight.json']=Buffer.from(canonicalSplitSetup({revision:'b29-installed-role-preflight.1',role,release,gid:role==='paper'?2201:2200,profile:profiles[role],expected}));
 for(const name of ['kernel.profile.json','kernel.selection-unbound.json','api-a.profile.json','api-a.selection-unbound.json','paper.profile-template.json','paper.selection-unbound.json'])bytes[name]=Buffer.from(canonicalSplitSetup({fixtureOnly:name}));
 const hashes=Object.fromEntries(Object.entries(bytes).map(([name,data])=>[name,createHash('sha256').update(data).digest('hex')]));
 const ledger=Array.from({length:51},(_,i)=>({version:i+1,name:i===50?'051-strategy-history.sql':String(i+1).padStart(3,'0')+'-fixture.sql',digest:hex}));
 const databases={ta_backtest:ledger,ta_paper:structuredClone(ledger)},clusterFingerprint=protectedSplitClusterFingerprint('1111111111111111111',databases);
 const a={revision:'b29-protected-split-setup.1',scope:'protected_split_setup.1',release,legacyRelease,schema:'051-strategy-history.sql',archiveDigest:hex,artifactDigest:hex,clusterFingerprint,dispatcherDigest:hex,kernelSelectorTemplateDigest:hashes['kernel.selection-unbound.json'],legacyHelperDigest:hex,receiverDigest:hex,roleBundleDigest:splitSetupDigest(hashes),roleFiles:hashes,roleInstallerDigest:hex,rolePlanDigest:stagedSplitRolePlanDigest(flags),setupApprovalDigest:hex,setupHelperDigest:hex,supervisorDigest:hex,supervisorFragmentDigest:hex,approvedCaps:'0'.repeat(16),identities:{kernelUid:2101,apiUid:2102,paperUid:2103,socketGid:2200,paperGid:2201},legacyExit:{fixtureOnly:true},helpers:{fixtureOnly:true},unitFragments:{fixtureOnly:true},issuedAtMs:now-1000,expiresAtMs:now+1000};
 return {a,bytes,clusterFingerprint,databases};
}
test('non-operational exact role install binding contains only digests/counts, fails on wrong cluster, plan, bundle, identity or time',()=>{
 const {a,bytes,clusterFingerprint,databases}=fixture(),result=bindProtectedSplitRoleInstall(a,bytes,clusterFingerprint,now);
 assert.equal(result.activation,'FORBIDDEN');assert.equal(result.loginCount,15);assert.equal(result.roleCount,21);assert.equal(result.setupManifestDigest,splitSetupDigest(a));
 for(const bad of [{...a,rolePlanDigest:'d'.repeat(64)},{...a,roleBundleDigest:'d'.repeat(64)},{...a,roleInstallerDigest:'not-a-digest'},{...a,firstAdoptionDigest:hex},{...a,expiresAtMs:now},{...a,identities:{...a.identities,paperUid:2102}}])assert.throws(()=>bindProtectedSplitRoleInstall(bad,bytes,clusterFingerprint,now));
 assert.throws(()=>bindProtectedSplitRoleInstall(a,bytes,'d'.repeat(64),now));
 const broken={...bytes,'api.preflight.json':Buffer.from('tampered')};assert.throws(()=>bindProtectedSplitRoleInstall(a,broken,clusterFingerprint,now));
 assert.throws(()=>protectedSplitClusterFingerprint('1111111111111111111',{...databases,ta_paper:databases.ta_paper.slice(1)}));
 assert.notEqual(clusterFingerprint,protectedSplitClusterFingerprint('2222222222222222222',databases));
});

test('fixture entrypoint cannot access any live client when its owned disposable guard is absent',async()=>{
 const {installOwnedSplitRolePlan}=await import('../src/runtime/stagedSplitRoleInstaller.ts');
 const previous=process.env.B29_PG_ROLE_DISPOSABLE;delete process.env.B29_PG_ROLE_DISPOSABLE;
 try{const sentinel=new Proxy({},{get(){throw Error('unexpected client access');}});await assert.rejects(installOwnedSplitRolePlan({clients:sentinel,profiles:sentinel,legacySecrets:[],ownedDataDirectory:'/tmp/not-a-real-db'}),/Owned split role installation unavailable/);}finally{if(previous!==undefined)process.env.B29_PG_ROLE_DISPOSABLE=previous;}
});
