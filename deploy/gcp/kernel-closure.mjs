// B29 C2c offline candidate evidence only. Not called by the activator,
// receiver, supervisor or runtime; a digest never authorizes acquisition.
import {createHash} from 'node:crypto';
import {constants,closeSync,fstatSync,lstatSync,openSync,readSync,readdirSync,realpathSync} from 'node:fs';
import {basename,join,resolve} from 'node:path';

const ROOTS=['RELEASE','contracts','db','deploy','dist','node_modules','package-lock.json','package.json','src'];
const FILE_ROOTS=new Set(['RELEASE','package-lock.json','package.json']);
const REQUIRED=['dist/runtime/worker.js','dist/runtime/api.js','db/scripts/admin.mjs','deploy/gcp/worker-host.mjs','node_modules/pg/package.json'];
const MAX_BYTES=1024n**3n,MAX_ENTRIES=200000,MAX_DEPTH=100;
const fail=()=>{throw Error('kernel_artifact_closure_unverified');};
const require=ok=>{if(!ok)fail();};
const stat=path=>lstatSync(path,{bigint:true});
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.uid===b.uid&&a.gid===b.gid&&
    a.size===b.size&&a.nlink===b.nlink&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;

// Measure a complete extracted release bundle, before installation metadata.
// No process spawning, environment/credential read, provider, DB or network.
// owner is the expected sealing UID, not authority to install/run an artifact.
function measureArtifact(directory,expectedRelease,owner,installed){
    require(process.platform==='linux'&&typeof constants.O_NOFOLLOW==='number'&&
        /^[a-f0-9]{40}$/.test(expectedRelease)&&Number.isSafeInteger(owner)&&owner>=0);
    try{
        const root=resolve(directory);
        require(realpathSync(root)===root&&basename(root)===expectedRelease);
        require(!installed||owner===0);
        const hash=createHash('sha256'),seen=new Set();
        let entries=0,total=0n,releaseVerified=false;
        const bytes=Buffer.alloc(64*1024);
        const add=value=>hash.update(JSON.stringify(value)+'\n');
        add(['tradeastra-kernel-full-artifact-v1',expectedRelease]);
        const walk=(path,relative,depth)=>{
            require(depth<=MAX_DEPTH&&++entries<=MAX_ENTRIES);
            const info=stat(path);
            require(info.uid===BigInt(owner)&&!(info.mode&0o7022n));
            const mode=Number(info.mode&0o777n);
            if(info.isDirectory()){
                require(!FILE_ROOTS.has(relative));
                add(['directory',relative,mode]);
                const names=readdirSync(path,{encoding:'utf8'}).sort();
                let payload=names;
                const metadataStamps=[];
                if(relative===''){
                    if(installed){
                        require(names.includes('.cd-managed'));
                        for(const name of ['.cd-managed','cd-success']){
                            if(!names.includes(name))continue;
                            const metadata=join(path,name),m=stat(metadata),expected=name==='.cd-managed'?Buffer.from(expectedRelease):Buffer.alloc(0);
                            require(m.isFile()&&m.uid===0n&&m.gid===0n&&m.nlink===1n&&(m.mode&0o7777n)===0o600n&&m.size===BigInt(expected.length));
                            metadataStamps.push([metadata,m]);
                            const fd=openSync(metadata,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
                            try{
                                require(same(m,fstatSync(fd,{bigint:true})));
                                const data=Buffer.alloc(expected.length+1);const count=readSync(fd,data,0,data.length,null);
                                require(count===expected.length&&data.subarray(0,count).equals(expected)&&same(m,fstatSync(fd,{bigint:true}))&&same(m,stat(metadata)));
                            }finally{closeSync(fd);}
                        }
                        payload=names.filter(name=>name!=='.cd-managed'&&name!=='cd-success');
                    }
                    require(JSON.stringify(payload)===JSON.stringify(ROOTS));
                }
                require(payload.length<=MAX_ENTRIES-entries);
                for(const name of payload){
                    require(name!=='.'&&name!=='..'&&!name.includes('\uFFFD'));
                    walk(join(path,name),relative?relative+'/'+name:name,depth+1);
                }
                require(same(info,stat(path))&&metadataStamps.every(([metadata,m])=>same(m,stat(metadata)))&&JSON.stringify(names)===JSON.stringify(readdirSync(path,{encoding:'utf8'}).sort()));
                return;
            }
            require(info.isFile()&&info.nlink===1n&&info.size>=0n&&
                (depth!==1||FILE_ROOTS.has(relative)));
            total+=info.size;
            require(total<MAX_BYTES);
            const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
            try{
                require(same(info,fstatSync(fd,{bigint:true})));
                const content=createHash('sha256');
                let length=0n,n;
                while((n=readSync(fd,bytes,0,bytes.length,null))>0){
                    length+=BigInt(n); require(length<=info.size);
                    content.update(bytes.subarray(0,n));
                }
                require(length===info.size&&same(info,fstatSync(fd,{bigint:true}))&&same(info,stat(path)));
                const digest=content.digest('hex');
                if(relative==='RELEASE'){
                    releaseVerified=digest===createHash('sha256').update(expectedRelease+'\n').digest('hex');
                }
                add(['file',relative,mode,String(info.size),digest]);
                seen.add(relative);
            }finally{closeSync(fd);}
        };
        walk(root,'',0);
        require(releaseVerified&&REQUIRED.every(path=>seen.has(path)));
        return Object.freeze({format:'tradeastra-kernel-full-artifact-v1',release:expectedRelease,digest:hash.digest('hex'),entries,bytes:Number(total)});
    }catch{fail();}
}

// Strict pre-install bundle evidence remains unchanged. Installed CD metadata
// has its own exact validation and never becomes payload authority.
export function measureKernelArtifact(directory,expectedRelease,owner){return measureArtifact(directory,expectedRelease,owner,false);}
export function measureInstalledKernelArtifact(directory,expectedRelease){return measureArtifact(directory,expectedRelease,0,true);}

// Expected digest must originate from independent trusted release evidence;
// this function does not establish that trust or inspect runtime configuration.
export function matchesKernelArtifact(directory,expectedRelease,owner,expectedDigest){
    if(!/^[a-f0-9]{64}$/.test(expectedDigest))return false;
    try{return measureKernelArtifact(directory,expectedRelease,owner).digest===expectedDigest;}
    catch{return false;}
}
