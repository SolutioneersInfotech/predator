#!/usr/bin/python3 -I
"""Uninstalled fixed root receiver child. Never accepts a production
activation receipt; only exact protected staging control acknowledgement."""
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

def load_receiver(approval):
 require(digest(RECEIVER)==approval['receiverDigest'])
 loader=importlib.machinery.SourceFileLoader('installed_verified_receiver',str(RECEIVER));spec=importlib.util.spec_from_loader(loader.name,loader);m=importlib.util.module_from_spec(spec);sys.modules[loader.name]=m;loader.exec_module(m)
 require(digest(RECEIVER)==approval['receiverDigest'] and m.ROOT==Path('/opt/tradeastra'));return m

def main():
 require(os.geteuid()==os.getuid()==os.getegid()==os.getgid()==0 and Path(__file__).resolve(strict=True)==DISPATCHER and len(sys.argv)==5)
 sha,archive,fd_raw,nonce=sys.argv[1:];require(hexv(sha,40) and hexv(archive,64) and hexv(nonce,64) and fd_raw.isdecimal() and 3<=int(fd_raw)<=1024)
 os.umask(0o077);v=manifest();control=load('installed_dispatcher_control',HELPERS/'staged-root-control-channel.py',v['helpers']['staged-root-control-channel.py'])
 fd=int(fd_raw);receiver=os.getppid();identity=control.verify_held_flock(fd,control.RELEASE_LOCK)
 request={'release':sha,'archiveDigest':archive,'approvalDigest':nonce}
 proof,s=control.approval_for(request,receiver,identity,control.NONCES);control.verify_global_receiver_lock(identity,receiver)
 control_request={'revision':'b29-root-slot-control.1',**request}
 receiver_module=load_receiver(v)
 marker=Path('/opt/tradeastra/.split-owner')
 first_path=receiver_module.FIRST_ADOPTION_APPROVAL
 if not marker.exists() and not marker.is_symlink() and (first_path.exists() or first_path.is_symlink()):
  approval=receiver_module.first_adoption_approval(sha,archive,nonce);require(approval['dispatcherDigest']==v['dispatcherDigest'])
  lifecycle=load('installed_first_dispatch_lifecycle',HELPERS/'staged-protected-lifecycle.py',v['helpers']['staged-protected-lifecycle.py'])
  first=load('installed_first_dispatch_controller',HELPERS/'installed-first-adoption.py',v['helpers']['installed-first-adoption.py'])
  require(manifest()==v);pre=first.SignedPreSplit(request,fd,control,lifecycle,receiver_module,approval)
  result=control.send_first_adoption(control_request,fd,pre.prepare,pre.finalize_admission)
  current,current_stamp=control.approval_for(request,receiver,identity,control.NONCES)
  require(current==proof and current_stamp==s and control.verify_held_flock(fd,control.RELEASE_LOCK)==identity and manifest()==v and receiver_module.split_owner_record()==result)
  pre.mark_success(result);print('activated '+sha);return
 require(marker.exists() and not marker.is_symlink())
 previous=receiver_module.split_owner_record()
 first=load('installed_slot_dispatch_drain',HELPERS/'installed-first-adoption.py',v['helpers']['installed-first-adoption.py']);legacy=first.load_legacy(v['legacyHelperDigest'])
 require(legacy.drain_state()=='open')
 def verify_drain(marker_digest):
  current,current_stamp=control.approval_for(request,receiver,identity,control.NONCES)
  require(current==proof and current_stamp==s and control.verify_held_flock(fd,control.RELEASE_LOCK)==identity and manifest()==v)
  record,_=control.read_protected(marker,32768);require(hashlib.sha256(control.wire(record)).hexdigest()==marker_digest and record['request']==request and record['prior']==previous and record['kind']=='api-slot' and record['state']=='replacing' and record['phase']=='target-health-verified')
  require(legacy.drain_state()=='open' and not any((marker.parent/name).exists() or (marker.parent/name).is_symlink() for name in ('maintenance.hold','.recovery','.rolling','.spot-config')))
 active_digest=control.send_slot_release(control_request,fd,verify_drain)
 current,current_stamp=control.approval_for(request,receiver,identity,control.NONCES);after=receiver_module.split_owner_record()
 require(current==proof and current_stamp==s and control.verify_held_flock(fd,control.RELEASE_LOCK)==identity and manifest()==v and hashlib.sha256(control.wire(after)).hexdigest()==active_digest and after['kernel']==previous['kernel'] and after['paper']==previous['paper'] and after['api']['release']==sha and after['api']['slot']!=previous['api']['slot'] and legacy.drain_state()=='open')
 legacy.mark_success(Path('/opt/tradeastra')/sha);print('activated '+sha)
if __name__=='__main__':
 sys.dont_write_bytecode=True
 try:main()
 except Exception:sys.exit('split-dispatch-staged-only-or-unqualified')
