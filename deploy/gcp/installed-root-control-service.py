#!/usr/bin/python3 -I
"""Uninstalled root control endpoint and independent owner publication
composition. Actual signed first-adoption and production health controller
remain unqualified, so this endpoint can only return staged_only. No
service/credential/role provisioning or venue operations here.
"""
import os,sys,stat,re,json,hashlib,importlib.util,importlib.machinery
from pathlib import Path
HELPERS=Path('/usr/local/lib/tradeastra/split');MANIFEST=Path('/etc/tradeastra/split/supervisor.control.json')
RECEIVER=Path('/usr/local/sbin/tradeastra-release');DISPATCHER=Path('/usr/local/libexec/tradeastra-split-release');SUPERVISOR=HELPERS/'installed-root-control-service.py'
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
 require(json.dumps(v,sort_keys=True,separators=(',',':')).encode()==data and exact(v,('revision','socketGid','receiverDigest','dispatcherDigest','supervisorDigest','unitFragmentDigest','approvedCaps','helpers')) and v['revision']=='b29-root-control-install.1')
 require(type(v['socketGid']) is int and v['socketGid']>=1000 and all(hexv(v[k],64) for k in ('dispatcherDigest','supervisorDigest','unitFragmentDigest')) and hexv(v['approvedCaps'],16))
 names=('staged-root-control-channel.py','staged-root-slot-supervisor.py','kernel-host-custody.py','staged-api-replacement.py','split-privilege-plan.py','staged-unit-independence.py','installed-split-bootstrap.py','staged-protected-lifecycle.py')
 require(exact(v['helpers'],names) and all(hexv(v['helpers'][name],64) and digest(HELPERS/name)==v['helpers'][name] for name in names))
 require(digest(RECEIVER)==v['receiverDigest'] and digest(DISPATCHER)==v['dispatcherDigest'] and digest(SUPERVISOR)==v['supervisorDigest']);return v
def load(name,path,expected):
 require(digest(path)==expected);spec=importlib.util.spec_from_file_location(name,path);m=importlib.util.module_from_spec(spec);sys.modules[name]=m;spec.loader.exec_module(m);require(digest(path)==expected);return m

import signal,threading,subprocess,time,copy
def verify_unit(v):
 unit='tradeastra-split-supervisor.service';fragment=Path('/etc/systemd/system')/unit
 require(digest(fragment)==v['unitFragmentDigest'])
 keys=('Id','LoadState','ActiveState','SubState','MainPID','ControlGroup','FragmentPath','DropInPaths','NeedDaemonReload','User','Group','Restart','KillMode','SendSIGKILL','NoNewPrivileges')
 r=subprocess.run(['/usr/bin/systemctl','show','--no-pager',*['--property='+k for k in keys],unit],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
 require(r.returncode==0 and len(r.stdout)<=8192);fields={}
 for line in r.stdout.splitlines():
  k,sep,x=line.partition('=');require(sep=='=' and k in keys and k not in fields);fields[k]=x
 require(set(fields)==set(keys) and fields['Id']==unit and fields['LoadState']=='loaded' and fields['ActiveState'] in ('activating','active') and fields['SubState'] in ('start','running') and
  fields['MainPID']==str(os.getpid()) and fields['ControlGroup']=='/system.slice/'+unit and fields['FragmentPath']==str(fragment) and fields['DropInPaths']=='' and fields['NeedDaemonReload']=='no' and
  fields['User']==fields['Group']=='root' and fields['Restart']=='no' and fields['KillMode']=='control-group' and fields['SendSIGKILL']=='no' and fields['NoNewPrivileges']=='yes')
 require(Path('/proc/self/cgroup').read_text().splitlines()==['0::/system.slice/'+unit])
 status={}
 for line in Path('/proc/self/status').read_text().splitlines():
  k,_,val=line.partition(':')
  if k in ('CapEff','CapPrm','CapInh','NoNewPrivs'):status[k]=val.strip()
 require(status=={'CapEff':v['approvedCaps'],'CapPrm':v['approvedCaps'],'CapInh':'0000000000000000','NoNewPrivs':'1'})
# The legacy public armed bit is configuration, not proof of execution. This
# strict response prediction is also used by the owned synthetic HTTP test.
def qualify_local_health_response(status,content_type,raw,armed):
 require(type(armed) is bool and status==200 and content_type.split(';',1)[0]=='application/json' and len(raw)<=8192)
 v=json.loads(raw.decode('utf8'))
 require(exact(v,('status','execution','capabilities','scope','databaseRoles','privateTransport','live','productionActivated','executionHealth')))
 require(v['status']=='ready' and v['execution']==('PAPER and Delta India TESTNET' if armed else 'synthetic PAPER only') and
  v['scope']=='staged_api' and v['databaseRoles']=='verified' and v['privateTransport']=='peer_tls_pinned' and v['live'] is False and v['productionActivated'] is False and v['executionHealth']=='unverified')
 cap=v['capabilities']
 require(exact(cap,('paper','backtest','testnet')) and cap['paper'] is True and cap['backtest'] is True and
  exact(cap['testnet'],('configured','armed','environment')) and cap['testnet']['configured'] is True and cap['testnet']['armed'] is armed and cap['testnet']['environment']=='india-testnet')

def check_installed_loopback(armed):
 # Fixed existing local API origin; curl enforces an absolute wall deadline
 # and body cap, not per-read socket timeouts. No redirect or provider.
 for path in ('/health','/api/v1/session'):
  result=subprocess.run(['/usr/bin/curl','--silent','--show-error','--max-time','2','--max-filesize','8192',
    '-H','Host: tradeastra.solutioneers.in','-H','X-Forwarded-Proto: https','-H','Accept: application/json',
    '--write-out','\\n%{http_code}\\n%{content_type}\\n%header{cache-control}', 'http://127.0.0.1:3000'+path],
    stdin=subprocess.DEVNULL,capture_output=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
  require(result.returncode==0 and len(result.stdout)<=8448)
  raw,code,kind,cache=result.stdout.rsplit(b'\n',3);require(len(raw)<=8192 and code in (b'200',b'401') and kind.split(b';',1)[0]==b'application/json')
  if path=='/health':qualify_local_health_response(int(code),kind.decode('ascii'),raw,armed)
  else:
   require(code==b'401' and b'no-store' in [v.strip().lower() for v in cache.split(b',')])
   value=json.loads(raw.decode('utf8'));require(type(value) is dict and value.get('code')=='unauthorized' and value.get('status')==401)

def validate_paper_scan_record(record,pid,invocation,boot,now):
 require(type(record) is dict and record.get('_PID')==str(pid) and record.get('_SYSTEMD_INVOCATION_ID')==invocation and record.get('_BOOT_ID')==boot and hexv(boot,32))
 message=record.get('MESSAGE');logged=record.get('__MONOTONIC_TIMESTAMP')
 require(type(message) is str and type(logged) is str and re.fullmatch('[1-9][0-9]{0,16}',logged) is not None and type(now) is int)
 match=re.fullmatch('tradeastra_split_paper_scan ([1-9][0-9]{0,15})',message);require(match is not None)
 stamp=int(match.group(1));log_ms=int(logged)//1000
 require(0<stamp<=log_ms<=now and now-stamp<10000)
 return stamp

def current_paper_scan(pid,invocation):
 boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip().replace('-','')
 result=subprocess.run(['/usr/bin/journalctl','--no-pager','-o','json','--output-fields=MESSAGE,_PID,_SYSTEMD_INVOCATION_ID,_BOOT_ID,__MONOTONIC_TIMESTAMP','_PID='+str(pid),'_SYSTEMD_INVOCATION_ID='+invocation,
  '--grep=^tradeastra_split_paper_scan [1-9][0-9]*'+chr(36),'-n','1'],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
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
  require(self.scan._busy.acquire(timeout=1))
  try:
   self.scan._check_listener();self.scan._authority();require(self.scan.last_wire is not None and self.scan.publication.current is not None)
   self.scan.publication._same_target();self.dynamic.verify_retained_scan_receipt(self.scan.expected,self.measured,self.scan.window,self.scan.last_wire)
  finally:self.scan._busy.release()
  self.dynamic.custody._verify_current_physical_kernel(self.scan.expected,self.measured)
 def verify_roles_local_health(self,selectors,expected,paper_pin,release,digest):
  require(exact(selectors,('kernel','paper','api-a')) and self.scan.expected==expected and expected['api']['cgroup']=='/system.slice/tradeastra-split-api-a.service')
  roles=(('kernel',expected['kernel']),('paper',paper_pin),('api-a',expected['api']))
  self._scan_current()
  before=[self._local_role(slot,selectors[slot],pin) for slot,pin in roles]
  require(before[0][1]==before[1][1]==before[2][1]==release and before[0][2]==before[1][2]==before[2][2]==digest and before[0][4]==before[1][4]==before[2][4])
  armed=before[0][4]['testnet']['requestedArmed'];require(armed is True)
  self._scan_current();current_paper_scan(paper_pin['pid'],before[1][0]);check_installed_loopback(armed)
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
 v=manifest();verify_unit(v)
 lifecycle=load_shared_lifecycle(v);dynamic=lifecycle.dynamic
 owner=dynamic.control.RootControlServer(v['socketGid'],v['dispatcherDigest']);stop=threading.Event()
 signal.signal(signal.SIGTERM,lambda *_:stop.set());signal.signal(signal.SIGINT,lambda *_:stop.set())
 try:
  next_check=time.monotonic()
  while not stop.is_set():
   if time.monotonic()>=next_check:require(manifest()==v);next_check=time.monotonic()+5
   try:conn,authority=owner.accept_once()
   except TimeoutError:continue
   except dynamic.control.DeniedRequest:continue
   # A fully qualified, protected lifecycle controller must own any future
   # role action and actual owner publications. This source-only endpoint
   # never admits a first adoption or reports an activated release.
   try:require(manifest()==v)
   except Exception:
    authority.close();conn.close();raise
   try:owner.reply_staged_only(conn,authority)
   except Exception:owner.check()
 finally:owner.close()
if __name__=='__main__':
 sys.dont_write_bytecode=True
 try:main()
 except Exception:sys.exit('installed-root-control-unavailable')
