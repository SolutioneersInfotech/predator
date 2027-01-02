"""Trusted root fixture launcher only. No actual service install or host paths."""
import os,sys,stat,fcntl,json
from pathlib import Path
assert os.environ.get('B29_HOSTED_COMPOSITION_DISPOSABLE')=='1' and Path('/.dockerenv').exists() and os.geteuid()==0
assert os.listdir('/sys/class/net')==['lo'] and len(Path('/proc/net/route').read_text().splitlines())==1
root=Path('/opt/tradeastra');control=Path('/run/tradeastra-control');paper=Path('/run/tradeastra-kernel-readiness')
lock=root/'.kernel-owner.lock'
mode=sys.argv[1];roles={'kernel':(2101,2103),'api':(2102,2103),'paper':(2105,2104)}
def directory(path,uid,gid,mode):
 path.mkdir(parents=True,exist_ok=True);os.chown(path,uid,gid);path.chmod(mode)
if mode=='init':
 assert len(sys.argv)==2;directory(root,0,0,0o755);directory(control,0,2103,0o750);directory(control/'sockets',2101,2103,0o750);directory(paper,0,2104,0o750)
 fd=os.open(lock,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600);os.close(fd)
elif mode in roles:
 assert len(sys.argv)==3 and os.getpid()>1;release=sys.argv[2];assert len(release)==40 and all(c in '0123456789abcdef' for c in release)
 path=root/release;st=path.lstat();assert stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o7022
 fd=os.open('/fixture/profile.json',os.O_RDONLY|os.O_NOFOLLOW);s=os.fstat(fd)
 assert stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_gid==0 and stat.S_IMODE(s.st_mode)==0o400 and s.st_size<=131072
 if fd!=9:os.dup2(fd,9,inheritable=True);os.close(fd)
 os.set_inheritable(9,True)
 if mode=='kernel':
  fd=os.open(lock,os.O_RDWR|os.O_NOFOLLOW);s=os.fstat(fd)
  assert stat.S_ISREG(s.st_mode) and s.st_uid==s.st_gid==0 and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1
  fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
  if fd!=7:os.dup2(fd,7,inheritable=True);os.close(fd)
  os.set_inheritable(7,True)
 uid,gid=roles[mode];os.chdir(path);os.setgroups([]);os.setgid(gid);os.setuid(uid);os.umask(0o077)
 os.execve('/usr/local/bin/node',['/usr/local/bin/node','--max-old-space-size=160','--v8-pool-size=2',str(path/'dist/runtime/b29-host-composition-service.mjs'),mode],
  {'PATH':'/usr/local/bin:/usr/bin:/bin','B29_HOSTED_COMPOSITION_DISPOSABLE':'1','UV_THREADPOOL_SIZE':'2'})
else:raise RuntimeError('unknown disposable composition mode')
