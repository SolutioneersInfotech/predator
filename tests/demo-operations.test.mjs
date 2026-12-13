import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {operations} from '../src/demo/operations.ts';
test('local supervisor distinguishes fresh, stale, stopped and absent workers',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ta-ops-'));
 try {
 const api=operations({B14_OPS_DIR:dir},'api'),worker=operations({B14_OPS_DIR:dir},'worker');
 assert.equal((await api.health()).status,'unavailable');
 await worker.pulse('ready');assert.equal((await api.health()).status,'ready');
 await worker.pulse('stopped');assert.equal((await api.health()).status,'stale');
 await writeFile(join(dir,'worker.json'),JSON.stringify({role:'worker',status:'ready',at:Date.now()-16000}));
 assert.equal((await api.health()).status,'stale');
 assert.equal(await worker.stopped(),false);await writeFile(join(dir,'stop-worker'),'');assert.equal(await worker.stopped(),true);
 assert.equal(await api.stopped(),false);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test('comparison uses an identical tape and pinned costs across four strategy variants',async()=>{
 const {fixtureManifest,costs}=await import('../src/derivatives/marketPaper/fixture.ts');
 const manifests=[1,2,3,4].map(n=>fixtureManifest(`TA-00${n}.futures@1`,'5m','up'));
 assert.equal(new Set(manifests.map(m=>m.datasetHash)).size,1);
 assert.equal(new Set(manifests.map(m=>m.policyHash)).size,1);
 assert.equal(costs.usdPolicy,'usd-18.1');
});
