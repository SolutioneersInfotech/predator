"""Disposable hosted no-network root/other UID file publication fixture only.
Synthetic receipt validates the atomic writer, not physical owner evidence.
The separate host custody probe exercises real peer/physical flock issuance.
"""
import os,sys,json,time,stat,importlib.util,subprocess
from pathlib import Path
assert os.environ.get('B29_HOSTED_FIXTURE')=='1' and Path('/.dockerenv').exists() and os.geteuid()==0
assert list(Path('/sys/class/net').iterdir())==[Path('/sys/class/net/lo')]
directory=Path('/run/tradeastra-kernel-readiness')
assert any(line.split()[4]==str(directory) and ' - tmpfs ' in line for line in Path('/proc/self/mountinfo').read_text().splitlines())
assert directory.is_dir() and not list(directory.iterdir())
spec=importlib.util.spec_from_file_location('fixture_custody','/fixture/kernel-host-custody.py')
m=importlib.util.module_from_spec(spec);sys.modules[spec.name]=m;spec.loader.exec_module(m)
gid=2104;uid=2104;directory.chmod(0o750);os.chown(directory,0,gid)
target=directory/'paper.json';expected=dict(release='a'*40,closureDigest='b'*64,kernel=dict(pid=101,starttime=42),lockIdentity=(3,4))
def wire(nonce='c'*64,stale=False):
 now=time.monotonic_ns()//1_000_000
 if stale:now=1
 return json.dumps(dict(revision='b29-kernel-owner-receipt.1',release=expected['release'],closureDigest=expected['closureDigest'],kernelPid=101,kernelStartTime='42',
     lockDev='3',lockInode='4',bootId=Path('/proc/sys/kernel/random/boot_id').read_text().strip(),scanMonoMs=now,issuedMonoMs=now,expiresMonoMs=now+1500,nonce=nonce),
     separators=(',',':'),sort_keys=True).encode()
def reject(work):
 try:work()
 except m.Unverified:return
 raise AssertionError('unexpected positive fixture result')
publisher=m._RootReceiptPublication(expected,gid)
try:
 first=wire();publisher._publish(first);s=target.lstat()
 assert s.st_uid==0 and s.st_gid==gid and stat.S_IMODE(s.st_mode)==0o640 and s.st_nlink==1 and target.read_bytes()==first
 # The PAPER synthetic UID can read but cannot mutate/unlink root custody.
 child="""
 import os
 from pathlib import Path
 p=Path('/run/tradeastra-kernel-readiness/paper.json')
 assert len(p.read_bytes())>0
 for f in (lambda:p.write_text('wrong'),lambda:p.unlink(),lambda:p.with_name('foreign').write_text('wrong')):
  try:f()
  except PermissionError:continue
  raise AssertionError('unprivileged write unexpectedly succeeded')
 """
 import textwrap
 subprocess.run([sys.executable,'-c',textwrap.dedent(child).lstrip()],user=uid,group=gid,extra_groups=[],check=True,timeout=5)
 nxt=wire('d'*64);publisher._publish(nxt);assert target.read_bytes()==nxt and target.lstat().st_ino!=s.st_ino
 # Stale/unverified bytes withdraw only the publisher's own existing inode.
 reject(lambda:publisher._publish(wire(stale=True)));assert not target.exists()
 publisher._publish(wire());held=target.with_name('fixture-held');target.rename(held)
 target.write_text('foreign root fixture');os.chown(target,0,gid);target.chmod(0o640)
 reject(publisher.withdraw);assert target.read_text()=='foreign root fixture'
 target.unlink();held.unlink();publisher.withdraw();assert not target.exists()
 # Never replace a predecessor/foreign existing name, even if root owns it.
 target.write_text('foreign root fixture')
 reject(lambda:m._RootReceiptPublication(expected,gid));assert target.read_text()=='foreign root fixture';target.unlink()
 publisher._publish(wire());target.write_text('mutated root fixture');reject(publisher.withdraw);assert target.read_text()=='mutated root fixture';target.unlink();publisher.withdraw()
 assert not list(directory.iterdir())
finally:publisher.close()
# Separate fixed root physical-proof file, synthetic bytes only. No real
# operator or process promotion; paired host custody test validates issuance.
control=Path('/run/tradeastra-control')
assert any(line.split()[4]==str(control) and ' - tmpfs ' in line for line in Path('/proc/self/mountinfo').read_text().splitlines())
assert control.is_dir() and not list(control.iterdir())
os.chown(control,0,2103);control.chmod(0o750)
physical=dict(expected,socketGid=2103)
physical_target=control/'kernel-owner.json'
physical_writer=m._RootReceiptPublication(physical,2103,physical=True)
try:
 value=json.loads(wire());value.pop('scanMonoMs');value['revision']='b29-kernel-physical-owner.1'
 raw=json.dumps(value,separators=(',',':'),sort_keys=True).encode()
 physical_writer._publish(raw)
 st=physical_target.lstat()
 assert st.st_uid==0 and st.st_gid==2103 and stat.S_IMODE(st.st_mode)==0o640 and physical_target.read_bytes()==raw
 reject(lambda:physical_writer._publish(wire()));assert not physical_target.exists()
finally:physical_writer.close()
assert not list(control.iterdir())
print('HOSTED_ROOT_RECEIPT_PUBLICATION_PASS exact_root_inode_atomic_replace_withdraw_unprivileged_read_only')
