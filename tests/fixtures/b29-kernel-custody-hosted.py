"""Dedicated GitHub-hosted Linux fixture driver; disposable Docker only.
Does not run on a connected host, attach to existing containers, or mount host
runtime/user credentials. Host /proc and cgroup verification is read-only.
"""
import os,sys,json,subprocess,time,uuid,importlib.util,stat,socket
from pathlib import Path
assert os.environ.get('GITHUB_ACTIONS')=='true' and os.environ.get('RUNNER_ENVIRONMENT')=='github-hosted' and os.environ.get('B29_HOSTED_FIXTURE')=='1' and os.geteuid()==0
repo=Path(__file__).resolve().parents[2]
F=repo/'deploy/gcp/kernel-host-custody.py';sp=importlib.util.spec_from_file_location('kernel_host_custody',F);m=importlib.util.module_from_spec(sp);sys.modules[sp.name]=m;sp.loader.exec_module(m)
id='b29-custody-fixture-'+uuid.uuid4().hex[:12];rv=id+'-release';sv=id+'-socket';kn=id+'-kernel';an=id+'-api';image='b29-kernel-custody-fixture:local';R='a'*40;N='b'*40
containers=[];volumes=[]
def docker(*args):return subprocess.check_output(['docker',*args],text=True,timeout=45).strip()
def expect_reject(fn):
 try:fn()
 except m.Unverified:return
 raise RuntimeError('expected custody refusal')
def shared():
 return ['--network','none','--read-only','--pids-limit','64','--memory','256m','--security-opt','no-new-privileges','--cap-drop','ALL','--cap-add','CHOWN','--cap-add','SETUID','--cap-add','SETGID','--cap-add','DAC_OVERRIDE','--cap-add','FOWNER','--tmpfs','/tmp:rw,noexec,nosuid,nodev,mode=1777','--env','B29_HOSTED_FIXTURE=1',
  '--mount',f'type=volume,source={rv},target=/opt/tradeastra','--mount',f'type=volume,source={sv},target=/run/tradeastra-control',
  '--mount',f'type=bind,source={repo}/tests/fixtures/b29-kernel-custody-container.py,target=/fixture/container.py,readonly',
  '--mount',f'type=bind,source={repo}/deploy/gcp/kernel-closure.mjs,target=/fixture/kernel-closure.mjs,readonly',
  '--mount',f'type=bind,source={repo}/dist/runtime/testnetCrossUidPath.js,target=/fixture/testnetCrossUidPath.js,readonly']
def short(mode):return docker('run','--rm',*shared(),image,'python3','/fixture/container.py',mode)
def start(name,role):
 containers.append(name);return docker('run','-d','--name',name,*shared(),image,'python3','/fixture/container.py',role)
def ready(name,marker):
 for _ in range(100):
  if marker in docker('logs',name).splitlines():return
  assert docker('inspect','--format','{{.State.Running}}',name)=='true';time.sleep(.1)
 raise RuntimeError('synthetic container not ready')
def policy(name,expected_uid,release):
 meta=json.loads(docker('inspect',name))[0];pid=meta['State']['Pid'];cid=meta['Id'];assert pid>1 and meta['State']['Running'] is True
 assert meta['HostConfig']['NetworkMode']=='none' and meta['HostConfig']['ReadonlyRootfs'] is True and not meta['HostConfig']['Privileged'] and meta['Name']=='/'+name
 # Bind expected cgroup to independently known Docker container ID. Root
 # verifies exact distinct service cgroups via trusted Docker inspect + proc.
 first=m.process_snapshot(pid);assert first['cgroup'] in ('/docker/'+cid,'/system.slice/docker-'+cid+'.scope')
 p=Path('/proc')/str(pid);pinned=p/'root'/'opt/tradeastra'/release;exe=p/'root'/'usr/local/bin/node'
 st=pinned.stat();assert stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o7022
 ex=exe.stat();assert stat.S_ISREG(ex.st_mode) and ex.st_uid==0 and not ex.st_mode&0o7022
 return {'pid':pid,'starttime':first['starttime'],'cgroup':first['cgroup'],'cwd':m.pair(st),'exe':m.pair(ex)}
try:
 # Separate disposable tmpfs root publication rehearsal, no actual host path.
 # Uses the exact private writer primitive with explicitly synthetic receipt.
 publication=docker('run','--rm','--network','none','--read-only','--pids-limit','64','--memory','128m','--security-opt','no-new-privileges','--cap-drop','ALL',
  '--cap-add','CHOWN','--cap-add','SETUID','--cap-add','SETGID','--cap-add','DAC_OVERRIDE','--cap-add','FOWNER',
  '--tmpfs','/run/tradeastra-kernel-readiness:rw,noexec,nosuid,nodev,mode=0750',
  '--tmpfs','/run/tradeastra-control:rw,noexec,nosuid,nodev,mode=0750',
  '--env','B29_HOSTED_FIXTURE=1','--mount',f'type=bind,source={repo}/tests/fixtures/b29-root-receipt-publication.py,target=/fixture/publication.py,readonly',
   '--mount',f'type=bind,source={repo}/deploy/gcp/kernel-host-custody.py,target=/fixture/kernel-host-custody.py,readonly',
  '--mount',f'type=bind,source={repo}/tests/fixtures/b29-retained-lock-container.mjs,target=/fixture/retained-lock.mjs,readonly',
  '--mount',f'type=bind,source={repo}/dist/runtime/retainedKernelOwner.js,target=/fixture/retainedKernelOwner.js,readonly',
  '--mount',f'type=bind,source={repo}/dist/runtime/kernelOwnerReceipt.js,target=/fixture/kernelOwnerReceipt.js,readonly',
  image,'python3','-B','/fixture/publication.py')
 assert publication=='HOSTED_ROOT_RECEIPT_PUBLICATION_PASS exact_root_inode_atomic_replace_withdraw_unprivileged_read_only'
 for v in [rv,sv]:docker('volume','create',v);volumes.append(v)
 initial=json.loads(short('init'));expected_artifact=initial['release'];assert expected_artifact['release']==R;li=tuple(initial['lockIdentity'])
 def lock_status(status):
  receipt=json.loads(short('probe-lock'));assert receipt=={'status':status,'lockIdentity':list(li)}
 lock_status('available')
 start(kn,'kernel');ready(kn,'fixture-kernel-ready');assert short('socket-acl')=='socket-ok';lock_status('held')
 start(an,'api');ready(an,'fixture-api-ready');kp,ap=policy(kn,2101,R),policy(an,2102,R)
 expected={'release':R,'closureDigest':expected_artifact['digest'],'kernelUid':2101,'apiUid':2102,'socketGid':2103,'kernel':kp,'api':ap,'lockFd':7,'lockIdentity':li}
 def verify():return m.verify_custody(expected,json.loads(short('measure')),m.read_lock_owner(li,kp['pid'],7),m.process_snapshot(kp['pid']),m.process_snapshot(expected['api']['pid']))
 assert verify();assert m.pair((Path('/proc')/str(kp['pid'])/'fd/8').stat())==li;expect_reject(lambda:m.read_lock_owner(li,kp['pid'],8));handle=m.open_pinned_pidfd(kp)
 # Real host-side AF_UNIX peer PID/UID/GID + actual physical flock custody.
 # This probe is isolated to the disposable socket volume and the synthetic
 # kernel worker's challenge implementation; no root receipt file is published.
 measured_for_receipt=json.loads(short('measure'))
 path=Path('/proc')/str(kp['pid'])/'root/run/tradeastra-control/receipt-challenge.sock'
 listener=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);peer=None
 try:
  assert not path.exists();listener.bind(str(path));os.chown(path,0,2103);os.chmod(path,0o660)
  listener.listen(1);listener.settimeout(4);peer,_=listener.accept()
  issued=json.loads(m.issue_paper_readiness(expected,measured_for_receipt,peer))
  assert issued['kernelPid']==kp['pid'] and issued['kernelStartTime']==str(kp['starttime']) and issued['release']==R and issued['closureDigest']==expected_artifact['digest']
  assert issued['expiresMonoMs']<=issued['issuedMonoMs']+1500 and issued['expiresMonoMs']<=issued['scanMonoMs']+15000
 finally:
  listener.close()
  if path.exists():path.unlink()

 try:
  # Switch only synthetic 'current'; API restarts in new independent cgroup,
  # exact kernel pinned path/PID/starttime/owner lock retained.
  short('switch');docker('kill',an);docker('wait',an);docker('rm',an);containers.remove(an)
  physical=json.loads(m.issue_physical_kernel_owner(expected,expected_artifact))
  assert physical['revision']=='b29-kernel-physical-owner.1' and physical['kernelPid']==kp['pid'] and 'scanMonoMs' not in physical
  expect_reject(lambda:m.issue_paper_readiness(expected,expected_artifact,peer))
  an2=id+'-api2';start(an2,'api');ready(an2,'fixture-api-ready');ap2=policy(an2,2102,N);assert ap2['pid']!=ap['pid'] and ap2['cgroup']!=ap['cgroup'];expected['api']=ap2
  assert verify();expect_reject(lambda:m.prove_physical_exit(handle,kp));lock_status('held')
  # A suspended physical owner still owns the lock; elapsed time is no proof.
  docker('kill','--signal','STOP',kn)
  for _ in range(50):
   if m.process_snapshot(kp['pid'])['state']=='T':break
   time.sleep(.02)
  else:raise RuntimeError('fixture old owner not suspended')
  lock_status('held');expect_reject(lambda:m.prove_physical_exit(handle,kp));expect_reject(lambda:m.issue_paper_readiness(expected,expected_artifact,peer));expect_reject(lambda:m.issue_physical_kernel_owner(expected,expected_artifact))
  # Physical predecessor exit, pidfd event, old isolated cgroup empty/gone,
  # only then test lock availability. No successor starts or trades.
  docker('kill','--signal','KILL',kn);docker('wait',kn);docker('rm',kn);containers.remove(kn)
  for _ in range(100):
   try: m.prove_physical_exit(handle,kp);break
   except m.Unverified:time.sleep(.05)
  else:raise RuntimeError('fixture physical exit unverified')
  lock_status('available');print('HOSTED_CUSTODY_PASS distinct_cgroups pinned_release physical_flock pidfd_exit')
 finally:
  if peer is not None:peer.close()
  os.close(handle.fd)
finally:
 for name in reversed(containers):subprocess.run(['docker','rm','-f',name],check=False,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=45)
 for name in reversed(volumes):subprocess.run(['docker','volume','rm',name],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=45)
