"""Source-only root dispatcher control channel. Fixed root-local UDS with
one signed-receiver-bound inherited flock SCM_RIGHTS, no generic commands or
active release receipt. No service installation/activation path.
"""
import os,sys,socket,struct,array,fcntl,stat,json,re,time,hashlib,subprocess
from pathlib import Path
CONTROL=Path('/run/tradeastra-control');SOCKET_NAME='root-slot-control.sock'
NONCES=Path('/var/lib/tradeastra-cd');RELEASE_LOCK=Path('/run/tradeastra-release.lock')
DISPATCHER=Path('/usr/local/libexec/tradeastra-split-release')
class UnqualifiedControl(Exception):pass
class DeniedRequest(UnqualifiedControl):pass
def require(ok):
 if not ok:raise UnqualifiedControl()
def hexv(v,n):return type(v) is str and re.fullmatch('[a-f0-9]{'+str(n)+'}',v) is not None
def exact(v,keys):return type(v) is dict and set(v)==set(keys)
def wire(v):return json.dumps(v,sort_keys=True,separators=(',',':')).encode()
def stamp(s):return s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns
def same_inode(s):return s.st_dev,s.st_ino
def safe_root_dir(path,mode=None,gid=None,fixture=False):
 require(path.is_absolute() and path.resolve(strict=True)==path);s=path.lstat()
 require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o7022 and (mode is None or stat.S_IMODE(s.st_mode)==mode) and (gid is None or s.st_gid==gid))
 if not fixture:
  for p in path.parents:
   st=p.lstat();require(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o7022)
 return s
def read_protected(path,limit=2048):
 # Fixed known caller directory, exact root-owned I/O only.
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
 try:
  s=os.fstat(fd);require(stat.S_ISREG(s.st_mode) and s.st_uid==s.st_gid==0 and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1 and 0<s.st_size<=limit and stamp(s)==stamp(path.lstat()))
  data=os.read(fd,limit+1);require(len(data)==s.st_size and stamp(s)==stamp(os.fstat(fd))==stamp(path.lstat()))
  value=json.loads(data.decode('utf8'));require(type(value) is dict and wire(value)==data);return value,stamp(s)
 finally:os.close(fd)
def process(pid):
 require(type(pid) is int and pid>1);base=Path('/proc')/str(pid)
 raw=(base/'stat').read_text();prefix,sep,rest=raw.rpartition(')');require(sep and prefix.startswith(str(pid)+' ('))
 fields=rest.split();require(len(fields)>19 and fields[1].isdecimal() and fields[19].isdecimal())
 status={}
 for line in (base/'status').read_text().splitlines():
  key,_,val=line.partition(':')
  if key in ('Uid','Gid'):status[key]=tuple(map(int,val.split()))
 require(status=={'Uid':(0,0,0,0),'Gid':(0,0,0,0)})
 raw2=(base/'stat').read_text();prefix2,sep2,rest2=raw2.rpartition(')');f2=rest2.split()
 require(sep2 and prefix2.startswith(str(pid)+' (') and len(f2)>19 and (f2[1],f2[19])==(fields[1],fields[19]))
 return int(fields[1]),fields[19]
def lock_identity(fd,path):
 s=os.fstat(fd);n=path.lstat();require(stat.S_ISREG(s.st_mode) and s.st_uid==s.st_gid==0 and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1 and stamp(s)==stamp(n));return same_inode(s)
def verify_held_flock(fd,path):
 require(type(fd) is int and fd>=3)
 identity=lock_identity(fd,path);probe=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC)
 try:
  require(lock_identity(probe,path)==identity)
  try:fcntl.flock(probe,fcntl.LOCK_SH|fcntl.LOCK_NB)
  except BlockingIOError:pass
  else:raise UnqualifiedControl()
  fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB);require(lock_identity(fd,path)==identity);return identity
 finally:os.close(probe)

def verify_global_receiver_lock(identity,pid):
 raw=Path('/proc/locks').read_text();require(len(raw)<=262144);matches=[]
 for line in raw.splitlines():
  fields=line.split()
  if len(fields)!=8 or fields[1:4]!=['FLOCK','ADVISORY','WRITE']:continue
  try:
   major,minor,ino=fields[5].split(':');pair=(os.makedev(int(major,16),int(minor,16)),int(ino))
   if pair==identity:matches.append((int(fields[4]),fields[6],fields[7]))
  except (ValueError,OverflowError):continue
 require(matches==[(pid,'0','EOF')])

def request_shape(value):
 require(exact(value,('revision','release','archiveDigest','approvalDigest')) and value['revision']=='b29-root-slot-control.1' and hexv(value['release'],40) and hexv(value['archiveDigest'],64) and hexv(value['approvalDigest'],64))
 return {k:value[k] for k in ('release','archiveDigest','approvalDigest')}
def approval_for(request,receiver,lock_id,nonce_dir):
 require(type(receiver) is int and receiver>1)
 proof,s=read_protected(nonce_dir/request['approvalDigest'])
 require(exact(proof,('revision','release','archiveDigest','approvalDigest','receiverPid','receiverStarttime','lockDev','lockInode')) and proof['revision']=='b29-signed-dispatch.1' and all(proof[k]==request[k] for k in request))
 require(proof['receiverPid']==receiver and process(receiver)[1]==proof['receiverStarttime'] and (proof['lockDev'],proof['lockInode'])==lock_id)
 return proof,s
def root_file_hash(path):
 safe_root_dir(path.parent);s=path.lstat();require(path.resolve(strict=True)==path and stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o7022 and 0<s.st_size<=1024*1024)
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC)
 try:
  require(stamp(s)==stamp(os.fstat(fd)));data=os.read(fd,1024*1024+1);require(len(data)==s.st_size and stamp(s)==stamp(os.fstat(fd))==stamp(path.lstat()));return hashlib.sha256(data).hexdigest()
 finally:os.close(fd)
class RootDispatchAuthority:
 def __init__(self,request,fd,peer_pid,control):
  require(os.geteuid()==0);self.request=request_shape(request);self.fd=fd;self.peer_pid=peer_pid;self.control=control;self.claimed=False;self.closed=False
  parent,start=process(peer_pid);self.peer_start=start;self.receiver=parent;self.lock_id=verify_held_flock(fd,control.lock_path)
  self.proof,self.proof_stamp=approval_for(self.request,self.receiver,self.lock_id,control.nonce_dir)
  self.verify()
 def verify(self):
  require(not self.closed);self.control.check()
  require(process(self.peer_pid)==(self.receiver,self.peer_start) and verify_held_flock(self.fd,self.control.lock_path)==self.lock_id)
  verify_global_receiver_lock(self.lock_id,self.receiver)
  proof,s=approval_for(self.request,self.receiver,self.lock_id,self.control.nonce_dir)
  require(proof==self.proof and s==self.proof_stamp)
  if not self.control.fixture:
   # Check only fixed root helper argv and identity, no process environment
   # or unrelated process command line. All arguments are nonsecret hashes.
   require(root_file_hash(DISPATCHER)==self.control.dispatcher_digest)
   raw=(Path('/proc')/str(self.peer_pid)/'cmdline').read_bytes();require(len(raw)<=2048 and raw.endswith(b'\0'))
   args=raw[:-1].split(b'\0')
   require(len(args)==7 and args[:3]==[b'/usr/bin/python3',b'-I',os.fsencode(DISPATCHER)] and args[3:5]==[self.request['release'].encode(),self.request['archiveDigest'].encode()] and args[5].isdigit() and args[6]==self.request['approvalDigest'].encode())
  if self.claimed:
   claim,_=read_protected(self.control.nonce_dir/(self.request['approvalDigest']+'.slot-claim'))
   require(claim=={'revision':'b29-root-slot-claim.1',**self.request,'receiverPid':self.receiver,'receiverStarttime':self.proof['receiverStarttime']})
  return dict(self.request)
 def claim_once(self):
  self.verify();require(not self.claimed);p=self.control.nonce_dir/(self.request['approvalDigest']+'.slot-claim')
  data=wire({'revision':'b29-root-slot-claim.1',**self.request,'receiverPid':self.receiver,'receiverStarttime':self.proof['receiverStarttime']})
  fd=os.open(p,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
  try:require(os.write(fd,data)==len(data));os.fsync(fd)
  finally:os.close(fd)
  d=os.open(self.control.nonce_dir,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC)
  try:os.fsync(d)
  finally:os.close(d)
  self.claimed=True;return self.verify()
 def close(self):
  if not self.closed:self.closed=True;os.close(self.fd)
class RootControlServer:
 def __init__(self,socket_gid,dispatcher_digest,*,fixture_root=None):
  require(os.geteuid()==0 and type(socket_gid) is int and socket_gid>=0 and hexv(dispatcher_digest,64))
  self.fixture=fixture_root is not None;self.dispatcher_digest=dispatcher_digest
  if self.fixture:
   root=Path(fixture_root);require(os.environ.get('GITHUB_ACTIONS')=='true' and os.environ.get('RUNNER_ENVIRONMENT')=='github-hosted' and os.environ.get('B29_HOSTED_FIXTURE')=='1' and root.parent==Path('/tmp') and root.name.startswith('b29-full-composition-'))
   self.directory=root/'fixture-root-control';self.nonce_dir=root/'fixture-nonces';self.lock_path=root/'fixture-release.lock'
  else:
   self.directory=CONTROL;self.nonce_dir=NONCES;self.lock_path=RELEASE_LOCK
   require(socket_gid>=1000 and root_file_hash(DISPATCHER)==dispatcher_digest)
  self.gid=socket_gid;self.mode=0o700 if self.fixture else 0o750
  self.dir_id=same_inode(safe_root_dir(self.directory,self.mode,self.gid,fixture=self.fixture))
  self.nonce_id=same_inode(safe_root_dir(self.nonce_dir,0o700,0,fixture=self.fixture))
  self.path=self.directory/SOCKET_NAME;self.listener=socket.socket(socket.AF_UNIX,socket.SOCK_SEQPACKET);self.closed=False;self.bound=None;self.accepted_count=0
  try:
   require(not self.path.exists() and not self.path.is_symlink())
   self.listener.bind(str(self.path));st=self.path.lstat();require(stat.S_ISSOCK(st.st_mode) and st.st_uid==0 and st.st_nlink==1)
   self.bound=same_inode(st);os.chown(self.path,0,0,follow_symlinks=False);os.chmod(self.path,0o600)
   self.check();self.listener.listen(1);self.listener.settimeout(.5)
  except Exception:
   self.close();raise
 def check(self):
  require(not self.closed and same_inode(safe_root_dir(self.directory,self.mode,self.gid,fixture=self.fixture))==self.dir_id and same_inode(safe_root_dir(self.nonce_dir,0o700,0,fixture=self.fixture))==self.nonce_id)
  s=self.path.lstat();require(stat.S_ISSOCK(s.st_mode) and s.st_uid==s.st_gid==0 and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1 and same_inode(s)==self.bound)
 def accept_once(self):
  self.check();conn,_=self.listener.accept();self.accepted_count+=1;conn.settimeout(2);fds=[];authority=None
  try:
   peer=struct.unpack('3i',conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,struct.calcsize('3i')))
   require(peer[0]>1 and peer[1:]==(0,0))
   payload,anc,flags,_=conn.recvmsg(2049,socket.CMSG_SPACE(array.array('i').itemsize),getattr(socket,'MSG_CMSG_CLOEXEC',0))
   for level,kind,data in anc:
    if level==socket.SOL_SOCKET and kind==socket.SCM_RIGHTS:
     a=array.array('i');a.frombytes(data[:len(data)-(len(data)%a.itemsize)]);fds.extend(a.tolist())
   require(not flags&(socket.MSG_TRUNC|socket.MSG_CTRUNC) and len(payload)<=2048 and len(anc)==1 and anc[0][:2]==(socket.SOL_SOCKET,socket.SCM_RIGHTS) and len(fds)==1)
   os.set_inheritable(fds[0],False)
   parsed=json.loads(payload.decode('utf8'));require(wire(parsed)==payload)
   authority=RootDispatchAuthority(parsed,fds[0],peer[0],self);fds=[]
   authority.claim_once()
   return conn,authority
  except Exception:
   if authority is not None:authority.close()
   conn.close();self.check();raise DeniedRequest() from None
  finally:
   for fd in fds:os.close(fd)
 def reply_staged_only(self,conn,authority):
  try:
   authority.verify();require(authority.claimed)
   # No installed scope currently establishes production activation.
   data=wire({'revision':'b29-root-slot-response.1','status':'staged_only'})
   require(conn.send(data)==len(data))
  finally:authority.close();conn.close()
 def close(self):
  if self.closed:return
  self.closed=True;self.listener.close()
  if self.bound is not None:
   s=self.path.lstat();require(stat.S_ISSOCK(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and same_inode(s)==self.bound);self.path.unlink()
def send_request(path,request,fd,*,fixture_root=None):
 """Fixed root helper client primitive; no arbitrary destination in real
 caller. For the owned fixture the server path is its fixed root directory.
 """
 require(os.geteuid()==0 and type(fd) is int and fd>=3)
 path=Path(path)
 if fixture_root is None:
  require(path==CONTROL/SOCKET_NAME);safe_root_dir(CONTROL,0o750)
 else:
  root=Path(fixture_root);require(os.environ.get('GITHUB_ACTIONS')=='true' and os.environ.get('RUNNER_ENVIRONMENT')=='github-hosted' and os.environ.get('B29_HOSTED_FIXTURE')=='1' and root.parent==Path('/tmp') and root.name.startswith('b29-full-composition-') and path==root/'fixture-root-control'/SOCKET_NAME);safe_root_dir(path.parent,0o700,0,fixture=True)
 request_shape(request);payload=wire(request);require(len(payload)<=2048)
 with socket.socket(socket.AF_UNIX,socket.SOCK_SEQPACKET) as conn:
  conn.settimeout(5);conn.connect(str(path))
  peer=struct.unpack('3i',conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,struct.calcsize('3i')));require(peer[0]>1 and peer[1:]==(0,0))
  if fixture_root is None:
   result=subprocess.run(['/usr/bin/systemctl','show','--no-pager','--property=MainPID','--value','tradeastra-split-supervisor.service'],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
   require(result.returncode==0 and result.stdout.strip()==str(peer[0]) and (Path('/proc')/str(peer[0])/'cgroup').read_text().splitlines()==['0::/system.slice/tradeastra-split-supervisor.service'])
  rights=array.array('i',[fd]);require(conn.sendmsg([payload],[(socket.SOL_SOCKET,socket.SCM_RIGHTS,rights)])==len(payload))
  reply=conn.recv(2049);require(len(reply)<=2048)
  value=json.loads(reply.decode('utf8'));require(wire(value)==reply and value=={'revision':'b29-root-slot-response.1','status':'staged_only'})
  return value
FIRST_PROTOCOL='b29-first-adoption-control.1'
def first_packet(request,stage,marker=None):
 require(stage in ('pre_split_authorized','split_start_admitted','active_held','admission_finalized','activated') and request_shape(request))
 packet={'revision':FIRST_PROTOCOL,'release':request['release'],'approvalDigest':request['approvalDigest'],'stage':stage}
 if marker is not None:require(hexv(marker,64));packet['markerDigest']=marker
 return wire(packet)
def send_first_packet(connection,request,stage,marker=None):
 data=first_packet(request,stage,marker);require(connection.send(data)==len(data))
def read_first_packet(connection,request,stage,timeout,marker_required=False):
 require(type(timeout) is int and 1<=timeout<=1200);connection.settimeout(timeout)
 raw=connection.recv(2049);require(0<len(raw)<=2048)
 value=json.loads(raw.decode('utf8'));marker=value.get('markerDigest') if isinstance(value,dict) else None
 require(marker_required==(marker is not None) and raw==first_packet(request,stage,marker))
 return marker
def first_root_peer(conn,peer):
 current=struct.unpack('3i',conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,struct.calcsize('3i')))
 require(current==peer and peer[0]>1 and peer[1:]==(0,0))
 result=subprocess.run(['/usr/bin/systemctl','show','--no-pager','--property=MainPID','--value','tradeastra-split-supervisor.service'],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
 require(result.returncode==0 and result.stdout.strip()==str(peer[0]) and (Path('/proc')/str(peer[0])/'cgroup').read_text().splitlines()==['0::/system.slice/tradeastra-split-supervisor.service'])
def first_connection_current(conn,peer):
 first_root_peer(conn,peer)
 try:data=conn.recv(1,socket.MSG_PEEK|socket.MSG_DONTWAIT);require(False)
 except BlockingIOError:pass
def send_first_adoption(request,fd,prepare,finalize):
 # Fixed dispatcher-only real path; callbacks are internal installed source
 # controller methods, never selected from a wire request.
 require(os.geteuid()==0 and type(fd) is int and fd>=3);safe_root_dir(CONTROL,0o750)
 request_shape(request);payload=wire(request);require(len(payload)<=2048)
 with socket.socket(socket.AF_UNIX,socket.SOCK_SEQPACKET) as conn:
  conn.settimeout(5);conn.connect(str(CONTROL/SOCKET_NAME))
  peer=struct.unpack('3i',conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,struct.calcsize('3i')));first_root_peer(conn,peer)
  rights=array.array('i',[fd]);require(conn.sendmsg([payload],[(socket.SOL_SOCKET,socket.SCM_RIGHTS,rights)])==len(payload))
  read_first_packet(conn,request,'pre_split_authorized',30);first_connection_current(conn,peer)
  current=prepare(conn,peer);first_connection_current(conn,peer);send_first_packet(conn,request,'split_start_admitted',hashlib.sha256(wire(current)).hexdigest())
  active_digest=read_first_packet(conn,request,'active_held',180,True);first_connection_current(conn,peer)
  active=finalize(conn,peer,active_digest);require(hashlib.sha256(wire(active)).hexdigest()==active_digest);first_connection_current(conn,peer);send_first_packet(conn,request,'admission_finalized',active_digest)
  require(read_first_packet(conn,request,'activated',60,True)==active_digest);first_root_peer(conn,peer)
  return active

SLOT_PROTOCOL='b29-api-slot-control.1'
def slot_packet(request,stage,marker):
 require(stage in ('target_health_verified','drain_open','activated') and request_shape(request) and hexv(marker,64))
 return wire({'revision':SLOT_PROTOCOL,'release':request['release'],'approvalDigest':request['approvalDigest'],'stage':stage,'markerDigest':marker})
def send_slot_packet(connection,request,stage,marker):
 data=slot_packet(request,stage,marker);require(connection.send(data)==len(data))
def read_slot_packet(connection,request,stage,timeout):
 require(type(timeout) is int and 1<=timeout<=600);connection.settimeout(timeout)
 raw=connection.recv(2049);require(0<len(raw)<=2048);value=json.loads(raw.decode('utf8'))
 marker=value.get('markerDigest') if isinstance(value,dict) else None;require(raw==slot_packet(request,stage,marker));return marker
def send_slot_release(request,fd,verify_drain):
 require(os.geteuid()==0 and type(fd) is int and fd>=3);safe_root_dir(CONTROL,0o750)
 payload=wire(request);request_shape(request);require(len(payload)<=2048)
 with socket.socket(socket.AF_UNIX,socket.SOCK_SEQPACKET) as conn:
  conn.settimeout(5);conn.connect(str(CONTROL/SOCKET_NAME));peer=struct.unpack('3i',conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,struct.calcsize('3i')));first_root_peer(conn,peer)
  rights=array.array('i',[fd]);require(conn.sendmsg([payload],[(socket.SOL_SOCKET,socket.SCM_RIGHTS,rights)])==len(payload))
  marker=read_slot_packet(conn,request,'target_health_verified',480);first_connection_current(conn,peer)
  verify_drain(marker);first_connection_current(conn,peer);send_slot_packet(conn,request,'drain_open',marker)
  active=read_slot_packet(conn,request,'activated',60);first_root_peer(conn,peer);return active

if __name__=='__main__':raise SystemExit('root control is uninstalled; no activation')
