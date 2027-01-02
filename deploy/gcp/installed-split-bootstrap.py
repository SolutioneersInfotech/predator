"""Uninstalled fixed root launcher for the real installed role executable.
Never invoked by existing staged/deployed units. Protected release controller
must create exact approved transition/selector evidence and qualify real
systemd/role/credential/legacy fencing first. No installer, owner election,
automatic restart, provider, order, or successor inference in this launcher.
"""
import os,sys,stat,fcntl,re,hashlib,json,subprocess,importlib.util
from pathlib import Path
sys.dont_write_bytecode=True
ROOT=Path('/opt/tradeastra');ETC=Path('/etc/tradeastra/split');HELPERS=Path('/usr/local/lib/tradeastra/split');NODE=Path('/usr/bin/node')
RELEASE_LOCK=Path('/run/tradeastra-release.lock');NONCES=Path('/var/lib/tradeastra-cd')
SCRIPT=HELPERS/'installed-split-bootstrap.py'
ROLES={'kernel':'kernel','paper':'paper','api-a':'api','api-b':'api'}
UNITS={slot:'tradeastra-split-'+slot+'.service' for slot in ROLES}
LEGACY=('tradeastra@api.service','tradeastra@worker.service')
LEGACY_CGROUPS={'api':'/system.slice/system-tradeastra.slice/tradeastra@api.service','worker':'/system.slice/system-tradeastra.slice/tradeastra@worker.service','child':'/system.slice/system-tradeastra.slice/tradeastra@worker.service'}
class Unqualified(Exception):pass
def require(ok):
 if not ok:raise Unqualified()
def exact(v,keys):return type(v) is dict and set(v)==set(keys)
def hexv(v,n):return type(v) is str and re.fullmatch('[a-f0-9]{'+str(n)+'}',v) is not None
def identity(v):return type(v) is int and 1000<=v<=2147483647
def wire(v):return json.dumps(v,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()
def stamp(s):return s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns
def pair(s):return s.st_dev,s.st_ino
def ancestors(path):
 require(path.is_absolute() and path.resolve(strict=True)==path)
 for p in (*reversed(path.parents),path):
  s=p.lstat();require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o7022)
def protected(path,mode,limit):
 ancestors(path.parent);require(path.resolve(strict=True)==path)
 before=path.lstat();require(stat.S_ISREG(before.st_mode) and before.st_uid==before.st_gid==0 and stat.S_IMODE(before.st_mode)==mode and before.st_nlink==1 and 0<before.st_size<=limit)
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
 try:
  require(stamp(before)==stamp(os.fstat(fd)));data=bytearray()
  while len(data)<before.st_size:
   chunk=os.read(fd,min(65536,before.st_size-len(data)));require(bool(chunk));data.extend(chunk)
  require(stamp(before)==stamp(os.fstat(fd))==stamp(path.lstat()));os.lseek(fd,0,os.SEEK_SET)
  value=json.loads(data.decode('utf8'));require(type(value) is dict and wire(value)==data)
  return value,fd,hashlib.sha256(data).hexdigest(),stamp(before)
 except Exception:os.close(fd);raise
def read_protected(path,mode,limit):
 value,fd,digest,s=protected(path,mode,limit);os.close(fd);return value,digest,s
def root_digest(path,limit=256*1024**2):
 ancestors(path.parent);require(path.resolve(strict=True)==path)
 before=path.lstat();require(stat.S_ISREG(before.st_mode) and before.st_uid==0 and not before.st_mode&0o7022 and before.st_nlink==1 and 0<before.st_size<=limit)
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
 try:
  require(stamp(before)==stamp(os.fstat(fd)));h=hashlib.sha256();total=0
  while True:
   b=os.read(fd,65536)
   if not b:break
   total+=len(b);require(total<=before.st_size);h.update(b)
  require(total==before.st_size and stamp(before)==stamp(os.fstat(fd))==stamp(path.lstat()));return h.hexdigest()
 finally:os.close(fd)
def load_verified(name,path,digest):
 require(root_digest(path)==digest)
 spec=importlib.util.spec_from_file_location(name,path);v=importlib.util.module_from_spec(spec);sys.modules[name]=v;spec.loader.exec_module(v);require(root_digest(path)==digest);return v
def qualify_policy(slot,marker,selector,selector_digest):
 """No host reads. Fixture-only journal plans deliberately cannot qualify."""
 require(slot in ROLES and exact(marker,('revision','state','kind','phase','request','plan','prior')) and marker['revision']=='b29-protected-lifecycle.1')
 req=marker['request'];plan=marker['plan'];require(exact(req,('release','archiveDigest','approvalDigest')) and hexv(req['release'],40) and hexv(req['archiveDigest'],64) and hexv(req['approvalDigest'],64))
 require(type(plan) is dict and type(plan.get('installedBootstrap')) is dict)
 approval=plan['installedBootstrap']
 require(exact(approval,('revision','scope','approvalDigest','selectors','supervisorFragmentDigest','legacyFenceDigest','legacyExit','kernelOwner')) and approval['revision']=='b29-installed-bootstrap-approval.1' and approval['approvalDigest']==req['approvalDigest'] and all(hexv(approval[k],64) for k in ('supervisorFragmentDigest','legacyFenceDigest')))
 require(exact(approval['legacyExit'],LEGACY_CGROUPS))
 for role,cgroup in LEGACY_CGROUPS.items():
  p=approval['legacyExit'][role];require(exact(p,('pid','starttime','cgroup')) and type(p['pid']) is int and p['pid']>1 and type(p['starttime']) is int and p['starttime']>0 and p['cgroup']==cgroup)
 require(len({p['pid'] for p in approval['legacyExit'].values()})==3)
 require(type(approval['selectors']) is dict and all(k in ROLES and hexv(v,64) for k,v in approval['selectors'].items()) and approval['selectors'].get(slot)==selector_digest)
 require(exact(selector,('revision','slot','release','closureDigest','uid','gid','profileDigest','nodeDigest','entrypointDigest','closureHelperDigest','bootstrapDigest','custodyHelperDigest','unitPolicyDigest','unitFragmentDigest','supervisorFragmentDigest','approvalDigest','stopSeconds')))
 require(selector['revision']=='b29-installed-role-selector.1' and selector['slot']==slot and selector['release']==req['release'] and selector['approvalDigest']==req['approvalDigest'] and selector['supervisorFragmentDigest']==approval['supervisorFragmentDigest'])
 require(identity(selector['uid']) and identity(selector['gid']) and type(selector['stopSeconds']) is int and 1<=selector['stopSeconds']<=20 and all(hexv(selector[k],64) for k in ('closureDigest','profileDigest','nodeDigest','entrypointDigest','closureHelperDigest','bootstrapDigest','custodyHelperDigest','unitPolicyDigest','unitFragmentDigest')))
 if marker['kind']=='first-adoption':
  # A normal API release or fixture adoption rehearsal cannot start the
  # first independent kernel. No restart after active/held mode.
  require(marker['state']=='preparing' and marker['prior'] is None and approval['scope']=='protected_first_adoption.1' and plan.get('artifactDigest')==selector['closureDigest'])
  # PAPER profile/selector must bind the actual kernel PID/start/lock only
  # after physical startup; never precompute a claimed owner or permit an
  # independent restarted kernel from the auxiliary phase.
  if slot=='kernel':require(marker['phase']=='split-start-admitted' and set(approval['selectors'])=={'kernel'} and approval['kernelOwner'] is None)
  else:require(slot in ('paper','api-a') and marker['phase']=='split-aux-start-admitted' and set(approval['selectors'])=={'kernel','paper','api-a'} and type(approval['kernelOwner']) is dict)
 elif marker['kind']=='api-slot':
  prior=marker['prior'];require(marker['state']=='replacing' and marker['phase']=='target-start-admitted' and approval['scope']=='protected_api_slot.1' and type(prior) is dict and prior.get('state')=='active')
  require(slot in ('api-a','api-b') and set(approval['selectors'])=={slot} and plan.get('fromSlot')==prior['api']['slot'] and plan.get('toSlot')==slot[-1] and slot[-1]!=prior['api']['slot'] and plan.get('apiRelease')==selector['release'] and plan.get('apiClosureDigest')==selector['closureDigest'])
  require(type(approval['kernelOwner']) is dict)
 else:raise Unqualified()
 if approval['kernelOwner'] is not None:
  value=approval['kernelOwner'];require(exact(value,('release','closureDigest','kernelUid','socketGid','kernel','lockFd','lockIdentity')) and value['lockFd']==7 and
   exact(value['kernel'],('pid','starttime','cgroup','cwd','exe')))
 return approval
def systemd(unit,keys):
 out=subprocess.run(['/usr/bin/systemctl','show','--no-pager',*['--property='+key for key in keys],unit],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
 require(out.returncode==0 and len(out.stdout)<=8192);v={}
 for line in out.stdout.splitlines():
  k,sep,x=line.partition('=');require(sep=='=' and k in keys and k not in v);v[k]=x
 require(set(v)==set(keys));return v
def verify_legacy_fence(approval):
 # Exact persistent instance masks must be separately installed only after
 # protected physical legacy exit; no runtime-only mask or automatic
 # rollback, no clearing ordinary hold to allow old owner restart.
 base=Path('/etc/systemd/system');ancestors(base);evidence=[]
 for unit in LEGACY:
  path=base/unit;s=path.lstat();require(stat.S_ISLNK(s.st_mode) and s.st_uid==s.st_gid==0 and os.readlink(path)=='/dev/null')
  values=systemd(unit,('LoadState','ActiveState','SubState','MainPID','ControlGroup','NeedDaemonReload'))
  require(values=={'LoadState':'masked','ActiveState':'inactive','SubState':'dead','MainPID':'0','ControlGroup':'','NeedDaemonReload':'no'})
  evidence.append([unit,'/dev/null'])
 require(hashlib.sha256(wire(evidence)).hexdigest()==approval['legacyFenceDigest'])
def verify_legacy_exit(approval,custody):
 # The actual root controller must have obtained pidfds BEFORE stop and
 # proven their death. Here independently recheck the witnessed exact old
 # identities and both old cgroups; masks alone are never enough.
 for role,cgroup in LEGACY_CGROUPS.items():
  previous=approval['legacyExit'][role]
  try:require(custody.read_starttime(previous['pid'])!=previous['starttime'])
  except FileNotFoundError:pass
  directory=Path('/sys/fs/cgroup')/cgroup.lstrip('/')
  try:
   st=directory.lstat();require(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and directory.resolve(strict=True)==directory)
   events=(directory/'cgroup.events').read_text().splitlines();require('populated 0' in events)
  except FileNotFoundError:require(not directory.exists())
def verify_signed_request(request,custody):
 nonce=request['approvalDigest'];value,_,_=read_protected(NONCES/nonce,0o600,2048)
 require(exact(value,('revision','release','archiveDigest','approvalDigest','receiverPid','receiverStarttime','lockDev','lockInode')) and value['revision']=='b29-signed-dispatch.1' and all(value[k]==request[k] for k in request))
 pid=value['receiverPid'];require(type(pid) is int and pid>1 and str(custody.read_starttime(pid))==value['receiverStarttime'])
 process=custody.process_snapshot(pid);require(process['uids']==(0,0,0,0))
 s=RELEASE_LOCK.lstat();pair_expected=(value['lockDev'],value['lockInode'])
 require(stat.S_ISREG(s.st_mode) and s.st_uid==s.st_gid==0 and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1 and pair(s)==pair_expected)
 locks=Path('/proc/locks').read_text();require(len(locks)<=262144 and custody.exclusive_lock_records(locks.splitlines(),pair_expected)==[(pid,'0','EOF')])
 require(str(custody.read_starttime(pid))==value['receiverStarttime'])
def measure(release,digest,closure):
 require(hexv(release,40) and hexv(digest,64));path=ROOT/release;ancestors(path)
 js='import {measureInstalledKernelArtifact} from "/usr/local/lib/tradeastra/split/kernel-closure.mjs";let p=process.argv[1],r=process.argv[2];console.log(JSON.stringify(measureInstalledKernelArtifact(p,r)));'
 measured=subprocess.run([str(NODE),'--max-old-space-size=128','--input-type=module','-e',js,str(path),release],cwd='/',env={'PATH':'/usr/bin:/bin'},stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=90)
 require(measured.returncode==0 and len(measured.stdout)<=2048);value=json.loads(measured.stdout)
 require(exact(value,('format','release','digest','entries','bytes')) and value['format']=='tradeastra-kernel-full-artifact-v1' and value['release']==release and value['digest']==digest and type(value['entries']) is int and value['entries']>0 and type(value['bytes']) is int and value['bytes']>0 and root_digest(HELPERS/'kernel-closure.mjs')==closure)
 return value
def verify_supervisor(approval,custody):
 unit='tradeastra-split-supervisor.service';fragment=Path('/etc/systemd/system')/unit
 require(root_digest(fragment)==approval['supervisorFragmentDigest'])
 v=systemd(unit,('LoadState','ActiveState','SubState','MainPID','ControlGroup','FragmentPath','DropInPaths','NeedDaemonReload'))
 require(v['LoadState']=='loaded' and v['ActiveState']=='active' and v['SubState']=='running' and v['MainPID'].isdecimal() and int(v['MainPID'])>1 and v['ControlGroup']=='/system.slice/'+unit and v['FragmentPath']==str(fragment) and v['DropInPaths']=='' and v['NeedDaemonReload']=='no')
 p=custody.process_snapshot(int(v['MainPID']));require(p['uids']==(0,0,0,0) and p['cgroup']==v['ControlGroup'] and p['state'] in ('R','S'))
def verify_self(slot,selector,custody,unit_policy):
 unit=UNITS[slot];fragment=Path('/etc/systemd/system')/unit
 require(root_digest(fragment)==selector['unitFragmentDigest'])
 unit_policy.read_fixed_effective_role(slot,selector['release'],str(selector['stopSeconds'])+'s')
 v=systemd(unit,('ActiveState','SubState','MainPID','ControlGroup'))
 require(v['ActiveState'] in ('activating','active') and v['SubState'] in ('start','running') and v['MainPID']==str(os.getpid()) and v['ControlGroup']=='/system.slice/'+unit)
 p=custody.process_snapshot(os.getpid());caps=(1<<6)|(1<<7)
 require(p['uids']==p['gids']==(0,0,0,0) and p['cgroup']==v['ControlGroup'] and p['noNewPrivs']==1 and p['capInh']==0 and p['capPrm']==p['capEff']==caps)
 require(Path.cwd()==ROOT/selector['release'] and root_digest(fragment)==selector['unitFragmentDigest'])

def kernel_owner(value,marker,selector,profile):
 require(exact(value,('release','closureDigest','kernelUid','socketGid','kernel','lockFd','lockIdentity')) and hexv(value['release'],40) and hexv(value['closureDigest'],64) and identity(value['kernelUid']) and identity(value['socketGid']) and value['lockFd']==7)
 pin=value['kernel'];require(exact(pin,('pid','starttime','cgroup','cwd','exe')) and type(pin['pid']) is int and pin['pid']>1 and type(pin['starttime']) is int and pin['starttime']>0 and pin['cgroup']=='/system.slice/tradeastra-split-kernel.service')
 def inode(v):
  require(type(v) is list and len(v)==2 and all(type(x) is int and x>=0 for x in v) and v[1]>0);return tuple(v)
 expected={**value,'lockIdentity':inode(value['lockIdentity']),'kernel':{**pin,'cwd':inode(pin['cwd']),'exe':inode(pin['exe'])}}
 require(expected['kernelUid']==next(x['configuredUid'] for x in profile['expected']['services'] if x['service']=='kernel') and expected['socketGid']==profile['socketGid'])
 if marker['kind']=='api-slot':
  prior=marker['prior']['kernel'];require((expected['release'],expected['closureDigest'],pin['pid'],pin['starttime'],pin['cgroup'],*expected['lockIdentity'])==(prior['release'],prior['closureDigest'],prior['pid'],prior['starttime'],prior['cgroup'],prior['lockDev'],prior['lockInode']))
 else:require(expected['release']==selector['release'] and expected['closureDigest']==selector['closureDigest'])
 return expected
def require_unused_fd(fd):
 try:os.fstat(fd)
 except OSError as e:
  # EBADF is the only proof of absence.
  require(e.errno==9)
 else:raise Unqualified()

def main():
 require(os.geteuid()==os.getuid()==os.getegid()==os.getgid()==0 and os.getpid()>1 and len(sys.argv)==2 and sys.argv[1] in ROLES and Path(__file__).resolve(strict=True)==SCRIPT)
 slot=sys.argv[1];ancestors(ROOT);ancestors(ETC);ancestors(HELPERS)
 marker,_,marker_stamp=read_protected(ROOT/'.split-owner',0o600,32768)
 selector,selector_hash,selector_stamp=read_protected(ETC/(slot+'.selection.json'),0o400,8192)
 approval=qualify_policy(slot,marker,selector,selector_hash)
 require(root_digest(SCRIPT)==selector['bootstrapDigest'] and root_digest(NODE)==selector['nodeDigest'] and root_digest(HELPERS/'kernel-closure.mjs')==selector['closureHelperDigest'])
 custody=load_verified('installed_bootstrap_custody',HELPERS/'kernel-host-custody.py',selector['custodyHelperDigest'])
 unit_policy=load_verified('installed_bootstrap_unit_policy',HELPERS/'staged-unit-independence.py',selector['unitPolicyDigest'])
 verify_signed_request(marker['request'],custody);verify_legacy_fence(approval);verify_legacy_exit(approval,custody);verify_supervisor(approval,custody);verify_self(slot,selector,custody,unit_policy)
 release=ROOT/selector['release'];entry=release/'dist/runtime/installedSplitService.js'
 require(root_digest(entry)==selector['entrypointDigest']);measure(selector['release'],selector['closureDigest'],selector['closureHelperDigest'])
 profile,fd,profile_digest,profile_stamp=protected(ETC/(slot+'.profile.json'),0o400,262144)
 try:
  require(profile_digest==selector['profileDigest'] and profile['revision']=='b29-installed-role-envelope.1' and profile['slot']==slot and profile['release']==selector['release'] and profile['closureDigest']==selector['closureDigest'] and profile['gid']==selector['gid'] and profile['profile']['uid']==selector['uid'])
  if fd!=9:
   require_unused_fd(9);os.dup2(fd,9,inheritable=True);os.close(fd);fd=9
  os.set_inheritable(9,True);os.lseek(9,0,os.SEEK_SET)
  # API/PAPER start only alongside the exact independently retained kernel,
  # never after an inferred owner loss, API PID, or shared current selector.
  if slot!='kernel':
   expected=kernel_owner(approval['kernelOwner'],marker,selector,profile)
   retained=measure(expected['release'],expected['closureDigest'],selector['closureHelperDigest'])
   custody._verify_current_physical_kernel(expected,retained)
   if slot=='paper':
    p=profile['kernelOwner'];require((p['release'],p['closureDigest'],p['kernelPid'],p['kernelStartTime'],p['lockDev'],p['lockInode'])==(expected['release'],expected['closureDigest'],expected['kernel']['pid'],str(expected['kernel']['starttime']),str(expected['lockIdentity'][0]),str(expected['lockIdentity'][1])))
  # Same locked original kernel process; no other owner promotion.
  else:
   lock=os.open(ROOT/'.kernel-owner.lock',os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC);st=os.fstat(lock)
   require(stat.S_ISREG(st.st_mode) and st.st_uid==st.st_gid==0 and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1 and pair(st)==pair((ROOT/'.kernel-owner.lock').lstat()))
   fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
   if lock!=7:
    require_unused_fd(7);os.dup2(lock,7,inheritable=True);os.close(lock)
   os.set_inheritable(7,True)
  verify_signed_request(marker['request'],custody);verify_legacy_fence(approval);verify_supervisor(approval,custody);verify_self(slot,selector,custody,unit_policy)
  require(read_protected(ROOT/'.split-owner',0o600,32768)[2]==marker_stamp and read_protected(ETC/(slot+'.selection.json'),0o400,8192)[2]==selector_stamp and stamp(os.fstat(fd))==profile_stamp==stamp((ETC/(slot+'.profile.json')).lstat()))
  if slot!='kernel':custody._verify_current_physical_kernel(expected,retained)
  os.chdir(release);os.setgroups([]);os.setgid(selector['gid']);os.setuid(selector['uid']);os.umask(0o077)
  require(os.getuid()==os.geteuid()==selector['uid'] and os.getgid()==os.getegid()==selector['gid'] and not os.getgroups())
  # Exact scrub of systemd invocation/journal variables and any ambient
  # credential. No other environment keys and never current symlink.
  os.execve(str(NODE),[str(NODE),'--max-old-space-size=160','--v8-pool-size=2',str(entry),slot],{'PATH':'/usr/bin:/bin','UV_THREADPOOL_SIZE':'2'})
 finally:os.close(fd)
if __name__=='__main__':
 try:main()
 except Exception:
  print('installed-split-bootstrap-unavailable',file=sys.stderr);sys.exit(1)
