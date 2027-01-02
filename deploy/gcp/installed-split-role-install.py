#!/usr/bin/python3 -I
"""Independent, install-only root role procedure. Never run by the API, PAPER,
kernel, persistent supervisor, or ordinary receiver. Separate exact protected
setup approval and candidate artifact required; no activation or order actions.
Uninstalled staged source: requires isolated and actual host qualification.
"""
import ctypes,fcntl,hashlib,importlib.machinery,importlib.util,json,os,re,stat,signal,subprocess,sys,time
from pathlib import Path
sys.dont_write_bytecode=True
ROOT=Path('/opt/tradeastra');STATE=Path('/var/lib/tradeastra-cd');BUNDLE=STATE/'split-setup.bundle';APPROVAL=STATE/'split-setup.approval.json';CLAIM=STATE/'split-role-install.claim.json';RECEIPT=STATE/'split-role-install.receipt.json';SELF=Path('/usr/local/libexec/tradeastra-split-role-install');SETUP=Path('/usr/local/libexec/tradeastra-split-setup');LEGACY=Path('/usr/local/libexec/tradeastra-activate');RECEIVER=Path('/usr/local/sbin/tradeastra-release');LOCK=Path('/run/tradeastra-release.lock');NODE=Path('/usr/bin/node')
ROLE_FILES=('api-a.profile.json','api-a.selection-unbound.json','api.preflight.json','kernel.preflight.json','kernel.profile.json','kernel.selection-unbound.json','paper.preflight.json','paper.profile-template.json','paper.selection-unbound.json')
class Refused(Exception):pass
def require(v):
 if not v:raise Refused()
def canonical(v):return json.dumps(v,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode('utf8')
def digest(v):return hashlib.sha256(v).hexdigest()
def exact(v,n):return type(v) is dict and set(v)==set(n)
def hexv(v,n):return type(v) is str and re.fullmatch('[a-f0-9]{'+str(n)+'}',v) is not None
def ancestors(p):
 require(p.is_absolute() and p.resolve(strict=True)==p)
 for a in (*reversed(p.parents),p):
  st=a.lstat();require(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o7022)
def stamp(st):return st.st_dev,st.st_ino,st.st_uid,st.st_gid,st.st_mode,st.st_nlink,st.st_size,st.st_mtime_ns,st.st_ctime_ns
def root_bytes(path,limit,mode=None):
 ancestors(path.parent);st=path.lstat();require(path.resolve(strict=True)==path and stat.S_ISREG(st.st_mode) and st.st_uid==st.st_gid==0 and not st.st_mode&0o7022 and st.st_nlink==1 and (mode is None or stat.S_IMODE(st.st_mode)==mode) and 0<st.st_size<=limit)
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
 try:
  require(stamp(os.fstat(fd))==stamp(st));out=bytearray()
  while len(out)<st.st_size:
   chunk=os.read(fd,min(65536,st.st_size-len(out)));require(chunk);out.extend(chunk)
  require(stamp(st)==stamp(os.fstat(fd))==stamp(path.lstat()));return bytes(out)
 finally:os.close(fd)
def read_json(path,limit=65536):
 raw=root_bytes(path,limit,0o400);v=json.loads(raw.decode('utf8'));require(canonical(v)==raw);return v,digest(raw)
def absent(path):
 try:path.lstat();return False
 except FileNotFoundError:return True
def write_once(path,v):
 ancestors(path.parent);fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o400)
 try:
  data=canonical(v);require(os.write(fd,data)==len(data));os.fsync(fd)
 finally:os.close(fd)
 d=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_CLOEXEC)
 try:os.fsync(d)
 finally:os.close(d)
def load_legacy(expected):
 require(digest(root_bytes(LEGACY,2*1024**2))==expected)
 loader=importlib.machinery.SourceFileLoader('verified_legacy_role_installer',str(LEGACY));spec=importlib.util.spec_from_loader(loader.name,loader);m=importlib.util.module_from_spec(spec);loader.exec_module(m)
 require(digest(root_bytes(LEGACY,2*1024**2))==expected and m.BASE==ROOT and m.RELEASE_LOCK==LOCK);return m
def load_receiver(expected):
 require(digest(root_bytes(RECEIVER,2*1024**2))==expected)
 loader=importlib.machinery.SourceFileLoader('verified_receiver_role_installer',str(RECEIVER));spec=importlib.util.spec_from_loader(loader.name,loader);m=importlib.util.module_from_spec(spec);loader.exec_module(m)
 require(digest(root_bytes(RECEIVER,2*1024**2))==expected and m.ROOT==ROOT and m.RELEASE_LOCK==LOCK);return m
def verify_setup_manifest(approval,h,role_bytes):
 expected=approval['setupHelperDigest'];require(digest(root_bytes(SETUP,2*1024**2))==expected)
 loader=importlib.machinery.SourceFileLoader('verified_setup_role_installer',str(SETUP));spec=importlib.util.spec_from_loader(loader.name,loader);m=importlib.util.module_from_spec(spec);sys.modules[loader.name]=m;loader.exec_module(m)
 raw=root_bytes(APPROVAL,65536,0o400);require(digest(raw)==h and m.validate_setup(raw,int(time.time()*1000))==approval);m.validate_templates(approval,role_bytes)
 m.legacy_identity(approval);m.os_identity_preflight(approval);_,stage_digest=m.verify_signed_stage_receipt(approval,raw,int(time.time()*1000));require(hexv(stage_digest,64))
 require(digest(root_bytes(SETUP,2*1024**2))==expected and digest(root_bytes(APPROVAL,65536,0o400))==h);return stage_digest
def legacy_pins(approval,receiver):
 require((ROOT/'current').resolve(strict=True)==ROOT/approval['legacyRelease'] and receiver.legacy_split_absent(ROOT) and absent(ROOT/'maintenance.hold'))
 groups={'api':'/system.slice/system-tradeastra.slice/tradeastra@api.service','worker':'/system.slice/system-tradeastra.slice/tradeastra@worker.service','child':'/system.slice/system-tradeastra.slice/tradeastra@worker.service'}
 pins=approval['legacyExit'];require(exact(pins,groups));pids=[]
 for role,group in groups.items():
  p=pins[role];require(exact(p,('pid','starttime','cgroup')) and type(p['pid']) is int and p['pid']>1 and type(p['starttime']) is int and p['starttime']>0 and p['cgroup']==group)
  proc=Path('/proc')/str(p['pid']);data=(proc/'stat').read_text();start=int(data[data.rfind(')')+2:].split()[19]);require(start==p['starttime'] and (proc/'cgroup').read_text().splitlines()==['0::'+group]);pids.append(p['pid'])
 require(len(set(pids))==3)
 for role in ('api','worker'):
  r=subprocess.run(['/usr/bin/systemctl','show','--no-pager','--property=MainPID','--property=ActiveState','tradeastra@'+role+'.service'],env={'PATH':'/usr/bin:/bin','LC_ALL':'C'},stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3)
  require(r.returncode==0 and set(r.stdout.splitlines())=={'MainPID='+str(pins[role]['pid']),'ActiveState=active'})
 require(receiver.legacy_split_absent(ROOT))
def qualify(approval,approval_hash,expected):
 require(approval_hash==expected and approval['revision']=='b29-protected-split-setup.1' and approval['scope']=='protected_split_setup.1' and approval['schema']=='051-strategy-history.sql')
 require(all(hexv(approval[k],40) for k in ('release','legacyRelease')) and approval['release']!=approval['legacyRelease'])
 require(all(hexv(approval[k],64) for k in ('setupApprovalDigest','rolePlanDigest','roleBundleDigest','artifactDigest','archiveDigest','clusterFingerprint','legacyHelperDigest','roleInstallerDigest')))
 now=int(time.time()*1000);require(type(approval['issuedAtMs']) is int and type(approval['expiresAtMs']) is int and approval['issuedAtMs']<=now<approval['expiresAtMs'] and approval['expiresAtMs']-approval['issuedAtMs']<=1800000)
 require(digest(root_bytes(SELF,2*1024**2))==approval['roleInstallerDigest'])
 roles=BUNDLE/'roles';ancestors(roles);require(roles.lstat().st_mode&0o7777==0o700 and set(x.name for x in roles.iterdir())==set(ROLE_FILES))
 role_bytes={n:root_bytes(roles/n,262144,0o400) for n in ROLE_FILES};hashes={n:digest(data) for n,data in role_bytes.items()};stage_digest=verify_setup_manifest(approval,approval_hash,role_bytes);require(hashes==approval['roleFiles'] and digest(canonical(hashes))==approval['roleBundleDigest'] and hashes['kernel.selection-unbound.json']==approval['kernelSelectorTemplateDigest'])
 selector,_=read_json(roles/'kernel.selection-unbound.json',262144);require(selector['release']==approval['release'] and selector['closureDigest']==approval['artifactDigest'] and 'approvalDigest' not in selector and hexv(selector['closureHelperDigest'],64) and hexv(selector['nodeDigest'],64))
 rel=ROOT/approval['release'];ancestors(rel);closure=rel/'deploy/gcp/kernel-closure.mjs';require(digest(root_bytes(closure,2*1024**2))==selector['closureHelperDigest'] and digest(root_bytes(NODE.resolve(strict=True),128*1024**2))==selector['nodeDigest'])
 # Import only exact protected closure helper after hash verification; it
 # measures every immutable extracted artifact byte before executing the CLI.
 code='import {measureInstalledKernelArtifact} from '+json.dumps(str(closure))+';console.log(JSON.stringify(measureInstalledKernelArtifact(process.argv[1],process.argv[2])));'
 r=subprocess.run([str(NODE),'--input-type=module','-e',code,str(rel),approval['release']],cwd=rel,env={'PATH':'/usr/bin:/bin'},stdin=subprocess.DEVNULL,capture_output=True,timeout=60)
 require(r.returncode==0 and len(r.stdout)<4096);v=json.loads(r.stdout);require(v['format']=='tradeastra-kernel-full-artifact-v1' and v['release']==approval['release'] and v['digest']==approval['artifactDigest'] and digest(root_bytes(closure,2*1024**2))==selector['closureHelperDigest']);return rel,stage_digest

def verify_current_cluster_fingerprint(legacy,expected):
 # Root dispatcher/role setup only, never persistent supervisor. The existing
 # independently verified legacy helper performs a bounded READ ONLY query.
 require(hexv(expected,64));sid=None;ledgers={}
 for name in ('ta_backtest','ta_paper'):
  sql="""BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout='3s'; SET LOCAL lock_timeout='250ms'; SELECT json_build_object('database',current_database(),'systemIdentifier',system_identifier::text,'ledger',(select json_agg(json_build_object('version',version,'name',name,'digest',digest) order by version) from b03_admin.migrations)) FROM pg_control_system(); ROLLBACK;"""
  raw=legacy.query(name,sql);require(type(raw) is str and 0<len(raw)<=32768);v=json.loads(raw)
  require(exact(v,('database','systemIdentifier','ledger')) and v['database']==name and type(v['systemIdentifier']) is str and re.fullmatch('[0-9]{1,30}',v['systemIdentifier']) and (sid is None or sid==v['systemIdentifier']));sid=v['systemIdentifier'];rows=v['ledger']
  require(type(rows) is list and len(rows)==51 and rows[-1]['name']=='051-strategy-history.sql')
  for i,r in enumerate(rows):require(exact(r,('version','name','digest')) and type(r['version']) is int and r['version']==i+1 and type(r['name']) is str and re.fullmatch(r'[0-9]{3}-[a-z0-9-]+\.sql',r['name']) and hexv(r['digest'],64))
  ledgers[name]=rows
 require(ledgers['ta_backtest']==ledgers['ta_paper'] and digest(canonical({'systemIdentifier':sid,'databases':ledgers}))==expected);return True

def check_receipt(v,a,manifest_hash,stage_digest,status):
 require(exact(v,('revision','status','setupApprovalDigest','setupManifestDigest','signedStageReceiptDigest','release','schema','clusterFingerprint','rolePlanDigest','roleBundleDigest','loginCount','roleCount','installedAtMs')) and v['revision']=='b29-split-role-install-receipt.1' and v['status']==status and v['setupManifestDigest']==manifest_hash and v['signedStageReceiptDigest']==stage_digest)
 require(all(v[k]==a[k] for k in ('setupApprovalDigest','release','schema','clusterFingerprint','rolePlanDigest','roleBundleDigest')) and (v['loginCount'],v['roleCount']) in ((14,19),(15,21)) and type(v['installedAtMs']) is int and a['issuedAtMs']<=v['installedAtMs']<a['expiresAtMs'])
def main():
 require(os.getuid()==os.geteuid()==os.getgid()==os.getegid()==0 and Path(__file__).resolve(strict=True)==SELF and len(sys.argv)==3 and sys.argv[1] in ('inspect','apply') and hexv(sys.argv[2],64))
 action,expected=sys.argv[1:];a,h=read_json(APPROVAL);m=load_legacy(a['legacyHelperDigest']);receiver=load_receiver(a['receiverDigest'])
 # The existing exact release lock serializes both protected inspectors and
 # setup with ordinary deployments. It must remain held throughout the child.
 with m.acquire_release_lock() as lock:
  fd=lock.fileno();identity=m.lock_identity(fd);require(absent(RECEIPT) and absent(CLAIM));legacy_pins(a,receiver);a2,h2=read_json(APPROVAL);require(a2==a and h2==h);rel,stage_digest=qualify(a,h,expected);verify_current_cluster_fingerprint(m,a['clusterFingerprint'])
  parent_pid=os.getpid()
  def bind_child_to_parent():
   require(os.getppid()==parent_pid and ctypes.CDLL(None,use_errno=True).prctl(1,signal.SIGTERM,0,0,0)==0 and os.getppid()==parent_pid)
  def run(mode):
   read_fd,write_fd=os.pipe2(os.O_CLOEXEC)
   try:
    cmd=[str(NODE),str(rel/'dist/runtime/stagedSplitRoleInstaller.js'),mode,h,stage_digest,str(fd),str(write_fd)]
    try:out=subprocess.run(cmd,cwd=rel,env={'PATH':'/usr/bin:/bin'},stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=150,pass_fds=(fd,write_fd),preexec_fn=bind_child_to_parent)
    finally:os.close(write_fd)
    require(out.returncode==0);raw=os.read(read_fd,4097);require(0<len(raw)<4096 and not os.read(read_fd,1));v=json.loads(raw);require(canonical(v)==raw);return v
   finally:os.close(read_fd)
  preview=run('inspect');check_receipt(preview,a,h,stage_digest,'protected_preflight_only');require(m.lock_identity(fd)==identity);legacy_pins(a,receiver)
  if action=='inspect':print(canonical(preview).decode('utf8'));return
  # User/operator separately approves the exact manifest; the claim is
  # consumptive and deliberately never erased on partial failure or restart.
  # No role deletion, old credential change, restart, or automatic retry.
  a3,h3=read_json(APPROVAL);require(a3==a and h3==h and qualify(a,h,expected)==(rel,stage_digest));write_once(CLAIM,{'revision':'b29-split-role-install-claim.1','setupManifestDigest':h,'setupApprovalDigest':a['setupApprovalDigest'],'signedStageReceiptDigest':stage_digest});legacy_pins(a,receiver)
  v=run('apply');check_receipt(v,a,h,stage_digest,'installed_not_activated');require(m.lock_identity(fd)==identity);legacy_pins(a,receiver);require(qualify(a,h,expected)==(rel,stage_digest));verify_current_cluster_fingerprint(m,a['clusterFingerprint']);write_once(RECEIPT,v);print(canonical(v).decode('utf8'))
if __name__=='__main__':
 try:main()
 except Exception:sys.exit('protected_split_role_install_unavailable_or_held')
