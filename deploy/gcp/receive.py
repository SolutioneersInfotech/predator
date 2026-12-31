#!/usr/bin/python3 -I
"""Installed under /usr/local/sbin by root. Accept only signed, single-use releases."""
import fcntl
import hashlib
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
REPO = 'SolutioneersInfotech/predator'
REF = 'refs/heads/testing'
WORKFLOW = REPO + '/.github/workflows/gcp-release.yml@' + REF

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
    lock=open(path,'a')
    try:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        return lock
    except Exception:
        lock.close()
        raise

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
    'activation-helper','hold-service-state','activation-receipt',
}
OUTCOMES={
    'failed','staged-only-unsafe-metadata','maintenance-held',
    'hold-state-unverified','staged-only-unresolved-recovery',
    'activation-unconfirmed','activated',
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
    used=Path('/var/lib/tradeastra-cd')
    used.mkdir(mode=0o700,exist_ok=True)
    (used/nonce).touch(exist_ok=False)
    for old in used.iterdir():
        if old.stat().st_mtime < (used/nonce).stat().st_mtime-86400:
            old.unlink()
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
    activate(sha,lock)

def activate(sha,lock):
    global phase
    phase='activation-helper'
    print('verified-staged '+sha,file=sys.stderr,flush=True)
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
    result=subprocess.run(['/usr/local/libexec/tradeastra-activate',sha],stdout=subprocess.PIPE,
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
