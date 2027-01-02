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
# Actual retained FD under a distinct unprivileged child in this disposable
# PID namespace. The parent publishes synthetic fixed-file bytes matching
# that child only; no claim of actual GCP or scan-qualified owner issuance.
import fcntl,select,signal,uuid
# Use the already isolated writable tmpfs; the container root is deliberately read-only.
lock=control/('fixture-retained-'+uuid.uuid4().hex)
fd=os.open(lock,os.O_CREAT|os.O_EXCL|os.O_RDONLY,0o600);os.close(fd)
root_r,child_w=os.pipe();child_r,root_w=os.pipe()
pid=os.fork()
if pid==0:
 try:
  os.close(root_r);os.close(root_w)
  held=os.open(lock,os.O_RDONLY|os.O_NOFOLLOW);fcntl.flock(held,fcntl.LOCK_EX|fcntl.LOCK_NB)
  for descriptor in (held,child_w,child_r):os.set_inheritable(descriptor,True)
  os.write(child_w,str(held).encode()+b"\n")
  assert os.read(child_r,1)==b"G"
  pin=dict(release='a'*40,closureDigest='b'*64,kernelPid=os.getpid(),kernelStartTime=str(m.read_starttime(os.getpid())),
    lockDev=str(os.fstat(held).st_dev),lockInode=str(os.fstat(held).st_ino),kernelUid=2101,socketGid=2103,lockFd=held)
  os.setgroups([2103]);os.setgid(2103);os.setuid(2101)
  os.execve('/usr/local/bin/node',['node','/fixture/retained-lock.mjs',json.dumps(pin),str(child_w),str(child_r)],
    {'PATH':'/usr/local/bin:/usr/bin:/bin','B29_HOSTED_FIXTURE':'1'})
 except BaseException:os._exit(1)
os.close(child_w);os.close(child_r)
held_writer=None;waited=False
try:
 assert select.select([root_r],[],[],5)[0];held=int(os.read(root_r,32).strip())
 identity=(lock.stat().st_dev,lock.stat().st_ino)
 assert m.read_lock_owner(identity,pid,held)['exclusive']
 expected_child=dict(release='a'*40,closureDigest='b'*64,kernel=dict(pid=pid,starttime=m.read_starttime(pid)),lockIdentity=identity,socketGid=2103)
 held_writer=m._RootReceiptPublication(expected_child,2103,physical=True)
 now=time.monotonic_ns()//1_000_000
 value=dict(revision='b29-kernel-physical-owner.1',release='a'*40,closureDigest='b'*64,kernelPid=pid,kernelStartTime=str(m.read_starttime(pid)),
  lockDev=str(identity[0]),lockInode=str(identity[1]),bootId=Path('/proc/sys/kernel/random/boot_id').read_text().strip(),issuedMonoMs=now,expiresMonoMs=now+1500,nonce='c'*64)
 held_writer._publish(json.dumps(value,separators=(',',':'),sort_keys=True).encode())
 os.write(root_w,b"G");assert select.select([root_r],[],[],5)[0];assert os.read(root_r,1)==b"R"
 held_writer.withdraw();assert not physical_target.exists()
 os.write(root_w,b"W")
 for _ in range(100):
  child,status=os.waitpid(pid,os.WNOHANG)
  if child:waited=True;assert os.WIFEXITED(status) and os.WEXITSTATUS(status)==0;break
  time.sleep(.05)
 else:raise AssertionError("retained-lock child timed out")
finally:
 if not waited:
  try:os.kill(pid,signal.SIGKILL)
  except ProcessLookupError:pass
  os.waitpid(pid,0)
 if held_writer:held_writer.close()
 os.close(root_r);os.close(root_w);lock.unlink()
assert not list(control.iterdir())
print('HOSTED_ROOT_RECEIPT_PUBLICATION_PASS exact_root_inode_atomic_replace_withdraw_unprivileged_read_only')
