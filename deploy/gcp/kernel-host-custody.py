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

# Staged root supervisor challenge/receipt issuer. No listener, key, writer,
# daemon or service is provisioned. The caller supplies a dedicated accepted
# Unix connection from the pinned kernel, not a caller-authored scan dict.
def issue_paper_readiness(expected,measured,connection):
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
    def custody():
        kernel=process_snapshot(expected['kernel']['pid'])
        api=process_snapshot(expected['api']['pid'])
        lock=read_lock_owner(expected['lockIdentity'],expected['kernel']['pid'],expected['lockFd'])
        require(kernel['state'] in ('R','S') and verify_custody(expected,measured,lock,kernel,api))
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
    except Exception: raise Unverified() from None
