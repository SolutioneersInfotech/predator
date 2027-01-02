"""Staged root-protected release lifecycle with durable refusal records.
No production launcher, owner election, grant, provider, migration, or automatic
legacy rollback. Host actions are fixed to approved split slots. The actual
installed helper/receiver approval and root supervisor service must be
qualified before any production adapter is activated.
"""
import json,os,stat,fcntl,copy,re,secrets,hashlib,time,subprocess,sys,importlib.util
from pathlib import Path
def load(name,file):
 spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(file));value=importlib.util.module_from_spec(spec);sys.modules[name]=value;spec.loader.exec_module(value);return value
dynamic=load('b29_lifecycle_dynamic','staged-root-slot-supervisor.py')
custody=dynamic.custody
class UnqualifiedLifecycle(Exception):pass
def require(ok):
 if not ok:raise UnqualifiedLifecycle()
def hexv(v,n):return type(v) is str and re.fullmatch('[a-f0-9]{'+str(n)+'}',v) is not None
def exact(v,keys):return type(v) is dict and set(v)==set(keys)
def wire(v):return json.dumps(v,sort_keys=True,separators=(',',':')).encode()
def stamp(s):return (s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
def monotonic():return time.monotonic_ns()//1_000_000
PHASES={
 'first-adoption':('preparing','legacy-restart-fence-verified','legacy-flat-drain-verified','backup-verified','legacy-stop-admitted','legacy-exited','legacy-persistent-masks-verified','split-start-admitted','split-aux-start-admitted','split-verified','rehearsed'),
 'api-slot':('preparing','gap-preapproved','old-stop-admitted','old-exited','target-start-admitted','target-repinned','target-admission-published','target-health-verified','rehearsed')}
class ProtectedModeJournal:
 """Fixed root marker, exclusive existing release flock and exact atomic
 record replacement. Fixture can only select its owned hosted temp root.
 No active receipt can be manufactured by a rehearsal or cleared on error.
 """
 def __init__(self,base,lock_path,lock_fd,*,fixture=False):
  require(os.geteuid()==0 and type(fixture) is bool and type(lock_fd) is int and 3<=lock_fd<=1024)
  base,lock_path=Path(base),Path(lock_path)
  if fixture:
   require(os.environ.get('GITHUB_ACTIONS')=='true' and os.environ.get('RUNNER_ENVIRONMENT')=='github-hosted' and os.environ.get('B29_HOSTED_FIXTURE')=='1' and base.parent==Path('/tmp') and base.name.startswith('b29-full-composition-') and lock_path==base/'fixture-release.lock')
  else:require(base==Path('/opt/tradeastra') and lock_path==Path('/run/tradeastra-release.lock'))
  require(base.resolve(strict=True)==base and lock_path.resolve(strict=True)==lock_path)
  st=base.lstat();require(stat.S_ISDIR(st.st_mode) and st.st_uid==st.st_gid==0 and not st.st_mode&0o7022)
  self.base=base;self.lock_path=lock_path;self.lock_fd=lock_fd;self.fixture=fixture;self.root_id=(st.st_dev,st.st_ino);self.record=None
  self.verify_lock()
 def _lock_stat(self,fd):
  before=os.fstat(fd);after=self.lock_path.lstat()
  require(stat.S_ISREG(before.st_mode) and before.st_uid==before.st_gid==0 and stat.S_IMODE(before.st_mode)==0o600 and before.st_nlink==1 and stamp(before)==stamp(after))
  return before.st_dev,before.st_ino
 def verify_lock(self):
  require(os.geteuid()==0)
  st=self.base.lstat();require(stat.S_ISDIR(st.st_mode) and st.st_uid==st.st_gid==0 and not st.st_mode&0o7022 and (st.st_dev,st.st_ino)==self.root_id)
  identity=self._lock_stat(self.lock_fd);fd=os.open(self.lock_path,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC)
  try:
   require(self._lock_stat(fd)==identity)
   try:fcntl.flock(fd,fcntl.LOCK_SH|fcntl.LOCK_NB)
   except BlockingIOError:pass
   else:raise UnqualifiedLifecycle()
   fcntl.flock(self.lock_fd,fcntl.LOCK_EX|fcntl.LOCK_NB);require(self._lock_stat(self.lock_fd)==identity)
  finally:os.close(fd)
 def _read(self,directory):
  try:fd=os.open('.split-owner',os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,dir_fd=directory)
  except FileNotFoundError:return None
  try:
   before=os.fstat(fd);named=os.stat('.split-owner',dir_fd=directory,follow_symlinks=False)
   require(stat.S_ISREG(before.st_mode) and before.st_uid==before.st_gid==0 and stat.S_IMODE(before.st_mode)==0o600 and before.st_nlink==1 and 0<before.st_size<=16384 and stamp(before)==stamp(named))
   data=os.read(fd,16385);require(len(data)==before.st_size and stamp(before)==stamp(os.fstat(fd))==stamp(os.stat('.split-owner',dir_fd=directory,follow_symlinks=False)))
   value=json.loads(data.decode('utf8'));require(type(value) is dict and wire(value)==data)
   return value
  finally:os.close(fd)
 def compare_replace(self,expected,next_value):
  require(self.fixture or next_value.get('revision')!='b29-split-owner.1');return self._compare_replace(expected,next_value)
 def _compare_replace(self,expected,next_value):
  self.verify_lock();d=os.open(self.base,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC);fd=None;temp_id=None;tmp='.split-owner-'+secrets.token_hex(16)
  try:
   require((os.fstat(d).st_dev,os.fstat(d).st_ino)==self.root_id and self._read(d)==expected)
   data=wire(next_value);require(len(data)<=16384)
   fd=os.open(tmp,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW|os.O_CLOEXEC,0o600,dir_fd=d)
   st=os.fstat(fd);temp_id=(st.st_dev,st.st_ino);require(st.st_uid==st.st_gid==0 and st.st_nlink==1 and stat.S_IMODE(st.st_mode)==0o600)
   with os.fdopen(os.dup(fd),'wb') as out:out.write(data);out.flush();os.fsync(out.fileno())
   self.verify_lock();require(self._read(d)==expected and (os.fstat(d).st_dev,os.fstat(d).st_ino)==self.root_id)
   os.replace(tmp,'.split-owner',src_dir_fd=d,dst_dir_fd=d);temp_id=None;os.fsync(d)
   self.verify_lock();require(self._read(d)==next_value);self.record=copy.deepcopy(next_value)
  finally:
   if fd is not None:os.close(fd)
   if temp_id is not None:
    try:
     st=os.stat(tmp,dir_fd=d,follow_symlinks=False)
     if stat.S_ISREG(st.st_mode) and (st.st_dev,st.st_ino)==temp_id:os.unlink(tmp,dir_fd=d)
    except FileNotFoundError:pass
   os.close(d)
 def begin(self,kind,request,plan,prior):
  require(kind in PHASES and exact(request,('release','archiveDigest','approvalDigest')) and hexv(request['release'],40) and hexv(request['archiveDigest'],64) and hexv(request['approvalDigest'],64))
  require(kind=='first-adoption' and prior is None or kind=='api-slot' and type(prior) is dict and prior.get('revision')=='b29-split-owner.1' and prior.get('state')=='active')
  value={'revision':'b29-protected-lifecycle.1','state':'preparing' if kind=='first-adoption' else 'replacing','kind':kind,'phase':'preparing','request':copy.deepcopy(request),'plan':copy.deepcopy(plan),'prior':copy.deepcopy(prior)}
  self.compare_replace(prior,value)
 def advance(self,phase):
  current=self.record;require(type(current) is dict and current['state'] in ('preparing','replacing'))
  phases=PHASES[current['kind']];i=phases.index(current['phase']);require(i+1<len(phases) and phases[i+1]==phase)
  next_value={**current,'state':'rehearsed' if phase=='rehearsed' else current['state'],'phase':phase}
  self.compare_replace(current,next_value)

 def resume_prepared_first(self,dispatch,approval,marker_digest):
  # One living root signed receiver/lock across the dispatcher-to-supervisor
  # handoff. No replay after held, active or any other lifecycle phase.
  require(not self.fixture and self.record is None and isinstance(dispatch,dynamic.control.RootDispatchAuthority) and dispatch.claimed and not dispatch.control.fixture and hexv(marker_digest,64))
  current=self.read();require(type(current) is dict and hashlib.sha256(wire(current)).hexdigest()==marker_digest and current['revision']=='b29-protected-lifecycle.1' and current['kind']=='first-adoption' and current['state']=='preparing' and current['phase']=='split-start-admitted' and current['prior'] is None and dispatch.verify()==current['request'])
  plan=current['plan'];installed=plan['installedBootstrap']
  require(all(plan[k]==approval[k] for k in ('artifactDigest','roleBundleDigest','dispatcherDigest','legacyRelease')) and installed['scope']=='protected_first_adoption.1' and installed['selectors']=={'kernel':approval['kernelSelectorDigest']} and installed['kernelOwner'] is None and installed['legacyFenceDigest']==approval['legacyFenceDigest'] and installed['legacyExit']==approval['legacyExit'] and installed['supervisorFragmentDigest']==approval['supervisorFragmentDigest'])
  dynamic.installed_bootstrap.verify_legacy_fence(installed);dynamic.installed_bootstrap.verify_legacy_exit(installed,custody);dynamic.installed_bootstrap.verify_supervisor(installed,custody)
  require(self.read()==current and dispatch.verify()==current['request']);self.record=copy.deepcopy(current);return self.record

 def advance_installed_auxiliary(self,dispatch,expected,measured,selectors):
  # Actual future root controller only: bind dynamically observed physical
  # kernel pin after its independently authorized start. The prior root
  # kernel selector must remain exact, the other two approved profile hashes
  # are created only after this physical identity is known.
  current=self.record;require(not self.fixture and isinstance(dispatch,dynamic.control.RootDispatchAuthority) and dispatch.claimed and dispatch.verify()==current['request'])
  require(current['kind']=='first-adoption' and current['state']=='preparing' and current['phase']=='split-start-admitted')
  plan=current['plan'];proof=plan['installedBootstrap']
  require(proof['scope']=='protected_first_adoption.1' and proof['kernelOwner'] is None and set(proof['selectors'])=={'kernel'})
  require(type(selectors) is dict and set(selectors)=={'kernel','paper','api-a'} and selectors['kernel']==proof['selectors']['kernel'] and all(hexv(v,64) for v in selectors.values()))
  require(expected['release']==current['request']['release'] and expected['closureDigest']==plan['artifactDigest'])
  custody._verify_current_physical_kernel(expected,measured)
  owner={k:expected[k] for k in ('release','closureDigest','kernelUid','socketGid','kernel','lockFd','lockIdentity')}
  new_plan={**plan,'installedBootstrap':{**proof,'selectors':dict(selectors),'kernelOwner':json.loads(wire(owner))}}
  self.compare_replace(current,{**current,'phase':'split-aux-start-admitted','plan':new_plan});dispatch.verify();custody._verify_current_physical_kernel(expected,measured)
 def commit_first_active(self,dispatch,expected,measured,dispatcher_digest):
  # Internal root lifecycle-only commit, after protected actual role health
  # was verified immediately before by the installed root service. Still
  # maintenance-held and exact DB drain remains closed at this point.
  require(not self.fixture and isinstance(dispatch,dynamic.control.RootDispatchAuthority) and dispatch.claimed and not dispatch.control.fixture and hexv(dispatcher_digest,64))
  current=self.record;require(current is not None and self.read()==current and current['kind']=='first-adoption' and current['state']=='preparing' and current['phase']=='split-verified' and dispatch.verify()==current['request'])
  installed=current['plan']['installedBootstrap'];require(current['plan']['dispatcherDigest']==dispatcher_digest and installed['scope']=='protected_first_adoption.1')
  require((Path('/opt/tradeastra')/'maintenance.hold').is_file() and not (Path('/opt/tradeastra')/'maintenance.hold').is_symlink())
  dynamic.installed_bootstrap.verify_legacy_fence(installed);dynamic.installed_bootstrap.verify_legacy_exit(installed,custody);dynamic.installed_bootstrap.verify_supervisor(installed,custody)
  custody._verify_current_readiness_owner(expected,measured)
  require(installed['kernelOwner']==json.loads(wire({k:expected[k] for k in ('release','closureDigest','kernelUid','socketGid','kernel','lockFd','lockIdentity')})) and expected['api']['cgroup']=='/system.slice/tradeastra-split-api-a.service')
  release=current['request']['release'];digest=current['plan']['artifactDigest'];kernel=expected['kernel']
  require(expected['release']==release and measured['release']==release and expected['closureDigest']==digest and measured['digest']==digest)
  active={'revision':'b29-split-owner.1','state':'active','kernel':{'release':release,'closureDigest':digest,'pid':kernel['pid'],'starttime':kernel['starttime'],'cgroup':kernel['cgroup'],'lockDev':expected['lockIdentity'][0],'lockInode':expected['lockIdentity'][1]},'paper':{'release':release,'closureDigest':digest},'api':{'slot':'a','release':release,'closureDigest':digest},'dispatcherDigest':dispatcher_digest}
  self._compare_replace(current,active);require(dispatch.verify()==current['request']);custody._verify_current_readiness_owner(expected,measured)
  return copy.deepcopy(active)
 def commit_slot_active(self,dispatch,expected,kernel_measured,api_measured,marker_digest):
  require(not self.fixture and isinstance(dispatch,dynamic.control.RootDispatchAuthority) and dispatch.claimed and not dispatch.control.fixture and hexv(marker_digest,64))
  current=self.record;require(current is not None and self.read()==current and hashlib.sha256(wire(current)).hexdigest()==marker_digest and current['kind']=='api-slot' and current['state']=='replacing' and current['phase']=='target-health-verified' and dispatch.verify()==current['request'])
  prior=current['prior'];plan=current['plan'];base={k:plan[k] for k in ('revision','activation','status','fromSlot','toSlot','kernelRelease','paperRelease','apiRelease','apiClosureDigest')};slot_plan(base,current['request'],prior)
  p=prior['kernel'];kernel=expected['kernel'];require((expected['release'],expected['closureDigest'],kernel['pid'],kernel['starttime'],kernel['cgroup'],*expected['lockIdentity'])==(p['release'],p['closureDigest'],p['pid'],p['starttime'],p['cgroup'],p['lockDev'],p['lockInode']))
  require(expected['api']['cgroup']=='/system.slice/tradeastra-split-api-'+plan['toSlot']+'.service' and api_measured['release']==plan['apiRelease'] and api_measured['digest']==plan['apiClosureDigest'])
  require(not any((self.base/n).exists() or (self.base/n).is_symlink() for n in ('maintenance.hold','.recovery','.rolling','.spot-config')))
  dynamic.installed_bootstrap.verify_legacy_fence(plan['installedBootstrap']);dynamic.installed_bootstrap.verify_legacy_exit(plan['installedBootstrap'],custody);dynamic.installed_bootstrap.verify_supervisor(plan['installedBootstrap'],custody)
  custody._verify_current_readiness_owner(expected,kernel_measured)
  active={**prior,'api':{'slot':plan['toSlot'],'release':plan['apiRelease'],'closureDigest':plan['apiClosureDigest']}}
  self._compare_replace(current,active);require(dispatch.verify()==current['request']);custody._verify_current_readiness_owner(expected,kernel_measured)
  return copy.deepcopy(active)

 def hold(self):
  # Failure preserves exact last admitted operation; no implicit rollback,
  # no active marker even when the previous process may still be running.
  current=self.record
  if current is not None and current['state'] in ('preparing','replacing'):
   self.compare_replace(current,{**current,'state':'held'})
 def read(self):
  self.verify_lock();d=os.open(self.base,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC)
  try:return self._read(d)
  finally:os.close(d)

def checked_dispatch_request(record,sha,digest,nonce,receiver_pid,start,lock_identity):
 require(exact(record,('revision','release','archiveDigest','approvalDigest','receiverPid','receiverStarttime','lockDev','lockInode')) and record['revision']=='b29-signed-dispatch.1')
 require(hexv(sha,40) and hexv(digest,64) and hexv(nonce,64) and type(receiver_pid) is int and receiver_pid>1 and type(start) is str and start.isdecimal() and int(start)>0 and
  type(lock_identity) is tuple and len(lock_identity)==2 and all(type(x) is int and x>0 for x in lock_identity))
 require((record['release'],record['archiveDigest'],record['approvalDigest'],record['receiverPid'],record['receiverStarttime'],record['lockDev'],record['lockInode'])==(sha,digest,nonce,receiver_pid,start,*lock_identity))
 return {'release':sha,'archiveDigest':digest,'approvalDigest':nonce}

def bind_signed_receiver_request(journal,sha,digest,nonce):
 """Dormant fixed root child proof; actual installed helper not qualified.
 Exact living original signed receiver is the parent, inherited exclusive
 release lock is still held, and its consumed nonce inode stores this exact
 archive-bound proof. No caller-supplied PID, arbitrary path or token.
 """
 require(os.geteuid()==0 and not journal.fixture and hexv(sha,40) and hexv(digest,64) and hexv(nonce,64));journal.verify_lock()
 parent=os.getppid();start=str(custody.read_starttime(parent));directory=Path('/var/lib/tradeastra-cd');st=directory.lstat()
 require(directory.resolve(strict=True)==directory and stat.S_ISDIR(st.st_mode) and st.st_uid==st.st_gid==0 and stat.S_IMODE(st.st_mode)==0o700)
 path=directory/nonce;fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
 try:
  before=os.fstat(fd);require(stat.S_ISREG(before.st_mode) and before.st_uid==before.st_gid==0 and stat.S_IMODE(before.st_mode)==0o600 and before.st_nlink==1 and 0<before.st_size<=2048 and stamp(before)==stamp(path.lstat()))
  data=os.read(fd,2049);require(len(data)==before.st_size and stamp(before)==stamp(os.fstat(fd))==stamp(path.lstat()))
  record=json.loads(data.decode('utf8'));require(wire(record)==data)
  lock=journal._lock_stat(journal.lock_fd);request=checked_dispatch_request(record,sha,digest,nonce,parent,start,lock)
  journal.verify_lock();require(os.getppid()==parent and str(custody.read_starttime(parent))==start and stamp(before)==stamp(path.lstat()))
  return request
 finally:os.close(fd)

def slot_plan(plan,request,prior):
 require(exact(plan,('revision','activation','status','fromSlot','toSlot','kernelRelease','paperRelease','apiRelease','apiClosureDigest')) and
  plan['revision']=='b29-protected-api-slot-plan.1' and plan['activation']=='FORBIDDEN' and plan['status']=='candidate_only' and plan['fromSlot'] in ('a','b') and plan['toSlot'] in ('a','b') and plan['fromSlot']!=plan['toSlot'])
 require(plan['fromSlot']==prior['api']['slot'] and plan['kernelRelease']==prior['kernel']['release'] and plan['paperRelease']==prior['paper']['release'] and plan['apiRelease']==request['release'] and hexv(plan['apiClosureDigest'],64) and plan['apiRelease']!=prior['api']['release'])
def rehearse_api_slot_lifecycle(journal,request,plan,prior,host):
 """Controller sequence. Fixture-only adapter must independently verify each
 physical observation. This never returns an activated release receipt.
 Installed host must later wire fixed root supervisor, admission and trusted
 signed release/health authority; never accept an injected caller adapter.
 """
 require(journal.fixture);slot_plan(plan,request,prior);host.preflight()
 journal.begin('api-slot',request,plan,prior)
 try:
  host.preapprove();journal.advance('gap-preapproved')
  journal.advance('old-stop-admitted');host.withdraw_stop_old()
  host.prove_old_exit();journal.advance('old-exited')
  # May advance only after real cursor evidence while old API is absent
  # in disposable rehearsal; never a synthetic fresh owner claim.
  host.observe_gap()
  journal.advance('target-start-admitted');host.start_closed_target()
  host.repin_target();journal.advance('target-repinned')
  host.publish_target_admission();journal.advance('target-admission-published')
  host.verify_target_health();journal.advance('target-health-verified')
  journal.advance('rehearsed')
  return {'status':'rehearsed','activation':'FORBIDDEN'}
 except Exception:
  journal.hold();raise
def first_adoption_plan(request,approval):
 # An ordinary signed deployment request does not authorize first adoption.
 # Exact independent root-approved artifact/legacy guard/config digests are
 # mandatory before a preparing marker is created.
 require(exact(approval,('revision','release','archiveDigest','approvalDigest','legacyRelease','artifactDigest','roleBundleDigest','legacyFenceDigest','dispatcherDigest','scope')) and approval['revision']=='b29-first-adoption.1' and approval['scope']=='owned_disposable_only')
 require(all(approval[k]==request[k] for k in ('release','archiveDigest','approvalDigest')) and hexv(approval['legacyRelease'],40) and approval['legacyRelease']!=approval['release'] and all(hexv(approval[k],64) for k in ('artifactDigest','roleBundleDigest','legacyFenceDigest','dispatcherDigest')))
 return copy.deepcopy(approval)
def rehearse_first_adoption(journal,request,approval,host):
 require(journal.fixture);plan=first_adoption_plan(request,approval);host.preflight()
 journal.begin('first-adoption',request,plan,None)
 try:
  host.verify_legacy_restart_fence();journal.advance('legacy-restart-fence-verified')
  host.fresh_flat_drain();journal.advance('legacy-flat-drain-verified')
  host.verified_backup();journal.advance('backup-verified')
  journal.advance('legacy-stop-admitted');host.stop_legacy()
  host.prove_legacy_physical_exit();journal.advance('legacy-exited')
  # The pre-stop ordinary HOLD condition/fence is distinct; permanent
  # masks can be installed/verified only after actual physical old exit.
  host.install_and_verify_legacy_masks();journal.advance('legacy-persistent-masks-verified')
  journal.advance('split-start-admitted');host.start_exact_kernel();host.verify_kernel_pin()
  journal.advance('split-aux-start-admitted');host.start_exact_auxiliary_roles()
  host.verify_split_readiness();journal.advance('split-verified');journal.advance('rehearsed')
  return {'status':'rehearsed','activation':'FORBIDDEN'}
 except Exception:
  journal.hold();raise
def fixed_slot_command(action,slot,timeout):
 # Dormant installed adapter building block, no arbitrary unit/script,
 # restart propagation, SIGKILL, implicit retry or shared selector. A root
 # installed controller may only call after current effective-unit proof.
 require(os.geteuid()==0 and action in ('stop','start') and slot in ('a','b') and type(timeout) is int and 1<=timeout<=30)
 return ['/usr/bin/systemctl',action,'tradeastra-split-api-'+slot+'.service']

class InstalledSlotActions:
 """Dormant fixed root host actions. No constructor is used by an installed
 entrypoint or receiver. Explicit scope: actual independent supervisor must
 own the window and admission; a candidate or API cannot call these methods.
 """
 def __init__(self,supervisor,admission,journal,request,prior,plan,approval,artifact,compatibility,port,timeout_stop):
  require(not journal.fixture and os.geteuid()==0 and isinstance(supervisor,dynamic.DynamicRootReadinessSupervisor) and isinstance(admission,dynamic.RootSlotApiAdmission))
  slot_plan(plan,request,prior);journal.verify_lock()
  require(approval.get('revision')=='b29-independent-api-slot-repin.1' and approval['fromSlot']==plan['fromSlot'] and approval['toSlot']==plan['toSlot'] and approval['apiRelease']==plan['apiRelease'] and approval['apiClosureDigest']==plan['apiClosureDigest'] and approval['kernelRelease']==plan['kernelRelease'])
  require(type(port) is int and 1024<=port<=65535 and type(timeout_stop) is int and 1<=timeout_stop<=20)
  self.supervisor=supervisor;self.admission=admission;self.journal=journal;self.request=copy.deepcopy(request);self.prior=copy.deepcopy(prior);self.plan=copy.deepcopy(plan);self.approval=copy.deepcopy(approval);self.artifact=copy.deepcopy(artifact);self.compatibility=copy.deepcopy(compatibility);self.port=port;self.stop_seconds=timeout_stop
 def _effective(self,slot,release):
  return dynamic.unit_policy.read_fixed_effective_role('api-'+slot,release,str(self.stop_seconds)+'s')
 def _command(self,action,slot):
  self.journal.verify_lock()
  result=subprocess.run(fixed_slot_command(action,slot,self.stop_seconds),stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
    timeout=self.stop_seconds+3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
  require(result.returncode==0);self.journal.verify_lock()
 def _inactive_target(self):
  target='tradeastra-split-api-'+self.plan['toSlot']+'.service'
  keys=('ActiveState','SubState','MainPID','ControlGroup')
  result=subprocess.run(['/usr/bin/systemctl','show','--no-pager',*['--property='+k for k in keys],target],
    stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
  require(result.returncode==0 and len(result.stdout)<=1024)
  fields={}
  for line in result.stdout.splitlines():
   key,sep,value=line.partition('=');require(sep=='=' and key in keys and key not in fields);fields[key]=value
  require(fields=={'ActiveState':'inactive','SubState':'dead','MainPID':'0','ControlGroup':''})
 def preflight(self):
  self.journal.verify_lock();require(self.journal.read()==self.prior)
  self.supervisor._authority();expected=self.supervisor.expected
  p=self.prior['kernel'];require((expected['release'],expected['closureDigest'],expected['kernel']['pid'],expected['kernel']['starttime'],expected['kernel']['cgroup'],*expected['lockIdentity'])==(p['release'],p['closureDigest'],p['pid'],p['starttime'],p['cgroup'],p['lockDev'],p['lockInode']))
  require(expected['api']['cgroup']=='/system.slice/tradeastra-split-api-'+self.plan['fromSlot']+'.service')
  self._effective(self.plan['fromSlot'],self.prior['api']['release']);self._effective(self.plan['toSlot'],self.plan['apiRelease']);self._inactive_target()
  # Prepared protected selector, fragment and independently measured target
  # must be verified before old stop, not written by this adapter.
  require(custody._root_file_digest('/etc/systemd/system/tradeastra-split-api-'+self.plan['toSlot']+'.service')==self.approval['apiFragmentDigest'])
 def preapprove(self):
  self.journal.verify_lock();self.supervisor.begin_slot_replacement(self.approval,self.artifact,self.compatibility,self.compatibility)
 def withdraw_stop_old(self):
  self.journal.verify_lock();self.supervisor._authority();self.admission.withdraw()
  self._effective(self.plan['fromSlot'],self.prior['api']['release'])
  self._command('stop',self.plan['fromSlot'])
 def prove_old_exit(self):
  self.journal.verify_lock();self.supervisor.confirm_old_exit();dynamic.verify_api_port_closed(self.port)
 def observe_gap(self):
  self.supervisor._authority();dynamic.verify_api_port_closed(self.port)
 def start_closed_target(self):
  self.journal.verify_lock();self.supervisor._authority();dynamic.verify_api_port_closed(self.port);self._inactive_target();self._effective(self.plan['toSlot'],self.plan['apiRelease'])
  self._command('start',self.plan['toSlot']);dynamic.verify_api_port_closed(self.port)
 def _observation(self):
  self.journal.verify_lock();dynamic.verify_api_port_closed(self.port);self._effective(self.plan['toSlot'],self.plan['apiRelease'])
  pin=custody.capture_staged_api_slot_pin(self.plan['toSlot'],self.plan['apiRelease'],self.approval['apiFragmentDigest'],self.approval['apiUid'],self.supervisor.expected['socketGid'])
  return {'artifact':self.artifact,'unitId':custody.staged_api_slot_unit(self.plan['toSlot']),'fragmentPath':'/etc/systemd/system/'+custody.staged_api_slot_unit(self.plan['toSlot']),
    'fragmentDigest':self.approval['apiFragmentDigest'],'compatibility':self.compatibility,'releaseIdentity':pin['cwd'],'pin':pin,'observedMonoMs':monotonic()}
 def repin_target(self):
  self.supervisor._authority();deadline=monotonic()+4000
  while True:
   try:observation=self._observation();break
   except Exception:
    require(monotonic()<deadline);time.sleep(.05)
  self.supervisor.accept_slot_repin(observation,self._observation())
 def publish_target_admission(self):
  self.journal.verify_lock();self.supervisor._authority();self.admission.admit_repinned(self.supervisor.window,self.supervisor.expected,self.supervisor.measured,
   {'revision':'b29-api-slot-admission.1','slot':self.plan['toSlot'],'release':self.plan['apiRelease'],'closureDigest':self.plan['apiClosureDigest'],'fragmentDigest':self.approval['apiFragmentDigest'],
    'apiUid':self.approval['apiUid'],'port':self.port,'timeoutStop':str(self.stop_seconds)+'s'},self.artifact)
 def verify_target_health(self):
  # The staged API reports productionActivated=false. This adapter has no
  # authorization to reinterpret that as live release success, even when
  # the isolated role/transport readiness is healthy. No activation receipt.
  raise UnqualifiedLifecycle()

if __name__=='__main__':
 raise SystemExit('staged lifecycle only; installed root supervisor/approval/loader not qualified')
