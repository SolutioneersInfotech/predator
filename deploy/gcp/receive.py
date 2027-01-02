#!/usr/bin/python3 -I
"""Installed under /usr/local/sbin by root. Accept only signed, single-use releases."""
import fcntl
import hashlib
import json
import stat
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request

ROOT = Path('/opt/tradeastra')
NONCE_DIRECTORY=Path('/var/lib/tradeastra-cd')
REPO = 'SolutioneersInfotech/predator'
REF = 'refs/heads/testing'
WORKFLOW = REPO + '/.github/workflows/gcp-release.yml@' + REF

# Fail closed before any legacy owner/lifecycle action. Presence of any split
# indication (even a malformed/dangling symlink) is a migration/ownership
# hold, not permission to infer the predecessor exited.
SPLIT_UNITS=('tradeastra-split-kernel.service','tradeastra-split-api.service',
 'tradeastra-split-api-a.service','tradeastra-split-api-b.service',
 'tradeastra-split-paper.service','tradeastra-split-supervisor.service')
SPLIT_OWNER_MARKER='.split-owner'

RELEASE_LOCK=Path('/run/tradeastra-release.lock')
def trusted_lock_owner(s):return s.st_uid==s.st_gid==0

def lock_identity(fd):
    before=os.fstat(fd);named=RELEASE_LOCK.lstat()
    require(stat.S_ISREG(before.st_mode) and trusted_lock_owner(before) and
        stat.S_IMODE(before.st_mode)==0o600 and before.st_nlink==1 and
        (before.st_dev,before.st_ino)==(named.st_dev,named.st_ino) and
        (named.st_uid,named.st_gid,named.st_mode,named.st_nlink)==(before.st_uid,before.st_gid,before.st_mode,before.st_nlink))
    return before.st_dev,before.st_ino

def acquire_release_lock():
    fd=os.open(RELEASE_LOCK,os.O_RDWR|os.O_CREAT|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
    try:
        identity=lock_identity(fd)
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        require(lock_identity(fd)==identity)
        return os.fdopen(fd,'r+')
    except Exception:os.close(fd);raise

def split_path_present(path):
    try:os.lstat(path);return True
    except FileNotFoundError:return False
    except OSError:return True

def legacy_split_absent(base):
    indicators=(base/SPLIT_OWNER_MARKER,base/'.kernel-owner.lock',Path('/etc/tradeastra/split'),
        Path('/run/tradeastra-control'),Path('/run/tradeastra-kernel-readiness'))
    fragments=tuple(Path('/etc/systemd/system')/unit for unit in SPLIT_UNITS)+tuple(Path('/etc/systemd/system')/(unit+'.d') for unit in SPLIT_UNITS)
    if any(split_path_present(p) for p in (*indicators,*fragments)):return False
    # Missing marker alone is never proof of legacy mode. Verify that no
    # loaded (including transient/deleted-fragment) fixed split unit exists.
    keys=('LoadState','ActiveState','SubState','MainPID','ControlGroup','FragmentPath','DropInPaths')
    absent=dict(LoadState='not-found',ActiveState='inactive',SubState='dead',MainPID='0',ControlGroup='',FragmentPath='',DropInPaths='')
    try:
        for unit in SPLIT_UNITS:
            result=subprocess.run(['/usr/bin/systemctl','show','--no-pager',*['--property='+key for key in keys],unit],
                stdin=subprocess.DEVNULL,capture_output=True,timeout=2,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
            if result.returncode not in (0,1) or len(result.stdout)>4096:return False
            values={}
            for line in result.stdout.decode('ascii').splitlines():
                key,sep,value=line.partition('=')
                if sep!='=' or key not in keys or key in values:return False
                values[key]=value
            if values!=absent:return False
        # Installer and receiver must share the existing root release lock.
        # Re-check durable metadata immediately before legacy admission.
        return not any(split_path_present(p) for p in (*indicators,*fragments))
    except Exception:return False


def require(valid):
    if not valid:
        raise ValueError('deployment rejected')

def verify(token, sha, digest, instance):
    import jwt
    issuer = 'https://token.actions.githubusercontent.com'
    keys = jwt.PyJWKClient(issuer + '/.well-known/jwks', timeout=10)
    key = keys.get_signing_key_from_jwt(token).key
    claims = jwt.decode(token, key, algorithms=['RS256'], issuer=issuer,
                        audience=f'tradeastra-{instance}-{sha}-{digest}',
                        options={'require':['exp','iat','jti']})
    require(claims['repository_id']=='1050382640' and claims['repository_owner_id']=='177202424')
    require(claims['ref']==REF and claims['workflow_ref']==WORKFLOW)
    require(claims['sub']==f'repo:{REPO}:environment:gcp-india-maintenance')
    require(claims['event_name'] in ('push','workflow_dispatch'))
    require(claims['event_name']=='workflow_dispatch' or claims['sha']==sha)
    return hashlib.sha256(claims['jti'].encode()).hexdigest()

def unpack(archive, directory, sha):
    with tarfile.open(archive,'r:gz') as bundle:
        total = 0
        for member in bundle:
            total += member.size
            require(total < 1024**3 and (member.isfile() or member.isdir()))
            bundle.extract(member, directory, filter='data')
    require(not (directory/'cd-success').exists() and not (directory/'.cd-managed').exists())
    require((directory/'RELEASE').read_text().strip()==sha)
    for path in ['dist/runtime/api.js','dist/runtime/worker.js','src/backtest','db/scripts/admin.mjs',
                 'contracts','package-lock.json','package.json','deploy/gcp/doctor.mjs','node_modules/pg']:
        require((directory/path).exists())

def acquire(path):
    require(Path(path)==RELEASE_LOCK)
    return acquire_release_lock()

def staged(path):
    if not re.fullmatch('[a-f0-9]{40}',path.name) or path.is_symlink() or not path.is_dir():
        return False
    marker=path/'.cd-managed'
    return (not marker.is_symlink() and marker.is_file() and marker.read_text()==path.name
            and ((path/'cd-success').is_symlink() or not (path/'cd-success').is_file()))

def publish(stage,sha):
    target=ROOT/sha
    require(not target.is_symlink())
    if target.exists():
        require(target.is_dir() and target.stat().st_uid==os.geteuid() and not target.stat().st_mode&0o022)
        for metadata in ('cd-success','.cd-managed'):
            entry=target/metadata
            require(not entry.is_symlink() and (not entry.exists() or (entry.is_file()
                    and entry.stat().st_uid==os.geteuid() and entry.stat().st_nlink==1)))
        require(not (target/'RELEASE').is_symlink() and (target/'RELEASE').read_text().strip()==sha)
        # Compare every payload entry, including nested files named like metadata.
        names={p.name for p in stage.iterdir()}
        require(names=={p.name for p in target.iterdir()}-{'cd-success','.cd-managed'})
        for name in sorted(names):
            subprocess.run(['diff','--no-dereference','-qr','--',target/name,stage/name],
                           stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,check=True)
        return
    require(sum(staged(p) for p in ROOT.iterdir())<4)
    (stage/'.cd-managed').write_text(sha)
    stage.rename(target)

# Fixed enum only: no request identifiers, exception text, headers, tokens,
# provider data or filesystem paths enter the receiver diagnostics journal.
PHASES={
    'lock','release-header','instance-zone','oidc-proof','nonce-replay',
    'disk-require-over-2-GiB','bundle-size-or-digest','archive-validation',
    'existing-release-content','staging-capacity-check-four-incomplete',
    'activation-helper','hold-service-state','activation-receipt','split-mode-fence','split-slot-dispatch',
}
OUTCOMES={
    'failed','staged-only-unsafe-metadata','maintenance-held',
    'hold-state-unverified','staged-only-unresolved-recovery',
    'activation-unconfirmed','activated','staged-only-split-mode',
}
phase='lock'

def log_phase(outcome):
    # Diagnostics are best-effort and never alter admission or a receipt.
    # A missing journal message remains inconclusive, not success.
    safe_phase=phase if phase in PHASES else 'unknown'
    safe_outcome=outcome if outcome in OUTCOMES else 'failed'
    try:
        subprocess.run(['/usr/bin/logger','-t','tradeastra-cd','--',
                        'receiver outcome='+safe_outcome+' phase='+safe_phase],
                       stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL,timeout=2,check=False,
                       env={'PATH':'/usr/bin:/bin'})
    except Exception:
        pass

def reject(outcome,message):
    log_phase(outcome)
    sys.exit(message)


def prune_old_nonce_files(directory,current,now,uid,gid):
    # Existing short-lived nonce retention only. Protected setup/intent/
    # role receipts, claims and package directories are never pruned here.
    # No following links; malformed entries retained for owner review.
    protected=None;stage=directory/'split-signed-stage.receipt.json'
    try:
        st=stage.lstat()
        # If protected receipt custody/shape is uncertain, do not prune
        # any historical nonce: the exact referenced proof must survive.
        require(stat.S_ISREG(st.st_mode) and st.st_uid==uid and st.st_gid==gid and stat.S_IMODE(st.st_mode)==0o400 and st.st_nlink==1 and 0<st.st_size<=8192)
        def stamp(x):return x.st_dev,x.st_ino,x.st_uid,x.st_gid,x.st_mode,x.st_nlink,x.st_size,x.st_mtime_ns,x.st_ctime_ns
        fd=os.open(stage,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
        try:
            require(stamp(st)==stamp(os.fstat(fd)));raw=os.read(fd,8193);require(len(raw)==st.st_size and stamp(st)==stamp(os.fstat(fd))==stamp(stage.lstat()))
        finally:os.close(fd)
        value=json.loads(raw.decode('utf8'))
        require(type(value) is dict and json.dumps(value,sort_keys=True,separators=(',',':')).encode()==raw and
            value.get('revision')=='b29-split-signed-stage-receipt.1' and value.get('status')=='signed_staged_not_activated' and
            type(value.get('approvalDigest')) is str and re.fullmatch('[a-f0-9]{64}',value['approvalDigest']))
        protected=value['approvalDigest']
    except FileNotFoundError:
        # Only absent receipt is the ordinary pre-setup case; a concurrent
        # disappearance observed after opening is uncertain, retain all.
        if 'st' in locals():return
    except Exception:return
    for old in directory.iterdir():
        if old.name in (current,protected) or not re.fullmatch('[a-f0-9]{64}',old.name):continue
        s=old.lstat()
        if not (stat.S_ISREG(s.st_mode) and s.st_uid==uid and s.st_gid==gid and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1 and s.st_mtime<now-86400):continue
        again=old.lstat()
        if (s.st_dev,s.st_ino,s.st_mtime_ns,s.st_ctime_ns)==(again.st_dev,again.st_ino,again.st_mtime_ns,again.st_ctime_ns):old.unlink()

def main():
    global phase
    os.umask(0o077)
    require(os.geteuid()==0 and ROOT.resolve(strict=True)==ROOT and ROOT.stat().st_uid==0
            and not ROOT.stat().st_mode&0o022)
    os.chdir(ROOT)
    lock = acquire('/run/tradeastra-release.lock')
    phase='release-header'
    sha,digest,token=sys.stdin.buffer.readline(16384).decode().split()
    require(re.fullmatch('[a-f0-9]{40}',sha) and re.fullmatch('[a-f0-9]{64}',digest))
    phase='instance-zone'
    req=urllib.request.Request('http://169.254.169.254/computeMetadata/v1/instance/id',
                               headers={'Metadata-Flavor':'Google'})
    instance=urllib.request.urlopen(req,timeout=3).read().decode()
    zone=urllib.request.Request('http://169.254.169.254/computeMetadata/v1/instance/zone',
                                headers={'Metadata-Flavor':'Google'})
    require(urllib.request.urlopen(zone,timeout=3).read().decode().endswith('/zones/asia-south2-a'))
    phase='oidc-proof'
    nonce=verify(token,sha,digest,instance)
    phase='nonce-replay'
    used=NONCE_DIRECTORY
    used.mkdir(mode=0o700,exist_ok=True)
    st=used.lstat();require(used.resolve(strict=True)==used and stat.S_ISDIR(st.st_mode) and st.st_uid==st.st_gid==0 and stat.S_IMODE(st.st_mode)==0o700)
    (used/nonce).touch(exist_ok=False)
    prune_old_nonce_files(used,nonce,(used/nonce).stat().st_mtime,0,0)
    phase='disk-require-over-2-GiB'
    require(shutil.disk_usage(ROOT).free>2*1024**3)
    with tempfile.TemporaryDirectory(dir=ROOT) as work:
        phase='bundle-size-or-digest'
        archive=Path(work)/'bundle'
        h=hashlib.sha256()
        with archive.open('wb') as out:
            while chunk:=sys.stdin.buffer.read(1024**2):
                require(out.tell()<300*1024**2)
                h.update(chunk)
                out.write(chunk)
        require(h.hexdigest()==digest)
        stage=Path(work)/'stage'
        stage.mkdir()
        phase='archive-validation'
        unpack(archive,stage,sha)
        subprocess.run(['chmod','-R','u+rwX,go+rX,go-w',stage],check=True)
        phase='existing-release-content' if (ROOT/sha).exists() else 'staging-capacity-check-four-incomplete'
        publish(stage,sha)
    phase='activation-helper'
    activate(sha,lock,digest,nonce)

SPLIT_DISPATCHER=Path('/usr/local/libexec/tradeastra-split-release')
def split_owner_record():
    # The marker is produced only by a separately approved trusted root
    # first-adoption/lifecycle controller. Never create/clear it here.
    path=ROOT/SPLIT_OWNER_MARKER
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC)
    try:
        before=os.fstat(fd)
        require(stat.S_ISREG(before.st_mode) and before.st_uid==before.st_gid==0 and stat.S_IMODE(before.st_mode)==0o600 and before.st_nlink==1 and 0<before.st_size<=8192)
        data=os.read(fd,8193);after=os.fstat(fd);named=path.lstat()
        require(len(data)==before.st_size and (before.st_dev,before.st_ino,before.st_mtime_ns,before.st_ctime_ns)==(after.st_dev,after.st_ino,after.st_mtime_ns,after.st_ctime_ns)==(named.st_dev,named.st_ino,named.st_mtime_ns,named.st_ctime_ns))
    finally:os.close(fd)
    def unique(pairs):
        require(len({k for k,_ in pairs})==len(pairs));return dict(pairs)
    record=json.loads(data.decode('utf8'),object_pairs_hook=unique)
    require(type(record) is dict and set(record)=={'revision','state','kernel','paper','api','dispatcherDigest'} and record['revision']=='b29-split-owner.1' and record['state']=='active')
    def artifact(value,keys):
        require(type(value) is dict and set(value)==set(keys) and re.fullmatch('[a-f0-9]{40}',value['release']) and re.fullmatch('[a-f0-9]{64}',value['closureDigest']))
    kernel,paper,api=(record[k] for k in ('kernel','paper','api'))
    artifact(kernel,('release','closureDigest','pid','starttime','lockDev','lockInode','cgroup'))
    artifact(paper,('release','closureDigest'))
    artifact(api,('slot','release','closureDigest'))
    require(type(kernel['pid']) is int and kernel['pid']>1 and all(type(kernel[k]) is int and kernel[k]>0 for k in ('starttime','lockDev','lockInode')))
    require(kernel['cgroup']=='/system.slice/tradeastra-split-kernel.service' and api['slot'] in ('a','b') and re.fullmatch('[a-f0-9]{64}',record['dispatcherDigest']))
    return record

def trusted_split_dispatcher(digest):
    # Fixed independently installed root helper, never execute release-local
    # candidate bytes. Missing/mutable/hash mismatch => staged-only.
    try:
        require(re.fullmatch('[a-f0-9]{64}',digest))
        for parent in (Path('/usr'),Path('/usr/local'),SPLIT_DISPATCHER.parent):
            s=parent.lstat();require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022)
        fd=os.open(SPLIT_DISPATCHER,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC)
        try:
            first=os.fstat(fd);require(stat.S_ISREG(first.st_mode) and first.st_uid==0 and first.st_nlink==1 and not first.st_mode&0o7022 and first.st_mode&0o100 and 0<first.st_size<=1024*1024)
            data=os.read(fd,1024*1024+1);last=os.fstat(fd);named=SPLIT_DISPATCHER.lstat()
            require(len(data)==first.st_size and (first.st_dev,first.st_ino,first.st_mtime_ns,first.st_ctime_ns)==(last.st_dev,last.st_ino,last.st_mtime_ns,last.st_ctime_ns)==(named.st_dev,named.st_ino,named.st_mtime_ns,named.st_ctime_ns))
            return hashlib.sha256(data).hexdigest()==digest
        finally:os.close(fd)
    except Exception:return False


def process_starttime(pid):
    require(type(pid) is int and pid>1)
    raw=(Path('/proc')/str(pid)/'stat').read_text();prefix,sep,fields=raw.rpartition(')')
    require(sep and prefix.startswith(str(pid)+' ('));start=fields.split()[19]
    require(start.isdecimal() and int(start)>0);return start

def record_split_dispatch_proof(nonce,sha,digest,lock):
    # This is reached only from the existing signed/nonce-consumed receiver
    # after archive verification and exact staging. No OIDC token is stored
    # or relayed. The proof is bound to this living receiver and held flock.
    require(os.geteuid()==0 and type(nonce) is str and re.fullmatch('[a-f0-9]{64}',nonce))
    require(re.fullmatch('[a-f0-9]{40}',sha) and re.fullmatch('[a-f0-9]{64}',digest))
    path=NONCE_DIRECTORY/nonce
    directory=path.parent;parent=directory.lstat()
    require(directory.resolve(strict=True)==directory and stat.S_ISDIR(parent.st_mode) and parent.st_uid==parent.st_gid==0 and stat.S_IMODE(parent.st_mode)==0o700)
    lock_id=lock_identity(lock.fileno());pid=os.getpid()
    record={'revision':'b29-signed-dispatch.1','release':sha,'archiveDigest':digest,'approvalDigest':nonce,'receiverPid':pid,
        'receiverStarttime':process_starttime(pid),'lockDev':lock_id[0],'lockInode':lock_id[1]}
    wire=json.dumps(record,sort_keys=True,separators=(',',':')).encode()
    fd=os.open(path,os.O_WRONLY|os.O_NOFOLLOW|os.O_CLOEXEC)
    try:
        before=os.fstat(fd);named=path.lstat()
        require(stat.S_ISREG(before.st_mode) and before.st_uid==before.st_gid==0 and stat.S_IMODE(before.st_mode)==0o600 and before.st_nlink==1 and before.st_size==0 and
            (before.st_dev,before.st_ino)==(named.st_dev,named.st_ino))
        require(os.write(fd,wire)==len(wire));os.fsync(fd)
        after=os.fstat(fd);named=path.lstat()
        require(after.st_uid==after.st_gid==0 and stat.S_IMODE(after.st_mode)==0o600 and after.st_nlink==1 and after.st_size==len(wire) and
            (after.st_dev,after.st_ino)==(before.st_dev,before.st_ino)==(named.st_dev,named.st_ino) and lock_identity(lock.fileno())==lock_id and process_starttime(pid)==record['receiverStarttime'])
    finally:os.close(fd)
    return nonce

def dispatch_split_release(sha,digest,lock,nonce):
    global phase
    phase='split-mode-fence'
    try:
        require(lock is not None and re.fullmatch('[a-f0-9]{64}',digest))
        require(not any(split_path_present(ROOT/name) for name in ('maintenance.hold','.recovery','.rolling','.spot-config')))
        before=split_owner_record();require(trusted_split_dispatcher(before['dispatcherDigest']))
        proof=record_split_dispatch_proof(nonce,sha,digest,lock)
    except Exception:reject('staged-only-split-mode','failed staged-only '+sha+' split owner or protected slot dispatcher unqualified')
    phase='split-slot-dispatch'
    result=subprocess.run([str(SPLIT_DISPATCHER),sha,digest,str(lock.fileno()),proof],stdout=subprocess.PIPE,
        env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin'},pass_fds=(lock.fileno(),))
    if result.returncode:reject('activation-unconfirmed','failed split activation unconfirmed. Existing owner remains protected; inspect trusted slot dispatcher')
    phase='activation-receipt'
    after=split_owner_record()
    # Exact retained kernel and PAPER, protected helper identity, independently
    # admitted target API and no recovery metadata. Never fall back to legacy.
    require(result.stdout==('activated '+sha+'\n').encode() and after['kernel']==before['kernel'] and after['paper']==before['paper'] and
        after['dispatcherDigest']==before['dispatcherDigest'] and after['api']['release']==sha and
        (after['api']==before['api'] if before['api']['release']==sha else after['api']['slot']!=before['api']['slot']) and
        not any(split_path_present(ROOT/name) for name in ('maintenance.hold','.recovery','.rolling','.spot-config')))
    log_phase('activated');print('activated '+sha)

FIRST_ADOPTION_APPROVAL=Path('/etc/tradeastra/split/first-adoption.approval.json')
FIRST_ADOPTION_INTENT=NONCE_DIRECTORY/'split-first-adoption.intent.json'
SPLIT_SETUP_APPROVAL=NONCE_DIRECTORY/'split-setup.approval.json'
SPLIT_SETUP_HELPER=Path('/usr/local/libexec/tradeastra-split-setup')
def load_split_setup():
    # Fixed independently root-approved setup helper; do not run an
    # untrusted candidate file or take path/command from the release.
    import importlib.util,importlib.machinery
    def checked(path,limit,mode=None):
        require(path.resolve(strict=True)==path)
        for parent in path.parents:
            s=parent.lstat();require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o7022)
        s=path.lstat();require(stat.S_ISREG(s.st_mode) and s.st_uid==s.st_gid==0 and s.st_nlink==1 and not s.st_mode&0o7022 and 0<s.st_size<=limit and (mode is None or stat.S_IMODE(s.st_mode)==mode))
        def stamp(x):return x.st_dev,x.st_ino,x.st_uid,x.st_gid,x.st_mode,x.st_nlink,x.st_size,x.st_mtime_ns,x.st_ctime_ns
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
        try:
            require(stamp(s)==stamp(os.fstat(fd)));raw=os.read(fd,limit+1);require(len(raw)==s.st_size and stamp(s)==stamp(os.fstat(fd))==stamp(path.lstat()));return raw
        finally:os.close(fd)
    raw=checked(SPLIT_SETUP_APPROVAL,32768,0o400);v=json.loads(raw.decode('utf8'))
    require(type(v) is dict and json.dumps(v,sort_keys=True,separators=(',',':')).encode()==raw and type(v.get('setupHelperDigest')) is str and re.fullmatch('[a-f0-9]{64}',v['setupHelperDigest']))
    require(hashlib.sha256(checked(SPLIT_SETUP_HELPER,2*1024**2,0o755)).hexdigest()==v['setupHelperDigest'])
    loader=importlib.machinery.SourceFileLoader('installed_protected_split_setup',str(SPLIT_SETUP_HELPER))
    spec=importlib.util.spec_from_loader(loader.name,loader);module=importlib.util.module_from_spec(spec);sys.modules[loader.name]=module;loader.exec_module(module)
    require(checked(SPLIT_SETUP_APPROVAL,32768,0o400)==raw and hashlib.sha256(checked(SPLIT_SETUP_HELPER,2*1024**2,0o755)).hexdigest()==v['setupHelperDigest'] and module.validate_setup(raw)==v)
    return module

def first_adoption_approval(sha,digest,nonce):
    # A completely separate root-protected, exact request approval; ordinary
    # signed testing releases or merely installed split files never qualify.
    path=FIRST_ADOPTION_APPROVAL
    require(os.geteuid()==0 and path.resolve(strict=True)==path)
    for parent in path.parents:
        st=parent.lstat();require(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o7022)
    first=path.lstat()
    require(stat.S_ISREG(first.st_mode) and first.st_uid==first.st_gid==0 and stat.S_IMODE(first.st_mode)==0o400 and first.st_nlink==1 and 0<first.st_size<=16384)
    def stamp(st):return st.st_dev,st.st_ino,st.st_uid,st.st_gid,st.st_mode,st.st_nlink,st.st_size,st.st_mtime_ns,st.st_ctime_ns
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
    try:
        require(stamp(first)==stamp(os.fstat(fd)));raw=os.read(fd,16385)
        require(len(raw)==first.st_size and stamp(first)==stamp(os.fstat(fd))==stamp(path.lstat()))
    finally:os.close(fd)
    record=json.loads(raw.decode('utf8'))
    names={'revision','scope','release','archiveDigest','approvalDigest','legacyRelease','artifactDigest','roleBundleDigest','legacyFenceDigest','dispatcherDigest','legacyHelperDigest','supervisorFragmentDigest','kernelSelectorDigest','legacyExit'}
    require(type(record) is dict and set(record)==names and json.dumps(record,sort_keys=True,separators=(',',':')).encode()==raw)
    require(record['revision']=='b29-protected-first-adoption.1' and record['scope']=='protected_first_adoption.1')
    require((record['release'],record['archiveDigest'],record['approvalDigest'])==(sha,digest,nonce) and re.fullmatch('[a-f0-9]{40}',sha) and re.fullmatch('[a-f0-9]{40}',record['legacyRelease']) and sha!=record['legacyRelease'])
    require(all(type(record[k]) is str and re.fullmatch('[a-f0-9]{64}',record[k]) for k in ('archiveDigest','approvalDigest','artifactDigest','roleBundleDigest','legacyFenceDigest','dispatcherDigest','legacyHelperDigest','supervisorFragmentDigest','kernelSelectorDigest')))
    expected_groups={'api':'/system.slice/system-tradeastra.slice/tradeastra@api.service','worker':'/system.slice/system-tradeastra.slice/tradeastra@worker.service','child':'/system.slice/system-tradeastra.slice/tradeastra@worker.service'}
    pins=record['legacyExit'];require(type(pins) is dict and set(pins)==set(expected_groups))
    for role,group in expected_groups.items():
        pin=pins[role];require(type(pin) is dict and set(pin)=={'pid','starttime','cgroup'} and type(pin['pid']) is int and pin['pid']>1 and type(pin['starttime']) is int and pin['starttime']>0 and pin['cgroup']==group)
    require(len({pin['pid'] for pin in pins.values()})==3)
    return record

def dispatch_first_adoption(sha,digest,lock,nonce):
    global phase
    phase='split-mode-fence'
    try:
        require(lock is not None and not split_path_present(ROOT/SPLIT_OWNER_MARKER))
        require(not any(split_path_present(ROOT/name) for name in ('maintenance.hold','.recovery','.rolling','.spot-config')))
        # Only the current signed request may perform a one-time seal.
        # A pre-existing approval means partial/previous transition and
        # must go to protected recovery, never automatic reuse/retry.
        require(not split_path_present(FIRST_ADOPTION_APPROVAL) and split_path_present(FIRST_ADOPTION_INTENT))
        setup=load_split_setup()
        proof=record_split_dispatch_proof(nonce,sha,digest,lock)
        setup.seal_first_adoption(sys.modules[__name__],sha,digest,nonce,lock)
        approved=first_adoption_approval(sha,digest,nonce)
        require((ROOT/'current').is_symlink() and (ROOT/'current').resolve(strict=True)==ROOT/approved['legacyRelease'])
        require(trusted_split_dispatcher(approved['dispatcherDigest']))
    except Exception:reject('staged-only-split-mode','failed staged-only '+sha+' first-adoption approval or protected prerequisites unqualified')
    phase='split-slot-dispatch'
    result=subprocess.run([str(SPLIT_DISPATCHER),sha,digest,str(lock.fileno()),proof],stdout=subprocess.PIPE,env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin'},pass_fds=(lock.fileno(),))
    if result.returncode:reject('activation-unconfirmed','failed first-adoption activation unconfirmed; inspect protected owner mode')
    phase='activation-receipt'
    after=split_owner_record()
    require(result.stdout==('activated '+sha+'\n').encode() and after['dispatcherDigest']==approved['dispatcherDigest'] and
      all(after[k]['release']==sha and after[k]['closureDigest']==approved['artifactDigest'] for k in ('kernel','paper','api')) and after['api']['slot']=='a' and
      not any(split_path_present(ROOT/name) for name in ('maintenance.hold','.recovery','.rolling','.spot-config')))
    log_phase('activated');print('activated '+sha)

def activate(sha,lock,digest=None,nonce=None):
    global phase
    phase='activation-helper'
    print('verified-staged '+sha,file=sys.stderr,flush=True)
    if split_path_present(ROOT/SPLIT_OWNER_MARKER):
        return dispatch_split_release(sha,digest,lock,nonce)
    if split_path_present(FIRST_ADOPTION_APPROVAL) or split_path_present(FIRST_ADOPTION_INTENT):
        return dispatch_first_adoption(sha,digest,lock,nonce)
    if split_path_present(SPLIT_SETUP_APPROVAL):
        # A separately protected setup reservation stages only the exact
        # signed archive; never runs legacy deployment or split activation.
        phase='split-mode-fence'
        try:
            require(lock is not None and type(nonce) is str and re.fullmatch('[a-f0-9]{64}',nonce))
            setup=load_split_setup()
            setup.qualify_signed_staging(sys.modules[__name__],sha,digest,nonce,lock)
        except Exception:reject('staged-only-split-mode','failed staged-only '+sha+' split setup staging unqualified')
        reject('staged-only-split-mode','staged-only '+sha+' split setup reservation verified, activation forbidden')
    phase='split-mode-fence'
    if not legacy_split_absent(ROOT):reject('staged-only-split-mode','failed staged-only '+sha+' legacy owner mode unverified')
    phase='activation-helper'
    if (ROOT/'.spot-config').is_symlink() or (ROOT/'maintenance.hold').is_symlink() or (ROOT/'.recovery').is_symlink():
        reject('staged-only-unsafe-metadata','failed staged-only unsafe maintenance metadata')
    if (ROOT/'maintenance.hold').exists():
        phase='hold-service-state'
        stopped=all(subprocess.run(['systemctl','show','-p','ActiveState','--value',unit],
            capture_output=True,timeout=10,check=True).stdout.strip()==b'inactive'
            for unit in ('tradeastra@api.service','tradeastra@worker.service'))
        status='maintenance-held' if stopped else 'failed hold-present-check-service-state'
        reject('maintenance-held' if stopped else 'hold-state-unverified',
               status+' staged-only '+sha+' inspect hold and recovery record before resuming')
    if (ROOT/'.spot-config').exists() or (ROOT/'.recovery').exists():
        reject('staged-only-unresolved-recovery','failed staged-only '+sha+' unresolved recovery record requires owner review')
    result=subprocess.run(['/usr/local/libexec/tradeastra-activate',sha,'--release-lock-fd='+str(lock.fileno())],stdout=subprocess.PIPE,
        env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin'},pass_fds=(lock.fileno(),))
    if result.returncode:
        reject('activation-unconfirmed','failed activation unconfirmed. Inspect the helper phase and tradeastra-cd journal.')
    phase='activation-receipt'
    require(result.stdout==('activated '+sha+'\n').encode() and (ROOT/'current').is_symlink()
            and (ROOT/'current').resolve(strict=True)==ROOT/sha and not (ROOT/'maintenance.hold').exists()
            and not (ROOT/'.recovery').exists() and not (ROOT/'.rolling').exists()
            and not (ROOT/'.spot-config').exists() and not (ROOT/'.spot-config').is_symlink())
    log_phase('activated')
    print('activated '+sha)

def run_receiver():
    try:
        main()
    except Exception:
        reject('failed','failed phase='+ (phase if phase in PHASES else 'unknown') +
               ' inspect receiver prerequisites and tradeastra-cd journal')

if __name__=='__main__':
    run_receiver()
