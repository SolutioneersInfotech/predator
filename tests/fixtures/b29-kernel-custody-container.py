"""Synthetic hosted container entrypoint. Never run on a real host."""
import os,sys,stat,subprocess,fcntl,json,shutil
from pathlib import Path
ROOT=Path('/opt/tradeastra');RUNTIME=Path('/run/tradeastra-control');DIR=RUNTIME/'sockets';LOCK=ROOT/'.kernel-owner.lock'
RELEASE='a'*40;NEXT='b'*40;KUID=2101;AUID=2102;GID=2103;LOCKFD=7;PUID=2105;PGID=2104
PAPER_ROOT=Path('/run/tradeastra-kernel-readiness')
NODE='/usr/local/bin/node';CLOSURE='/fixture/kernel-closure.mjs';PATH_HELPER='/fixture/testnetCrossUidPath.js'
ABI='/fixture/control-abi-content.mjs';SOURCE=Path('/fixture/source');PREFLIGHT=ROOT/'.fixture-preflight.json'
assert os.environ.get('B29_HOSTED_FIXTURE')=='1' and Path('/.dockerenv').exists() and os.geteuid()==0
assert list(Path('/sys/class/net').iterdir())==[Path('/sys/class/net/lo')]
WORKER='''import net from "node:net";import fs from "node:fs";
import {fixtureEntrypointPreflight} from "/fixture/b29-entrypoint-preflight.mjs";
try{fixtureEntrypointPreflight("kernel");process.stdout.write("fixture-preflight-kernel-pass\\n");}catch{process.stdout.write("fixture-preflight-refused\\n");process.exit(1);}
import {observeCrossUidCustody,crossUidPath,sameCrossUidAncestors,sameCrossUidSocket} from "./testnetCrossUidPath.js";
const c={version:"testnet-cross-uid-path.1",kernelUid:2101,apiUid:2102,socketGid:2103},p=crossUidPath("control.sock"),pin="AA:".repeat(31)+"AA";
process.umask(0o077);if(process.getuid()!==2101||process.getgid()!==2103||fs.fstatSync(7).uid!==0||fs.fstatSync(8).ino!==fs.fstatSync(7).ino)throw Error("fixture identity");
// Fixture-only root-issued marker. Independent host verifies PID and lock
// BEFORE publishing; actual production reader is tested separately.
const marker="/run/tradeastra-control/fixture-physical.json";
const boot=()=>fs.readFileSync("/proc/sys/kernel/random/boot_id","utf8").trim();
const ownerStart=()=>fs.readFileSync("/proc/self/stat","utf8").trim().split(") ").at(-1).split(/\\s+/)[19];
const mono=()=>Number(process.hrtime.bigint()/1000000n);
function certified(){try{
 const st=fs.lstatSync(marker),v=JSON.parse(fs.readFileSync(marker,"utf8")),lock=fs.fstatSync(7,{bigint:true}),now=mono();
 return st.isFile()&&st.uid===0&&st.gid===2103&&(st.mode&0o7777)===0o640&&st.nlink===1&&st.size<=2048&&
  v.revision==="b29-kernel-physical-owner.1"&&v.release==="a".repeat(40)&&v.bootId===boot()&&v.kernelStartTime===ownerStart()&&
  v.lockDev===String(lock.dev)&&v.lockInode===String(lock.ino)&&v.issuedMonoMs<=now&&now<v.expiresMonoMs;
}catch{return false}}
process.stdout.write("fixture-kernel-awaiting-root\\n");
const deadline=mono()+8000;
while(!certified()){if(mono()>=deadline)throw Error("fixture root publication unavailable");await new Promise(r=>setTimeout(r,25));}
const pre=observeCrossUidCustody(c,"kernel",p,"control.sock",pin,"directory");const s=net.createServer(x=>x.destroy());s.listen(p,()=>{const bound=observeCrossUidCustody(c,"kernel",p,"control.sock",pin,"bound");if(!sameCrossUidAncestors(pre,bound))throw Error("fixture custody");fs.chmodSync(p,0o660);const ready=observeCrossUidCustody(c,"kernel",p,"control.sock",pin,"ready");if(!sameCrossUidSocket(bound,ready))throw Error("fixture custody");process.stdout.write("fixture-kernel-ready\\n");});
// Synthetic scan answer for the actual host peer/lock challenge only. The
// dedicated process's real scan responder is tested separately.
const supervisor="/run/tradeastra-control/receipt-challenge.sock";
let connected=false;
const check=setInterval(()=>{
 if(connected||!fs.existsSync(supervisor))return;connected=true;clearInterval(check);
 const x=net.createConnection(supervisor);let data=Buffer.alloc(0);const timeout=setTimeout(()=>x.destroy(),3000);
 x.on("error",()=>{});x.on("close",()=>clearTimeout(timeout));x.on("data",chunk=>{
  data=Buffer.concat([data,chunk]);if(data.length>1028){x.destroy();return;}if(data.length<4)return;
  const len=data.readUInt32BE(0);if(len<2||len>1024){x.destroy();return;}if(data.length<4+len)return;
  if(data.length!==4+len){x.destroy();return;}
  const q=JSON.parse(data.subarray(4).toString("utf8")),now=Number(process.hrtime.bigint()/1000000n);
  if(q.revision!=="b29-kernel-scan-challenge.1"||typeof q.nonce!=="string"||now<q.issuedMonoMs){x.destroy();return;}
  const reply=Buffer.from(JSON.stringify({...q,scanMonoMs:now,observedMonoMs:now}));const h=Buffer.alloc(4);h.writeUInt32BE(reply.length);
  x.end(Buffer.concat([h,reply]));
 });
},50);

'''
API='''import fs from "node:fs";import {observeCrossUidCustody,crossUidPath} from "./testnetCrossUidPath.js";
import {fixtureEntrypointPreflight} from "/fixture/b29-entrypoint-preflight.mjs";
try{fixtureEntrypointPreflight("api");process.stdout.write("fixture-preflight-api-pass\\n");}catch{process.stdout.write("fixture-preflight-refused\\n");process.exit(1);}
const c={version:"testnet-cross-uid-path.1",kernelUid:2101,apiUid:2102,socketGid:2103},p=crossUidPath("control.sock");if(process.getuid()!==2102||process.getgid()!==2103)throw Error("fixture identity");
observeCrossUidCustody(c,"api",p,"control.sock","AA:".repeat(31)+"AA","ready");
for(const f of [()=>fs.readFileSync("/run/tradeastra-control/keys-kernel/fake.key"),()=>fs.openSync("/opt/tradeastra/.kernel-owner.lock","r+"),()=>fs.writeFileSync("/run/tradeastra-control/sockets/forbidden","synthetic"),()=>fs.writeFileSync(process.cwd()+"/RELEASE","synthetic")]){let denied=false;try{f();}catch(e){denied=["EACCES","EPERM","EROFS"].includes(e.code);}if(!denied)throw Error("fixture access mismatch");}process.stdout.write("fixture-api-ready\\n");setInterval(()=>{},1000);
'''
PAPER='''import fs from "node:fs";
import {fixtureEntrypointPreflight} from "/fixture/b29-entrypoint-preflight.mjs";
try{fixtureEntrypointPreflight("paper");process.stdout.write("fixture-preflight-paper-pass\\n");}catch{process.stdout.write("fixture-preflight-refused\\n");process.exit(1);}
const marker="/run/tradeastra-kernel-readiness/fixture-paper.json";
if(process.getuid()!==2105||process.getgid()!==2104)throw Error("fixture paper identity");
for(const p of ["/run/tradeastra-control/fixture-physical.json","/opt/tradeastra/.kernel-owner.lock","/run/tradeastra-control/keys-kernel/fake.key"]){
 let denied=false;try{fs.readFileSync(p)}catch(e){denied=["EACCES","EPERM"].includes(e.code)}
 if(!denied)throw Error("fixture paper custody");
}
const mono=()=>Number(process.hrtime.bigint()/1000000n);
function fresh(){try{
 const st=fs.lstatSync(marker),v=JSON.parse(fs.readFileSync(marker,"utf8")),now=mono();
 return st.isFile()&&st.uid===0&&st.gid===2104&&(st.mode&0o7777)===0o640&&st.nlink===1&&st.size<=2048&&
  v.revision==="b29-kernel-owner-receipt.1"&&v.release==="a".repeat(40)&&v.issuedMonoMs<=now&&now<v.expiresMonoMs&&now-v.scanMonoMs<15000;
}catch{return false}}
process.stdout.write("fixture-paper-awaiting-scan\\n");
let scanned=false,withdrawn=false;
const deadline=mono()+8000;
const timer=setInterval(()=>{
 if(!scanned&&fresh()){scanned=true;process.stdout.write("fixture-paper-ready\\n");}
 else if(scanned&&!withdrawn&&!fresh()){withdrawn=true;process.stdout.write("fixture-paper-withdrawn\\n");}
 if(!scanned&&mono()>=deadline){clearInterval(timer);process.exitCode=1;}
},25);
'''
def make_dir(path,uid=0,gid=0,mode=0o755):path.mkdir(parents=True,exist_ok=True);os.chown(path,uid,gid);path.chmod(mode)
def put(path,body,mode=0o444,uid=0,gid=0):
    if not path.parent.exists():path.parent.mkdir(parents=True,mode=0o755)
    path.write_text(body);os.chown(path,uid,gid);path.chmod(mode)
def acl_clean(path):
    s=subprocess.check_output(['getfacl','-c','-p',str(path)],text=True,stderr=subprocess.DEVNULL)
    assert not any(line.startswith(('default:','mask:')) or (line.startswith(('user:','group:')) and line.split(':')[1]) for line in s.splitlines())
def manifest(sha):
    result=subprocess.check_output([NODE,'--input-type=module','-e',f'import {{measureKernelArtifact}} from "file://{CLOSURE}";process.stdout.write(JSON.stringify(measureKernelArtifact(process.argv[1],process.argv[2],0)))',str(ROOT/sha),sha],text=True)
    return json.loads(result)
def abi(sha,approved):
    result=subprocess.check_output([NODE,'--input-type=module','-e',f'import {{measureControlAbiContent}} from "file://{ABI}";process.stdout.write(JSON.stringify(measureControlAbiContent(process.argv[1],process.argv[2],0,process.argv[3])))',str(ROOT/sha),sha,approved],text=True)
    return json.loads(result)
def source_file(relative,base):
    # Only fixed source/compiled contract/schema/package inputs mounted
    # read-only from checkout; no .git, credentials or arbitrary paths.
    x=SOURCE/relative;assert x.is_file() and not x.is_symlink()
    target=base/relative
    if not target.parent.exists():target.parent.mkdir(parents=True,mode=0o755)
    shutil.copyfile(x,target);os.chown(target,0,0);target.chmod(0o444)
def source_tree(relative,base):
    for x in (SOURCE/relative).rglob('*'):
        assert not x.is_symlink()
        child=x.relative_to(SOURCE)
        if x.is_dir():make_dir(base/child)
        else:source_file(child,base)
def source_abi(base):
    paths=json.loads(subprocess.check_output([NODE,'--input-type=module','-e',f'import {{controlAbiArtifactPaths}} from "file://{ABI}";process.stdout.write(JSON.stringify(controlAbiArtifactPaths))'],text=True))
    for relative in paths:source_file(relative,base)
    for relative in ['contracts','db']:source_tree(relative,base)
def lockfd():
    fd=os.open(LOCK,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC);s=os.fstat(fd);assert s.st_uid==s.st_gid==0 and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1 and stat.S_ISREG(s.st_mode);return fd
def init():
    assert not LOCK.exists() and not (ROOT/RELEASE).exists() and not DIR.exists()
    make_dir(ROOT);make_dir(PAPER_ROOT,0,PGID,0o750);make_dir(RUNTIME,0,GID,0o750);make_dir(DIR,KUID,GID,0o750);make_dir(RUNTIME/'keys-kernel',KUID,GID,0o700);put(RUNTIME/'keys-kernel/fake.key','disposable fixture only',0o600,KUID,GID)
    put(LOCK,'',0o600)
    for sha in (RELEASE,NEXT):
        base=ROOT/sha;make_dir(base)
        for d in ['contracts','db/scripts','deploy/gcp','dist/runtime','node_modules/pg','src']:make_dir(base/d)
        put(base/'RELEASE',sha+'\n');put(base/'package.json','{"type":"module"}');put(base/'package-lock.json','{}');put(base/'db/scripts/admin.mjs','// fixture\n');put(base/'deploy/gcp/worker-host.mjs','// fixture\n');put(base/'node_modules/pg/package.json','{}');put(base/'dist/runtime/worker.js',WORKER);put(base/'dist/runtime/api.js',API);put(base/'dist/runtime/paper.js',PAPER)
        p=base/'dist/runtime/testnetCrossUidPath.js';shutil.copyfile(PATH_HELPER,p);p.chmod(0o444)
        source_abi(base)
        for x in [base,*base.rglob('*')]:acl_clean(x)
    for x in [Path("/"),Path("/run"),Path("/opt"),ROOT,RUNTIME,PAPER_ROOT,DIR,RUNTIME/'keys-kernel',RUNTIME/'keys-kernel/fake.key',LOCK]:acl_clean(x)
    (ROOT/'current').symlink_to(RELEASE)
    first,next_=manifest(RELEASE),manifest(NEXT)
    print(json.dumps({'release':first,'apiRelease':next_,'abi':abi(RELEASE,first['digest']),'apiAbi':abi(NEXT,next_['digest']),
      'lockIdentity':list((LOCK.stat().st_dev,LOCK.stat().st_ino))}),flush=True)
def serve(role):
    if role=='kernel':
        fd=lockfd();fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if fd!=LOCKFD:os.dup2(fd,LOCKFD,inheritable=True);os.close(fd)
        os.set_inheritable(LOCKFD,True)
        # Distinct open-file description on the same inode, deliberately not locked.
        other=lockfd()
        if other!=8:os.dup2(other,8,inheritable=True);os.close(other)
        os.set_inheritable(8,True);release=ROOT/RELEASE;uid=KUID;gid=GID;script='worker.js'
    elif role=='paper':release=ROOT/RELEASE;uid=PUID;gid=PGID;script='paper.js'
    else:release=(ROOT/'current').resolve(strict=True);uid=AUID;gid=GID;script='api.js'
    assert release in (ROOT/RELEASE,ROOT/NEXT);os.chdir(release);os.umask(0o077);os.setgroups([]);os.setgid(gid);os.setuid(uid)
    os.execve(NODE,[NODE,str(release/'dist/runtime'/script)],{'PATH':'/usr/local/bin:/usr/bin:/bin','B29_HOSTED_FIXTURE':'1'})
mode=sys.argv[1]
if mode=='init':init()
elif mode in ('kernel','api','paper'):serve(mode)
elif mode=='measure':print(json.dumps(manifest(RELEASE)),flush=True)
elif mode=='measure-api':print(json.dumps(manifest(NEXT)),flush=True)
elif mode=='measure-abi-api':assert len(sys.argv)==3;print(json.dumps(abi(NEXT,sys.argv[2])),flush=True)
elif mode=='publish-preflight':
    assert len(sys.argv)==3 and len(sys.argv[2])<16384
    value=json.loads(sys.argv[2]);assert set(value)=={'mode','artifacts','kernelLock','protocols'} and value['mode']=='disposable-entrypoint-fixture.1'
    assert set(value['artifacts'])=={RELEASE,NEXT};put(PREFLIGHT,json.dumps(value,separators=(',',':')),0o444)
elif mode=='switch':
    assert os.readlink(ROOT/'current')==RELEASE;(ROOT/'current.next').symlink_to(NEXT);os.replace(ROOT/'current.next',ROOT/'current')
elif mode=='probe-lock':
    fd=lockfd();result='available'
    try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:result='held'
    finally:
        identity=list((os.fstat(fd).st_dev,os.fstat(fd).st_ino));os.close(fd)
    print(json.dumps({'status':result,'lockIdentity':identity}),flush=True)
elif mode=='socket-acl':
    s=(DIR/'control.sock').lstat();assert stat.S_ISSOCK(s.st_mode) and s.st_uid==KUID and s.st_gid==GID and stat.S_IMODE(s.st_mode)==0o660 and s.st_nlink==1;acl_clean(DIR/'control.sock');print('socket-ok',flush=True)
else:raise RuntimeError('unknown disposable fixture command')
