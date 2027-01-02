"""Uninstalled fixed signed first-adoption preflight/controller.
Only the signed receiver child may run it with the current inherited lock.
No authority from a normal release, configuration presence or test fixture.
Role installation and prepared root bundle remain separately protected.
"""
import os,sys,json,re,stat,hashlib,subprocess,time,shutil,importlib.util,importlib.machinery
from pathlib import Path
BASE=Path('/opt/tradeastra');ETC=Path('/etc/tradeastra/split')
LEGACY_HELPER=Path('/usr/local/libexec/tradeastra-activate')
DISPATCHER=Path('/usr/local/libexec/tradeastra-split-release')
class Blocked(Exception):pass
def require(ok):
 if not ok:raise Blocked()
def hexv(v,n):return type(v) is str and re.fullmatch('[a-f0-9]{'+str(n)+'}',v) is not None
def exact(v,keys):return type(v) is dict and set(v)==set(keys)
def wire(v):return json.dumps(v,sort_keys=True,separators=(',',':')).encode()
def stamp(st):return st.st_dev,st.st_ino,st.st_uid,st.st_gid,st.st_mode,st.st_nlink,st.st_size,st.st_mtime_ns,st.st_ctime_ns
def root_read(path,limit,mode=None):
 require(path.resolve(strict=True)==path)
 for ancestor in path.parents:
  s=ancestor.lstat();require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o7022)
 before=path.lstat();require(stat.S_ISREG(before.st_mode) and before.st_uid==before.st_gid==0 and before.st_nlink==1 and not before.st_mode&0o7022 and (mode is None or stat.S_IMODE(before.st_mode)==mode) and 0<before.st_size<=limit)
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
 try:
  require(stamp(before)==stamp(os.fstat(fd)));data=os.read(fd,limit+1);require(len(data)==before.st_size and stamp(before)==stamp(os.fstat(fd))==stamp(path.lstat()));return data
 finally:os.close(fd)
def protected_json(path):
 raw=root_read(path,262144,0o400);value=json.loads(raw.decode('utf8'));require(type(value) is dict and wire(value)==raw);return value,hashlib.sha256(raw).hexdigest()
def digest(path):
 require(path.resolve(strict=True)==path)
 for parent in path.parents:
  st=parent.lstat();require(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o7022)
 first=path.lstat();require(stat.S_ISREG(first.st_mode) and first.st_uid==first.st_gid==0 and first.st_nlink==1 and not first.st_mode&0o7022 and 0<first.st_size<=256*1024**2)
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
 try:
  require(stamp(first)==stamp(os.fstat(fd)));h=hashlib.sha256();total=0
  while True:
   chunk=os.read(fd,65536)
   if not chunk:break
   total+=len(chunk);require(total<=first.st_size);h.update(chunk)
  require(total==first.st_size and stamp(first)==stamp(os.fstat(fd))==stamp(path.lstat()));return h.hexdigest()
 finally:os.close(fd)
def load_legacy(expected):
 require(hexv(expected,64) and digest(LEGACY_HELPER)==expected)
 loader=importlib.machinery.SourceFileLoader('installed_legacy_adoption_helper',str(LEGACY_HELPER))
 spec=importlib.util.spec_from_loader(loader.name,loader);m=importlib.util.module_from_spec(spec);sys.modules[loader.name]=m;loader.exec_module(m)
 require(digest(LEGACY_HELPER)==expected and m.BASE==BASE and tuple(m.UNITS)==('tradeastra@api.service','tradeastra@worker.service'))
 return m

ROLE_FILES=('kernel.preflight.json','api.preflight.json','paper.preflight.json','kernel.profile.json','kernel.selection.json','api-a.profile.json','api-a.selection.json','paper.profile-template.json','paper.selection-template.json')
def qualified_role_bundle(approval):
 # Only immutable preapproved role bundle bytes; role credentials never
 # returned to the caller or exported. Root dispatcher alone runs this check.
 values={};hashes={}
 for name in ROLE_FILES:values[name],hashes[name]=protected_json(ETC/name)
 require(hashlib.sha256(wire(hashes)).hexdigest()==approval['roleBundleDigest'] and hashes['kernel.selection.json']==approval['kernelSelectorDigest'])
 expected=None;secrets=[]
 for role,slot in (('kernel','kernel'),('api','api-a'),('paper','paper')):
  before=values[role+'.preflight.json'];profile=values[slot+('.profile-template.json' if role=='paper' else '.profile.json')]
  require(exact(before,('revision','role','release','gid','profile','expected')) and before['revision']=='b29-installed-role-preflight.1' and before['role']==role and before['release']==approval['release'])
  require(profile['revision']=='b29-installed-role-envelope.1' and profile['slot']==slot and profile['release']==approval['release'] and profile['closureDigest']==approval['artifactDigest'] and profile['expected']==before['expected'] and profile['profile']==before['profile'] and profile['gid']==before['gid'])
  if expected is None:expected=before['expected']
  else:require(expected==before['expected'])
  env=profile['profile']['env'];require(type(env) is dict)
  secrets.extend(v for k,v in env.items() if k.endswith(('_PASSWORD','_SECRET','_SECRET_KEY')))
  selector=values[slot+('.selection-template.json' if role=='paper' else '.selection.json')]
  require(selector['slot']==slot and selector['release']==approval['release'] and selector['closureDigest']==approval['artifactDigest'] and selector['uid']==profile['profile']['uid'] and selector['gid']==profile['gid'] and selector['approvalDigest']==approval['approvalDigest'] and selector['supervisorFragmentDigest']==approval['supervisorFragmentDigest'])
  if role=='paper':require('kernelOwner' not in profile and 'profileDigest' not in selector)
  else:require(selector['profileDigest']==hashes[slot+'.profile.json'])
 require(len(secrets)==len(set(secrets)) and all(type(v) is str and len(v)>=32 for v in secrets))
 require(expected['testnet']['configured'] is True and expected['testnet']['requestedArmed'] is True)
 # Retain only scoped nonsecret checksums/ids. The root-owned templates stay
 # in the protected directory; each child gets exclusively its own FD.
 return hashes

def preflight_roles(approval,hashes):
 target=BASE/approval['release'];require(target.resolve(strict=True)==target)
 selector,_=protected_json(ETC/'kernel.selection.json')
 require(digest(Path('/usr/bin/node'))==selector['nodeDigest'])
 entry=target/'dist/runtime/installedRolePreflight.js';require(entry.resolve(strict=True)==entry)
 for role in ('kernel','api','paper'):
  path=ETC/(role+'.preflight.json');v,h=protected_json(path);require(h==hashes[path.name])
  uid=v['profile']['uid'];gid=v['gid'];require(type(uid) is int and uid>=1000 and type(gid) is int and gid>=1000)
  fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
  try:
   before=os.fstat(fd);require(stamp(before)==stamp(path.lstat()) and before.st_uid==before.st_gid==0 and before.st_nlink==1 and stat.S_IMODE(before.st_mode)==0o400 and 0<before.st_size<=262144)
   raw=os.read(fd,262145);require(len(raw)==before.st_size and hashlib.sha256(raw).hexdigest()==h and stamp(before)==stamp(os.fstat(fd)));del raw;os.lseek(fd,0,os.SEEK_SET)
   command=['/usr/bin/node',str(entry),role,str(fd)]
   result=subprocess.run(command,stdin=subprocess.DEVNULL,capture_output=True,timeout=40,cwd=target,env={'PATH':'/usr/bin:/bin'},user=uid,group=gid,extra_groups=[],umask=0o077,pass_fds=(fd,))
   require(result.returncode==0 and result.stdout==b'tradeastra_installed_role_preflight_verified\n' and result.stderr==b'' and stamp(before)==stamp(os.fstat(fd))==stamp(path.lstat()) and protected_json(path)[1]==h)
  finally:os.close(fd)
 require(qualified_role_bundle(approval)==hashes)

def finalize_paper_profile(approval,expected,measured,custody,current_authority):
 current_authority()
 # Short-lived protected root subprocess only; no admin DB credentials.
 # The actual pinned kernel's physical owner must be independently verified.
 hashes=qualified_role_bundle(approval);custody._verify_current_physical_kernel(expected,measured)
 require(expected['release']==approval['release'] and expected['closureDigest']==approval['artifactDigest'])
 profile,h=protected_json(ETC/'paper.profile-template.json');selector,sh=protected_json(ETC/'paper.selection-template.json')
 require(h==hashes['paper.profile-template.json'] and sh==hashes['paper.selection-template.json'])
 uid=profile['profile']['uid'];gid=profile['gid'];require(type(uid) is int and uid>=1000 and type(gid) is int and gid>=1000)
 require(gid!=expected['socketGid'] and profile['socketGid']==expected['socketGid'])
 require(exact(profile,('revision','slot','release','closureDigest','gid','socketGid','profile','expected')))
 require(exact(selector,('revision','slot','release','closureDigest','uid','gid','nodeDigest','entrypointDigest','closureHelperDigest','bootstrapDigest','custodyHelperDigest','unitPolicyDigest','unitFragmentDigest','supervisorFragmentDigest','approvalDigest','stopSeconds')))
 kernel=expected['kernel'];profile['kernelOwner']={'release':expected['release'],'closureDigest':expected['closureDigest'],'kernelPid':kernel['pid'],'kernelStartTime':str(kernel['starttime']),'lockDev':str(expected['lockIdentity'][0]),'lockInode':str(expected['lockIdentity'][1]),'paperUid':uid,'paperGid':gid}
 raw=wire(profile);selector['profileDigest']=hashlib.sha256(raw).hexdigest();selection=wire(selector)
 require(not (ETC/'paper.profile.json').exists() and not (ETC/'paper.profile.json').is_symlink() and not (ETC/'paper.selection.json').exists() and not (ETC/'paper.selection.json').is_symlink())
 custody._verify_current_physical_kernel(expected,measured)
 for name,content in (('paper.profile.json',raw),('paper.selection.json',selection)):
  current_authority();custody._verify_current_physical_kernel(expected,measured)
  fd=os.open(ETC/name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o400)
  try:
   with os.fdopen(os.dup(fd),'wb') as out:out.write(content);out.flush();os.fsync(out.fileno())
   before=os.fstat(fd);require(before.st_uid==before.st_gid==0 and stat.S_IMODE(before.st_mode)==0o400 and before.st_nlink==1 and stamp(before)==stamp((ETC/name).lstat()))
  finally:os.close(fd)
 directory=os.open(ETC,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC)
 try:os.fsync(directory)
 finally:os.close(directory)
 custody._verify_current_physical_kernel(expected,measured)
 require(protected_json(ETC/'paper.profile.json')[1]==selector['profileDigest'] and protected_json(ETC/'paper.selection.json')[1]==hashlib.sha256(selection).hexdigest())
 return {'kernel':approval['kernelSelectorDigest'],'api-a':hashes['api-a.selection.json'],'paper':hashlib.sha256(selection).hexdigest()}

class SignedPreSplit:
 def __init__(self,request,fd,control,lifecycle,receiver,approval):
  require(os.geteuid()==0 and Path(sys.argv[0]).resolve(strict=True)==DISPATCHER and lifecycle.dynamic.control is not None)
  self.request=request;self.fd=fd;self.control=control;self.lifecycle=lifecycle;self.receiver=receiver;self.approval=approval
  self.parent=os.getppid();self.lock_identity=control.verify_held_flock(fd,control.RELEASE_LOCK)
  self.proof,self.proof_stamp=control.approval_for(request,self.parent,self.lock_identity,control.NONCES)
  self.verify()
 def verify(self):
  require(os.getppid()==self.parent and self.control.verify_held_flock(self.fd,self.control.RELEASE_LOCK)==self.lock_identity)
  self.control.verify_global_receiver_lock(self.lock_identity,self.parent)
  proof,st=self.control.approval_for(self.request,self.parent,self.lock_identity,self.control.NONCES)
  require(proof==self.proof and st==self.proof_stamp and self.receiver.first_adoption_approval(self.request['release'],self.request['archiveDigest'],self.request['approvalDigest'])==self.approval)
 def preflight(self):
  self.verify();a=self.approval;old=BASE/a['legacyRelease'];target=BASE/a['release']
  require((BASE/'current').is_symlink() and (BASE/'current').resolve(strict=True)==old and old.resolve(strict=True)==old and target.resolve(strict=True)==target)
  require(not any((BASE/n).exists() or (BASE/n).is_symlink() for n in ('.split-owner','maintenance.hold','.recovery','.rolling','.spot-config','.kernel-owner.lock')))
  legacy=load_legacy(a['legacyHelperDigest'])
  self.receiver.load_split_setup().verify_adoption_cluster_binding(a,legacy);self.verify()
  # First adoption here is exact-schema only. A new schema/migration must be
  # separately reviewed, backed up and installed through the existing approved
  # migration procedure while legacy remains active; never improvise grants.
  require(legacy.schema()==[legacy.manifest(old)]*2==[legacy.manifest(target)]*2)
  hashes=qualified_role_bundle(a);selector,_=protected_json(ETC/'kernel.selection.json')
  measured=self.lifecycle.dynamic.installed_bootstrap.measure(a['release'],a['artifactDigest'],selector['closureHelperDigest'])
  self.lifecycle.dynamic.installed_bootstrap.verify_supervisor({'supervisorFragmentDigest':a['supervisorFragmentDigest']},self.lifecycle.custody)
  preflight_roles(a,hashes)
  for unit in legacy.UNITS:require('ConditionPathExists=!/opt/tradeastra/maintenance.hold' in legacy.run('systemctl','cat',unit))
  require(legacy.drain_capable(old) and legacy.drain_capable(target) and legacy.drain_state()=='open')
  legacy.health(old);legacy.check_release(old,target,None)
  self.verify();return legacy,old,target,hashes,measured
 def capture_old(self,legacy,old):
  a=self.approval;pins=a['legacyExit'];custody=self.lifecycle.custody
  api=legacy.main_process(legacy.UNITS[0]);worker=legacy.main_process(legacy.UNITS[1])
  require(int(api.name)==pins['api']['pid'] and int(worker.name)==pins['worker']['pid'])
  invocation=legacy.run('systemctl','show','-p','InvocationID','--value',legacy.UNITS[1])
  require(legacy.supervised(worker) and legacy.worker_owner(worker,invocation)==old)
  children=(worker/'task'/worker.name/'children').read_text().split();require(children==[str(pins['child']['pid'])])
  handles={}
  try:
   for role,pin in pins.items():
    require(custody.read_starttime(pin['pid'])==pin['starttime'] and custody.process_cgroup(pin['pid'])==pin['cgroup'])
    snapshot=custody.process_snapshot(pin['pid']);require(snapshot['state'] in ('R','S') and snapshot['uids'][0]>=1000)
    require((Path('/proc')/str(pin['pid'])/'cwd').resolve(strict=True)==old)
    handles[role]=custody.open_pinned_pidfd(pin)
   return handles
  except Exception:
   for handle in handles.values():os.close(handle.fd)
   raise
 def claim_current(self):
  self.verify();self.control.first_connection_current(self.connection,self.peer);claim,_=self.control.read_protected(self.control.NONCES/(self.request['approvalDigest']+'.slot-claim'))
  require(claim=={'revision':'b29-root-slot-claim.1',**self.request,'receiverPid':self.parent,'receiverStarttime':self.proof['receiverStarttime']})
 def prepare(self,connection,peer):
  self.connection=connection;self.peer=peer
  # Only the fixed root peer handshake may reach this method. Current claim
  # and exact same inherited lock/receiver are reverified before each stage.
  self.claim_current()
  legacy,old,target,hashes,measured=self.preflight()
  a=self.approval;custody=self.lifecycle.custody
  handles=self.capture_old(legacy,old);journal=None
  try:
   backups=legacy.BACKUPS;require(backups==Path('/var/backups/tradeastra'))
   backups.mkdir(mode=0o700,parents=True,exist_ok=True);st=backups.lstat()
   require(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o077 and backups.resolve(strict=True)==backups)
   size=sum(int(legacy.query(db,'select pg_database_size(current_database())')) for db in legacy.DATABASES)
   require(shutil.disk_usage(backups).free>2*size+1024**3 and shutil.disk_usage(BASE).free>1024**3)
   dest=backups/(str(time.time_ns())+'-'+target.name);require(not dest.exists())
   plan={'artifactDigest':a['artifactDigest'],'roleBundleDigest':a['roleBundleDigest'],'dispatcherDigest':a['dispatcherDigest'],'legacyRelease':old.name,'backup':dest.name,
     'installedBootstrap':{'revision':'b29-installed-bootstrap-approval.1','scope':'protected_first_adoption.1','approvalDigest':a['approvalDigest'],'selectors':{'kernel':a['kernelSelectorDigest']},'supervisorFragmentDigest':a['supervisorFragmentDigest'],'legacyFenceDigest':a['legacyFenceDigest'],'legacyExit':a['legacyExit'],'kernelOwner':None}}
   self.claim_current();require(qualified_role_bundle(a)==hashes)
   journal=self.lifecycle.ProtectedModeJournal(BASE,self.control.RELEASE_LOCK,self.fd);journal.begin('first-adoption',self.request,plan,None)
   journal.advance('legacy-restart-fence-verified')
   self.claim_current();self.receiver.load_split_setup().verify_adoption_cluster_binding(a,legacy);self.claim_current();drain=legacy.begin_drain(old,target);require(drain==target.name and legacy.drain_state()==target.name)
   legacy.check_release(old,target,drain);journal.advance('legacy-flat-drain-verified')
   self.claim_current();legacy.backup(dest);require(legacy.run('sha256sum','-c','SHA256SUMS',cwd=dest));journal.advance('backup-verified')
   self.claim_current();require(legacy.drain_state()==target.name and (BASE/'current').resolve(strict=True)==old)
   for pin in a['legacyExit'].values():require(custody.read_starttime(pin['pid'])==pin['starttime'] and custody.process_cgroup(pin['pid'])==pin['cgroup'])
   journal.advance('legacy-stop-admitted');legacy.stop()
   require(legacy.HOLD.is_file() and not legacy.HOLD.is_symlink() and legacy.HOLD.stat().st_uid==0)
   for role,pin in a['legacyExit'].items():custody.prove_physical_exit(handles[role],pin)
   journal.advance('legacy-exited')
   # Existing exact fresh GET-only reconciliation after old physical exit.
   legacy.check_release(old,target,drain);require(legacy.schema()==[legacy.manifest(target)]*2)
   self.claim_current();legacy.run('systemctl','mask',*legacy.UNITS);legacy.run('systemctl','daemon-reload')
   self.lifecycle.dynamic.installed_bootstrap.verify_legacy_fence(plan['installedBootstrap'])
   self.lifecycle.dynamic.installed_bootstrap.verify_legacy_exit(plan['installedBootstrap'],custody)
   journal.advance('legacy-persistent-masks-verified')
   self.claim_current();require(qualified_role_bundle(a)==hashes and legacy.drain_state()==target.name and legacy.HOLD.is_file())
   journal.advance('split-start-admitted')
   self.prepared=(legacy,old,target,dest,journal,drain,legacy.HOLD.lstat())
   return journal.read()
  except Exception:
   if journal is not None:
    try:journal.hold()
    except Exception:pass
   raise Blocked("protected first adoption held") from None
  finally:
   for handle in handles.values():os.close(handle.fd)
 def finalize_admission(self,connection,peer,active_digest):
  require(connection is self.connection and peer==self.peer)
  # Only AFTER the independent root supervisor has atomically committed
  # the active marker with matching current physical owner/scan/health.
  self.claim_current();legacy,old,target,dest,journal,drain,hold=self.prepared
  self.receiver.load_split_setup().verify_adoption_cluster_binding(self.approval,legacy);self.claim_current()
  active=self.receiver.split_owner_record();a=self.approval;require(hashlib.sha256(wire(active)).hexdigest()==active_digest)
  require(active['dispatcherDigest']==a['dispatcherDigest'] and all(active[k]['release']==target.name and active[k]['closureDigest']==a['artifactDigest'] for k in ('kernel','paper','api')) and active['api']['slot']=='a')
  self.lifecycle.dynamic.installed_bootstrap.verify_legacy_fence({'legacyFenceDigest':a['legacyFenceDigest']})
  self.lifecycle.dynamic.installed_bootstrap.verify_legacy_exit({'legacyExit':a['legacyExit']},self.lifecycle.custody)
  require(stamp(legacy.HOLD.lstat())==stamp(hold) and legacy.drain_state()==drain)
  self.claim_current();legacy.clear_drain(drain);require(legacy.drain_state()=='open')
  require(stamp(legacy.HOLD.lstat())==stamp(hold));legacy.HOLD.unlink()
  self.claim_current();require(self.receiver.split_owner_record()==active and not legacy.HOLD.exists() and legacy.drain_state()=='open')
  return active
 def mark_success(self,active):
  self.verify();legacy,old,target,dest,journal,drain,hold=self.prepared
  require(self.receiver.split_owner_record()==active and not legacy.HOLD.exists() and legacy.drain_state()=='open')
  legacy.mark_success(dest);legacy.mark_success(target)

# Child of the exact installed root supervisor, never a generic CLI.
HELPERS=Path('/usr/local/lib/tradeastra/split')
ROOT_SERVICE=HELPERS/'installed-root-control-service.py'
SELF=HELPERS/'installed-first-adoption.py'
def verify_owned_write_probes(directories,current_authority):
 # Scratch descriptors/stamps are intentionally independent of the signed
 # proof and inherited release lock captured by the caller.
 import secrets
 for directory in directories:
  require(directory.resolve(strict=True)==directory)
  ds=directory.lstat();require(stat.S_ISDIR(ds.st_mode) and ds.st_uid==0 and not ds.st_mode&0o7022)
  current_authority();probe_stat=None;probe=directory/('.b29-qualification-'+secrets.token_hex(16))
  probe_fd=os.open(probe,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
  try:
   probe_stat=os.fstat(probe_fd);require(probe_stat.st_uid==probe_stat.st_gid==0 and probe_stat.st_nlink==1 and stat.S_IMODE(probe_stat.st_mode)==0o600 and stamp(probe_stat)==stamp(probe.lstat()));os.fsync(probe_fd)
  finally:
   os.close(probe_fd)
   if probe_stat is not None and stamp(probe_stat)==stamp(probe.lstat()):probe.unlink()
  current_authority()

def supervisor_child_main():
 require(os.geteuid()==os.getuid()==os.getegid()==os.getgid()==0 and Path(__file__).resolve(strict=True)==SELF and len(sys.argv)==6)
 mode,release,archive,nonce,fd_raw=sys.argv[1:]
 require(mode in ('verify-bundle','finalize-paper') and hexv(release,40) and hexv(archive,64) and hexv(nonce,64) and fd_raw.isdecimal() and 3<=int(fd_raw)<=1024)
 parent=os.getppid();require(parent>1 and (Path('/proc')/str(parent)/'cgroup').read_text().splitlines()==['0::/system.slice/tradeastra-split-supervisor.service'])
 lookup=subprocess.run(['/usr/bin/systemctl','show','--no-pager','--property=MainPID','--value','tradeastra-split-supervisor.service'],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
 require(lookup.returncode==0 and lookup.stdout.strip()==str(parent))
 # Fixed root-owned manifest and helper graph. No caller-provided module path.
 manifest,_=protected_json(ETC/'supervisor.control.json');require(digest(ROOT_SERVICE)==manifest['supervisorDigest'] and digest(SELF)==manifest['helpers']['installed-first-adoption.py'])
 spec=importlib.util.spec_from_file_location('owned_first_root_service',ROOT_SERVICE);root=importlib.util.module_from_spec(spec);sys.modules[spec.name]=root;spec.loader.exec_module(root)
 require(root.manifest()==manifest);lifecycle=root.load_shared_lifecycle(manifest);control=lifecycle.dynamic.control
 receiver=root.load_receiver(manifest);request={'release':release,'archiveDigest':archive,'approvalDigest':nonce}
 approval=receiver.first_adoption_approval(release,archive,nonce);release_lock_fd=int(fd_raw)
 lock=control.verify_held_flock(release_lock_fd,control.RELEASE_LOCK);proof,_=control.read_protected(control.NONCES/nonce);signed,signed_proof_stamp=control.approval_for(request,proof['receiverPid'],lock,control.NONCES)
 control.verify_global_receiver_lock(lock,proof['receiverPid'])
 claim,_=control.read_protected(control.NONCES/(nonce+'.slot-claim'));require(claim=={'revision':'b29-root-slot-claim.1',**request,'receiverPid':proof['receiverPid'],'receiverStarttime':proof['receiverStarttime']})
 def current_authority():
  require(os.getppid()==parent and root.manifest()==manifest and control.approval_for(request,proof['receiverPid'],lock,control.NONCES)==(signed,signed_proof_stamp) and control.verify_held_flock(release_lock_fd,control.RELEASE_LOCK)==lock)
  control.verify_global_receiver_lock(lock,proof['receiverPid'])
 if mode=='verify-bundle':
  require(not (BASE/'.split-owner').exists() and not (BASE/'.split-owner').is_symlink())
  hashes=qualified_role_bundle(approval)
  for path in (ETC/'api-b.profile.json',ETC/'api-b.selection.json',Path('/etc/systemd/system/tradeastra-split-api-b.service'),ETC/'paper.profile.json',ETC/'paper.selection.json',BASE/'.kernel-owner.lock',Path('/run/tradeastra-control/kernel-owner.json'),Path('/run/tradeastra-control/api-admission.json'),Path('/run/tradeastra-control/api-active.json'),Path('/run/tradeastra-control/readiness.sock'),Path('/run/tradeastra-kernel-readiness/paper.json')):
   require(not path.exists() and not path.is_symlink())
  # Check actual effective root service write sandbox solely with owned
  # scratch in fixed directories before changing any legacy state.
  verify_owned_write_probes((BASE,ETC,Path('/etc/systemd/system'),Path('/run/tradeastra-control'),Path('/run/tradeastra-kernel-readiness')),current_authority)
  for slot in ('kernel','api-a','paper'):
   selector,_=protected_json(ETC/(slot+('.selection-template.json' if slot=='paper' else '.selection.json')))
   require(digest(Path('/etc/systemd/system/tradeastra-split-'+slot+'.service'))==selector['unitFragmentDigest'])
   lifecycle.dynamic.unit_policy.read_fixed_effective_role(slot,release,str(selector['stopSeconds'])+'s')
   unit=subprocess.run(['/usr/bin/systemctl','show','--no-pager','--property=ActiveState','--property=SubState','--property=MainPID','--property=ControlGroup','tradeastra-split-'+slot+'.service'],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
   require(unit.returncode==0 and set(unit.stdout.splitlines())=={'ActiveState=inactive','SubState=dead','MainPID=0','ControlGroup='})
  result={'status':'bundle_verified_only'}
 else:
  marker,_=control.read_protected(BASE/'.split-owner',32768);require(marker['request']==request and marker['kind']=='first-adoption' and marker['phase']=='split-start-admitted' and marker['state']=='preparing')
  raw=sys.stdin.buffer.read(16385);require(len(raw)<=16384);value=json.loads(raw.decode('utf8'));require(wire(value)==raw and exact(value,('expected','measured')))
  expected=value['expected'];expected['lockIdentity']=tuple(expected['lockIdentity']);expected['kernel']['cwd']=tuple(expected['kernel']['cwd']);expected['kernel']['exe']=tuple(expected['kernel']['exe'])
  selector,_=protected_json(ETC/'kernel.selection.json')
  measured=lifecycle.dynamic.installed_bootstrap.measure(release,approval['artifactDigest'],selector['closureHelperDigest']);require(measured==value['measured'])
  result=finalize_paper_profile(approval,expected,measured,lifecycle.custody,current_authority)
 current_authority()
 print(wire(result).decode())
if __name__=='__main__':
 sys.dont_write_bytecode=True
 try:supervisor_child_main()
 except Exception:sys.exit('protected_first_adoption_helper_unavailable')
