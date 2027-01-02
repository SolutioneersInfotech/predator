"""Disposable shared namespace topology proof under existing GitHub-hosted custody runner.
No host namespaces, provider access, production resources or workflow permission changes.
The PostgreSQL roles here are isolated topology probes, not production ROLE qualification.
"""
import os,sys,json,subprocess,time,uuid,importlib.util,secrets,stat,select
from pathlib import Path
assert os.environ.get('GITHUB_ACTIONS')=='true' and os.environ.get('RUNNER_ENVIRONMENT')=='github-hosted' and os.environ.get('B29_HOSTED_FIXTURE')=='1' and os.geteuid()==0
repo=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('b29_namespace_custody',repo/'deploy/gcp/kernel-host-custody.py');m=importlib.util.module_from_spec(spec);sys.modules[spec.name]=m;spec.loader.exec_module(m)
prefix='b29-namespace-fixture-'+uuid.uuid4().hex[:12];anchor=prefix+'-pg';volume=prefix+'-handoff';pg_image=prefix+':pg16';image='b29-kernel-custody-fixture:local'
children=[];created_volume=False;built=False
roles={'kernel':(2101,2103),'api':(2102,2103),'paper':(2105,2104)}
credentials={x:secrets.token_hex(32) for x in ['admin',*roles]}
def docker(*args,env=None,timeout=45):
 # Never print synthetic password-bearing env, command output or failed commands.
 result=subprocess.run(['docker',*args],text=True,capture_output=True,timeout=timeout,env=env)
 if result.returncode:raise RuntimeError('disposable namespace Docker operation failed: '+args[0])
 return result.stdout.strip()
def inspect(name):return json.loads(docker('inspect',name))[0]
def metadata(name):
 meta=inspect(name);assert meta['Name']=='/'+name and meta['Config']['Labels']['b29.fixture']==prefix and meta['State']['Running'] and meta['State']['Pid']>1
 assert meta['HostConfig']['ReadonlyRootfs'] and not meta['HostConfig']['Privileged'] and not meta['HostConfig'].get('PortBindings')
 return meta
def root_pid(meta):return meta['State']['Pid']
def namespace(meta,label):
 s=(Path('/proc')/str(root_pid(meta))/'ns'/label).stat();return s.st_dev,s.st_ino
def local_pid(meta):
 status=(Path('/proc')/str(root_pid(meta))/'status').read_text().splitlines()
 items=[x.split()[1:] for x in status if x.startswith('NSpid:')];assert len(items)==1 and len(items[0])>=2 and int(items[0][0])==root_pid(meta)
 return int(items[0][-1])
def host_process(meta,uid,gid):
 p=m.process_snapshot(root_pid(meta));cid=meta['Id']
 assert p['cgroup'] in ('/docker/'+cid,'/system.slice/docker-'+cid+'.scope')
 assert p['uids']==(uid,)*4 and p['gids']==(gid,)*4 and p['groups'] in [(),(gid,)]
 assert p['capEff']==p['capPrm']==p['capInh']==0 and p['noNewPrivs']==1
 return p
def wait_marker(name,marker,seconds=30):
 end=time.monotonic()+seconds
 while time.monotonic()<end:
  if marker in docker('logs',name).splitlines():return
  assert inspect(name)['State']['Running'];time.sleep(.1)
 raise RuntimeError('disposable topology fixture readiness timeout: '+marker)
def owned_run(name,args,env=None):
 children.append(name);docker('run','-d','--name',name,'--label','b29.fixture='+prefix,*args,env=env)
def minimal_env(**values):return {'PATH':os.environ['PATH'],**values}
base=['--read-only','--pids-limit','64','--memory','256m','--security-opt','no-new-privileges','--cap-drop','ALL','--tmpfs','/tmp:rw,noexec,nosuid,nodev,mode=1777']
caps=sum((['--cap-add',c] for c in ('CHOWN','SETUID','SETGID','DAC_OVERRIDE','FOWNER')),[])
fixture=['--env','B29_NAMESPACE_DISPOSABLE=1','--mount',f'type=volume,source={volume},target=/run/b29-namespace','--mount',f'type=bind,source={repo}/tests/fixtures/b29-namespace-container.py,target=/fixture/container.py,readonly']
try:
 # Reuse the exact already-used PG16/Node fixture image recipe. Unique tag,
 # no additional cap/host mount and no external service or credentials.
 with (repo/'tests/fixtures/Dockerfile.b29-role-postgres').open('rb') as f:
  result=subprocess.run(['docker','build','--label','b29.fixture='+prefix,'-t',pg_image,'-'],stdin=f,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=180)
 assert result.returncode==0;built=True
 docker('volume','create','--label','b29.fixture='+prefix,volume);created_volume=True
 assert json.loads(docker('volume','inspect',volume))[0]['Labels']['b29.fixture']==prefix
 docker('run','--rm','--network','none',*base,*caps,*fixture,image,'python3','/fixture/container.py','init')
 env_names={f'B29_FIXTURE_{name.upper()}':value for name,value in credentials.items()}
 owned_run(anchor,['--network','none',*base,'--user','postgres:postgres','--tmpfs','/var/lib/postgresql/data:ro,noexec,nosuid,nodev,mode=0555',
  *sum((['--env',key] for key in env_names),[]),'--env','B29_NAMESPACE_DISPOSABLE=1',
  '--mount',f'type=bind,source={repo}/tests/fixtures/b29-namespace-pg.sh,target=/fixture/pg.sh,readonly','--entrypoint','/bin/sh',pg_image,'/fixture/pg.sh'],minimal_env(**env_names))
 wait_marker(anchor,'topology-anchor-initialized',60)
 deadline=time.monotonic()+20
 while time.monotonic()<deadline:
  r=subprocess.run(['docker','exec',anchor,'/usr/lib/postgresql/16/bin/pg_isready','-h','127.0.0.1','-p','55439'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=5)
  if r.returncode==0:break
  time.sleep(.1)
 else:raise RuntimeError('disposable PG anchor readiness timeout')
 a=metadata(anchor);assert a['HostConfig']['NetworkMode']=='none' and local_pid(a)==1
 for label in ('net','pid'):
  host=(Path('/proc/self/ns')/label).stat();assert namespace(a,label)!=(host.st_dev,host.st_ino)
 anchor_id=a['Id'];assert len(anchor_id)==64
 joint=['--network','container:'+anchor_id,'--pid','container:'+anchor_id,*base,*caps,*fixture]
 service_mounts=['--mount',f'type=bind,source={repo}/tests/fixtures/b29-namespace-service.mjs,target=/fixture/service.mjs,readonly',
  '--mount',f'type=bind,source={repo}/node_modules,target=/fixture/node_modules,readonly',
  '--mount',f'type=bind,source={repo}/dist/runtime/retainedKernelOwner.js,target=/fixture/retainedKernelOwner.js,readonly',
  '--mount',f'type=bind,source={repo}/dist/runtime/kernelOwnerReceipt.js,target=/fixture/kernelOwnerReceipt.js,readonly']
 for role in roles:
  owned_run(prefix+'-'+role,[*joint,*service_mounts,'--env','B29_FIXTURE_ROLE_PASSWORD',image,'python3','/fixture/container.py',role],minimal_env(B29_FIXTURE_ROLE_PASSWORD=credentials[role]))
  wait_marker(prefix+'-'+role,'topology-'+role+'-local')
 services={role:metadata(prefix+'-'+role) for role in roles}
 for meta in services.values():
  assert meta['HostConfig']['NetworkMode']=='container:'+anchor_id and meta['HostConfig']['PidMode']=='container:'+anchor_id
  assert local_pid(meta)>1 and all(namespace(meta,label)==namespace(a,label) for label in ('net','pid'))
 observations={role:host_process(meta,*roles[role]) for role,meta in services.items()}
 assert len({p['cgroup'] for p in observations.values()})==3
 assert len({local_pid(meta) for meta in services.values()})==3
 kernel=services['kernel'];lock=(Path('/proc')/str(root_pid(kernel))/'fd/7').stat()
 assert stat.S_ISREG(lock.st_mode) and lock.st_uid==lock.st_gid==0 and stat.S_IMODE(lock.st_mode)==0o600
 proof=m.read_lock_owner((lock.st_dev,lock.st_ino),root_pid(kernel),7)
 assert proof['exclusive'] and proof['pid']==root_pid(kernel)
 # Actual root peer checks the independently mapped *namespace* PID.
 assert docker('run','--rm',*joint,image,'python3','/fixture/container.py','peer',str(local_pid(kernel)))=='topology-peer-verified'
 wait_marker(prefix+'-kernel','topology-kernel-peer-verified')
 assert m.read_lock_owner((lock.st_dev,lock.st_ino),root_pid(kernel),7)==proof
 assert all(metadata(prefix+'-'+role)['State']['Pid']==root_pid(meta) for role,meta in services.items())
 # Test exact physical old process exit before releasing disposable lock.
 handle=os.pidfd_open(root_pid(kernel))
 try:
  docker('stop','--time','5',prefix+'-kernel');assert inspect(prefix+'-kernel')['State']['Running'] is False
  poll=select.poll();poll.register(handle,select.POLLIN);assert poll.poll(5000)
 finally:os.close(handle)
 assert docker('run','--rm',*joint,image,'python3','/fixture/container.py','lock-free')=='topology-lock-free'
 print('HOSTED_NAMESPACE_TOPOLOGY_PASS shared_disposable_pid_net only_loopback scoped_pg_probe_roles distinct_cgroups nonroot_uids retained_fd7 root_peer_pid physical_exit')
finally:
 for name in reversed(children):
  try:owned=inspect(name)['Config']['Labels']['b29.fixture']==prefix
  except Exception:owned=False
  if owned:subprocess.run(['docker','rm','-f',name],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30)
 if created_volume:subprocess.run(['docker','volume','rm',volume],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30)
 if built:subprocess.run(['docker','image','rm',pg_image],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30)
