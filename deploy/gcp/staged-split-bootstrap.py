"""Staged root bootstrap for exact role-specific immutable release selection.
Executable in the owned hosted disposable fixture ONLY. The installed-host
branch remains closed until separate protected first-adoption/effective-unit
review. This is not a service installer, release gate bypass or activation.
"""
import os,sys,stat,fcntl,json,re,hashlib,subprocess
from pathlib import Path
ROOT=Path('/opt/tradeastra');NODE=Path('/usr/local/bin/node');CLOSURE=Path('/fixture/kernel-closure.mjs')
SELECTOR=Path('/fixture/selection.json');PROFILE=Path('/fixture/profile.json');LOCK=ROOT/'.kernel-owner.lock'
ROLES={'kernel':(2101,2103),'api':(2102,2103),'paper':(2105,2104)}
def require(ok):
 if not ok:raise RuntimeError('Staged bootstrap unavailable')
def exact(v,keys):return type(v) is dict and set(v)==set(keys)
def hex_value(value,n):return type(value) is str and re.fullmatch('[a-f0-9]{'+str(n)+'}',value) is not None
def strict_pairs(pairs):
 require(len({k for k,_ in pairs})==len(pairs));return dict(pairs)
def same(a,b):return (a.st_dev,a.st_ino,a.st_size,a.st_uid,a.st_gid,a.st_mode,a.st_mtime_ns,a.st_ctime_ns)==(b.st_dev,b.st_ino,b.st_size,b.st_uid,b.st_gid,b.st_mode,b.st_mtime_ns,b.st_ctime_ns)
def protected_json(path,limit):
 parent=path.parent.lstat();require(stat.S_ISDIR(parent.st_mode) and parent.st_uid==0 and not parent.st_mode&0o7022 and path.resolve(strict=True)==path)
 before=path.lstat();require(stat.S_ISREG(before.st_mode) and before.st_uid==before.st_gid==0 and stat.S_IMODE(before.st_mode)==0o400 and before.st_nlink==1 and 0<before.st_size<=limit)
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
 try:
  after=os.fstat(fd);require(same(before,after))
  data=bytearray()
  while len(data)<after.st_size:
   chunk=os.read(fd,min(65536,after.st_size-len(data)));require(bool(chunk));data.extend(chunk)
  require(same(before,os.fstat(fd)) and same(before,path.lstat()))
  os.lseek(fd,0,os.SEEK_SET)
  return json.loads(data.decode('utf8'),object_pairs_hook=strict_pairs),fd
 except Exception:os.close(fd);raise
def regular_digest(path,owner=None):
 before=path.lstat();require(stat.S_ISREG(before.st_mode) and before.st_nlink==1 and not before.st_mode&0o7022 and 0<before.st_size<256*1024*1024)
 if owner is not None:require(before.st_uid==owner)
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
 try:
  after=os.fstat(fd);require((after.st_dev,after.st_ino,after.st_size)==(before.st_dev,before.st_ino,before.st_size))
  h=hashlib.sha256();size=0
  while True:
   chunk=os.read(fd,65536)
   if not chunk:break
   size+=len(chunk);require(size<=before.st_size);h.update(chunk)
  last=os.fstat(fd);require(size==before.st_size and same(before,last) and same(before,path.lstat()))
  return h.hexdigest()
 finally:os.close(fd)
def prepare(role):
 require(role in ROLES);selection,sfd=protected_json(SELECTOR,8192)
 os.close(sfd)
 require(exact(selection,('revision','mode','role','uid','gid','release','closureDigest','nodeDigest','entrypointDigest','closureHelperDigest')))
 require(selection['revision']=='b29-role-selector.1' and selection['mode']=='owned_disposable_only' and selection['role']==role and (selection['uid'],selection['gid'])==ROLES[role])
 require(hex_value(selection['release'],40) and all(hex_value(selection[k],64) for k in ('closureDigest','nodeDigest','entrypointDigest','closureHelperDigest')))
 # Never resolve or even read ROOT/current. The only path is exact approved SHA.
 physical=ROOT/selection['release'];require(physical.resolve(strict=True)==physical)
 for path in (Path('/'),Path('/opt'),ROOT,physical):
  s=path.lstat();require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o7022)
 entry=physical/'dist/runtime/b29-host-composition-service.mjs'
 require(regular_digest(NODE,0)==selection['nodeDigest'] and regular_digest(entry,0)==selection['entrypointDigest'])
 require(regular_digest(CLOSURE)==selection['closureHelperDigest'])
 # Independent exact full artifact measurement with fixed trusted helper;
 # not a self-claimed package digest. No provider/network or child activation.
 js='import {measureKernelArtifact} from "/fixture/kernel-closure.mjs";let p=process.argv[1],r=process.argv[2];console.log(JSON.stringify(measureKernelArtifact(p,r,0)));'
 measured=subprocess.run([str(NODE),'--max-old-space-size=128','--input-type=module','-e',js,str(physical),selection['release']],
  cwd='/',env={'PATH':'/usr/local/bin:/usr/bin:/bin'},capture_output=True,text=True,timeout=90)
 require(measured.returncode==0 and len(measured.stdout)<=2048)
 artifact=json.loads(measured.stdout);require(artifact['release']==selection['release'] and artifact['digest']==selection['closureDigest'])
 config,fd=protected_json(PROFILE,131072)
 try:
  require(exact(config,('profile','expected','release','closureDigest','peer') if role!='paper' else ('profile','expected','release','closureDigest','kernelOwner')))
  require(config['release']==selection['release'] and config['closureDigest']==selection['closureDigest'] and config['profile']['uid']==selection['uid'])
  matches=[s for s in config['expected']['services'] if s['service']==role]
  require(len(matches)==1 and matches[0]['configuredUid']==selection['uid'])
  return selection,physical,entry,fd
 except Exception:os.close(fd);raise
def main():
 # No production or ordinary local invocation can use the fixture selector.
 # Actual fixed /etc/tradeastra/split maps, independently rooted launcher,
 # effective loaded unit properties and first-adoption admission remain
 # uninstalled/unapproved. No ambient flag activates them here.
 require(os.environ.get('B29_HOSTED_COMPOSITION_DISPOSABLE')=='1' and Path('/.dockerenv').exists() and os.geteuid()==0 and os.getpid()>1)
 require(os.listdir('/sys/class/net')==['lo'] and len(Path('/proc/net/route').read_text().splitlines())==1)
 require(len(sys.argv) in (2,3) and (len(sys.argv)==2 or sys.argv[2]=='verify'))
 role=sys.argv[1];selection,physical,entry,fd=prepare(role)
 if len(sys.argv)==3:
  os.close(fd);print(json.dumps({'role':role,'release':selection['release'],'closureDigest':selection['closureDigest']}));return
 if fd!=9:os.dup2(fd,9,inheritable=True);os.close(fd)
 os.set_inheritable(9,True)
 if role=='kernel':
  # Same PID acquires actual root lock; no parent/systemd duplicate open
  # description, no forced takeover, no unlink/recreate.
  fd=os.open(LOCK,os.O_RDONLY|os.O_NOFOLLOW);s=os.fstat(fd)
  require(stat.S_ISREG(s.st_mode) and s.st_uid==s.st_gid==0 and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1)
  fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
  if fd!=7:os.dup2(fd,7,inheritable=True);os.close(fd)
  os.set_inheritable(7,True)
 uid,gid=ROLES[role];os.chdir(physical);os.setgroups([]);os.setgid(gid);os.setuid(uid);os.umask(0o077)
 os.execve(str(NODE),[str(NODE),'--max-old-space-size=160','--v8-pool-size=2',str(entry),role],
  {'PATH':'/usr/local/bin:/usr/bin:/bin','B29_HOSTED_COMPOSITION_DISPOSABLE':'1','UV_THREADPOOL_SIZE':'2'})
if __name__=='__main__':
 try:main()
 except Exception:
  print('staged-bootstrap-refused',file=sys.stderr);sys.exit(1)
