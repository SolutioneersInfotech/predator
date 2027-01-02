"""Staged protected split release classifier (not an activator).
Only an independently measured, byte-compatible API-only candidate may enter
the existing approved alternating-slot replacement policy. No service, role,
migration, provider, installer, rollback or selector mutation here.
"""
import hashlib,os,re,stat
from pathlib import Path
ROOTS=('RELEASE','contracts','db','deploy','dist','node_modules','package-lock.json','package.json','src')
# Deliberately narrow. Shared startup, kernel/PAPER, schemas, contracts,
# dependencies and deployment helpers must still match retained artifacts.
PROTOCOLS={'control.sock':'testnet-control-read.2','command.sock':'testnet-control-command.1','retirement.sock':'testnet-control-retirement.1','refresh.sock':'testnet-control-refresh.1','admission.sock':'testnet-control-admission.1','reveal.sock':'testnet-control-reveal.1','enroll.sock':'testnet-control-enroll.1','disconnect.sock':'testnet-control-disconnect.1'}
API_ONLY=frozenset(('src/runtime/stagedApiComposition.ts','dist/runtime/stagedApiComposition.js',
 'dist/runtime/stagedApiComposition.js.map','dist/runtime/stagedApiComposition.d.ts','dist/runtime/stagedApiComposition.d.ts.map'))
class UnqualifiedRelease(Exception):pass
def require(ok):
 if not ok:raise UnqualifiedRelease()
def sha(v,n):return type(v) is str and re.fullmatch('[a-f0-9]{'+str(n)+'}',v) is not None
def stamp(s):return s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns
def non_api_inventory(directory,release,*,installed=False):
    require(os.geteuid()==0 and sha(release,40) and directory.name==release and directory.resolve(strict=True)==directory)
    result={};seen_api=set();entries=0;total=0
    def walk(path,rel,depth):
        nonlocal entries,total
        entries+=1;require(entries<=200000 and depth<=100)
        before=path.lstat();require(before.st_uid==0 and not before.st_mode&0o7022)
        if stat.S_ISDIR(before.st_mode):
            names=sorted(x.name for x in path.iterdir())
            payload=names;metadata_stamps=[]
            if not rel:
                if installed:
                    require('.cd-managed' in names)
                    for name in ('.cd-managed','cd-success'):
                        if name not in names:continue
                        marker=path/name;st=marker.lstat();expected=release.encode() if name=='.cd-managed' else b''
                        require(stat.S_ISREG(st.st_mode) and st.st_uid==st.st_gid==0 and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1 and st.st_size==len(expected))
                        metadata_stamps.append((marker,st))
                        fd=os.open(marker,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
                        try:require(stamp(os.fstat(fd))==stamp(st) and os.read(fd,len(expected)+1)==expected and stamp(os.fstat(fd))==stamp(st)==stamp(marker.lstat()))
                        finally:os.close(fd)
                    payload=[name for name in names if name not in ('.cd-managed','cd-success')]
                require(tuple(payload)==ROOTS)
            if rel:result[rel]=('directory',stat.S_IMODE(before.st_mode))
            for name in payload:
                require(name not in ('.','..') and '\ufffd' not in name)
                walk(path/name,(rel+'/' if rel else '')+name,depth+1)
            require(stamp(before)==stamp(path.lstat()) and all(stamp(st)==stamp(marker.lstat()) for marker,st in metadata_stamps) and names==sorted(x.name for x in path.iterdir()));return
        require(stat.S_ISREG(before.st_mode) and before.st_nlink==1 and 0<=before.st_size<=1024**3)
        total+=before.st_size;require(total<1024**3)
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
        try:
            require(stamp(os.fstat(fd))==stamp(before));h=hashlib.sha256();size=0
            while True:
                b=os.read(fd,65536)
                if not b:break
                size+=len(b);require(size<=before.st_size);h.update(b)
            require(size==before.st_size and stamp(os.fstat(fd))==stamp(before)==stamp(path.lstat()))
            digest=h.hexdigest()
            if rel=='RELEASE':require(digest==hashlib.sha256((release+'\n').encode()).hexdigest())
            elif rel in API_ONLY:seen_api.add(rel)
            else:result[rel]=('file',stat.S_IMODE(before.st_mode),size,digest)
        finally:os.close(fd)
    walk(directory,'',0);require({'src/runtime/stagedApiComposition.ts','dist/runtime/stagedApiComposition.js'}<=seen_api);return result
def api_only_inventories(kernel,paper,candidate):
    return type(kernel) is dict and type(paper) is dict and type(candidate) is dict and kernel==paper==candidate
def plan_api_slot_release(base,state,target,measured,abi,*,installed=False):
    """Read-only protected preflight; all measurements supplied independently.
    No implicit rollback or arbitrary release selection. This only returns a
    candidate for the root-owned slot controller's separate approved gap.
    """
    try:
        require(os.geteuid()==0 and type(state) is dict and state.get('revision')=='b29-split-owner.1' and state.get('state')=='active')
        require(sha(target,40) and state['api']['slot'] in ('a','b'))
        require(target not in (state['kernel']['release'],state['paper']['release'],state['api']['release']))
        for role in ('kernel','paper','api'):
            pin=state[role];a=measured[role]
            require(sha(pin['release'],40) and sha(pin['closureDigest'],64) and a['format']=='tradeastra-kernel-full-artifact-v1' and a['release']==pin['release'] and a['digest']==pin['closureDigest'])
        candidate=measured['candidate'];require(candidate['format']=='tradeastra-kernel-full-artifact-v1' and candidate['release']==target and sha(candidate['digest'],64))
        def compat(key):
            x=abi[key];require(x['format']=='tradeastra-private-abi-content-evidence-v1' and x['fullArtifactDigest']==measured[key]['digest'] and x['release']==measured[key]['release'])
            require(x['protocols']==PROTOCOLS and sha(x['abiContractDigest'],64) and sha(x['schemaDigest'],64))
            return {k:x[k] for k in ('protocols','abiContractDigest','schemaDigest')}
        require(compat('kernel')==compat('paper')==compat('api')==compat('candidate'))
        k=non_api_inventory(base/state['kernel']['release'],state['kernel']['release'],installed=installed)
        p=k if state['paper']['release']==state['kernel']['release'] else non_api_inventory(base/state['paper']['release'],state['paper']['release'],installed=installed)
        target_inventory=non_api_inventory(base/target,target,installed=installed)
        require(api_only_inventories(k,p,target_inventory))
        # Existing active API must also be an independently measured byte-
        # compatible slot from this retained kernel/PAPER lineage.
        current=k if state['api']['release']==state['kernel']['release'] else non_api_inventory(base/state['api']['release'],state['api']['release'],installed=installed)
        require(current==k)
        return {'revision':'b29-protected-api-slot-plan.1','activation':'FORBIDDEN','status':'candidate_only',
          'fromSlot':state['api']['slot'],'toSlot':'b' if state['api']['slot']=='a' else 'a',
          'kernelRelease':state['kernel']['release'],'paperRelease':state['paper']['release'],'apiRelease':target,'apiClosureDigest':candidate['digest']}
    except Exception:raise UnqualifiedRelease() from None
if __name__=='__main__':
    # The protected receiver route may only invoke a separately installed,
    # independently approved trusted lifecycle dispatcher. This staged
    # classifier is not that activator and must never return activation.
    raise SystemExit('split release dispatcher not activated; protected lifecycle controller required')
