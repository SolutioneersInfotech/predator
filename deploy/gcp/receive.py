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

def main():
    os.umask(0o077)
    os.chdir(ROOT)
    lock = acquire('/run/tradeastra-release.lock')
    sha,digest,token=sys.stdin.buffer.readline(16384).decode().split()
    require(re.fullmatch('[a-f0-9]{40}',sha) and re.fullmatch('[a-f0-9]{64}',digest))
    req=urllib.request.Request('http://169.254.169.254/computeMetadata/v1/instance/id',
                               headers={'Metadata-Flavor':'Google'})
    instance=urllib.request.urlopen(req,timeout=3).read().decode()
    zone=urllib.request.Request('http://169.254.169.254/computeMetadata/v1/instance/zone',
                                headers={'Metadata-Flavor':'Google'})
    require(urllib.request.urlopen(zone,timeout=3).read().decode().endswith('/zones/asia-south2-a'))
    nonce=verify(token,sha,digest,instance)
    used=Path('/var/lib/tradeastra-cd')
    used.mkdir(mode=0o700,exist_ok=True)
    (used/nonce).touch(exist_ok=False)
    for old in used.iterdir():
        if old.stat().st_mtime < (used/nonce).stat().st_mtime-86400:
            old.unlink()
    require(shutil.disk_usage(ROOT).free>2*1024**3)
    with tempfile.TemporaryDirectory(dir=ROOT) as work:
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
        unpack(archive,stage,sha)
        subprocess.run(['chmod','-R','u+rwX,go+rX,go-w',stage],check=True)
        target=ROOT/sha
        if target.exists():
            require(not target.is_symlink() and (target/'RELEASE').read_text().strip()==sha)
            if (target/'cd-success').is_file():
                (stage/'cd-success').touch()
            subprocess.run(['diff','-qr',target,stage],stdout=subprocess.DEVNULL,check=True)
        else:
            require(sum(1 for p in ROOT.iterdir() if re.fullmatch('[0-9a-f]{40}',p.name)
                        and not (p/'cd-success').exists())<4)
            stage.rename(target)
    subprocess.run(['/usr/local/libexec/tradeastra-activate',sha],check=True,
                   env={'PATH':'/usr/sbin:/usr/bin:/sbin:/bin'},pass_fds=(lock.fileno(),))

if __name__=='__main__':
    try:
        main()
    except Exception:
        sys.exit('Release rejected or activation failed. Check protected VM deployment records.')
