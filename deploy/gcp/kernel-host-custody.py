"""Staged Linux kernel custody evidence only; not an activator or owner transfer.

The expected release digest, service identities, cgroup paths and physical lock inode
must come from independently trusted root provisioning/launch evidence. This module
has no CLI, service mutation, broker, credential read, or process termination path.
"""
import os
import re
import select
import stat
from pathlib import Path
from dataclasses import dataclass

class Unverified(RuntimeError):
    def __init__(self): super().__init__('kernel_host_custody_unverified')

class KernelIOWait(Unverified):
    """Exact retained physical identity observed in Linux D state; not readiness."""
    pass

def require(ok):
    if not ok: raise Unverified()

def integer(x): return isinstance(x,int) and not isinstance(x,bool) and x>=0

def pair(s): return (s.st_dev,s.st_ino)

def read_starttime(pid,proc=Path('/proc')):
    raw=(proc/str(pid)/'stat').read_text()
    # comm may contain ')' or spaces; the final ')' precedes state field 3.
    prefix,sep,rest=raw.rpartition(')');fields=rest.strip().split()
    require(sep==')' and prefix.startswith(str(pid)+' (') and len(fields)>19 and fields[19].isdigit())
    return int(fields[19])

def cgroup_name(s):
    require(isinstance(s,str) and s.startswith('/') and len(s)<4096 and s!='/' and all(re.fullmatch(r'[A-Za-z0-9_.:@-]+',x) and x not in ('.','..') for x in s[1:].split('/')))
    return s

def process_cgroup(pid,proc=Path('/proc')):
    c=(proc/str(pid)/'cgroup').read_text().splitlines();require(len(c)==1 and c[0].startswith('0::'));return cgroup_name(c[0][3:])

def process_snapshot(pid,proc=Path('/proc')):
    """Read only required non-secret Linux process facts; no argv/environ/keys."""
    try:
        require(os.geteuid()==0 and integer(pid) and pid>1)
        p=proc/str(pid);start=read_starttime(pid,proc);status={}
        selected={'Uid','Gid','Groups','CapInh','CapPrm','CapEff','NoNewPrivs','State'}
        for line in (p/'status').read_text().splitlines():
            k,_,v=line.partition(':')
            if k in selected: status[k]=v.strip()
        require(set(status)==selected)
        cg=process_cgroup(pid,proc)
        cwd,exe=pair((p/'cwd').stat()),pair((p/'exe').stat())
        require(read_starttime(pid,proc)==start and process_cgroup(pid,proc)==cg)
        return {'pid':pid,'starttime':start,'uids':tuple(map(int,status['Uid'].split())),'gids':tuple(map(int,status['Gid'].split())),
            'groups':tuple(map(int,status['Groups'].split())),'capInh':int(status['CapInh'],16),'capPrm':int(status['CapPrm'],16),'capEff':int(status['CapEff'],16),
            'noNewPrivs':int(status['NoNewPrivs']),'state':status['State'].split()[0],'cgroup':cg,
            'cwd':cwd,'exe':exe}
    except Exception: raise Unverified() from None

def exclusive_lock_records(lines,lock_pair):
    found=[]
    for line in lines:
        words=line.split()
        if len(words)!=8 or words[1:4]!=['FLOCK','ADVISORY','WRITE']:continue
        try:
            major,minor,ino=words[5].split(':');identity=(os.makedev(int(major,16),int(minor,16)),int(ino))
            if identity==lock_pair:found.append((int(words[4]),words[6],words[7]))
        except (ValueError,OverflowError):continue
    return found

def read_lock_owner(lock_pair,pid,fd,proc=Path('/proc')):
    """A retained exclusive flock on exact root-pinned device/inode and FD."""
    try:
        require(os.geteuid()==0 and integer(fd) and fd>=3 and integer(pid) and pid>1)
        p=proc/str(pid);start=read_starttime(pid,proc);descriptor=p/'fd'/str(fd)
        def verify_fd():
            s=descriptor.stat();require(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_gid==0 and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1 and pair(s)==lock_pair)
        def verify_fd_lock():
            records=[line.partition(':')[2] for line in (p/'fdinfo'/str(fd)).read_text().splitlines() if line.startswith('lock:')]
            require(exclusive_lock_records(records,lock_pair)==[(pid,'0','EOF')])
        verify_fd();verify_fd_lock()
        require(exclusive_lock_records((proc/'locks').read_text().splitlines(),lock_pair)==[(pid,'0','EOF')])
        verify_fd();verify_fd_lock();require(read_starttime(pid,proc)==start)
        return {'pid':pid,'starttime':start,'fd':fd,'identity':lock_pair,'exclusive':True}
    except Exception: raise Unverified() from None

def verify_process(expected,observed,uid,gid):
    require(integer(uid) and uid>=1000 and integer(gid) and gid>=1000 and expected['pid']>1 and integer(expected['starttime']))
    require(observed['pid']==expected['pid'] and observed['starttime']==expected['starttime'] and cgroup_name(observed['cgroup'])==cgroup_name(expected['cgroup']))
    require(observed['uids']==(uid,)*4 and observed['gids']==(gid,)*4 and observed['groups'] in [(),(gid,)])
    require(observed['capEff']==observed['capPrm']==observed['capInh']==0 and observed['noNewPrivs']==1 and observed['state'] not in ('Z','X','x'))
    require(observed['cwd']==expected['cwd'] and observed['exe']==expected['exe'] and all(integer(x) for key in ('cwd','exe') for x in observed[key]))

def verify_custody(expected,measured,lock,kernel,api):
    """Pure fail-closed comparison. Evidence is not authority to promote an owner."""
    try:
        release=expected['release'];digest=expected['closureDigest'];uid=expected['kernelUid'];aid=expected['apiUid'];gid=expected['socketGid']
        require(re.fullmatch('[a-f0-9]{40}',release) and re.fullmatch('[a-f0-9]{64}',digest) and uid!=aid)
        require(measured['format']=='tradeastra-kernel-full-artifact-v1' and measured['release']==release and measured['digest']==digest and integer(measured['entries']) and measured['entries']>0 and integer(measured['bytes']))
        verify_process(expected['kernel'],kernel,uid,gid);verify_process(expected['api'],api,aid,gid)
        # Distinct non-overlapping cgroups. No parent/child nesting permission.
        kc,ac=kernel['cgroup'],api['cgroup'];require(kc!=ac and not kc.startswith(ac+'/') and not ac.startswith(kc+'/'))
        require(lock=={'pid':kernel['pid'],'starttime':kernel['starttime'],'fd':expected['lockFd'],'identity':expected['lockIdentity'],'exclusive':True})
        require(expected['lockFd']>=3 and kernel['pid']!=api['pid'])
        return True
    except Exception: raise Unverified() from None

@dataclass(frozen=True)
class PinnedOwnerExit:
    fd: int
    fd_identity: tuple
    pid: int
    starttime: int
    cgroup: str

def open_pinned_pidfd(expected,proc=Path('/proc')):
    """Open before waiting for old owner; reject PID reuse around pidfd_open."""
    try:
        require(os.geteuid()==0 and hasattr(os,'pidfd_open') and read_starttime(expected['pid'],proc)==expected['starttime'] and process_cgroup(expected['pid'],proc)==expected['cgroup'])
        fd=os.pidfd_open(expected['pid'],0)
        try:
            require(read_starttime(expected['pid'],proc)==expected['starttime'] and process_cgroup(expected['pid'],proc)==expected['cgroup'])
            info=(proc/'self'/'fdinfo'/str(fd)).read_text().splitlines()
            require(any(x.startswith('Pid:') and int(x.split(':',1)[1])==expected['pid'] for x in info))
            return PinnedOwnerExit(fd,pair(os.fstat(fd)),expected['pid'],expected['starttime'],cgroup_name(expected['cgroup']))
        except Exception:os.close(fd);raise
    except Exception:raise Unverified() from None

def prove_physical_exit(handle,expected,proc=Path('/proc'),cgroups=Path('/sys/fs/cgroup')):
    """Exact pinned pidfd must signal death AND old cgroup be empty/gone.
    No lease expiry, heartbeat, lock release or PID disappearance alone qualifies.
    Does not acquire lock, signal a process, or grant a successor authority.
    """
    try:
        require(os.geteuid()==0 and isinstance(handle,PinnedOwnerExit) and handle.fd>=3 and (handle.pid,handle.starttime,handle.cgroup)==(expected['pid'],expected['starttime'],expected['cgroup']) and pair(os.fstat(handle.fd))==handle.fd_identity)
        info=(proc/'self'/'fdinfo'/str(handle.fd)).read_text().splitlines()
        require(any(x.startswith('Pid:') and int(x.split(':',1)[1]) in (handle.pid,-1) for x in info))
        p=select.poll();p.register(handle.fd,select.POLLIN);events=p.poll(0);require(any(fd==handle.fd and mask&select.POLLIN for fd,mask in events))
        try: require(read_starttime(handle.pid,proc)!=handle.starttime)
        except FileNotFoundError: pass
        cg=cgroups/cgroup_name(handle.cgroup).lstrip('/')
        try:
            st=cg.lstat();require(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and cg.resolve(strict=True)==cg);events=(cg/'cgroup.events').read_text().splitlines();require('populated 0' in events)
        except FileNotFoundError:
            require(not cg.exists())
        return True
    except Exception:raise Unverified() from None

def _responsive_kernel_state(expected,kernel):
    # Linux D is retained physical ownership ONLY. Both samples must match
    # exact uid/gid/cgroup/cwd/exe/start and lock proof already checked by
    # caller. Stopped/traced/dead/unknown never enter the typed exception.
    if kernel['state'] in ('R','S'):return
    require(kernel['state']=='D')
    again=process_snapshot(expected['kernel']['pid'])
    verify_process(expected['kernel'],again,expected['kernelUid'],expected['socketGid'])
    require(again['state'] in ('R','S','D'))
    lock=read_lock_owner(expected['lockIdentity'],expected['kernel']['pid'],expected['lockFd'])
    require(lock=={'pid':again['pid'],'starttime':again['starttime'],'fd':expected['lockFd'],'identity':expected['lockIdentity'],'exclusive':True})
    raise KernelIOWait()

def _verify_current_readiness_owner(expected,measured):
    require(os.geteuid()==0)
    kernel=process_snapshot(expected['kernel']['pid'])
    api=process_snapshot(expected['api']['pid'])
    lock=read_lock_owner(expected['lockIdentity'],expected['kernel']['pid'],expected['lockFd'])
    require(verify_custody(expected,measured,lock,kernel,api))
    _responsive_kernel_state(expected,kernel)

# Staged root supervisor challenge/receipt issuer. No listener, key, writer,
# daemon or service is provisioned. The caller supplies a dedicated accepted
# Unix connection from the pinned kernel, not a caller-authored scan dict.
def issue_paper_readiness(expected,measured,connection):
    # Existing publisher retains exact API + kernel custody policy.
    return _issue_paper_readiness_with_custody(expected,connection,lambda:_verify_current_readiness_owner(expected,measured))

def _issue_paper_readiness_with_custody(expected,connection,custody):
    """Shared exact challenge/peer/receipt mechanics, internal root policies only."""
    import json
    import secrets
    import socket
    import struct
    import time
    revision='b29-kernel-scan-challenge.1'
    def mono(): return time.monotonic_ns()//1_000_000
    def peer():
        require(isinstance(connection,socket.socket) and connection.family==socket.AF_UNIX and connection.type==socket.SOCK_STREAM)
        pid,uid,gid=struct.unpack('3i',connection.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
        require((pid,uid,gid)==(expected['kernel']['pid'],expected['kernelUid'],expected['socketGid']))
    def unique(pairs):
        require(len({k for k,v in pairs})==len(pairs))
        return dict(pairs)
    def receive(n,deadline):
        out=bytearray()
        while len(out)<n:
            remaining=(deadline-mono())/1000
            require(remaining>0)
            connection.settimeout(remaining)
            part=connection.recv(n-len(out));require(part);out.extend(part)
        return bytes(out)
    try:
        require(os.geteuid()==0)
        peer();custody()
        issued=mono();deadline=issued+3000;nonce=secrets.token_hex(32)
        challenge={'revision':revision,'nonce':nonce,'issuedMonoMs':issued}
        wire=json.dumps(challenge,separators=(',',':')).encode('utf-8')
        connection.settimeout(3)
        connection.sendall(struct.pack('!I',len(wire))+wire)
        length=struct.unpack('!I',receive(4,deadline))[0];require(2<=length<=1024)
        raw=receive(length,deadline)
        answer=json.loads(raw.decode('utf-8'),object_pairs_hook=unique)
        require(isinstance(answer,dict) and set(answer)==set(challenge)|{'scanMonoMs','observedMonoMs'})
        require(all(answer[key]==value and type(answer[key]) is type(value) for key,value in challenge.items()))
        scan,observed=answer['scanMonoMs'],answer['observedMonoMs']
        now=mono()
        require(integer(scan) and integer(observed) and scan>0 and scan<=observed and issued<=observed<=now and now<deadline and now-observed<=1000 and now-scan<15000)
        peer();custody()
        now=mono();require(now<deadline and now-observed<=1000 and now-scan<15000)
        boot_id=Path('/proc/sys/kernel/random/boot_id').read_text().strip()
        require(re.fullmatch('[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}',boot_id))
        wire=json.dumps({'revision':'b29-kernel-owner-receipt.1','release':expected['release'],
            'closureDigest':expected['closureDigest'],'kernelPid':expected['kernel']['pid'],
            'kernelStartTime':str(expected['kernel']['starttime']),'lockDev':str(expected['lockIdentity'][0]),
            'lockInode':str(expected['lockIdentity'][1]),'bootId':boot_id,'scanMonoMs':scan,
            'issuedMonoMs':now,'expiresMonoMs':min(now+1500,scan+15000),'nonce':nonce},
            separators=(',',':'),sort_keys=True).encode('utf-8')
        require(len(wire)<=2048)
        return wire
    except KernelIOWait: raise
    except Exception: raise Unverified() from None

# Explicit staged root supervisor, never instantiated by production runtime.
# These are the sole root-owned paths this adapter may use. Provisioning and
# cleanup of foreign/predecessor files remain separate operator actions.
READINESS_DIRECTORY='/run/tradeastra-kernel-readiness'
READINESS_FILE='paper.json'
SUPERVISOR_DIRECTORY='/run/tradeastra-control'
SUPERVISOR_SOCKET='readiness.sock'
PHYSICAL_OWNER_FILE='kernel-owner.json'

class _PinnedRootDirectory:
    def __init__(self,path,gid):
        require(os.geteuid()==0 and path in (READINESS_DIRECTORY,SUPERVISOR_DIRECTORY) and integer(gid) and 1000<=gid<=2147483647)
        self.path=path;self.gid=gid;self.fds=[];self.pins=[]
        flags=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC
        try:
            self.fds.append(os.open('/',flags))
            self.fds.append(os.open('run',flags,dir_fd=self.fds[-1]))
            self.fds.append(os.open(Path(path).name,flags,dir_fd=self.fds[-1]))
            self.pins=[pair(os.fstat(fd)) for fd in self.fds]
            self.check()
        except Exception:
            self.close();raise Unverified() from None
    @property
    def fd(self):return self.fds[-1]
    def check(self):
        require(os.geteuid()==0 and len(self.fds)==3 and len(self.pins)==3)
        for i,(fd,path) in enumerate(zip(self.fds,('/', '/run',self.path))):
            st=os.fstat(fd);named=os.lstat(path)
            require(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and pair(st)==pair(named)==self.pins[i] and
                (stat.S_IMODE(st.st_mode)&0o7022)==0 and
                (i<2 or (st.st_gid==self.gid and stat.S_IMODE(st.st_mode)==0o750)))
    def entry(self,name):
        try:return os.stat(name,dir_fd=self.fd,follow_symlinks=False)
        except FileNotFoundError:return None
    def close(self):
        for fd in self.fds[::-1]:os.close(fd)
        self.fds=[]

def _receipt_file(st,gid):
    return st is not None and stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_gid==gid and stat.S_IMODE(st.st_mode)==0o640 and st.st_nlink==1 and 2<=st.st_size<=2048

def _receipt_stamp(st):
    return (st.st_dev,st.st_ino,st.st_uid,st.st_gid,st.st_mode,st.st_nlink,st.st_size,st.st_mtime_ns,st.st_ctime_ns)

def _socket_file(st,gid):
    return st is not None and stat.S_ISSOCK(st.st_mode) and st.st_uid==0 and st.st_gid==gid and stat.S_IMODE(st.st_mode)==0o660 and st.st_nlink==1

def _verify_receipt_bytes(wire,expected):
    import json,time
    require(type(wire) is bytes and 2<=len(wire)<=2048)
    value=json.loads(wire.decode('utf8'))
    fields={'revision','release','closureDigest','kernelPid','kernelStartTime','lockDev','lockInode','bootId','scanMonoMs','issuedMonoMs','expiresMonoMs','nonce'}
    require(type(value) is dict and set(value)==fields and json.dumps(value,separators=(',',':'),sort_keys=True).encode('utf8')==wire)
    require(value['revision']=='b29-kernel-owner-receipt.1' and value['release']==expected['release'] and value['closureDigest']==expected['closureDigest'] and
        type(value['kernelPid']) is int and value['kernelPid']==expected['kernel']['pid'] and value['kernelStartTime']==str(expected['kernel']['starttime']) and
        value['lockDev']==str(expected['lockIdentity'][0]) and value['lockInode']==str(expected['lockIdentity'][1]) and
        value['bootId']==Path('/proc/sys/kernel/random/boot_id').read_text().strip() and isinstance(value['nonce'],str) and re.fullmatch('[a-f0-9]{64}',value['nonce']))
    now=time.monotonic_ns()//1_000_000
    scan,issued,expires=(value[x] for x in ('scanMonoMs','issuedMonoMs','expiresMonoMs'))
    require(all(integer(x) for x in (scan,issued,expires)) and 0<scan<=issued<=now<expires<=min(issued+1500,scan+15000))

def _verify_current_physical_kernel(expected,measured):
    # Unlike scanner-ready evidence, physical kernel ownership must remain
    # independent of an API process restart or the kernel's first scan.
    require(os.geteuid()==0)
    release=expected['release'];digest=expected['closureDigest'];uid=expected['kernelUid'];gid=expected['socketGid']
    require(re.fullmatch('[a-f0-9]{40}',release) and re.fullmatch('[a-f0-9]{64}',digest))
    require(measured['format']=='tradeastra-kernel-full-artifact-v1' and measured['release']==release and
            measured['digest']==digest and integer(measured['entries']) and measured['entries']>0 and integer(measured['bytes']))
    kernel=process_snapshot(expected['kernel']['pid'])
    verify_process(expected['kernel'],kernel,uid,gid)
    lock=read_lock_owner(expected['lockIdentity'],expected['kernel']['pid'],expected['lockFd'])
    require(lock=={'pid':kernel['pid'],'starttime':kernel['starttime'],'fd':expected['lockFd'],'identity':expected['lockIdentity'],'exclusive':True})
    _responsive_kernel_state(expected,kernel)

def issue_physical_kernel_owner(expected,measured):
    import json,secrets,time
    _verify_current_physical_kernel(expected,measured)
    boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    require(re.fullmatch('[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}',boot))
    now=time.monotonic_ns()//1_000_000
    wire=json.dumps(dict(revision='b29-kernel-physical-owner.1',release=expected['release'],closureDigest=expected['closureDigest'],
      kernelPid=expected['kernel']['pid'],kernelStartTime=str(expected['kernel']['starttime']),lockDev=str(expected['lockIdentity'][0]),
      lockInode=str(expected['lockIdentity'][1]),bootId=boot,issuedMonoMs=now,expiresMonoMs=now+1500,nonce=secrets.token_hex(32)),
      separators=(',',':'),sort_keys=True).encode()
    _verify_current_physical_kernel(expected,measured)
    _verify_physical_receipt_bytes(wire,expected)
    return wire

def _verify_physical_receipt_bytes(wire,expected):
    import json,time
    require(type(wire) is bytes and 2<=len(wire)<=2048)
    value=json.loads(wire.decode('utf8'))
    fields={'revision','release','closureDigest','kernelPid','kernelStartTime','lockDev','lockInode','bootId','issuedMonoMs','expiresMonoMs','nonce'}
    require(type(value) is dict and set(value)==fields and json.dumps(value,separators=(',',':'),sort_keys=True).encode()==wire)
    require(value['revision']=='b29-kernel-physical-owner.1' and value['release']==expected['release'] and value['closureDigest']==expected['closureDigest'] and
      type(value['kernelPid']) is int and value['kernelPid']==expected['kernel']['pid'] and value['kernelStartTime']==str(expected['kernel']['starttime']) and
      value['lockDev']==str(expected['lockIdentity'][0]) and value['lockInode']==str(expected['lockIdentity'][1]) and
      value['bootId']==Path('/proc/sys/kernel/random/boot_id').read_text().strip() and isinstance(value['nonce'],str) and re.fullmatch('[a-f0-9]{64}',value['nonce']))
    issued,expires=value['issuedMonoMs'],value['expiresMonoMs']
    require(integer(issued) and integer(expires) and 0<issued<=time.monotonic_ns()//1_000_000<expires<=issued+1500)

class _RootReceiptPublication:
    # Internal primitive. The public supervisor ONLY supplies the immediately
    # verified issuer result. Root is trusted, other writers are forbidden.
    def __init__(self,expected,paper_gid,*,physical=False):
        import copy
        self.expected=copy.deepcopy(expected)
        require(type(physical) is bool and (not physical or paper_gid==expected['socketGid']))
        self.name=PHYSICAL_OWNER_FILE if physical else READINESS_FILE
        self.verify=_verify_physical_receipt_bytes if physical else _verify_receipt_bytes
        self.directory=_PinnedRootDirectory(SUPERVISOR_DIRECTORY if physical else READINESS_DIRECTORY,paper_gid);self.current=None
        try:require(self.directory.entry(self.name) is None)
        except Exception:self.directory.close();raise Unverified() from None
    def _same_target(self):
        d=self.directory;d.check();st=d.entry(self.name)
        require(st is None if self.current is None else _receipt_file(st,d.gid) and _receipt_stamp(st)==self.current)
    def _publish(self,wire):
        import secrets
        d=self.directory;tmp='.'+self.name+'-'+secrets.token_hex(16);fd=None;temp_id=None
        try:
            self.verify(wire,self.expected);self._same_target()
            fd=os.open(tmp,os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_WRONLY|os.O_CLOEXEC,0o600,dir_fd=d.fd)
            st=os.fstat(fd);temp_id=pair(st);require(stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_nlink==1)
            with os.fdopen(os.dup(fd),'wb',closefd=True) as out:out.write(wire);out.flush()
            os.fchown(fd,0,d.gid);os.fchmod(fd,0o640);os.fsync(fd)
            st=os.fstat(fd);named=d.entry(tmp);require(_receipt_file(st,d.gid) and st.st_size==len(wire) and named is not None and pair(named)==temp_id)
            self._same_target();self.verify(wire,self.expected)
            # The root-only pinned directory and unique fixed listener forbid
            # concurrent nonroot writers. Uncoordinated root mutation is out
            # of the trust boundary; never intentionally replace foreign data.
            os.replace(tmp,self.name,src_dir_fd=d.fd,dst_dir_fd=d.fd)
            after=os.fstat(fd);require(_receipt_file(after,d.gid) and pair(after)==temp_id)
            self.current=_receipt_stamp(after);temp_id=None
            os.fsync(d.fd);self._same_target();self.verify(wire,self.expected)
        except Exception:
            try:self.withdraw()
            except Exception:pass
            raise Unverified() from None
        finally:
            if fd is not None:os.close(fd)
            if temp_id is not None:
                st=d.entry(tmp)
                if st is not None and pair(st)==temp_id and stat.S_ISREG(st.st_mode):os.unlink(tmp,dir_fd=d.fd)
    def withdraw(self):
        d=self.directory;d.check()
        if self.current is None:return
        st=d.entry(self.name)
        if st is None:self.current=None;return
        require(_receipt_file(st,d.gid) and _receipt_stamp(st)==self.current)
        os.unlink(self.name,dir_fd=d.fd);self.current=None;os.fsync(d.fd);d.check()
    def close(self):
        try:self.withdraw()
        finally:self.directory.close()

class RootPhysicalOwnerPublication:
    """Root-only staged, no API/scan dependency and no owner promotion.
    Missing or stale publication is not predecessor exit proof. This adapter
    is never a scheduler or independently sufficient protection authority.
    """
    def __init__(self,expected,measured):
        import copy,threading
        self.expected=copy.deepcopy(expected);self.measured=copy.deepcopy(measured)
        _verify_current_physical_kernel(self.expected,self.measured)
        self.publication=_RootReceiptPublication(self.expected,self.expected['socketGid'],physical=True)
        self.busy=threading.Lock();self.closed=False
    def refresh_once(self):
        require(os.geteuid()==0 and not self.closed and self.busy.acquire(blocking=False))
        try:
            wire=issue_physical_kernel_owner(self.expected,self.measured)
            self.publication._publish(wire)
            _verify_current_physical_kernel(self.expected,self.measured)
            return True
        except Exception:
            self.publication.withdraw()
            return False
        finally:self.busy.release()
    def close(self):
        if self.closed:return
        require(os.geteuid()==0 and self.busy.acquire(blocking=False))
        self.closed=True
        try:self.publication.close()
        finally:self.busy.release()

class RootReadinessSupervisor:
    """One bounded refresh at a time. No scheduler, provisioning or owner transfer.
    Must be invoked only by the independently trusted root supervisor holding
    immutable launch evidence, using the fixed already-provisioned directories."""
    def __init__(self,expected,measured,paper_gid):
        import copy,socket,threading
        require(os.geteuid()==0 and integer(paper_gid) and paper_gid!=expected['socketGid'])
        self.expected=copy.deepcopy(expected);self.measured=copy.deepcopy(measured)
        _verify_current_readiness_owner(self.expected,self.measured)
        self._busy=threading.Lock()
        self.directory=_PinnedRootDirectory(SUPERVISOR_DIRECTORY,self.expected['socketGid'])
        self.listener=None;self.bound=None;self.publication=None;self.closed=False
        try:
            d=self.directory;require(d.entry(SUPERVISOR_SOCKET) is None)
            self.publication=_RootReceiptPublication(self.expected,paper_gid)
            self.listener=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
            # Root-only protected parent: bind only the exact canonical path.
            d.check();self.listener.bind(SUPERVISOR_DIRECTORY+'/'+SUPERVISOR_SOCKET)
            before=d.entry(SUPERVISOR_SOCKET);require(before is not None and stat.S_ISSOCK(before.st_mode) and before.st_uid==0 and before.st_nlink==1)
            self.bound=pair(before)
            os.chown(SUPERVISOR_SOCKET,0,d.gid,dir_fd=d.fd,follow_symlinks=False)
            named=d.entry(SUPERVISOR_SOCKET);require(named is not None and pair(named)==self.bound and stat.S_ISSOCK(named.st_mode) and named.st_uid==0)
            os.chmod(SUPERVISOR_SOCKET,0o660,dir_fd=d.fd)
            self._check_listener();self.listener.listen(1)
        except Exception:
            try:self.close()
            except Exception:pass
            raise Unverified() from None
    def _check_listener(self):
        d=self.directory;d.check();st=d.entry(SUPERVISOR_SOCKET)
        require(_socket_file(st,d.gid) and pair(st)==self.bound)
    def refresh_once(self):
        # Timeout means unavailable; immediately withdraw any owned receipt.
        # The 1500ms reader TTL bounds a supervisor crash or publication delay.
        require(not self.closed and os.geteuid()==0 and self._busy.acquire(blocking=False))
        peer=None
        try:
            _verify_current_readiness_owner(self.expected,self.measured)
            self._check_listener();self.listener.settimeout(0.5)
            peer,_=self.listener.accept()
            wire=issue_paper_readiness(self.expected,self.measured,peer)
            self._check_listener();self.publication._publish(wire)
            _verify_current_readiness_owner(self.expected,self.measured);return True
        except Exception:
            self.publication.withdraw();return False
        finally:
            try:
                if peer is not None:peer.close()
            finally:self._busy.release()
    def close(self):
        if self.closed:return
        require(os.geteuid()==0 and self._busy.acquire(blocking=False))
        self.closed=True;failed=False
        try:
            if self.publication:self.publication.close()
        except Exception:failed=True
        try:
            if self.listener:self.listener.close()
        except Exception:failed=True
        try:
            self.directory.check();st=self.directory.entry(SUPERVISOR_SOCKET)
            if self.bound is not None and st is not None:
                # A partial bind can precede chmod. It is still the exact
                # root-owned socket inode this object created, never a foreign
                # pathname or symlink.
                require(stat.S_ISSOCK(st.st_mode) and st.st_uid==0 and pair(st)==self.bound and st.st_nlink==1)
                os.unlink(SUPERVISOR_SOCKET,dir_fd=self.directory.fd)
        except Exception:failed=True
        finally:self.directory.close();self._busy.release()
        if failed:raise Unverified()

def run_physical_owner_heartbeat(expected,measured,stop):
    """Staged root worker. Call independently of scan challenge processing.
    A scan peer may stall for several seconds; this physical-proof loop must
    never share that wait. Nothing here provisions a service or starts a bot.
    """
    import threading
    require(os.geteuid()==0 and isinstance(stop,threading.Event))
    if stop.is_set():return
    publisher=RootPhysicalOwnerPublication(expected,measured)
    try:
        while not stop.is_set():
            publisher.refresh_once()
            stop.wait(0.25)
    finally:publisher.close()

def run_scan_readiness_heartbeat(expected,measured,paper_gid,stop):
    """Independent root scan challenge loop using exact current API pin.
    API replacement requires an independently revalidated new pin; this
    routine cannot discover or silently replace owner identity itself.
    """
    import threading
    require(os.geteuid()==0 and isinstance(stop,threading.Event))
    if stop.is_set():return
    supervisor=RootReadinessSupervisor(expected,measured,paper_gid)
    try:
        while not stop.is_set():
            supervisor.refresh_once()
            stop.wait(0.25)
    finally:supervisor.close()

# Future split service identity only; never query or retarget the active
# legacy tradeastra@worker unit. This is a read-only pin builder, not a unit
# installer/launcher, and is intentionally not invoked by deployment scripts.
STAGED_KERNEL_UNIT='tradeastra-split-kernel.service'
STAGED_KERNEL_CGROUP='/system.slice/'+STAGED_KERNEL_UNIT
STAGED_KERNEL_FRAGMENT='/etc/systemd/system/'+STAGED_KERNEL_UNIT
STAGED_KERNEL_LOCK='/opt/tradeastra/.kernel-owner.lock'
STAGED_KERNEL_LOCK_FD=7
STAGED_API_UNIT='tradeastra-split-api.service'
STAGED_API_CGROUP='/system.slice/'+STAGED_API_UNIT
STAGED_API_FRAGMENT='/etc/systemd/system/'+STAGED_API_UNIT
STAGED_API_SLOT_UNITS={'a':'tradeastra-split-api-a.service','b':'tradeastra-split-api-b.service'}
def staged_api_slot_unit(slot):
    require(type(slot) is str and slot in STAGED_API_SLOT_UNITS)
    return STAGED_API_SLOT_UNITS[slot]
_UNIT_KEYS=('Id','LoadState','ActiveState','SubState','MainPID','ExecMainPID','ControlGroup','FragmentPath','DropInPaths','NeedDaemonReload')

def _parse_fixed_staged_unit(raw,unit):
    """Exact sanitized systemd properties, no argv/environment or discovery."""
    require(unit in (STAGED_KERNEL_UNIT,STAGED_API_UNIT,*STAGED_API_SLOT_UNITS.values()))
    cgroup='/system.slice/'+unit;fragment='/etc/systemd/system/'+unit
    try:
        require(type(raw) is str and len(raw)<=8192)
        values={}
        for line in raw.splitlines():
            key,sep,value=line.partition('=')
            require(sep=='=' and key in _UNIT_KEYS and key not in values and '\x00' not in value)
            values[key]=value
        require(set(values)==set(_UNIT_KEYS) and values['Id']==unit and
            values['LoadState']=='loaded' and values['ActiveState']=='active' and values['SubState']=='running' and
            values['ControlGroup']==cgroup and values['FragmentPath']==fragment and
            values['DropInPaths']=='' and values['NeedDaemonReload']=='no')
        pid=values['MainPID'];require(re.fullmatch('[1-9][0-9]{0,9}',pid) and int(pid)>1 and values['ExecMainPID']==pid)
        return {'pid':int(pid),'cgroup':cgroup}
    except Exception:raise Unverified() from None

def parse_staged_kernel_unit(raw):return _parse_fixed_staged_unit(raw,STAGED_KERNEL_UNIT)
def parse_staged_api_unit(raw):return _parse_fixed_staged_unit(raw,STAGED_API_UNIT)
def parse_staged_api_slot_unit(raw,slot):return _parse_fixed_staged_unit(raw,staged_api_slot_unit(slot))

def _systemd_fixed_staged_identity(unit):
    import subprocess
    require(unit in (STAGED_KERNEL_UNIT,STAGED_API_UNIT,*STAGED_API_SLOT_UNITS.values()))
    command=['/usr/bin/systemctl','show','--no-pager',*['--property='+key for key in _UNIT_KEYS],unit]
    require(os.geteuid()==0)
    try:
        result=subprocess.run(command,check=True,capture_output=True,text=True,timeout=2,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
        return _parse_fixed_staged_unit(result.stdout,unit)
    except Exception:raise Unverified() from None

def _systemd_staged_kernel_identity():return _systemd_fixed_staged_identity(STAGED_KERNEL_UNIT)

def _root_file_digest(path):
    import hashlib
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC)
    try:
        first=os.fstat(fd)
        require(stat.S_ISREG(first.st_mode) and first.st_uid==0 and first.st_nlink==1 and not first.st_mode&0o7022 and first.st_size<=65536)
        data=os.read(fd,65537);last=os.fstat(fd)
        require(len(data)==first.st_size and pair(first)==pair(last) and first.st_mtime_ns==last.st_mtime_ns and first.st_ctime_ns==last.st_ctime_ns and pair(os.lstat(path))==pair(first))
        return hashlib.sha256(data).hexdigest()
    finally:os.close(fd)

def capture_staged_kernel_pin(release,closure_digest,approved_fragment_digest,kernel_uid,socket_gid,measured):
    """Read only: independently approved artifact + exact root systemd unit,
    fixed inherited lock FD, fixed root lock and executable. Does not create
    ownership, scan readiness, services, keys or a physical owner receipt.
    Caller must supply previously approved artifact and unit digests.
    """
    try:
        require(os.geteuid()==0 and re.fullmatch('[a-f0-9]{40}',release) and
            re.fullmatch('[a-f0-9]{64}',closure_digest) and re.fullmatch('[a-f0-9]{64}',approved_fragment_digest))
        require(integer(kernel_uid) and kernel_uid>=1000 and integer(socket_gid) and socket_gid>=1000)
        require(measured['format']=='tradeastra-kernel-full-artifact-v1' and measured['release']==release and
            measured['digest']==closure_digest and integer(measured['entries']) and measured['entries']>0 and integer(measured['bytes']))
        require(_root_file_digest(STAGED_KERNEL_FRAGMENT)==approved_fragment_digest)
        first=_systemd_staged_kernel_identity()
        path='/opt/tradeastra/'+release
        r=os.lstat(path);l=os.lstat(STAGED_KERNEL_LOCK);node=os.stat('/usr/bin/node');node_link=os.lstat('/usr/bin/node')
        require(stat.S_ISDIR(r.st_mode) and r.st_uid==0 and not r.st_mode&0o7022 and
          stat.S_ISREG(l.st_mode) and l.st_uid==0 and l.st_gid==0 and stat.S_IMODE(l.st_mode)==0o600 and l.st_nlink==1 and
          stat.S_ISREG(node.st_mode) and node.st_uid==0 and not node.st_mode&0o7022 and node_link.st_uid==0)
        snap=process_snapshot(first['pid'])
        kernel=dict(pid=first['pid'],starttime=snap['starttime'],cgroup=first['cgroup'],cwd=pair(r),exe=pair(node))
        verify_process(kernel,snap,kernel_uid,socket_gid)
        require(snap['state'] in ('R','S'))
        expected=dict(release=release,closureDigest=closure_digest,kernelUid=kernel_uid,socketGid=socket_gid,
          kernel=kernel,lockFd=STAGED_KERNEL_LOCK_FD,lockIdentity=pair(l))
        _verify_current_physical_kernel(expected,measured)
        require(first==_systemd_staged_kernel_identity() and _root_file_digest(STAGED_KERNEL_FRAGMENT)==approved_fragment_digest and
          pair(os.lstat(path))==pair(r) and pair(os.lstat(STAGED_KERNEL_LOCK))==pair(l) and pair(os.stat('/usr/bin/node'))==pair(node))
        _verify_current_physical_kernel(expected,measured)
        return expected
    except Exception:raise Unverified() from None

def capture_staged_api_pin(release,approved_fragment_digest,api_uid,socket_gid):
    return _capture_staged_api_pin(STAGED_API_UNIT,release,approved_fragment_digest,api_uid,socket_gid)

def capture_staged_api_slot_pin(slot,release,approved_fragment_digest,api_uid,socket_gid):
    """Read-only exact approved alternating API slot; never a caller path."""
    return _capture_staged_api_pin(staged_api_slot_unit(slot),release,approved_fragment_digest,api_uid,socket_gid)

def _capture_staged_api_pin(unit,release,approved_fragment_digest,api_uid,socket_gid):
    """Read only; allow re-pinning the independently approved API unit,
    never a different kernel or a caller-selected service."""
    try:
        require(unit in (STAGED_API_UNIT,*STAGED_API_SLOT_UNITS.values()));fragment='/etc/systemd/system/'+unit
        require(os.geteuid()==0 and re.fullmatch('[a-f0-9]{40}',release) and
            re.fullmatch('[a-f0-9]{64}',approved_fragment_digest) and integer(api_uid) and api_uid>=1000 and integer(socket_gid) and socket_gid>=1000)
        require(_root_file_digest(fragment)==approved_fragment_digest)
        first=_systemd_fixed_staged_identity(unit)
        path='/opt/tradeastra/'+release
        r=os.lstat(path);node=os.stat('/usr/bin/node');node_link=os.lstat('/usr/bin/node')
        require(stat.S_ISDIR(r.st_mode) and r.st_uid==0 and not r.st_mode&0o7022 and
          stat.S_ISREG(node.st_mode) and node.st_uid==0 and not node.st_mode&0o7022 and node_link.st_uid==0)
        snap=process_snapshot(first['pid'])
        expected=dict(pid=first['pid'],starttime=snap['starttime'],cgroup=first['cgroup'],cwd=pair(r),exe=pair(node))
        verify_process(expected,snap,api_uid,socket_gid);require(snap['state'] in ('R','S'))
        require(first==_systemd_fixed_staged_identity(unit) and _root_file_digest(fragment)==approved_fragment_digest and
          pair(os.lstat(path))==pair(r) and pair(os.stat('/usr/bin/node'))==pair(node))
        verify_process(expected,process_snapshot(first['pid']),api_uid,socket_gid)
        return expected
    except Exception:raise Unverified() from None

class _RootScanBinding:
    """One scan publication tied to exact API identity. API loss/replacement
    closes that binding, not the separate physical owner publisher."""
    def __init__(self,kernel,api_uid,bind):
        self.kernel=kernel;self.api_uid=api_uid;self.bind=bind;self.current=None;self.handle=None
    def close(self):
        handle=self.handle;self.handle=None;self.current=None
        if handle:handle.close()
    def refresh(self,api):
        if api is None:self.close();return False
        require(type(api) is dict and api['cgroup']==STAGED_API_CGROUP and api['pid']!=self.kernel['kernel']['pid'])
        if self.current!=api:
            self.close()
            self.handle=self.bind(dict(self.kernel,apiUid=self.api_uid,api=dict(api)))
            self.current=dict(api)
        return self.handle.refresh_once()

def run_staged_root_split_supervisor(kernel,measured,api_fragment_digest,api_uid,paper_gid,stop):
    """Staged root orchestration, not integrated or installed.
    The kernel pin is fixed once by independent launch evidence; no dynamic
    recapture or owner election. Only a separately approved API can be re-pinned.
    A scanner stall/replacement never controls the physical heartbeat thread.
    """
    import threading
    require(os.geteuid()==0 and isinstance(stop,threading.Event) and integer(api_uid) and api_uid>=1000 and
        api_uid!=kernel['kernelUid'] and integer(paper_gid) and paper_gid>=1000 and paper_gid!=kernel['socketGid'] and
        re.fullmatch('[a-f0-9]{64}',api_fragment_digest))
    if stop.is_set():return
    _verify_current_physical_kernel(kernel,measured)
    physical_done=threading.Event();physical_failed=[]
    def physical():
        try:run_physical_owner_heartbeat(kernel,measured,stop)
        except Exception:physical_failed.append(True)
        finally:physical_done.set()
    thread=threading.Thread(target=physical,name='staged-root-physical-owner',daemon=False)
    scan=_RootScanBinding(kernel,api_uid,lambda expected:RootReadinessSupervisor(expected,measured,paper_gid))
    thread.start()
    try:
        while not stop.is_set() and not physical_done.is_set():
            try:api=capture_staged_api_pin(kernel['release'],api_fragment_digest,api_uid,kernel['socketGid'])
            except Unverified:api=None
            try:scan.refresh(api)
            except Exception:scan.close()
            stop.wait(0.25)
    finally:
        stop.set()
        try:scan.close()
        finally:thread.join()
    if physical_failed:raise Unverified()
