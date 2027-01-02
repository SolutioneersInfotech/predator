#!/usr/bin/python3 -I
"""Uninstalled root control endpoint and independent owner publication
composition. Actual signed first-adoption and production health controller
remain unqualified, so this endpoint can only return staged_only. No
service/credential/role provisioning or venue operations here.
"""
import os,sys,stat,re,json,hashlib,importlib.util
from pathlib import Path
HELPERS=Path('/usr/local/lib/tradeastra/split');MANIFEST=Path('/etc/tradeastra/split/supervisor.control.json')
DISPATCHER=Path('/usr/local/libexec/tradeastra-split-release');SUPERVISOR=HELPERS/'installed-root-control-service.py'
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
 require(json.dumps(v,sort_keys=True,separators=(',',':')).encode()==data and exact(v,('revision','socketGid','dispatcherDigest','supervisorDigest','unitFragmentDigest','approvedCaps','helpers')) and v['revision']=='b29-root-control-install.1')
 require(type(v['socketGid']) is int and v['socketGid']>=1000 and all(hexv(v[k],64) for k in ('dispatcherDigest','supervisorDigest','unitFragmentDigest')) and hexv(v['approvedCaps'],16))
 names=('staged-root-control-channel.py','staged-root-slot-supervisor.py','kernel-host-custody.py','staged-api-replacement.py','split-privilege-plan.py','staged-unit-independence.py','installed-split-bootstrap.py')
 require(exact(v['helpers'],names) and all(hexv(v['helpers'][name],64) and digest(HELPERS/name)==v['helpers'][name] for name in names))
 require(digest(DISPATCHER)==v['dispatcherDigest'] and digest(SUPERVISOR)==v['supervisorDigest']);return v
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
class InstalledOwnerPublications:
 """Actual independent physical publisher and scanner composition. A future
 root lifecycle owner can bind a genuinely captured kernel, then exact
 closed initial API pin. No claims from PIDs alone or owner election.
 """
 def __init__(self,dynamic,expected,measured,paper_gid):
  require(os.geteuid()==0);self.dynamic=dynamic;self.expected=copy.deepcopy(expected);self.measured=copy.deepcopy(measured);self.paper_gid=paper_gid;self.stop=threading.Event();self.failed=threading.Event();self.physical=None;self.scan=None;self.admission=None;self.threads=[]
  dynamic.custody._verify_current_physical_kernel(expected,measured)
 def _loop(self,publisher):
  while not self.stop.is_set():
   try:publisher.refresh_once()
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
  self.admission.admit_initial(claimed_dispatch,self.scan,self.expected,self.measured,approval,api_measured)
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
def main():
 require(os.geteuid()==os.getuid()==os.getegid()==os.getgid()==0 and Path(__file__).resolve(strict=True)==SUPERVISOR and len(sys.argv)==1)
 v=manifest();verify_unit(v)
 dynamic=load('installed_control_dynamic',HELPERS/'staged-root-slot-supervisor.py',v['helpers']['staged-root-slot-supervisor.py'])
 owner=dynamic.control.RootControlServer(v['socketGid'],v['dispatcherDigest']);stop=threading.Event()
 signal.signal(signal.SIGTERM,lambda *_:stop.set());signal.signal(signal.SIGINT,lambda *_:stop.set())
 try:
  while not stop.is_set():
   try:conn,authority=owner.accept_once()
   except TimeoutError:continue
   except Exception:continue
   # A fully qualified, protected lifecycle controller must own any future
   # role action and actual owner publications. This source-only endpoint
   # never admits a first adoption or reports an activated release.
   try:owner.reply_staged_only(conn,authority)
   except Exception:pass
 finally:owner.close()
if __name__=='__main__':
 sys.dont_write_bytecode=True
 try:main()
 except Exception:sys.exit('installed-root-control-unavailable')
