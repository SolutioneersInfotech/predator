#!/usr/bin/python3 -I
"""Uninstalled root control endpoint and independent owner publication
composition. Actual signed first-adoption and production health controller
remain unqualified, so this endpoint can only return staged_only. No
service/credential/role provisioning or venue operations here.
"""
import os,sys,stat,re,json,hashlib,importlib.util,importlib.machinery
from pathlib import Path
HELPERS=Path('/usr/local/lib/tradeastra/split');MANIFEST=Path('/etc/tradeastra/split/supervisor.control.json')
RECEIVER=Path('/usr/local/sbin/tradeastra-release');LEGACY_HELPER=Path('/usr/local/libexec/tradeastra-activate');DISPATCHER=Path('/usr/local/libexec/tradeastra-split-release');SUPERVISOR=HELPERS/'installed-root-control-service.py'
class Refused(Exception):pass
def require(ok):
 if not ok:raise Refused()
def exact(v,keys):return type(v) is dict and set(v)==set(keys)
def hexv(v,n):return type(v) is str and re.fullmatch('[a-f0-9]{'+str(n)+'}',v) is not None
def stamp(s):return s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns
def ancestors(path):
 require(path.resolve(strict=True)==path)
 for p in (*reversed(path.parents),path):
  s=p.lstat();require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o7022)
def root_bytes(path,limit,mode=None):
 ancestors(path.parent);s=path.lstat();require(path.resolve(strict=True)==path and stat.S_ISREG(s.st_mode) and s.st_uid==s.st_gid==0 and s.st_nlink==1 and not s.st_mode&0o7022 and (mode is None or stat.S_IMODE(s.st_mode)==mode) and 0<s.st_size<=limit)
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
 try:
  require(stamp(s)==stamp(os.fstat(fd)));data=os.read(fd,limit+1);require(len(data)==s.st_size and stamp(s)==stamp(os.fstat(fd))==stamp(path.lstat()));return data
 finally:os.close(fd)
def digest(path):return hashlib.sha256(root_bytes(path,2*1024**2)).hexdigest()
def manifest():
 data=root_bytes(MANIFEST,16384,0o400);v=json.loads(data.decode('utf8'))
 require(json.dumps(v,sort_keys=True,separators=(',',':')).encode()==data and exact(v,('revision','socketGid','receiverDigest','legacyHelperDigest','dispatcherDigest','supervisorDigest','unitFragmentDigest','approvedCaps','helpers')) and v['revision']=='b29-root-control-install.1')
 require(type(v['socketGid']) is int and v['socketGid']>=1000 and all(hexv(v[k],64) for k in ('receiverDigest','legacyHelperDigest','dispatcherDigest','supervisorDigest','unitFragmentDigest')) and hexv(v['approvedCaps'],16))
 names=('staged-root-control-channel.py','staged-root-slot-supervisor.py','kernel-host-custody.py','staged-api-replacement.py','split-privilege-plan.py','staged-unit-independence.py','installed-split-bootstrap.py','staged-protected-lifecycle.py','installed-first-adoption.py','installed-slot-release.py','staged-split-release.py','staged-split-unit-fragments.py','kernel-closure.mjs','control-abi-content.mjs')
 require(exact(v['helpers'],names) and all(hexv(v['helpers'][name],64) and digest(HELPERS/name)==v['helpers'][name] for name in names))
 require(digest(RECEIVER)==v['receiverDigest'] and digest(LEGACY_HELPER)==v['legacyHelperDigest'] and digest(DISPATCHER)==v['dispatcherDigest'] and digest(SUPERVISOR)==v['supervisorDigest']);return v
def load(name,path,expected):
 require(digest(path)==expected);spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec);sys.modules[name]=m;spec.loader.exec_module(m);require(digest(path)==expected);return m

import signal,threading,subprocess,time,copy,secrets,socket
def verify_unit(v):
 policy=load('installed_root_supervisor_unit_policy',HELPERS/'staged-split-unit-fragments.py',v['helpers']['staged-split-unit-fragments.py'])
 approved=policy.render_installed_root_supervisor();unit=approved['unit'];fragment=Path('/etc/systemd/system')/unit
 require(v['approvedCaps']==approved['approvedCapsCandidate'] and digest(fragment)==v['unitFragmentDigest']==approved['fragmentDigest'])
 result=subprocess.run(['/usr/bin/systemctl','show','--no-pager',*['--property='+k for k in policy.SUPERVISOR_FIXED],unit],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
 require(result.returncode==0 and policy.parse_installed_root_supervisor(result.stdout,os.getpid())['activation']=='FORBIDDEN')
 require(Path('/proc/self/cgroup').read_text().splitlines()==['0::/system.slice/'+unit])
 status={}
 for line in Path('/proc/self/status').read_text().splitlines():
  k,_,val=line.partition(':')
  if k in ('CapEff','CapPrm','CapInh','NoNewPrivs'):status[k]=val.strip()
 require(status=={'CapEff':v['approvedCaps'],'CapPrm':v['approvedCaps'],'CapInh':'0000000000000000','NoNewPrivs':'1'})
 # Matching descriptive properties is not live qualification. The protected
 # first bundle preflight separately checks effective sandbox write paths
 # and actual scoped ACLs; no activation if actual host capabilities fail.
# The legacy public armed bit is configuration, not proof of execution. This
# strict response prediction is also used by the owned synthetic HTTP test.
def qualify_local_health_response(status,content_type,raw,armed,activated=False):
 require(type(armed) is bool and type(activated) is bool and status==200 and content_type.split(';',1)[0]=='application/json' and len(raw)<=8192)
 v=json.loads(raw.decode('utf8'))
 require(exact(v,('status','execution','capabilities','scope','databaseRoles','privateTransport','live','productionActivated','executionHealth')))
 require(v['status']=='ready' and v['execution']==('PAPER and Delta India TESTNET' if armed else 'synthetic PAPER only') and
  v['scope']=='staged_api' and v['databaseRoles']=='verified' and v['privateTransport']=='peer_tls_pinned' and v['live'] is False and v['productionActivated'] is activated and v['executionHealth']=='unverified')
 cap=v['capabilities']
 require(exact(cap,('paper','backtest','testnet')) and cap['paper'] is True and cap['backtest'] is True and
  exact(cap['testnet'],('configured','armed','environment')) and cap['testnet']['configured'] is True and cap['testnet']['armed'] is armed and cap['testnet']['environment']=='india-testnet')

def check_installed_loopback(armed,activated=False):
 # Fixed existing local API origin; curl enforces an absolute wall deadline
 # and body cap, not per-read socket timeouts. No redirect or provider.
 for path in ('/health','/api/v1/session'):
  result=subprocess.run(['/usr/bin/curl','--silent','--show-error','--max-time','2','--max-filesize','8192',
    '-H','Host: tradeastra.solutioneers.in','-H','X-Forwarded-Proto: https','-H','Accept: application/json',
    '--write-out','\\n%{http_code}\\n%{content_type}\\n%header{cache-control}', 'http://127.0.0.1:3000'+path],
    stdin=subprocess.DEVNULL,capture_output=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
  require(result.returncode==0 and len(result.stdout)<=8448)
  raw,code,kind,cache=result.stdout.rsplit(b'\n',3);require(len(raw)<=8192 and code in (b'200',b'401') and kind.split(b';',1)[0]==b'application/json')
  if path=='/health':qualify_local_health_response(int(code),kind.decode('ascii'),raw,armed,activated)
  else:
   require(code==b'401' and b'no-store' in [v.strip().lower() for v in cache.split(b',')])
   value=json.loads(raw.decode('utf8'));require(type(value) is dict and value.get('code')=='unauthorized' and value.get('status')==401)

def validate_paper_scan_record(record,pid,invocation,boot,now):
 require(type(record) is dict and record.get('_PID')==str(pid) and record.get('_SYSTEMD_INVOCATION_ID')==invocation and record.get('_BOOT_ID')==boot and hexv(boot,32))
 message=record.get('MESSAGE');logged=record.get('__MONOTONIC_TIMESTAMP')
 require(type(message) is str and type(logged) is str and re.fullmatch('[1-9][0-9]{0,16}',logged) is not None and type(now) is int)
 require(message=='tradeastra_split_paper_scan')
 log_ms=int(logged)//1000;require(0<log_ms<=now and now-log_ms<9000)
 return log_ms

def current_paper_scan(pid,invocation):
 boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip().replace('-','')
 result=subprocess.run(['/usr/bin/journalctl','--no-pager','-o','json','--output-fields=MESSAGE,_PID,_SYSTEMD_INVOCATION_ID,_BOOT_ID,__MONOTONIC_TIMESTAMP','_PID='+str(pid),'_SYSTEMD_INVOCATION_ID='+invocation,
  '--grep=^tradeastra_split_paper_scan'+chr(36),'-n','1'],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
 require(result.returncode==0 and len(result.stdout)<=8192 and len(result.stdout.splitlines())==1)
 return validate_paper_scan_record(json.loads(result.stdout),pid,invocation,boot,time.monotonic_ns()//1000000)

class InstalledOwnerPublications:
 """Actual independent physical publisher and scanner composition. A future
 root lifecycle owner can bind a genuinely captured kernel, then exact
 closed initial API pin. No claims from PIDs alone or owner election.
 """
 def __init__(self,dynamic,expected,measured,paper_gid):
  require(os.geteuid()==0);self.dynamic=dynamic;self.expected=copy.deepcopy(expected);self.measured=copy.deepcopy(measured);self.paper_gid=paper_gid;self.stop=threading.Event();self.failed=threading.Event();self.physical=None;self.scan=None;self.admission=None;self.threads=[];self.scan_transition=threading.RLock()
  dynamic.custody._verify_current_physical_kernel(expected,measured)
 def _loop(self,publisher):
  while not self.stop.is_set():
   try:
    if publisher is self.scan:
     with self.scan_transition:publisher.refresh_once()
    else:publisher.refresh_once()
   except Exception:self.failed.set();self.stop.set();break
   self.stop.wait(.25)
 def start_physical(self):
  require(self.physical is None and not self.stop.is_set());self.physical=self.dynamic.custody.RootPhysicalOwnerPublication(self.expected,self.measured)
  t=threading.Thread(target=self._loop,args=(self.physical,),daemon=True);self.threads.append(t);t.start()
 def bind_closed_initial_api(self,expected):
  require(self.physical is not None and self.scan is None and not self.stop.is_set() and all(expected[k]==self.expected[k] for k in ('release','closureDigest','kernelUid','socketGid','kernel','lockFd','lockIdentity')))
  self.dynamic.custody._verify_current_readiness_owner(expected,self.measured)
  self.scan=self.dynamic.DynamicRootReadinessSupervisor(expected,self.measured,self.paper_gid)
  try:self.admission=self.dynamic.RootSlotApiAdmission(expected['socketGid'])
  except Exception:self.scan.close();self.scan=None;raise
  self.expected=copy.deepcopy(expected)
  t=threading.Thread(target=self._loop,args=(self.scan,),daemon=True);self.threads.append(t);t.start()
 def admit_initial(self,claimed_dispatch,approval,api_measured):
  require(self.scan is not None and self.admission is not None and not self.stop.is_set() and not self.failed.is_set() and all(t.is_alive() for t in self.threads))
  with self.scan_transition:self.admission.admit_initial(claimed_dispatch,self.scan,self.expected,self.measured,approval,api_measured)
 def _local_role(self,slot,selector_digest,pin):
  # Protected actual selector and exact current process; called only under
  # a retained physical root controller, not from an HTTP request/fixture.
  require(slot in ('kernel','paper','api-a','api-b') and hexv(selector_digest,64) and exact(pin,('pid','starttime','cgroup','cwd','exe')))
  etc=Path('/etc/tradeastra/split');raw=root_bytes(etc/(slot+'.selection.json'),8192,0o400);selector=json.loads(raw.decode('utf8'))
  require(hashlib.sha256(raw).hexdigest()==selector_digest and json.dumps(selector,sort_keys=True,separators=(',',':')).encode()==raw and
   exact(selector,('revision','slot','release','closureDigest','uid','gid','profileDigest','nodeDigest','entrypointDigest','closureHelperDigest','bootstrapDigest','custodyHelperDigest','unitPolicyDigest','unitFragmentDigest','supervisorFragmentDigest','approvalDigest','stopSeconds')) and
   selector['revision']=='b29-installed-role-selector.1' and selector['slot']==slot and hexv(selector['release'],40) and all(hexv(selector[k],64) for k in ('closureDigest','profileDigest','nodeDigest','entrypointDigest','closureHelperDigest','bootstrapDigest','custodyHelperDigest','unitPolicyDigest','unitFragmentDigest','supervisorFragmentDigest','approvalDigest')) and
   type(selector['uid']) is int and selector['uid']>=1000 and type(selector['gid']) is int and selector['gid']>=1000 and type(selector['stopSeconds']) is int and 1<=selector['stopSeconds']<=20)
  unit='tradeastra-split-'+slot+'.service';fragment=Path('/etc/systemd/system')/unit
  require(pin['cgroup']=='/system.slice/'+unit and digest(fragment)==selector['unitFragmentDigest'])
  self.dynamic.unit_policy.read_fixed_effective_role(slot,selector['release'],str(selector['stopSeconds'])+'s')
  require((Path('/opt/tradeastra')/selector['release']).resolve(strict=True)==Path('/opt/tradeastra')/selector['release'])
  target=(Path('/opt/tradeastra')/selector['release']).stat();require(pin['cwd']==(target.st_dev,target.st_ino))
  snapshot=self.dynamic.custody.process_snapshot(pin['pid']);self.dynamic.custody.verify_process(pin,snapshot,selector['uid'],selector['gid'])
  result=subprocess.run(['/usr/bin/systemctl','show','--no-pager','--property=ActiveState','--property=SubState','--property=MainPID','--property=ControlGroup','--property=InvocationID',unit],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
  require(result.returncode==0 and len(result.stdout)<=1024);values={}
  for line in result.stdout.splitlines():
   k,sep,v=line.partition('=');require(sep=='=' and k not in values);values[k]=v
  require(exact(values,('ActiveState','SubState','MainPID','ControlGroup','InvocationID')) and values['ActiveState']=='active' and values['SubState']=='running' and values['MainPID']==str(pin['pid']) and values['ControlGroup']==pin['cgroup'] and hexv(values['InvocationID'],32))
  profile_bytes=root_bytes(etc/(slot+'.profile.json'),262144,0o400);require(hashlib.sha256(profile_bytes).hexdigest()==selector['profileDigest'])
  profile=json.loads(profile_bytes.decode('utf8'));require(profile['slot']==slot and profile['release']==selector['release'] and profile['closureDigest']==selector['closureDigest'] and profile['profile']['uid']==selector['uid'])
  expected=profile['expected'];testnet=expected['testnet'];require(testnet['configured'] is True and type(testnet['requestedArmed']) is bool and testnet['runtimeHealth']=='unverified' and testnet['physicalOwner']=='unverified')
  if slot=='kernel':require(profile['profile']['env']['TA_TESTNET_ARMED'] in ('0','1') and (profile['profile']['env']['TA_TESTNET_ARMED']=='1') is testnet['requestedArmed'])
  # Startup scan/listener marker must belong to the current exact invocation.
  ready={'kernel':'tradeastra_split_kernel_local_ready','paper':'tradeastra_split_paper_local_ready','api-a':'tradeastra_split_api_listener_local_ready','api-b':'tradeastra_split_api_listener_local_ready'}[slot]
  result=subprocess.run(['/usr/bin/journalctl','--no-pager','-o','cat','_SYSTEMD_INVOCATION_ID='+values['InvocationID'],'--grep=^'+ready+chr(36),'-n','1'],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
  require(result.returncode==0 and result.stdout.strip()==ready)
  require(root_bytes(etc/(slot+'.selection.json'),8192,0o400)==raw and hashlib.sha256(root_bytes(etc/(slot+'.profile.json'),262144,0o400)).hexdigest()==selector['profileDigest'])
  self.dynamic.custody.verify_process(pin,self.dynamic.custody.process_snapshot(pin['pid']),selector['uid'],selector['gid'])
  return (values['InvocationID'],selector['release'],selector['closureDigest'],selector['profileDigest'],expected)
 def _scan_current(self):
  require(self.scan is not None and self.physical is not None and not self.stop.is_set() and not self.failed.is_set() and all(t.is_alive() for t in self.threads))
  require(self.scan._busy.acquire(timeout=3.5))
  try:
   self.scan._check_listener();self.scan._authority();require(self.scan.last_wire is not None and self.scan.publication.current is not None)
   self.scan.publication._same_target();self.dynamic.verify_retained_scan_receipt(self.scan.expected,self.measured,self.scan.window,self.scan.last_wire)
  finally:self.scan._busy.release()
  self.dynamic.custody._verify_current_physical_kernel(self.scan.expected,self.measured)
 def verify_roles_local_health(self,selectors,expected,paper_pin,release,digest,activated=False,slot='a',api_release=None,api_digest=None):
  require(slot in ('a','b'));api_slot='api-'+slot
  require(exact(selectors,('kernel','paper',api_slot)) and self.scan.expected==expected and expected['api']['cgroup']=='/system.slice/tradeastra-split-'+api_slot+'.service')
  if api_release is None:api_release=release
  if api_digest is None:api_digest=digest
  roles=(('kernel',expected['kernel']),('paper',paper_pin),(api_slot,expected['api']))
  self._scan_current()
  before=[self._local_role(slot,selectors[slot],pin) for slot,pin in roles]
  require(before[0][1]==before[1][1]==release and before[0][2]==before[1][2]==digest and before[2][1]==api_release and before[2][2]==api_digest and before[0][4]==before[1][4]==before[2][4])
  armed=before[0][4]['testnet']['requestedArmed'];require(armed is True)
  self._scan_current();current_paper_scan(paper_pin['pid'],before[1][0]);check_installed_loopback(armed,activated)
  require(before==[self._local_role(slot,selectors[slot],pin) for slot,pin in roles])
  self._scan_current();current_paper_scan(paper_pin['pid'],before[1][0])
 def verify_first_adoption_local_health(self,claimed_dispatch,journal,paper_pin):
  require(isinstance(claimed_dispatch,self.dynamic.control.RootDispatchAuthority))
  request=claimed_dispatch.verify();require(claimed_dispatch.claimed and not journal.fixture)
  marker=journal.read();require(marker['request']==request and marker['kind']=='first-adoption' and marker['state']=='preparing' and marker['phase']=='split-aux-start-admitted')
  approved=marker['plan']['installedBootstrap'];selectors=approved['selectors'];require(approved['scope']=='protected_first_adoption.1' and exact(selectors,('kernel','paper','api-a')))
  expected=self.scan.expected;require(expected['api']['cgroup']=='/system.slice/tradeastra-split-api-a.service' and approved['kernelOwner']==json.loads(json.dumps({k:expected[k] for k in ('release','closureDigest','kernelUid','socketGid','kernel','lockFd','lockIdentity')})))
  self.verify_roles_local_health(selectors,expected,paper_pin,request['release'],self.measured['digest'])
  require(claimed_dispatch.verify()==request and journal.read()==marker)
  return {'status':'local_health_verified_only','activation':'FORBIDDEN'}
 def close(self):
  self.stop.set()
  for t in self.threads:t.join(5)
  # Never close an object while its challenge is in flight. Root publication
  # TTL bounds proof if graceful cleanup cannot complete; no successor.
  require(not any(t.is_alive() for t in self.threads))
  failed=False
  for publisher in (self.admission,self.scan,self.physical):
   if publisher is not None:
    try:publisher.close()
    except Exception:failed=True
  require(not failed)
def selector_for(slot):
 require(slot in ('kernel','paper','api-a','api-b'))
 raw=root_bytes(Path('/etc/tradeastra/split')/(slot+'.selection.json'),8192,0o400);v=json.loads(raw.decode('utf8'))
 require(json.dumps(v,sort_keys=True,separators=(',',':')).encode()==raw and v['slot']==slot and v['revision']=='b29-installed-role-selector.1' and hexv(v['release'],40) and hexv(v['closureDigest'],64))
 return v,hashlib.sha256(raw).hexdigest()
def fixed_role_start(slot):
 require(slot in ('kernel','paper','api-a','api-b'))
 result=subprocess.run(['/usr/bin/systemctl','start','tradeastra-split-'+slot+'.service'],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=5,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
 require(result.returncode==0)
def role_main_pid(slot):
 require(slot in ('kernel','paper','api-a','api-b'))
 result=subprocess.run(['/usr/bin/systemctl','show','--no-pager','--property=MainPID','--value','tradeastra-split-'+slot+'.service'],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=2,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
 require(result.returncode==0 and re.fullmatch('[1-9][0-9]{0,9}',result.stdout.strip()) is not None and int(result.stdout.strip())>1)
 return int(result.stdout.strip())
def await_pinned_role(slot,capture,authority,seconds):
 # Read-only observation of one started service PID; never start again or
 # accept replacement PID after a failed/unknown launch.
 pid=role_main_pid(slot);deadline=time.monotonic()+seconds
 while True:
  authority.verify();require(role_main_pid(slot)==pid)
  try:
   value=capture();require(value['kernel']['pid']==pid if slot=='kernel' else value['pid']==pid);return value
  except Exception:
   require(time.monotonic()<deadline);time.sleep(.05)
def await_current_marker(slot,pid,marker,authority,seconds):
 require((slot,marker) in (('kernel','tradeastra_split_kernel_local_ready'),('api-a','tradeastra_split_api_waiting_admission'),('api-b','tradeastra_split_api_waiting_admission')))
 unit='tradeastra-split-'+slot+'.service';deadline=time.monotonic()+seconds
 while True:
  authority.verify();require(role_main_pid(slot)==pid)
  invocation=subprocess.run(['/usr/bin/systemctl','show','--no-pager','--property=InvocationID','--value',unit],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=2,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
  require(invocation.returncode==0 and hexv(invocation.stdout.strip(),32))
  result=subprocess.run(['/usr/bin/journalctl','--no-pager','-o','cat','_PID='+str(pid),'_SYSTEMD_INVOCATION_ID='+invocation.stdout.strip(),'--grep=^'+marker+chr(36),'-n','1'],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=2,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
  if result.returncode==0 and result.stdout.strip()==marker:require(role_main_pid(slot)==pid);return
  require(time.monotonic()<deadline);time.sleep(.1)
def capture_paper(dynamic,selector):
 pid=role_main_pid('paper');unit='tradeastra-split-paper.service';fragment=Path('/etc/systemd/system')/unit
 require(digest(fragment)==selector['unitFragmentDigest'])
 dynamic.unit_policy.read_fixed_effective_role('paper',selector['release'],str(selector['stopSeconds'])+'s')
 snapshot=dynamic.custody.process_snapshot(pid);r=(Path('/opt/tradeastra')/selector['release']).stat();node=Path('/usr/bin/node').stat()
 pin={'pid':pid,'starttime':snapshot['starttime'],'cgroup':'/system.slice/'+unit,'cwd':(r.st_dev,r.st_ino),'exe':(node.st_dev,node.st_ino)}
 dynamic.custody.verify_process(pin,snapshot,selector['uid'],selector['gid']);require(snapshot['state'] in ('R','S') and role_main_pid('paper')==pid)
 dynamic.custody.verify_process(pin,dynamic.custody.process_snapshot(pid),selector['uid'],selector['gid']);return pin
def check_public_session():
 result=subprocess.run(['/usr/bin/curl','--silent','--show-error','--max-time','8','--max-filesize','8192','-H','Accept: application/json','--output','/dev/null','--write-out','%{http_code}\\n%{content_type}\\n%header{cache-control}','https://tradeastra.solutioneers.in/api/v1/session'],stdin=subprocess.DEVNULL,capture_output=True,timeout=9,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
 require(result.returncode==0 and len(result.stdout)<=1024)
 code,kind,cache=result.stdout.split(b'\n');require(code==b'401' and kind.split(b';',1)[0]==b'application/json' and b'no-store' in [v.strip().lower() for v in cache.split(b',')])
class ActiveApiPendingAfterIO(Exception):pass
class ActiveApiPublication:
 """Root-only current operational authority. No successor election and no
 re-use of the one-shot startup marker. Missing, stale or held means no API
 user/stream admission; kernel protective ownership remains separate.
 """
 NAME='api-active.json'
 def __init__(self,publications,receiver,active):
  require(os.geteuid()==0 and publications.scan is not None)
  self.publications=publications;self.receiver=receiver;self.active=copy.deepcopy(active);self.c=publications.dynamic.custody
  self.expected=copy.deepcopy(publications.scan.expected);self.directory=self.c._PinnedRootDirectory(self.c.SUPERVISOR_DIRECTORY,self.expected['socketGid'])
  self.current=None;self.closed=False;self.stop=threading.Event();self.thread=None;self.lock=threading.Lock();self.io_deadline=None
  require(self.directory.entry(self.NAME) is None);self._authority()
 def _authority(self):
  require(not self.closed and not self.stop.is_set() and self.receiver.split_owner_record()==self.active and self.publications.scan.expected==self.expected)
  require(self.active['api']['slot']=='a' or self.active['api']['slot']=='b')
  require(self.expected['api']['cgroup']=='/system.slice/tradeastra-split-api-'+self.active['api']['slot']+'.service')
  k=self.active['kernel'];p=self.expected['kernel'];require((k['release'],k['closureDigest'],k['pid'],k['starttime'],k['cgroup'],k['lockDev'],k['lockInode'])==(self.expected['release'],self.expected['closureDigest'],p['pid'],p['starttime'],p['cgroup'],*self.expected['lockIdentity']))
  require(not any((Path('/opt/tradeastra')/name).exists() or (Path('/opt/tradeastra')/name).is_symlink() for name in ('maintenance.hold','.recovery','.rolling','.spot-config')))
  self.c._verify_current_readiness_owner(self.expected,self.publications.measured)
  if self.io_deadline is not None and self.publications.scan.last_wire is None:
   require(time.monotonic()<self.io_deadline and self.publications.scan.last_failure_kind in ('typed_io_wait','no_peer_timeout'))
   raise ActiveApiPendingAfterIO()
  self.publications._scan_current();self.directory.check()
 def _same_target(self):
  self.directory.check();st=self.directory.entry(self.NAME)
  if self.current is None:require(st is None)
  else:require(self.c._receipt_file(st,self.directory.gid) and self.c._receipt_stamp(st)==self.current)
 def _withdraw(self):
  self._same_target()
  if self.current is not None:
   os.unlink(self.NAME,dir_fd=self.directory.fd);self.current=None;os.fsync(self.directory.fd);self._same_target()
 def refresh_once(self):
  with self.lock:
   fd=None;temp_id=None;tmp='.api-active-'+secrets.token_hex(16);d=self.directory
   try:
    self._authority();self._same_target()
    boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip();now=time.monotonic_ns()//1000000;api=self.expected['api']
    value={'revision':'b29-api-active.1','release':self.active['api']['release'],'closureDigest':self.active['api']['closureDigest'],'pid':api['pid'],'starttime':str(api['starttime']),'uid':self.expected['apiUid'],'gid':self.expected['socketGid'],'bootId':boot,'issuedMonoMs':now,'expiresMonoMs':now+5000,'nonce':secrets.token_hex(32)}
    require(re.fullmatch('[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}',boot));data=json.dumps(value,sort_keys=True,separators=(',',':')).encode()
    fd=os.open(tmp,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW|os.O_CLOEXEC,0o600,dir_fd=d.fd);temp_id=self.c.pair(os.fstat(fd))
    with os.fdopen(os.dup(fd),'wb') as out:out.write(data);out.flush()
    os.fchown(fd,0,d.gid);os.fchmod(fd,0o640);os.fsync(fd)
    st=os.fstat(fd);named=d.entry(tmp);require(self.c._receipt_file(st,d.gid) and named is not None and self.c.pair(named)==temp_id)
    self._authority();self._same_target();require(time.monotonic_ns()//1000000<now+5000)
    os.replace(tmp,self.NAME,src_dir_fd=d.fd,dst_dir_fd=d.fd);self.current=self.c._receipt_stamp(os.fstat(fd));temp_id=None;os.fsync(d.fd)
    self._same_target();self._authority();self.io_deadline=None;return "published"
   except (self.c.KernelIOWait,self.publications.dynamic.replacement.ReplacementIOWait,ActiveApiPendingAfterIO):
    self._withdraw()
    if self.io_deadline is None:self.io_deadline=time.monotonic()+10
    return "io_wait" if time.monotonic()<self.io_deadline else "unavailable"
   except Exception:
    self._withdraw();return "unavailable"
   finally:
    if fd is not None:os.close(fd)
    if temp_id is not None:
     st=d.entry(tmp)
     if st is not None and self.c.pair(st)==temp_id and stat.S_ISREG(st.st_mode):os.unlink(tmp,dir_fd=d.fd)
 def start(self):
  require(self.thread is None and self.refresh_once()=="published")
  def loop():
   while not self.stop.wait(1):
    try:
     if self.refresh_once() not in ("published","io_wait"):return
    except Exception:return
  self.thread=threading.Thread(target=loop,daemon=True);self.thread.start()
 def close(self):
  self.stop.set()
  if self.thread is not None:self.thread.join(4);require(not self.thread.is_alive())
  with self.lock:
   if not self.closed:
    self._withdraw();self.closed=True;self.directory.close()

FIRST_KERNEL_LOCK_NAME='.kernel-owner.lock'
def _first_lock_dir_identity(st):
 require(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o7022)
 return st.st_dev,st.st_ino,st.st_uid,st.st_gid,st.st_mode
def _first_lock_file(st):
 require(stat.S_ISREG(st.st_mode) and st.st_uid==st.st_gid==0 and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1 and st.st_size==0)
 return st.st_dev,st.st_ino
def assert_first_kernel_lock(base,identity):
 # Metadata/inode verification only: exclusive physical flock belongs to
 # the subsequently authorized kernel, never this root setup helper.
 ancestors(base);directory_identity=_first_lock_dir_identity(base.lstat());d=os.open(base,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC)
 try:
  require(_first_lock_dir_identity(os.fstat(d))==directory_identity)
  before=os.stat(FIRST_KERNEL_LOCK_NAME,dir_fd=d,follow_symlinks=False);require(_first_lock_file(before)==identity)
  fd=os.open(FIRST_KERNEL_LOCK_NAME,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,dir_fd=d)
  try:
   require(stamp(before)==stamp(os.fstat(fd))==stamp(os.stat(FIRST_KERNEL_LOCK_NAME,dir_fd=d,follow_symlinks=False)))
   require(_first_lock_dir_identity(base.lstat())==directory_identity and _first_lock_dir_identity(os.fstat(d))==directory_identity)
  finally:os.close(fd)
 finally:os.close(d)
def create_first_kernel_lock(base,current_authority):
 # Only called after the protected first-adoption journal proves physical
 # predecessor exit/masks and exact phase. O_EXCL is deliberately never
 # retried: partial state stays held, no unlink/replacement/cleanup here.
 require(os.geteuid()==os.getegid()==0);current_authority();ancestors(base)
 directory_identity=_first_lock_dir_identity(base.lstat());d=os.open(base,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC)
 try:
  require(_first_lock_dir_identity(os.fstat(d))==directory_identity)
  current_authority();fd=os.open(FIRST_KERNEL_LOCK_NAME,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600,dir_fd=d)
  try:
   before=os.fstat(fd);identity=_first_lock_file(before)
   require(stamp(before)==stamp(os.stat(FIRST_KERNEL_LOCK_NAME,dir_fd=d,follow_symlinks=False)))
   os.fsync(fd);os.fsync(d)
   require(stamp(before)==stamp(os.fstat(fd))==stamp(os.stat(FIRST_KERNEL_LOCK_NAME,dir_fd=d,follow_symlinks=False)))
   require(_first_lock_dir_identity(base.lstat())==directory_identity and _first_lock_dir_identity(os.fstat(d))==directory_identity)
  finally:os.close(fd)
 finally:os.close(d)
 current_authority();assert_first_kernel_lock(base,identity);return identity

class FirstRootController:
 def __init__(self,manifest_value,lifecycle,receiver,owner,authority,connection,shutdown):
  self.manifest_value=manifest_value;self.lifecycle=lifecycle;self.dynamic=lifecycle.dynamic;self.receiver=receiver;self.owner=owner;self.authority=authority;self.connection=connection;self.shutdown=shutdown;self.publications=None;self.operational=None;self.journal=None
  require(isinstance(authority,self.dynamic.control.RootDispatchAuthority) and authority.claimed and not authority.control.fixture)
  self.request=authority.verify();self.control_request={'revision':'b29-root-slot-control.1',**self.request};self.approval=receiver.first_adoption_approval(self.request['release'],self.request['archiveDigest'],self.request['approvalDigest'])
  require(self.approval['dispatcherDigest']==manifest_value['dispatcherDigest'] and self.approval['legacyHelperDigest']==manifest_value['legacyHelperDigest'])
 def verify(self):
  require(not self.shutdown.is_set() and self.authority.verify()==self.request and manifest()==self.manifest_value and self.receiver.first_adoption_approval(self.request['release'],self.request['archiveDigest'],self.request['approvalDigest'])==self.approval)
 def helper(self,mode,data=None):
  require(mode in ('verify-bundle','finalize-paper'));self.verify();file=HELPERS/'installed-first-adoption.py'
  require(digest(file)==self.manifest_value['helpers']['installed-first-adoption.py'])
  payload=b'' if data is None else json.dumps(data,sort_keys=True,separators=(',',':')).encode()
  result=subprocess.run(['/usr/bin/python3','-I',str(file),mode,self.request['release'],self.request['archiveDigest'],self.request['approvalDigest'],str(self.authority.fd)],input=payload,capture_output=True,timeout=25,env={'PATH':'/usr/bin:/bin'},pass_fds=(self.authority.fd,))
  require(result.returncode==0 and result.stderr==b'' and 0<len(result.stdout)<=2048)
  value=json.loads(result.stdout.decode('utf8'));self.verify();return value
 def run(self):
  control=self.dynamic.control;request=self.control_request;a=self.approval;release=a['release']
  self.verify();require(not (Path('/opt/tradeastra')/'.split-owner').exists() and not (Path('/opt/tradeastra')/'.split-owner').is_symlink())
  require(self.helper('verify-bundle')=={'status':'bundle_verified_only'})
  control.send_first_packet(self.connection,request,'pre_split_authorized')
  marker_digest=control.read_first_packet(self.connection,request,'split_start_admitted',1200,True);self.verify()
  journal=self.lifecycle.ProtectedModeJournal(Path('/opt/tradeastra'),control.RELEASE_LOCK,self.authority.fd);self.journal=journal
  prepared=journal.resume_prepared_first(self.authority,a,marker_digest);kernel_selector,ks=selector_for('kernel')
  require(ks==a['kernelSelectorDigest'] and kernel_selector['release']==release and kernel_selector['closureDigest']==a['artifactDigest'])
  measured=self.dynamic.installed_bootstrap.measure(release,a['artifactDigest'],kernel_selector['closureHelperDigest'])
  def current_start_authority():
   self.verify();require(journal.read()==prepared and journal.record==prepared and prepared['phase']=='split-start-admitted')
   installed=prepared['plan']['installedBootstrap']
   self.dynamic.installed_bootstrap.verify_legacy_fence(installed);self.dynamic.installed_bootstrap.verify_legacy_exit(installed,self.dynamic.custody);self.dynamic.installed_bootstrap.verify_supervisor(installed,self.dynamic.custody)
   self.verify();require(journal.read()==prepared)
  lock_identity=create_first_kernel_lock(Path('/opt/tradeastra'),current_start_authority)
  current_start_authority();assert_first_kernel_lock(Path('/opt/tradeastra'),lock_identity);self.verify();fixed_role_start('kernel')
  kernel=await_pinned_role('kernel',lambda:self.dynamic.custody.capture_staged_kernel_pin(release,a['artifactDigest'],kernel_selector['unitFragmentDigest'],kernel_selector['uid'],kernel_selector['gid'],measured),self.authority,3)
  require(tuple(kernel['lockIdentity'])==lock_identity);assert_first_kernel_lock(Path('/opt/tradeastra'),lock_identity)
  # Fresh physical root receipt is required immediately by actual kernel
  # startup. No role owner may be inferred merely from the started unit.
  paper_template=json.loads(root_bytes(Path('/etc/tradeastra/split/paper.selection-template.json'),8192,0o400).decode('utf8'));paper_gid=paper_template['gid']
  self.publications=InstalledOwnerPublications(self.dynamic,kernel,measured,paper_gid);self.publications.start_physical()
  selectors=self.helper('finalize-paper',{'expected':kernel,'measured':measured})
  require(exact(selectors,('kernel','paper','api-a')) and selectors['kernel']==ks)
  journal.advance_installed_auxiliary(self.authority,kernel,measured,selectors)
  await_current_marker('kernel',kernel['kernel']['pid'],'tradeastra_split_kernel_local_ready',self.authority,12)
  api_selector,apid=selector_for('api-a');paper_selector,papid=selector_for('paper');require(apid==selectors['api-a'] and papid==selectors['paper'])
  self.verify();fixed_role_start('api-a')
  api=await_pinned_role('api-a',lambda:self.dynamic.custody.capture_staged_api_slot_pin('a',release,api_selector['unitFragmentDigest'],api_selector['uid'],kernel['socketGid']),self.authority,5)
  expected={**kernel,'apiUid':api_selector['uid'],'api':api}
  self.publications.bind_closed_initial_api(expected)
  await_current_marker('api-a',api['pid'],'tradeastra_split_api_waiting_admission',self.authority,15)
  # A real current challenge must precede the one-shot initial admission.
  deadline=time.monotonic()+8
  while True:
   self.verify()
   try:self.publications._scan_current();break
   except Exception:require(time.monotonic()<deadline and not self.publications.failed.is_set());time.sleep(.05)
  initial={'revision':'b29-initial-slot-admission.1','slot':'a','release':release,'closureDigest':a['artifactDigest'],'fragmentDigest':api_selector['unitFragmentDigest'],'apiUid':api_selector['uid'],'port':3000,'timeoutStop':str(api_selector['stopSeconds'])+'s','approvalDigest':a['approvalDigest']}
  self.publications.admit_initial(self.authority,initial,measured)
  self.verify();fixed_role_start('paper')
  paper=await_pinned_role('paper',lambda:capture_paper(self.dynamic,paper_selector),self.authority,5)
  # Observe startup readiness without launching or modifying any bot.
  deadline=time.monotonic()+20
  while True:
   self.verify()
   try:
    self.publications.verify_first_adoption_local_health(self.authority,journal,paper);break
   except Exception:require(time.monotonic()<deadline and not self.publications.failed.is_set());time.sleep(.2)
  self.verify();check_public_session();journal.advance('split-verified')
  self.publications.verify_roles_local_health(selectors,expected,paper,release,a['artifactDigest'])
  active=journal.commit_first_active(self.authority,expected,measured,a['dispatcherDigest']);active_digest=hashlib.sha256(json.dumps(active,sort_keys=True,separators=(',',':')).encode()).hexdigest()
  control.send_first_packet(self.connection,request,'active_held',active_digest)
  require(control.read_first_packet(self.connection,request,'admission_finalized',60,True)==active_digest)
  self.verify();require(journal.read()==active and not (Path('/opt/tradeastra')/'maintenance.hold').exists() and not (Path('/opt/tradeastra')/'maintenance.hold').is_symlink())
  self.publications.verify_roles_local_health(selectors,expected,paper,release,a['artifactDigest']);check_public_session()
  self.operational=ActiveApiPublication(self.publications,self.receiver,active);self.operational.start()
  self.publications.verify_roles_local_health(selectors,expected,paper,release,a['artifactDigest'],True);check_public_session()
  self.publications.paper_pin=paper;self.publications.selectors=selectors;self.publications.legacy_bootstrap=prepared['plan']['installedBootstrap'];self.publications.slot_files={'profile':api_selector['profileDigest'],'selector':apid,'unit':api_selector['unitFragmentDigest']};self.publications.inactive_files=None
  self.verify();control.send_first_packet(self.connection,request,'activated',active_digest)
  return self.publications,self.operational
 def fail_closed(self):
  if self.journal is not None:
   try:self.journal.hold()
   except Exception:pass
  try:
   if self.operational is not None:self.operational.close()
  finally:
   try:
    if self.publications is not None:self.publications.close()
   finally:
    # A lost final response after the dispatcher cleared the original hold
    # must not become an implicit ordinary release or successor. Preserve
    # a fixed durable root hold; no DB-admin operation or auto restore.
    if self.journal is not None:
     current=self.journal.read()
     if current and current.get('revision')=='b29-split-owner.1' and current.get('state')=='active':
      hold=Path('/opt/tradeastra/maintenance.hold')
      if not hold.exists() and not hold.is_symlink():
       fd=os.open(hold,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
       try:os.fsync(fd)
       finally:os.close(fd)
       directory=os.open(hold.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
       try:os.fsync(directory)
       finally:os.close(directory)

class SlotRootController:
 def __init__(self,manifest_value,lifecycle,receiver,authority,connection,publications,operational,shutdown):
  self.manifest_value=manifest_value;self.lifecycle=lifecycle;self.dynamic=lifecycle.dynamic;self.receiver=receiver;self.authority=authority;self.connection=connection
  self.publications=publications;self.operational=operational;self.shutdown=shutdown;self.journal=None;self.replacing=False
  require(isinstance(authority,self.dynamic.control.RootDispatchAuthority) and authority.claimed and not authority.control.fixture and operational is not None and operational.thread.is_alive())
  self.request=authority.verify();self.control_request={'revision':'b29-root-slot-control.1',**self.request};self.prior=receiver.split_owner_record()
  require(self.prior==operational.active)
 def verify(self):
  require(not self.shutdown.is_set() and self.authority.verify()==self.request and manifest()==self.manifest_value)
 def prepare_target(self):
  self.verify();file=HELPERS/'installed-slot-release.py';require(digest(file)==self.manifest_value['helpers']['installed-slot-release.py'])
  proof={'active':self.prior,'expected':self.publications.scan.expected,'currentSlotFiles':self.publications.slot_files,'inactiveSlotFiles':self.publications.inactive_files}
  payload=json.dumps(proof,sort_keys=True,separators=(',',':')).encode()
  result=subprocess.run(['/usr/bin/python3','-I',str(file),self.request['release'],self.request['archiveDigest'],self.request['approvalDigest'],str(self.authority.fd)],input=payload,capture_output=True,timeout=300,env={'PATH':'/usr/bin:/bin'},pass_fds=(self.authority.fd,))
  require(result.returncode==0 and result.stderr==b'' and 0<len(result.stdout)<=8192);value=json.loads(result.stdout);self.verify();return value
 def run(self):
  p=self.publications;expected=p.scan.expected;release=expected['release'];kernel_digest=expected['closureDigest']
  p.verify_roles_local_health(p.selectors,expected,p.paper_pin,release,kernel_digest,True,self.prior['api']['slot'],self.prior['api']['release'],self.prior['api']['closureDigest'])
  prepared=self.prepare_target();base=prepared['plan'];self.lifecycle.slot_plan(base,self.request,self.prior)
  target='api-'+base['toSlot'];selector,selector_digest=selector_for(target);require(selector_digest==prepared['files']['selector'] and selector['profileDigest']==prepared['files']['profile'] and selector['unitFragmentDigest']==prepared['files']['unit'])
  artifact=prepared['artifact'];compat=prepared['compatibility'];approval={'revision':'b29-independent-api-slot-repin.1','kernelRelease':release,'kernelClosureDigest':kernel_digest,'apiRelease':artifact['release'],'apiClosureDigest':artifact['digest'],'apiFragmentDigest':selector['unitFragmentDigest'],'apiUid':prepared['apiUid'],'abiContractDigest':compat['abiContractDigest'],'schemaDigest':compat['schemaDigest'],'protocols':compat['protocols'],'fromSlot':base['fromSlot'],'toSlot':base['toSlot']}
  old=p.legacy_bootstrap;installed={'revision':'b29-installed-bootstrap-approval.1','scope':'protected_api_slot.1','approvalDigest':self.request['approvalDigest'],'selectors':{target:selector_digest},'supervisorFragmentDigest':old['supervisorFragmentDigest'],'legacyFenceDigest':old['legacyFenceDigest'],'legacyExit':old['legacyExit'],'kernelOwner':json.loads(json.dumps({k:expected[k] for k in ('release','closureDigest','kernelUid','socketGid','kernel','lockFd','lockIdentity')}))}
  plan={**base,'installedBootstrap':installed};journal=self.lifecycle.ProtectedModeJournal(Path('/opt/tradeastra'),self.dynamic.control.RELEASE_LOCK,self.authority.fd);self.journal=journal
  host=self.lifecycle.InstalledSlotActions(p.scan,p.admission,journal,self.request,self.prior,base,approval,artifact,compat,3000,prepared['stopSeconds'])
  self.verify();host.preflight();journal.begin('api-slot',self.request,plan,self.prior);self.replacing=True
  with p.scan_transition:host.preapprove()
  journal.advance('gap-preapproved');self.verify();journal.advance('old-stop-admitted')
  self.operational.close();self.operational=None
  host.withdraw_stop_old()
  with p.scan_transition:host.prove_old_exit()
  journal.advance('old-exited');host.observe_gap();self.verify();journal.advance('target-start-admitted')
  host.start_closed_target()
  api=await_pinned_role(target,lambda:self.dynamic.custody.capture_staged_api_slot_pin(base['toSlot'],base['apiRelease'],selector['unitFragmentDigest'],prepared['apiUid'],expected['socketGid']),self.authority,4)
  await_current_marker(target,api['pid'],'tradeastra_split_api_waiting_admission',self.authority,12)
  before=host._observation();after=host._observation();require(before['pin']==after['pin']==api)
  with p.scan_transition:p.scan.accept_slot_repin(before,after)
  p.expected=copy.deepcopy(p.scan.expected);expected=p.scan.expected
  journal.advance('target-repinned')
  with p.scan_transition:host.publish_target_admission()
  journal.advance('target-admission-published')
  selectors={'kernel':p.selectors['kernel'],'paper':p.selectors['paper'],target:selector_digest}
  deadline=time.monotonic()+20
  while True:
   self.verify()
   try:
    p.verify_roles_local_health(selectors,expected,p.paper_pin,release,kernel_digest,False,base['toSlot'],artifact['release'],artifact['digest']);break
   except Exception:require(time.monotonic()<deadline and not p.failed.is_set());time.sleep(.2)
  self.verify();check_public_session();journal.advance('target-health-verified')
  marker_digest=hashlib.sha256(json.dumps(journal.read(),sort_keys=True,separators=(',',':')).encode()).hexdigest()
  control=self.dynamic.control;request=self.control_request;control.send_slot_packet(self.connection,request,'target_health_verified',marker_digest)
  require(control.read_slot_packet(self.connection,request,'drain_open',30)==marker_digest);self.verify()
  p.verify_roles_local_health(selectors,expected,p.paper_pin,release,kernel_digest,False,base['toSlot'],artifact['release'],artifact['digest'])
  active=journal.commit_slot_active(self.authority,expected,p.measured,artifact,marker_digest)
  self.operational=ActiveApiPublication(p,self.receiver,active);self.operational.start()
  p.verify_roles_local_health(selectors,expected,p.paper_pin,release,kernel_digest,True,base['toSlot'],artifact['release'],artifact['digest']);check_public_session()
  p.inactive_files=p.slot_files;p.slot_files=prepared['files'];p.selectors=selectors
  self.verify();digest=hashlib.sha256(json.dumps(active,sort_keys=True,separators=(',',':')).encode()).hexdigest();control.send_slot_packet(self.connection,request,'activated',digest)
  return self.operational
 def fail_closed(self):
  if not self.replacing:return self.operational
  if self.journal is not None:
   try:self.journal.hold()
   except Exception:pass
  if self.operational is not None:
   try:self.operational.close()
   finally:self.operational=None
  # Retain physically verified kernel independently; no auto restore or
  # successor. The expired/rejected API gap may withhold PAPER readiness.
  # If active commit occurred before final reply, preserve ordinary hold.
  if self.journal is not None:
   current=self.journal.read()
   if current and current.get('revision')=='b29-split-owner.1' and current.get('state')=='active':
    hold=Path('/opt/tradeastra/maintenance.hold')
    if not hold.exists() and not hold.is_symlink():
     fd=os.open(hold,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
     try:os.fsync(fd)
     finally:os.close(fd)
     directory=os.open(hold.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
     try:os.fsync(directory)
     finally:os.close(directory)
  return None

def load_shared_lifecycle(approval):
 # One digest-checked module graph, not separately instantiated classes.
 # Recheck every recursively loaded helper and fixed supervisor/dispatcher
 # against the same protected manifest before trusting its class identities.
 require(manifest()==approval)
 lifecycle=load('installed_control_lifecycle',HELPERS/'staged-protected-lifecycle.py',approval['helpers']['staged-protected-lifecycle.py'])
 require(manifest()==approval and lifecycle.dynamic.custody is lifecycle.custody)
 return lifecycle

def load_receiver(approval):
 require(digest(RECEIVER)==approval['receiverDigest'])
 loader=importlib.machinery.SourceFileLoader('installed_verified_receiver',str(RECEIVER));spec=importlib.util.spec_from_loader(loader.name,loader);m=importlib.util.module_from_spec(spec);sys.modules[loader.name]=m;loader.exec_module(m)
 require(digest(RECEIVER)==approval['receiverDigest'] and m.ROOT==Path('/opt/tradeastra'));return m

def main():
 require(os.geteuid()==os.getuid()==os.getegid()==os.getgid()==0 and Path(__file__).resolve(strict=True)==SUPERVISOR and len(sys.argv)==1)
 v=manifest();verify_unit(v);lifecycle=load_shared_lifecycle(v);dynamic=lifecycle.dynamic;receiver=load_receiver(v)
 owner=dynamic.control.RootControlServer(v['socketGid'],v['dispatcherDigest']);stop=threading.Event();publications=None;operational=None;controller=None;connection=None
 def terminate(*_):
  stop.set()
  for value in (publications,operational,getattr(controller,'publications',None),getattr(controller,'operational',None)):
   if value is not None:value.stop.set()
  if connection is not None:
   try:connection.shutdown(socket.SHUT_RDWR)
   except OSError:pass
 signal.signal(signal.SIGTERM,terminate);signal.signal(signal.SIGINT,terminate)
 try:
  next_check=time.monotonic()
  while not stop.is_set():
   if time.monotonic()>=next_check:require(manifest()==v);next_check=time.monotonic()+5
   if publications is not None:require(not publications.failed.is_set());require(operational is None or operational.thread is not None and operational.thread.is_alive())
   try:conn,authority=owner.accept_once()
   except TimeoutError:continue
   except dynamic.control.DeniedRequest:continue
   connection=conn
   try:require(not stop.is_set() and manifest()==v)
   except Exception:
    authority.close();conn.close();raise
   marker=Path('/opt/tradeastra/.split-owner');first_path=receiver.FIRST_ADOPTION_APPROVAL
   if publications is None and not marker.exists() and not marker.is_symlink() and (first_path.exists() or first_path.is_symlink()):
    controller=None
    try:
     controller=FirstRootController(v,lifecycle,receiver,owner,authority,conn,stop)
     publications,operational=controller.run()
    except Exception:
     if controller is not None:controller.fail_closed()
     owner.check()
    finally:authority.close();conn.close();controller=None;connection=None
   elif publications is not None and operational is not None:
    controller=None
    try:
     controller=SlotRootController(v,lifecycle,receiver,authority,conn,publications,operational,stop)
     operational=controller.run()
    except Exception:
     if controller is not None:operational=controller.fail_closed()
     owner.check()
    finally:authority.close();conn.close();controller=None;connection=None
   else:
    # Held state or no qualified physical owner: no implicit recovery,
    # predecessor restart, successor or fabricated active response.
    try:owner.reply_staged_only(conn,authority)
    except Exception:owner.check()
    finally:connection=None
 finally:
  try:
   if operational is not None:operational.close()
  finally:
   try:
    if publications is not None:publications.close()
   finally:owner.close()
if __name__=='__main__':
 sys.dont_write_bytecode=True
 try:main()
 except Exception:sys.exit('installed-root-control-unavailable')
