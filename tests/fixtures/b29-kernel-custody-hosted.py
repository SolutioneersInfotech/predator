"""Dedicated GitHub-hosted Linux fixture driver; disposable Docker only.
Does not run on a connected host, attach to existing containers, or mount host
runtime/user credentials. Host /proc and cgroup verification is read-only.
"""
import os,sys,json,subprocess,time,uuid,importlib.util,stat,socket,hashlib,copy
from pathlib import Path
assert os.environ.get('GITHUB_ACTIONS')=='true' and os.environ.get('RUNNER_ENVIRONMENT')=='github-hosted' and os.environ.get('B29_HOSTED_FIXTURE')=='1' and os.geteuid()==0
repo=Path(__file__).resolve().parents[2]
F=repo/'deploy/gcp/kernel-host-custody.py';sp=importlib.util.spec_from_file_location('kernel_host_custody',F);m=importlib.util.module_from_spec(sp);sys.modules[sp.name]=m;sp.loader.exec_module(m)
# Separate staged bounded API replacement receipt policy; no activation.
gs=importlib.util.spec_from_file_location('b29_staged_api_replacement',repo/'deploy/gcp/staged-api-replacement.py');g=importlib.util.module_from_spec(gs);sys.modules[gs.name]=g;gs.loader.exec_module(g)
# Offline comparison only; no production launcher or systemd interaction.
ps=importlib.util.spec_from_file_location('split_privilege_plan',repo/'deploy/gcp/split-privilege-plan.py');pm=importlib.util.module_from_spec(ps);sys.modules[ps.name]=pm;ps.loader.exec_module(pm)
id='b29-custody-fixture-'+uuid.uuid4().hex[:12];rv=id+'-release';sv=id+'-socket';pv=id+'-paper';kn=id+'-kernel';an=id+'-api';pn=id+'-paper';image='b29-kernel-custody-fixture:local';R='a'*40;N='b'*40
containers=[];volumes=[]
def docker(*args):return subprocess.check_output(['docker',*args],text=True,timeout=45).strip()
def expect_reject(fn):
 try:fn()
 except m.Unverified:return
 raise RuntimeError('expected custody refusal')
def shared():
 return ['--network','none','--read-only','--pids-limit','64','--memory','256m','--security-opt','no-new-privileges','--cap-drop','ALL','--cap-add','CHOWN','--cap-add','SETUID','--cap-add','SETGID','--cap-add','DAC_OVERRIDE','--cap-add','FOWNER','--tmpfs','/tmp:rw,noexec,nosuid,nodev,mode=1777','--env','B29_HOSTED_FIXTURE=1',
  '--mount',f'type=volume,source={rv},target=/opt/tradeastra','--mount',f'type=volume,source={sv},target=/run/tradeastra-control',
  '--mount',f'type=volume,source={pv},target=/run/tradeastra-kernel-readiness',
  '--mount',f'type=bind,source={repo}/tests/fixtures/b29-kernel-custody-container.py,target=/fixture/container.py,readonly',
  '--mount',f'type=bind,source={repo}/deploy/gcp/kernel-closure.mjs,target=/fixture/kernel-closure.mjs,readonly',
  '--mount',f'type=bind,source={repo}/dist/runtime/testnetCrossUidPath.js,target=/fixture/testnetCrossUidPath.js,readonly',
  '--mount',f'type=bind,source={repo}/deploy/gcp/control-abi-content.mjs,target=/fixture/control-abi-content.mjs,readonly',
  '--mount',f'type=bind,source={repo}/tests/fixtures/b29-entrypoint-preflight.mjs,target=/fixture/b29-entrypoint-preflight.mjs,readonly',
  *[item for name in ('src','dist','contracts','db','package.json','package-lock.json') for item in ('--mount',f'type=bind,source={repo}/{name},target=/fixture/source/{name},readonly')]]
def short(mode,*args):return docker('run','--rm',*shared(),image,'python3','/fixture/container.py',mode,*args)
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
 for v in [rv,sv,pv]:docker('volume','create',v);volumes.append(v)
 initial=json.loads(short('init'));expected_artifact=initial['release'];expected_api_artifact=initial['apiRelease'];assert expected_artifact['release']==R and expected_api_artifact['release']==N;li=tuple(initial['lockIdentity'])
 # Independent fixture root observes actual fixed ABI and schema-source
 # bytes in both immutable SHA-root artifacts, before any child starts.
 first_abi,next_abi=initial['abi'],initial['apiAbi']
 assert first_abi['actualCompatibility']==next_abi['actualCompatibility']=='unverified'
 assert first_abi['activation']==next_abi['activation']=='FORBIDDEN'
 assert first_abi['fullArtifactDigest']==expected_artifact['digest'] and next_abi['fullArtifactDigest']==expected_api_artifact['digest']
 assert first_abi['protocols']==next_abi['protocols']==pm.API_REPIN_PROTOCOLS
 assert first_abi['abiContractDigest']==next_abi['abiContractDigest'] and first_abi['schemaDigest']==next_abi['schemaDigest']
 preflight={'mode':'disposable-entrypoint-fixture.1','artifacts':{
  R:{k:first_abi[k] for k in ('fullArtifactDigest','abiContractDigest','schemaDigest')},
  N:{k:next_abi[k] for k in ('fullArtifactDigest','abiContractDigest','schemaDigest')}},
  'kernelLock':{'dev':str(li[0]),'ino':str(li[1])},'protocols':first_abi['protocols']}
 # Run the actual synthetic child entrypoint with a wrong root artifact
 # digest, refuse BEFORE touching its socket or any service readiness path.
 bad=copy.deepcopy(preflight);bad['artifacts'][R]['fullArtifactDigest']='0'*64
 short('publish-preflight',json.dumps(bad));bad_name=id+'-bad-preflight'
 start(bad_name,'api');assert docker('wait',bad_name)=='1'
 assert docker('logs',bad_name).splitlines()==['fixture-preflight-refused']
 docker('rm',bad_name);containers.remove(bad_name)
 short('publish-preflight',json.dumps(preflight))
 def lock_status(status):
  receipt=json.loads(short('probe-lock'));assert receipt=={'status':status,'lockIdentity':list(li)}
 lock_status('available')
 start(kn,'kernel');ready(kn,'fixture-kernel-awaiting-root');assert 'fixture-preflight-kernel-pass' in docker('logs',kn).splitlines();kp=policy(kn,2101,R)
 expected={'release':R,'closureDigest':expected_artifact['digest'],'kernelUid':2101,'socketGid':2103,'kernel':kp,'lockFd':7,'lockIdentity':li}
 # Only fixture-owned markers in the verified disposable namespace. Actual
 # root issuance uses independently checked host PID, release and lock.
 def marker(kind,wire):
  directory,name,gid={'physical':('tradeastra-control','fixture-physical.json',2103),
                       'paper':('tradeastra-kernel-readiness','fixture-paper.json',2104)}[kind]
  assert isinstance(wire,bytes) and len(wire)<=2048 and m.process_snapshot(kp['pid'])['starttime']==kp['starttime']
  root=Path('/proc')/str(kp['pid'])/'root/run'/directory
  st=root.stat();assert stat.S_ISDIR(st.st_mode) and st.st_uid==0 and st.st_gid==gid and stat.S_IMODE(st.st_mode)==0o750
  path=root/name;tmp=root/(name+'.tmp')
  assert not path.exists() and not tmp.exists()
  fd=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
  try:
   os.fchown(fd,0,gid);os.fchmod(fd,0o640)
   with os.fdopen(fd,'wb',closefd=False) as out:out.write(wire);out.flush()
  finally:os.close(fd)
  os.replace(tmp,path)
 assert 'fixture-kernel-ready' not in docker('logs',kn).splitlines()
 physical=m.issue_physical_kernel_owner(expected,expected_artifact);marker('physical',physical)
 ready(kn,'fixture-kernel-ready');assert short('socket-acl')=='socket-ok';lock_status('held')
 start(an,'api');ready(an,'fixture-api-ready');assert 'fixture-preflight-api-pass' in docker('logs',an).splitlines();ap=policy(an,2102,R);expected.update(apiUid=2102,api=ap)
 start(pn,'paper');ready(pn,'fixture-paper-awaiting-scan');assert 'fixture-preflight-paper-pass' in docker('logs',pn).splitlines();pp=policy(pn,2105,R)
 m.verify_process(pp,m.process_snapshot(pp['pid']),2105,2104)
 assert pp['cgroup'] not in (kp['cgroup'],ap['cgroup']) and pp['pid'] not in (kp['pid'],ap['pid'])
 assert 'fixture-paper-ready' not in docker('logs',pn).splitlines()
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
  issued_wire=m.issue_paper_readiness(expected,measured_for_receipt,peer);issued=json.loads(issued_wire)
  marker('paper',issued_wire);ready(pn,'fixture-paper-ready')
  assert issued['kernelPid']==kp['pid'] and issued['kernelStartTime']==str(kp['starttime']) and issued['release']==R and issued['closureDigest']==expected_artifact['digest']
  assert issued['expiresMonoMs']<=issued['issuedMonoMs']+1500 and issued['expiresMonoMs']<=issued['scanMonoMs']+15000
 finally:
  if peer is not None:peer.close()
  listener.close()
  if path.exists():path.unlink()

 gap=None;expired=None;lost=None
 try:
  # Exact independently pre-approved target bytes and ABI/schema compatibility
  # BEFORE the old API is stopped. Preserve original unapproved publisher/
  # PAPER withdrawal test; this additional path never launches a service.
  compat0={k:first_abi[k] for k in ('protocols','abiContractDigest','schemaDigest')}
  compat1={k:next_abi[k] for k in ('protocols','abiContractDigest','schemaDigest')}
  gap_approval={'revision':'b29-independent-api-repin.1','kernelRelease':R,'kernelClosureDigest':expected_artifact['digest'],
   'apiRelease':N,'apiClosureDigest':expected_api_artifact['digest'],'apiFragmentDigest':hashlib.sha256(b'synthetic-fixture-api-unit').hexdigest(),'apiUid':2102,**compat0}
  def gap_reject(fn):
   try:fn()
   except g.ReplacementRejected:return
   raise RuntimeError('expected staged gap refusal')
  wrong_target=copy.deepcopy(expected_api_artifact);wrong_target['digest']='0'*64
  gap_reject(lambda:g.StagedApiReplacement(expected,expected_artifact,gap_approval,wrong_target,compat0,compat1))
  wrong_abi=copy.deepcopy(compat1);wrong_abi['abiContractDigest']='0'*64
  gap_reject(lambda:g.StagedApiReplacement(expected,expected_artifact,gap_approval,expected_api_artifact,compat0,wrong_abi))
  gap=g.StagedApiReplacement(expected,expected_artifact,gap_approval,expected_api_artifact,compat0,compat1)
  expired=g.StagedApiReplacement(expected,expected_artifact,gap_approval,expected_api_artifact,compat0,compat1,lifetime_ms=1000);expired_at=time.monotonic()+1.05
  lost=g.StagedApiReplacement(expected,expected_artifact,gap_approval,expected_api_artifact,compat0,compat1)
  gap_reject(gap.confirm_old_exit)
  # Switch only synthetic 'current'; API restarts in new independent cgroup,
  # exact kernel pinned path/PID/starttime/owner lock retained.
  short('switch');docker('kill',an);docker('wait',an);docker('rm',an);containers.remove(an)
  ready(pn,'fixture-paper-withdrawn');assert docker('logs',pn).splitlines().count('fixture-paper-ready')==1
  assert m.process_snapshot(kp['pid'])['starttime']==kp['starttime'];lock_status('held')
  physical=json.loads(m.issue_physical_kernel_owner(expected,expected_artifact))
  assert physical['revision']=='b29-kernel-physical-owner.1' and physical['kernelPid']==kp['pid'] and 'scanMonoMs' not in physical
  expect_reject(lambda:m.issue_paper_readiness(expected,expected_artifact,peer))
  time.sleep(max(0,expired_at-time.monotonic()));gap_reject(expired.confirm_old_exit)
  def with_fresh_peer(fn):
   with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as server:
    assert not path.exists();server.bind(str(path));os.chown(path,0,2103);os.chmod(path,0o660)
    server.listen(1);server.settimeout(5)
    try:
     connection,_=server.accept()
     with connection:return fn(connection)
    finally:path.unlink()
  with_fresh_peer(lambda connection:expect_reject(lambda:m.issue_paper_readiness(expected,expected_artifact,connection)))
  gap.confirm_old_exit()
  left,right=socket.socketpair()
  try:gap_reject(lambda:gap.issue(left))
  finally:left.close();right.close()
  fresh=json.loads(with_fresh_peer(gap.issue))
  assert fresh['kernelPid']==kp['pid'] and fresh['kernelStartTime']==str(kp['starttime']) and fresh['release']==R
  assert fresh['expiresMonoMs']<=fresh['issuedMonoMs']+1500 and fresh['expiresMonoMs']<=fresh['scanMonoMs']+15000 and fresh['expiresMonoMs']<=gap._deadline
  lost.confirm_old_exit()
  docker('kill','--signal','STOP',kn)
  try:
   for _ in range(100):
    if m.process_snapshot(kp['pid'])['state']=='T':break
    time.sleep(.02)
   else:raise RuntimeError('fixture kernel not suspended')
   lock_status('held');gap_reject(lost._gap_custody)
  finally:docker('kill','--signal','CONT',kn)
  gap_reject(lost._gap_custody)
  # No new API exists at this point; root real challenge and same retained
  # kernel qualified fresh PAPER receipt after independently proven old exit.
  an2=id+'-api2';start(an2,'api');ready(an2,'fixture-api-ready');assert 'fixture-preflight-api-pass' in docker('logs',an2).splitlines();ap2=policy(an2,2102,N);assert ap2['pid']!=ap['pid'] and ap2['cgroup']!=ap['cgroup'];expected['api']=ap2
  assert verify();expect_reject(lambda:m.prove_physical_exit(handle,kp));lock_status('held')
  # Independently measured second immutable artifact and current actual
  # replacement PID/cgroup/UID. ABI/schema-source digests below now bind
  # actual fixed code/schema bytes; the fragment digest remains synthetic.
  # This is content evidence, not full ABI/effective schema/systemd proof.
  digest=lambda label:hashlib.sha256(label.encode()).hexdigest()
  compat={'protocols':dict(pm.API_REPIN_PROTOCOLS),'abiContractDigest':first_abi['abiContractDigest'],
          'schemaDigest':first_abi['schemaDigest']}
  approval={'revision':'b29-independent-api-repin.1','kernelRelease':R,'kernelClosureDigest':expected_artifact['digest'],
            'apiRelease':N,'apiClosureDigest':expected_api_artifact['digest'],'apiFragmentDigest':digest('synthetic-fixture-api-unit'),'apiUid':2102,**compat}
  retained={k:expected[k] for k in ('release','closureDigest','kernelUid','socketGid','kernel','lockFd','lockIdentity')}
  def api_observation():
   measured=json.loads(short('measure-api'));content=json.loads(short('measure-abi-api',expected_api_artifact['digest']));current=policy(an2,2102,N)
   assert measured==expected_api_artifact and content==next_abi
   return {'artifact':measured,'unitId':m.STAGED_API_UNIT,'fragmentPath':m.STAGED_API_FRAGMENT,
    'fragmentDigest':approval['apiFragmentDigest'],'compatibility':copy.deepcopy(compat),'releaseIdentity':current['cwd'],
    'pin':current,'observedMonoMs':time.monotonic_ns()//1_000_000}
  before,after=api_observation(),api_observation()
  evidence=[approval,retained,json.loads(short('measure')),copy.deepcopy(compat),before,after,m.read_lock_owner(li,kp['pid'],7),
   m.process_snapshot(kp['pid']),m.process_snapshot(ap2['pid']),time.monotonic_ns()//1_000_000]
  frozen=copy.deepcopy(retained)
  assert pm.compare_independent_api_repin(*evidence)['status']=='matching_offline_repin_evidence_only'
  wrong=copy.deepcopy(after);wrong['artifact']['digest']='0'*64
  gap_reject(lambda:gap.accept_repin(before,wrong))
  assert gap.accept_repin(before,after)['activation']=='FORBIDDEN'
  renewed=json.loads(with_fresh_peer(gap.issue));assert renewed['kernelPid']==kp['pid'] and renewed['release']==R
  for field in ('apiClosureDigest','apiFragmentDigest','abiContractDigest','schemaDigest'):
   wrong=copy.deepcopy(evidence);wrong[0][field]='0'*64
   try:pm.compare_independent_api_repin(*wrong)
   except pm.PlanRejected:pass
   else:raise RuntimeError('fixture unapproved API evidence accepted')
  stale=copy.deepcopy(evidence);stale[-1]=before['observedMonoMs']+pm.API_REPIN_MAX_OBSERVATION_MS
  try:pm.compare_independent_api_repin(*stale)
  except pm.PlanRejected:pass
  else:raise RuntimeError('fixture stale API evidence accepted')
  assert retained==frozen and m.process_snapshot(kp['pid'])['starttime']==kp['starttime']
  lock_status('held')
  # A suspended physical owner still owns the lock; elapsed time is no proof.
  docker('kill','--signal','STOP',kn)
  for _ in range(50):
   if m.process_snapshot(kp['pid'])['state']=='T':break
   time.sleep(.02)
  else:raise RuntimeError('fixture old owner not suspended')
  lock_status('held');expect_reject(lambda:m.prove_physical_exit(handle,kp));expect_reject(lambda:m.issue_paper_readiness(expected,expected_artifact,peer));expect_reject(lambda:m.issue_physical_kernel_owner(expected,expected_artifact));gap_reject(lambda:gap.issue(peer))
  # Physical predecessor exit, pidfd event, old isolated cgroup empty/gone,
  # only then test lock availability. No successor starts or trades.
  docker('kill','--signal','KILL',kn);docker('wait',kn);docker('rm',kn);containers.remove(kn)
  for _ in range(100):
   try: m.prove_physical_exit(handle,kp);break
   except m.Unverified:time.sleep(.05)
  else:raise RuntimeError('fixture physical exit unverified')
  lock_status('available');assert docker('logs',pn).splitlines().count('fixture-paper-ready')==1
  print('HOSTED_API_REPLACEMENT_GAP_PASS root_preapproval actual_old_exit retained_kernel real_fresh_peer_scan wrong_target_expired_wrong_peer_refused exact_repin no_activation')
  print('HOSTED_CUSTODY_PASS distinct_cgroups pinned_release physical_flock pidfd_exit synthetic_boot_order_paper_withdrawal independent_api_artifact_repin actual_fixture_entrypoint_abi_content_preflight')
 finally:
  if gap is not None:gap.close()
  if expired is not None:expired.close()
  if lost is not None:lost.close()
  if peer is not None:peer.close()
  os.close(handle.fd)
finally:
 for name in reversed(containers):subprocess.run(['docker','rm','-f',name],check=False,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=45)
 for name in reversed(volumes):subprocess.run(['docker','volume','rm',name],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=45)

# Additional bounded topology proof using the same existing hosted root
# runner, pinned already-used PG image and no new Linux capabilities.
subprocess.run([sys.executable,'-B',str(repo/'tests/fixtures/b29-namespace-anchor-hosted.py')],
 env={key:os.environ[key] for key in ('PATH','GITHUB_ACTIONS','RUNNER_ENVIRONMENT','B29_HOSTED_FIXTURE')},check=True,timeout=240)

subprocess.run([sys.executable,'-B',str(repo/'tests/fixtures/b29-unit-independence.py')],check=True,timeout=10)
subprocess.run([sys.executable,'-B',str(repo/'tests/fixtures/b29-root-dynamic-policy.py')],check=True,timeout=10)
# Complete owned disposable real composition, using the same root runner and
# exact capability ceiling. No production or provider activity.
subprocess.run([sys.executable,'-B',str(repo/'tests/fixtures/b29-full-composition-hosted.py')],
 env={key:os.environ[key] for key in ('PATH','GITHUB_ACTIONS','RUNNER_ENVIRONMENT','B29_HOSTED_FIXTURE')},check=True,timeout=330)
