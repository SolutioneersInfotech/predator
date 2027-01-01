import test from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync,linkSync,mkdirSync,mkdtempSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {measureKernelArtifact,matchesKernelArtifact} from '../deploy/gcp/kernel-closure.mjs';

const sha='a'.repeat(40);
const synthetic={
    RELEASE:sha+'\n','dist/runtime/worker.js':'worker','dist/runtime/api.js':'api',
    'db/scripts/admin.mjs':'schema','deploy/gcp/worker-host.mjs':'host',
    'node_modules/pg/package.json':'{}','package.json':'{}','package-lock.json':'{}',
    'contracts/schema.json':'{}','src/runtime/worker.ts':'source'
};
function fixture(t){
    const parent=mkdtempSync(join(tmpdir(),'ta-closure-fixture-'));
    t.after(()=>rmSync(parent,{recursive:true,force:true}));
    const root=join(parent,sha);
    mkdirSync(root,{mode:0o755});
    for(const [relative,value] of Object.entries(synthetic)){
        const path=join(root,relative);
        mkdirSync(dirname(path),{recursive:true,mode:0o755});
        writeFileSync(path,value,{mode:0o644});
    }
    const uid=process.getuid();
    return {root,uid,measure:()=>measureKernelArtifact(root,sha,uid),verify:digest=>matchesKernelArtifact(root,sha,uid,digest)};
}

test('complete immutable artifact closure includes dependency, source, schema, API and host bytes',
    {skip:process.platform!=='linux'},t=>{
        const a=fixture(t),b=fixture(t),manifest=a.measure();
        assert.deepEqual(manifest,b.measure());
        assert.equal(a.verify(manifest.digest),true);
        for(const path of ['node_modules/pg/package.json','src/runtime/worker.ts','db/scripts/admin.mjs',
            'dist/runtime/api.js','deploy/gcp/worker-host.mjs','contracts/schema.json']){
            writeFileSync(join(a.root,path),'changed');
            assert.equal(a.verify(manifest.digest),false);
            writeFileSync(join(a.root,path),synthetic[path]);
            assert.equal(a.verify(manifest.digest),true);
        }
        mkdirSync(join(a.root,'src/empty'));
        assert.equal(a.verify(manifest.digest),false);
        rmSync(join(a.root,'src/empty'),{recursive:true});
        chmodSync(join(a.root,'src/runtime/worker.ts'),0o755);
        assert.equal(a.verify(manifest.digest),false);
    });
test('rejects unsafe topology, mode, identity, unknown root, missing entry and malformed expected digest',
    {skip:process.platform!=='linux'},t=>{
        const a=fixture(t),digest=a.measure().digest;
        const file=join(a.root,'dist/runtime/worker.js');
        const reject=()=>{assert.throws(a.measure,/^Error: kernel_artifact_closure_unverified$/);assert.equal(a.verify(digest),false);};
        chmodSync(file,0o666);reject();chmodSync(file,0o644);
        chmodSync(join(a.root,'dist'),0o777);reject();chmodSync(join(a.root,'dist'),0o755);
        const source=join(a.root,'src/runtime/worker.ts');
        rmSync(file);symlinkSync(source,file);reject();rmSync(file);
        linkSync(source,file);reject();rmSync(file);
        reject();writeFileSync(file,synthetic['dist/runtime/worker.js'],{mode:0o644});
        writeFileSync(join(a.root,'unexpected'),'fixture');reject();rmSync(join(a.root,'unexpected'));
        writeFileSync(join(a.root,'RELEASE'),'b'.repeat(40)+'\n');reject();
        writeFileSync(join(a.root,'RELEASE'),sha+'\n');
        assert.equal(a.verify(digest),true);
        assert.equal(matchesKernelArtifact(a.root,sha,a.uid+1,digest),false);
        assert.equal(a.verify('not-a-digest'),false);
        renameSync(a.root,a.root+'-elsewhere');
        symlinkSync(a.root+'-elsewhere',a.root);reject();
    });
