"""Disposable namespace probe; exact mode, root-owned lock only, no host operations."""
import os,sys,fcntl,socket,struct,stat
from pathlib import Path
base=Path('/run/b29-namespace');lock=base/'owner.lock';peer=base/'peer.sock'
assert os.environ.get('B29_NAMESPACE_DISPOSABLE')=='1' and Path('/.dockerenv').exists() and os.geteuid()==0
assert os.listdir('/sys/class/net')==['lo'] and len(Path('/proc/net/route').read_text().splitlines())==1
mode=sys.argv[1];roles={'kernel':(2101,2103),'api':(2102,2103),'paper':(2105,2104)}
def open_lock():
 fd=os.open(lock,os.O_RDWR|os.O_NOFOLLOW);s=os.fstat(fd)
 assert stat.S_ISREG(s.st_mode) and s.st_uid==s.st_gid==0 and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1
 return fd
if mode=='init':
 assert len(sys.argv)==2;os.chown(base,0,0);base.chmod(0o755);fd=os.open(lock,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o600);os.close(fd)
elif mode in roles:
 assert len(sys.argv)==2 and os.getpid()>1;uid,gid=roles[mode]
 if mode=='kernel':
  fd=open_lock();fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
  if fd!=7:os.dup2(fd,7,inheritable=True);os.close(fd)
  os.set_inheritable(7,True)
 password=os.environ['B29_FIXTURE_ROLE_PASSWORD'];assert len(password)==64 and all(c in '0123456789abcdef' for c in password)
 os.setgroups([]);os.setgid(gid);os.setuid(uid);os.umask(0o077)
 os.execve('/usr/local/bin/node',['/usr/local/bin/node','/fixture/service.mjs',mode],{'PATH':'/usr/local/bin:/usr/bin:/bin','B29_NAMESPACE_DISPOSABLE':'1','B29_FIXTURE_ROLE_PASSWORD':password})
elif mode=='peer':
 assert len(sys.argv)==3 and int(sys.argv[2])>1
 with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as server:
  server.settimeout(10);server.bind(str(peer));os.chown(peer,0,2103);peer.chmod(0o660);server.listen(1)
  try:
   conn,_=server.accept()
   with conn:
    conn.settimeout(3);pid,uid,gid=struct.unpack('3i',conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
    assert (pid,uid,gid)==(int(sys.argv[2]),2101,2103)
    data=b''
    while len(data)<7:
     part=conn.recv(7-len(data));assert part;data+=part
    assert data==b'kernel\n';conn.sendall(b'ack\n')
  finally:peer.unlink()
 print('topology-peer-verified')
elif mode=='lock-free':
 assert len(sys.argv)==2;fd=open_lock();fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB);os.close(fd);print('topology-lock-free')
else:raise RuntimeError('unsupported disposable namespace fixture mode')
