"""Owned disposable filesystem setup only. Role launch has no fixture fallback:
deploy/gcp/staged-split-bootstrap.py is the sole actual executable path.
"""
import os,sys,stat
from pathlib import Path
assert os.environ.get('B29_HOSTED_COMPOSITION_DISPOSABLE')=='1' and Path('/.dockerenv').exists() and os.geteuid()==0
assert os.listdir('/sys/class/net')==['lo'] and len(Path('/proc/net/route').read_text().splitlines())==1
root=Path('/opt/tradeastra');control=Path('/run/tradeastra-control');paper=Path('/run/tradeastra-kernel-readiness');lock=root/'.kernel-owner.lock'
mode=sys.argv[1]
def directory(path,uid,gid,mode):
 path.mkdir(parents=True,exist_ok=True);os.chown(path,uid,gid);path.chmod(mode)
if mode=='init':
 assert len(sys.argv)==2;directory(root,0,0,0o755);directory(control,0,2103,0o750);directory(control/'sockets',2101,2103,0o750);directory(paper,0,2104,0o750)
 fd=os.open(lock,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600);os.close(fd)
 (root/'current').symlink_to('a'*40)
elif mode=='switch-current':
 assert len(sys.argv)==2 and os.readlink(root/'current')=='a'*40
 (root/'current.fixture-next').symlink_to('b'*40);os.replace(root/'current.fixture-next',root/'current')
else:raise RuntimeError('unknown disposable setup mode')
