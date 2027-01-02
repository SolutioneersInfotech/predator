#!/usr/bin/python3 -I
"""Uninstalled fixed root receiver child. Never accepts a production
activation receipt; only exact protected staging control acknowledgement."""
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

def load_receiver(approval):
 require(digest(RECEIVER)==approval['receiverDigest'])
 loader=importlib.machinery.SourceFileLoader('installed_verified_receiver',str(RECEIVER));spec=importlib.util.spec_from_loader(loader.name,loader);m=importlib.util.module_from_spec(spec);sys.modules[loader.name]=m;loader.exec_module(m)
 require(digest(RECEIVER)==approval['receiverDigest'] and m.ROOT==Path('/opt/tradeastra'));return m

def main():
 require(os.geteuid()==os.getuid()==os.getegid()==os.getgid()==0 and Path(__file__).resolve(strict=True)==DISPATCHER and len(sys.argv)==5)
 sha,archive,fd_raw,nonce=sys.argv[1:];require(hexv(sha,40) and hexv(archive,64) and hexv(nonce,64) and fd_raw.isdecimal() and 3<=int(fd_raw)<=1024)
 v=manifest();control=load('installed_dispatcher_control',HELPERS/'staged-root-control-channel.py',v['helpers']['staged-root-control-channel.py'])
 fd=int(fd_raw);receiver=os.getppid();identity=control.verify_held_flock(fd,control.RELEASE_LOCK)
 request={'release':sha,'archiveDigest':archive,'approvalDigest':nonce}
 proof,s=control.approval_for(request,receiver,identity,control.NONCES);control.verify_global_receiver_lock(identity,receiver)
 result=control.send_request(control.CONTROL/control.SOCKET_NAME,{'revision':'b29-root-slot-control.1',**request},fd)
 current,current_stamp=control.approval_for(request,receiver,identity,control.NONCES)
 require(result=={'revision':'b29-root-slot-response.1','status':'staged_only'} and current==proof and current_stamp==s and control.verify_held_flock(fd,control.RELEASE_LOCK)==identity)
 # No old legacy or fabricated active receipt. The current controller
 # intentionally cannot convert staged-only to success.
 raise Refused()
if __name__=='__main__':
 sys.dont_write_bytecode=True
 try:main()
 except Exception:sys.exit('split-dispatch-staged-only-or-unqualified')
