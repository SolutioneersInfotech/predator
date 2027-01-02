"""Owned hosted disposable full composition: real restricted PG, real mTLS,
retained FD7, root proof translated ONLY across the fixture PID namespace,
actual PAPER receipt consumer, sealed API A/B and approved API gap.
No production launcher, provider, credentials, deployment or activation.
"""
import os,sys,json,subprocess,time,uuid,importlib.util,stat,hashlib,shutil,tempfile,threading,socket,base64
from pathlib import Path
assert os.environ.get('GITHUB_ACTIONS')=='true' and os.environ.get('RUNNER_ENVIRONMENT')=='github-hosted' and os.environ.get('B29_HOSTED_FIXTURE')=='1' and os.geteuid()==0
repo=Path(__file__).resolve().parents[2]
def module(name,file):
 spec=importlib.util.spec_from_file_location(name,repo/'deploy/gcp'/file);v=importlib.util.module_from_spec(spec);sys.modules[name]=v;spec.loader.exec_module(v);return v
m=module('full_fixture_custody','kernel-host-custody.py');g=module('full_fixture_gap','staged-api-replacement.py');dynamic=module('full_fixture_dynamic','staged-root-slot-supervisor.py');classifier=module('full_fixture_release','staged-split-release.py');lifecycle=module('full_fixture_lifecycle','staged-protected-lifecycle.py')
prefix='b29-full-fixture-'+uuid.uuid4().hex[:12];anchor=prefix+'-pg';pgimage=prefix+':pg16';image='b29-kernel-custody-fixture:local'
R='a'*40;N='b'*40
vols={k:prefix+'-'+k for k in ('release','control','readiness')}
children=[];volumes=[];built=False;publisher=None;gap=None;loader_temp=None
temp=Path(tempfile.mkdtemp(prefix='b29-full-composition-'));temp.chmod(0o700)
roles={'kernel':(2101,2103),'api':(2102,2103),'paper':(2105,2104)}
def docker(*args,timeout=45):
 # No command output/credentials are emitted if failure. Finite phase only.
 r=subprocess.run(['docker',*args],text=True,capture_output=True,timeout=timeout)
 if r.returncode:raise RuntimeError('disposable full composition Docker operation failed: '+args[0])
 return r.stdout.strip()
def inspect(name):return json.loads(docker('inspect',name))[0]
def info(name):
 v=inspect(name);assert v['Name']=='/'+name and v['Config']['Labels']['b29.fixture']==prefix and v['State']['Running'] and v['State']['Pid']>1
 assert v['HostConfig']['ReadonlyRootfs'] and not v['HostConfig']['Privileged'] and not v['HostConfig'].get('PortBindings')
 return v
def pid(v):return v['State']['Pid']
def ns(v,label):
 s=(Path('/proc')/str(pid(v))/'ns'/label).stat();return s.st_dev,s.st_ino
def local(v):
 p=Path('/proc')/str(pid(v));line=[x.split()[1:] for x in (p/'status').read_text().splitlines() if x.startswith('NSpid:')]
 assert len(line)==1 and len(line[0])>=2 and int(line[0][0])==pid(v)
 return int(line[0][-1])
def wait_marker(name,marker,seconds=40):
 end=time.monotonic()+seconds
 while time.monotonic()<end:
  logs=docker('logs',name);lines=logs.splitlines()
  if marker in lines:return
  state=inspect(name)['State']
  if not state['Running']:
   known=('PASS composed staged API','PASS disposable PG16 dedicated API data roles','HOSTED_FULL_COMPOSITION_PROFILE_PREPARED','HOSTED_FULL_COMPOSITION_ARTIFACTS_EMITTED','HOSTED_FULL_COMPOSITION_HANDOFF_READY')
   print('full-composition-startup-diagnostic:',{'expectedMarker':marker,'exitCode':state['ExitCode'],'oomKilled':bool(state.get('OOMKilled')),
    'knownPhases':[label for label in known if any(line.startswith(label) for line in lines)],
    'rolePreflightModuleMissing':'ERR_MODULE_NOT_FOUND' in logs and 'installedRolePreflight' in logs,'rolePreflightRejected':'Installed role preflight unavailable' in logs,'artifactCompileFailure':'API compilation' in logs,'artifactAssertionFailure':'b29-combined-api-artifacts.mjs' in logs and 'AssertionError' in logs,
    'heapExhausted':'heap out of memory' in logs,'threadResourceFailure':any(x in logs for x in ('pthread_create','uv_thread_create','Resource temporarily unavailable'))},flush=True)
   raise RuntimeError('Disposable service exited before fixed readiness')
  time.sleep(.08)
 raise RuntimeError('disposable full composition readiness timeout: '+marker)
def launch(name,args):
 children.append(name);docker('run','-d','--name',name,'--label','b29.fixture='+prefix,*args)
def remove(name):
 v=inspect(name);assert v['Config']['Labels']['b29.fixture']==prefix
 docker('rm',name);children.remove(name)
base=['--read-only','--pids-limit','64','--memory','256m','--security-opt','no-new-privileges','--cap-drop','ALL','--tmpfs','/tmp:rw,noexec,nosuid,nodev,mode=1777']
caps=sum((['--cap-add',c] for c in ('CHOWN','SETUID','SETGID','DAC_OVERRIDE','FOWNER')),[])
fixture=['--env','B29_HOSTED_COMPOSITION_DISPOSABLE=1','--mount',f'type=bind,source={repo}/tests/fixtures/b29-host-composition-container.py,target=/fixture/container.py,readonly',
 '--mount',f'type=bind,source={repo}/deploy/gcp/staged-split-bootstrap.py,target=/fixture/bootstrap.py,readonly',
 '--mount',f'type=bind,source={repo}/deploy/gcp/kernel-closure.mjs,target=/fixture/kernel-closure.mjs,readonly',
 '--mount',f'type=volume,source={vols["release"]},target=/opt/tradeastra',
 '--mount',f'type=volume,source={vols["control"]},target=/run/tradeastra-control',
 '--mount',f'type=volume,source={vols["readiness"]},target=/run/tradeastra-kernel-readiness']
def file_json(path,uid,limit):
 a=path.lstat();assert stat.S_ISREG(a.st_mode) and a.st_uid==uid and a.st_nlink==1 and stat.S_IMODE(a.st_mode)==0o600 and 0<a.st_size<=limit
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
 try:
  b=os.fstat(fd);assert (b.st_dev,b.st_ino,b.st_size)==(a.st_dev,a.st_ino,a.st_size)
  value=bytearray()
  while len(value)<a.st_size:
   chunk=os.read(fd,min(65536,a.st_size-len(value)));assert chunk;value.extend(chunk)
  assert len(value)==a.st_size and len(value)<=limit and os.fstat(fd).st_size==a.st_size
 finally:os.close(fd)
 return json.loads(value)
def profile_file(name,value):
 p=temp/(name+'.json');fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o400)
 try:
  with os.fdopen(fd,'w',closefd=False) as f:json.dump(value,f,separators=(',',':'))
 finally:os.close(fd)
 return p
def seal_artifact(source,release,measurement):
 dest=temp/release;dest.mkdir(mode=0o755)
 for name in ('src','dist','contracts','db','deploy'):
  shutil.copytree(source/name,dest/name,symlinks=True)
 for name in ('package.json','package-lock.json'):shutil.copyfile(repo/name,dest/name)
 shutil.copytree(repo/'node_modules',dest/'node_modules',symlinks=True,ignore=shutil.ignore_patterns('.bin'))
 (dest/'RELEASE').write_text(release+'\n')
 # Verify exact independently emitted executable bytes from anchor before
 # adding this reviewed disposable entrypoint.
 emitted={str(x.relative_to(dest)):hashlib.sha256(x.read_bytes()).hexdigest() for x in sorted((dest/'dist').rglob('*.js'))}
 assert emitted=={k:v for k,v in measurement.items() if k.startswith('dist/')}
 shutil.copyfile(repo/'tests/fixtures/b29-host-composition-service.mjs',dest/'dist/runtime/b29-host-composition-service.mjs')
 for path in [dest,*dest.rglob('*')]:
  s=path.lstat();assert s.st_uid==0 and not stat.S_ISLNK(s.st_mode)
  if stat.S_ISDIR(s.st_mode):path.chmod(0o555)
  else:assert stat.S_ISREG(s.st_mode) and s.st_nlink==1;path.chmod(0o444)
 return dest
def measure(release,installed=False):
 mount=['--mount',f'type=bind,source={temp}/{release},target=/fixture/{release},readonly',
 '--mount',f'type=bind,source={repo}/deploy/gcp/kernel-closure.mjs,target=/fixture/kernel-closure.mjs,readonly',
 '--mount',f'type=bind,source={repo}/deploy/gcp/control-abi-content.mjs,target=/fixture/control-abi-content.mjs,readonly']
 js='import {measureKernelArtifact,measureInstalledKernelArtifact} from "/fixture/kernel-closure.mjs";import {measureControlAbiContent,measureInstalledControlAbiContent} from "/fixture/control-abi-content.mjs";const sha=process.argv[1],p="/fixture/"+sha,installed=process.argv[2]==="installed",a=installed?measureInstalledKernelArtifact(p,sha):measureKernelArtifact(p,sha,0);console.log(JSON.stringify({artifact:a,abi:installed?measureInstalledControlAbiContent(p,sha,a.digest):measureControlAbiContent(p,sha,0,a.digest)}));'
 return json.loads(docker('run','--rm','--network','none',*base,*mount,image,'node','--input-type=module','-e',js,release,'installed' if installed else 'bundle',timeout=90))
def certs():
 result={}
 for role in ('kernel','api'):
  crt=temp/(role+'.crt');key=temp/(role+'.key')
  cmd=['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=disposable-'+role,'-keyout',str(key),'-out',str(crt)]
  r=subprocess.run(cmd,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=10);assert r.returncode==0;key.chmod(0o400)
  result[role]={'cert':base64.b64encode(crt.read_bytes()).decode(),'key':base64.b64encode(key.read_bytes()).decode()}
 for role,other in [('kernel','api'),('api','kernel')]:result[role]['other']=result[other]['cert']
 return result
def identity(v,anchor_v,role,release):
 assert v['HostConfig']['NetworkMode']=='container:'+anchor_v['Id'] and v['HostConfig']['PidMode']=='container:'+anchor_v['Id']
 assert all(ns(v,k)==ns(anchor_v,k) for k in ('net','pid')) and local(v)>1
 p=m.process_snapshot(pid(v));uid,gid=roles[role]
 assert p['cgroup'] in ('/docker/'+v['Id'],'/system.slice/docker-'+v['Id']+'.scope')
 m.verify_process(p,p,uid,gid)
 st=(Path('/proc')/str(pid(v))/'root/opt/tradeastra'/release).stat()
 assert p['cwd']==(st.st_dev,st.st_ino) and st.st_uid==0
 return {k:p[k] for k in ('pid','starttime','cgroup','cwd','exe')}
def mono():return time.monotonic_ns()//1_000_000
# Only prior to any PAPER consumer or scan publication. Exact typed D is
# already fully classified by custody; unknown/mismatch fails immediately.
def verify_startup_responsive(expected,measured):
 deadline=mono()+2000
 while True:
  try:m._verify_current_readiness_owner(expected,measured);return
  except m.KernelIOWait:
   remaining=deadline-mono()
   if remaining<=0:raise
   time.sleep(min(.05,remaining/1000))
   if mono()>=deadline:raise
class FixtureWriter:
 # Actual production root writer is NOT reconfigured; this adapter only
 # writes inside exact owned fixture volumes exposed through pinned /proc.
 def __init__(self,directory,name,gid):
  self.path=directory;self.name=name;self.gid=gid;self.last=None
  s=directory.stat();assert stat.S_ISDIR(s.st_mode) and s.st_uid==0 and s.st_gid==gid and stat.S_IMODE(s.st_mode)==0o750
  self.dirfd=os.open(directory,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW);assert (os.fstat(self.dirfd).st_dev,os.fstat(self.dirfd).st_ino)==(s.st_dev,s.st_ino)
 def owned(self):
  try:s=os.stat(self.name,dir_fd=self.dirfd,follow_symlinks=False)
  except FileNotFoundError:return self.last is None
  return stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_gid==self.gid and stat.S_IMODE(s.st_mode)==0o640 and s.st_nlink==1 and self.last==(s.st_dev,s.st_ino)
 def put(self,wire):
  assert self.owned() and isinstance(wire,bytes) and len(wire)<=2048
  t='.fixture-'+uuid.uuid4().hex;fd=os.open(t,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=self.dirfd)
  try:
   os.fchown(fd,0,self.gid);os.fchmod(fd,0o640);assert os.write(fd,wire)==len(wire);os.fsync(fd)
   s=os.fstat(fd);assert self.owned();os.replace(t,self.name,src_dir_fd=self.dirfd,dst_dir_fd=self.dirfd);self.last=(s.st_dev,s.st_ino);assert self.owned();os.fsync(self.dirfd)
  finally:
   os.close(fd)
   try:os.unlink(t,dir_fd=self.dirfd)
   except FileNotFoundError:pass
 def withdraw(self):
  if self.last is not None:
   assert self.owned();os.unlink(self.name,dir_fd=self.dirfd);self.last=None;os.fsync(self.dirfd)
 def close(self):
  try:self.withdraw()
  finally:os.close(self.dirfd)
class Publisher:
 def __init__(self,kernel_meta,anchor_meta,expected,measured):
  self.kernel=kernel_meta;self.anchor=anchor_meta;self.expected=expected;self.measured=measured
  self.root=Path('/proc')/str(pid(kernel_meta))/'root/run';self.local=local(kernel_meta);self.stop=threading.Event();self.mu=threading.Lock();self.window=None;self.error=None
  self.physical=FixtureWriter(self.root/'tradeastra-control','kernel-owner.json',2103)
  self.paper=FixtureWriter(self.root/'tradeastra-kernel-readiness','paper.json',2104)
  self.admission=FixtureWriter(self.root/'tradeastra-control','api-admission.json',2103)
  self.socket=self.root/'tradeastra-control/readiness.sock'
  self.threads=[];self.last_physical_rejection=None;self.last_scan_rejection=None;self.last_scan_wire=None;self.retained_count=0;self.withdraw_count=0;self.physical_failures={};self.scan_failures={};self.scan_details={};self.rotation_count=0;self.max_rotation_gap_ms=0;self.min_publication_remaining_ms=1500;self.last_rotation_ms=None;self.last_expiry_ms=None
 def check(self):
  assert all(ns(self.kernel,k)==ns(self.anchor,k) for k in ('pid','net')) and local(self.kernel)==self.local
  m._verify_current_physical_kernel(self.expected,self.measured)
 def translate(self,wire):
  # Actual root issuer and root peer verification run in the host PID
  # namespace. Independently verify exact owned namespace mapping before
  # changing only PID for the actual namespace-local reader.
  self.check();v=json.loads(wire)
  assert v['kernelPid']==pid(self.kernel) and v['kernelStartTime']==str(self.expected['kernel']['starttime']) and v['release']==self.expected['release'] and v['closureDigest']==self.expected['closureDigest']
  assert [v['lockDev'],v['lockInode']]==list(map(str,self.expected['lockIdentity'])) and local(self.kernel)==self.local>1
  v['kernelPid']=self.local;self.check()
  return json.dumps(v,separators=(',',':'),sort_keys=True).encode()
 def diagnose_physical(self):
  # Nonsecret post-rejection diagnosis only. Never retry or republish from
  # diagnostic evidence, and never weaken the actual withdrawal.
  try:
   if not all(ns(self.kernel,k)==ns(self.anchor,k) for k in ('pid','net')) or local(self.kernel)!=self.local:return 'namespace_mismatch'
   try:snapshot=m.process_snapshot(self.expected['kernel']['pid'])
   except Exception:return 'process_unreadable'
   try:m.verify_process(self.expected['kernel'],snapshot,self.expected['kernelUid'],self.expected['socketGid'])
   except Exception:return 'process_identity_mismatch'
   if snapshot['state'] not in ('R','S'):
    return {'D':'process_exact_io_wait','T':'process_stopped','t':'process_traced','Z':'process_zombie','X':'process_dead','x':'process_dead'}.get(snapshot['state'],'process_state_unverified')
   try:lock=m.read_lock_owner(self.expected['lockIdentity'],snapshot['pid'],self.expected['lockFd'])
   except Exception:return 'exclusive_lock_unverified'
   if lock!={'pid':snapshot['pid'],'starttime':snapshot['starttime'],'fd':self.expected['lockFd'],'identity':self.expected['lockIdentity'],'exclusive':True}:return 'exclusive_lock_mismatch'
   return 'current_physical_recheck_matches'
  except Exception:return 'physical_recheck_unknown'
 def physical_loop(self):
  while not self.stop.is_set():
   try:
    wire=m.issue_physical_kernel_owner(self.expected,self.measured);self.physical.put(self.translate(wire));self.check()
   except Exception as error:
    self.last_physical_rejection=type(error).__name__
    reason=self.diagnose_physical();self.physical_failures[reason]=self.physical_failures.get(reason,0)+1
    try:self.physical.withdraw()
    except Exception:self.error='physical publication withdrawal'
   self.stop.wait(.25)
 def scan_diagnostic(self,phase,prior_wire=None,prior_publication=False):
  # Disposable fixture-only bounded numeric/enum diagnostics. Never retain or
  # mint a receipt based on this post-rejection diagnostic.
  key=phase;detail={"phase":phase,"physical":self.diagnose_physical()}
  try:
   detail["gapState"]=(self.window._state if self.window and self.window._state in ("before_exit","gap","repinned","closed") else "none")
   if self.window:detail["gapRemainingMs"]=max(-30001,min(30000,self.window._deadline-mono()))
   if prior_wire is not None:
    v=json.loads(prior_wire);detail["receiptRemainingMs"]=max(-30001,min(30000,v["expiresMonoMs"]-mono()))
   detail["priorPublicationPresent"]=prior_publication
  except Exception:detail["diagnostic"]="unavailable"
  self.scan_failures[key]=self.scan_failures.get(key,0)+1;self.scan_details[key]=detail
 def scan_loop(self):
  try:
   with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as listener:
    assert not self.socket.exists();listener.bind(str(self.socket));os.chown(self.socket,0,2103);os.chmod(self.socket,0o660);listener.listen(1);listener.settimeout(.2)
    while not self.stop.is_set():
     try:
      listener.settimeout(.05 if self.retained_count==0 else .2)
      connection,_=listener.accept()
     except TimeoutError:
      with self.mu:
       try:
        dynamic.verify_retained_scan_receipt(self.expected,self.measured,self.window,self.last_scan_wire)
        assert self.paper.last is not None and self.paper.owned()
        self.retained_count+=1
       except Exception as error:
        self.last_scan_rejection=type(error).__name__;prior_wire=self.last_scan_wire;prior_publication=self.paper.last is not None
        if prior_publication:self.withdraw_count+=1
        self.paper.withdraw();self.last_scan_wire=None
        self.scan_diagnostic("no_peer_retention",prior_wire,prior_publication)
      continue
     with connection:
      phase="accepted_peer_issue";publishing=False
      try:
       with self.mu:
        wire=self.window.issue(connection) if self.window else m.issue_paper_readiness(self.expected,self.measured,connection)
        phase="accepted_peer_translate";translated=self.translate(wire);phase="accepted_peer_publish";publishing=True;self.paper.put(translated);self.check();self.last_scan_wire=wire
        # Diagnostics use the already-issued wire and monotonic clock only.
        # No additional file, socket or provider access; no renewal authority.
        stamp=mono();expiry=json.loads(wire)['expiresMonoMs'];self.rotation_count+=1
        if self.last_rotation_ms is not None:self.max_rotation_gap_ms=max(self.max_rotation_gap_ms,min(60000,stamp-self.last_rotation_ms))
        self.min_publication_remaining_ms=min(self.min_publication_remaining_ms,max(-60000,expiry-stamp));self.last_rotation_ms=stamp;self.last_expiry_ms=expiry
      except (m.KernelIOWait,g.ReplacementIOWait) as error:
       self.last_scan_rejection=type(error).__name__;prior_wire=self.last_scan_wire;prior_publication=self.paper.last is not None
       try:
        assert not publishing
        with self.mu:
         dynamic.verify_retained_scan_receipt(self.expected,self.measured,self.window,self.last_scan_wire)
         assert self.paper.last is not None and self.paper.owned()
         self.retained_count+=1
       except Exception:
        if prior_publication:self.withdraw_count+=1
        self.paper.withdraw();self.last_scan_wire=None
        self.scan_diagnostic("exact_io_wait_withdrawn",prior_wire,prior_publication)
      except Exception as error:
       self.last_scan_rejection=type(error).__name__;prior_wire=self.last_scan_wire;prior_publication=self.paper.last is not None
       # Accepted peer failure is contradictory/unknown proof, NOT just a
       # listener timeout. Never retain or refresh a previously issued wire.
       if prior_publication:self.withdraw_count+=1
       self.paper.withdraw();self.last_scan_wire=None
       self.scan_diagnostic(phase,prior_wire,prior_publication)
  except Exception:self.error='scan challenge listener'
  finally:
   if self.socket.exists():self.socket.unlink()
 def start_physical(self):
  thread=threading.Thread(target=self.physical_loop);self.threads.append(thread);thread.start()
 def start_scan(self):
  thread=threading.Thread(target=self.scan_loop);self.threads.append(thread);thread.start()
 def admit(self,meta,api_pin,release,digest):
  assert self.error is None and local(meta)>1 and all(ns(meta,k)==ns(self.anchor,k) for k in ('pid','net'))
  assert self.expected['api']==api_pin;m._verify_current_readiness_owner(self.expected,self.measured)
  now=mono();self.admission.put(json.dumps({'revision':'b29-api-admission.1','release':release,'closureDigest':digest,'pid':local(meta),'starttime':str(api_pin['starttime']),
   'issuedMonoMs':now,'expiresMonoMs':now+1500,'nonce':uuid.uuid4().hex+uuid.uuid4().hex},sort_keys=True,separators=(',',':')).encode())
  m._verify_current_readiness_owner(self.expected,self.measured)
 def close(self):
  self.stop.set()
  for thread in self.threads:thread.join(8);assert not thread.is_alive()
  for writer in (self.admission,self.paper,self.physical):writer.close()
def action(name,*args):
 return json.loads(docker('exec',name,'node','--import','tsx','/repo/tests/fixtures/b29-host-composition-http.mjs',*args,timeout=25))
def wait_cursor(name,id,minimum,seconds=15):
 end=time.monotonic()+seconds
 while time.monotonic()<end:
  value=action(name,'cursor',id)['cursor']
  if value>minimum:return value
  time.sleep(.15)
 raise RuntimeError('disposable actual PAPER cursor did not advance')
try:
 with (repo/'tests/fixtures/Dockerfile.b29-role-postgres').open('rb') as f:
  result=subprocess.run(['docker','build','--label','b29.fixture='+prefix,'-t',pgimage,'-'],stdin=f,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=180)
 assert result.returncode==0;built=True
 for v in vols.values():docker('volume','create','--label','b29.fixture='+prefix,v);volumes.append(v);assert json.loads(docker('volume','inspect',v))[0]['Labels']['b29.fixture']==prefix
 docker('run','--rm','--network','none',*base,*caps,*fixture,image,'python3','/fixture/container.py','init')
 mounts=sum((['--mount',f'type=bind,source={repo}/{name},target=/repo/{name},readonly'] for name in ('src','contracts','db','deploy','docs/runtime','integration','tests/fixtures','node_modules','package.json','tsconfig.json')),[])
 anchor_base=['--network','none', '--read-only','--pids-limit','128','--memory','1g','--cpus','2','--user','postgres:postgres','--security-opt','no-new-privileges','--cap-drop','ALL','--tmpfs','/tmp:rw,noexec,nosuid,nodev,mode=1777','--tmpfs','/var/lib/postgresql/data:ro,noexec,nosuid,nodev,mode=0555']
 launch(anchor,[*anchor_base,*mounts,'--workdir','/repo','--env','B29_PG_ROLE_DISPOSABLE=1','--env','B29_HOSTED_NAMESPACE_COMPOSITION=1','--env','UV_THREADPOOL_SIZE=2','--entrypoint','/usr/local/bin/node',pgimage,'--v8-pool-size=2','--import','tsx','tests/fixtures/b29-api-data-postgres.mjs','/usr/lib/postgresql/16/bin'])
 wait_marker(anchor,'HOSTED_FULL_COMPOSITION_HANDOFF_READY',180);print('full-composition-phase:role-handoff',flush=True)
 a=info(anchor);assert a['HostConfig']['NetworkMode']=='none' and local(a)==1
 for label in ('net','pid'):
  host=(Path('/proc/self/ns')/label).stat();assert ns(a,label)!=(host.st_dev,host.st_ino)
 ar=Path('/proc')/str(pid(a))/'root';handoff=ar/'tmp/b29-composition-handoff';astat=handoff.lstat();assert stat.S_ISDIR(astat.st_mode) and astat.st_uid!=0 and stat.S_IMODE(astat.st_mode)==0o700
 profiles={role:file_json(handoff/(role+'.json'),astat.st_uid,131072) for role in roles}
 builds=file_json(handoff/'artifacts.json',astat.st_uid,4*1024*1024)
 for version,release in [('prior',R),('candidate',N)]:
  path=Path(builds[version]);assert path.is_absolute() and path.parent.parent==Path('/tmp') and path.parent.name.startswith('b29-api-artifacts-') and path.name==version
  seal_artifact(ar/path.relative_to('/'),release,builds[version+'Measured'])
 a0=measure(R);a1=measure(N)
 compat0={k:a0['abi'][k] for k in ('protocols','abiContractDigest','schemaDigest')};compat1={k:a1['abi'][k] for k in compat0};assert compat0==compat1;print('full-composition-phase:sealed-artifacts',flush=True)
 state={'revision':'b29-split-owner.1','state':'active','kernel':{'release':R,'closureDigest':a0['artifact']['digest']},
  'paper':{'release':R,'closureDigest':a0['artifact']['digest']},'api':{'slot':'a','release':R,'closureDigest':a0['artifact']['digest']}}
 measured={role:a0['artifact'] for role in ('kernel','paper','api')};measured['candidate']=a1['artifact']
 abi={role:a0['abi'] for role in ('kernel','paper','api')};abi['candidate']=a1['abi']
 candidate_plan=classifier.plan_api_slot_release(temp,state,N,measured,abi)
 assert candidate_plan['activation']=='FORBIDDEN' and candidate_plan['fromSlot']=='a' and candidate_plan['toSlot']=='b' and candidate_plan['apiClosureDigest']==a1['artifact']['digest']
 try:classifier.plan_api_slot_release(temp,state,R,measured,abi)
 except classifier.UnqualifiedRelease:pass
 else:raise RuntimeError('Unapproved kernel-directory rollback selected')
 assert not classifier.api_only_inventories({'dist/runtime/worker.js':'old'},{'dist/runtime/worker.js':'old'},{'dist/runtime/worker.js':'changed'})
 print('HOSTED_PROTECTED_API_SLOT_CLASSIFICATION_PASS actual_sealed_non_api_byte_equivalence exact_abi_kernel_rollback_shared_change_refused no_activation',flush=True)
 # Exact receiver-owned install metadata is distinct from payload. The
 # candidate has not succeeded yet; existing retained release may have.
 # Root metadata is staged only in this owned fixture, then removed before
 # existing strict pre-install bootstrap tests.
 def reject_installed(path,release):
  try:classifier.non_api_inventory(path,release,installed=True)
  except classifier.UnqualifiedRelease:pass
  else:raise RuntimeError('Invalid installed release metadata accepted')
 def write_metadata(path,data):
  fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o600)
  try:os.write(fd,data)
  finally:os.close(fd)
 candidate=temp/N;retained=temp/R
 reject_installed(candidate,N)
 for root,release in ((candidate,N),(retained,R)):write_metadata(root/'.cd-managed',release.encode())
 write_metadata(retained/'cd-success',b'')
 try:
  # Strict pre-install measurement must reject root install metadata.
  try:classifier.non_api_inventory(candidate,N)
  except classifier.UnqualifiedRelease:pass
  else:raise RuntimeError('Bundle accepted installed metadata')
  installed_candidate=measure(N,installed=True)
  assert installed_candidate==a1
  installed_plan=classifier.plan_api_slot_release(temp,state,N,measured,abi,installed=True)
  assert installed_plan==candidate_plan
  marker=candidate/'.cd-managed'
  marker.write_bytes(b'x'*40);reject_installed(candidate,N)
  # Actual installed Node measurement must reject an invalid exact marker
  # independently of the Python inventory.
  try:measure(N,installed=True)
  except RuntimeError:pass
  else:raise RuntimeError('Node installed closure accepted invalid marker')
  marker.write_bytes(N.encode());marker.chmod(0o644);reject_installed(candidate,N);marker.chmod(0o600)
  marker.unlink();marker.symlink_to(retained/'.cd-managed');reject_installed(candidate,N);marker.unlink();write_metadata(marker,N.encode())
  link=candidate/'extra';os.link(marker,link);reject_installed(candidate,N);link.unlink()
  write_metadata(candidate/'cd-success',b'unverified');reject_installed(candidate,N);(candidate/'cd-success').unlink()
  extra=candidate/'extra';write_metadata(extra,b'');reject_installed(candidate,N);extra.unlink()
  # Candidate supplied .cd-managed never becomes authority in archive
  # path. Existing receiver archive tests still refuse these names.
 finally:
  for root in (candidate,retained):
   for name in ('.cd-managed','cd-success'):
    path=root/name
    if path.exists() or path.is_symlink():path.unlink()
 print('HOSTED_INSTALLED_RELEASE_CLOSURE_PASS immutable_payload_exact root_metadata_validated strict_bundle_rejects no_activation',flush=True)
 # Separate synthetic CA and leaf pair for the production-shaped installed
 # envelope decoder. Existing real mTLS fixture below keeps its reviewed
 # self-signed peer behavior. No deployment/profile path/customer key.
 def openssl(*args):
  result=subprocess.run(['openssl',*map(str,args)],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=15,check=True)
  return result.stdout
 ca_key=temp/'fixture-installed-ca.key';ca_cert=temp/'fixture-installed-ca.crt'
 openssl('req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=disposable-installed-ca','-addext','basicConstraints=critical,CA:TRUE','-keyout',ca_key,'-out',ca_cert)
 ext=temp/'fixture-installed-leaf.ext';ext.write_text('basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth,clientAuth\n')
 leaf={}
 for i,role in enumerate(('kernel','api'),start=1):
  key=temp/('fixture-installed-'+role+'.key');csr=temp/('fixture-installed-'+role+'.csr');crt=temp/('fixture-installed-'+role+'.crt')
  openssl('req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=disposable-'+role,'-keyout',key,'-out',csr)
  openssl('x509','-req','-in',csr,'-CA',ca_cert,'-CAkey',ca_key,'-set_serial',i,'-days','1','-extfile',ext,'-out',crt)
  leaf[role]={'cert':base64.b64encode(crt.read_bytes()).decode(),'key':base64.b64encode(key.read_bytes()).decode(),'fingerprint':openssl('x509','-in',crt,'-sha256','-fingerprint','-noout').decode().strip().split('=',1)[1]}
 envelopes={}
 for role,other in (('kernel','api'),('api','kernel')):
  slot='kernel' if role=='kernel' else 'api-a';own=leaf[role];remote=leaf[other]
  value={'revision':'b29-installed-role-envelope.1','slot':slot,'release':N,'closureDigest':a1['artifact']['digest'],'gid':2103,'socketGid':2103,
   'profile':profiles[role]['profile'],'expected':profiles[role]['expected'],'peer':{'ca':base64.b64encode(ca_cert.read_bytes()).decode(),'cert':own['cert'],'key':own['key'],'peerCert':remote['cert'],'ownFingerprint256':own['fingerprint'],'peerFingerprint256':remote['fingerprint']}}
  if role=='api':
   value['tickerMode']='existing_delta_india_testnet_public'
   value['newsProfile']={'revision':'b29-api-news-profile.1','env':{'TA_INTELLIGENCE_ENTITLEMENTS':json.dumps([{'tenantId':'fixture-tenant','provider':'delta-india','environment':'india-testnet','assetClasses':['crypto'],'frames':['5m'],'expiresAt':int(time.time()*1000)+60000,'analysis':True,'display':True,'retention':False,'newsDisplay':True,'aiProcessing':True,'aiProviders':['gemini']}],separators=(',',':')),
    'GEMINI_API_KEY':uuid.uuid4().hex+uuid.uuid4().hex,'TA_INTELLIGENCE_AI_PER_HOUR':'3','TA_NEWS_DISCOVERY_PROVIDER':'gemini','TA_NEWS_ANALYSIS_PROVIDER':'gemini','TA_NEWS_DISCOVERY_MODEL':'gemini-flash-latest','TA_NEWS_ANALYSIS_MODEL':'gemini-flash-latest','TA_NEWS_GEMINI_DISPLAY':'google-search-v2','TA_NEWS_WEIGHTS':'10,3,2,1','TA_NEWS_FALLBACK':'none'}}
  path=temp/('fixture-installed-envelope-'+role+'.json')
  fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o400)
  try:os.write(fd,json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode())
  finally:os.close(fd)
  envelopes[role]=path
 mounts=['--mount',f'type=bind,source={temp}/{N},target=/fixture/{N},readonly',
  '--mount',f'type=bind,source={envelopes["api"]},target=/fixture/installed-api.json,readonly',
  '--mount',f'type=bind,source={envelopes["kernel"]},target=/fixture/installed-kernel.json,readonly']
 js='import assert from "node:assert/strict";import{readFileSync}from "node:fs";const {decodeInstalledSplitProfile}=await import("/fixture/"+process.argv[1]+"/dist/runtime/installedSplitService.js");const a=readFileSync("/fixture/installed-api.json","utf8"),k=readFileSync("/fixture/installed-kernel.json","utf8");const api=decodeInstalledSplitProfile(a,"api-a"),kernel=decodeInstalledSplitProfile(k,"kernel");assert.equal(api.identity.role,"api");assert.equal(kernel.identity.role,"kernel");assert.ok(api.newsProfile&&api.tickerMode==="existing_delta_india_testnet_public"&&kernel.newsProfile===undefined&&kernel.tickerMode===undefined&&api.peer.peerFingerprint256!==kernel.peer.peerFingerprint256);const sort=v=>Array.isArray(v)?v.map(sort):v&&typeof v==="object"?Object.fromEntries(Object.keys(v).sort().map(x=>[x,sort(v[x])])):v;const w=v=>JSON.stringify(sort(v));const av=JSON.parse(a),kv=JSON.parse(k);for(const v of [{...av,peer:{...av.peer,key:kv.peer.key}},{...av,peer:{...av.peer,peerFingerprint256:av.peer.ownFingerprint256}},{...av,peer:{...av.peer,ca:kv.peer.cert}}])assert.throws(()=>decodeInstalledSplitProfile(w(v),"api-a"));assert.throws(()=>decodeInstalledSplitProfile(w({...kv,newsProfile:av.newsProfile}),"kernel"));assert.throws(()=>decodeInstalledSplitProfile(w({...av,tickerMode:"arbitrary"}),"api-a"));console.log("HOSTED_INSTALLED_ROLE_ENVELOPE_PASS real_disposable_ca_leaf_key_distinction exact_api_news_only fixed_role_profiles no_provider");'
 assert docker('run','--rm','--network','none',*base,*mounts,image,'node','--input-type=module','-e',js,N,timeout=30)=='HOSTED_INSTALLED_ROLE_ENVELOPE_PASS real_disposable_ca_leaf_key_distinction exact_api_news_only fixed_role_profiles no_provider'
 print('HOSTED_INSTALLED_ROLE_ENVELOPE_PASS real_disposable_ca_leaf_key_distinction exact_api_news_only fixed_role_profiles no_provider',flush=True)
 # Actual packaged candidate has no docs tree. Generate only synthetic
 # candidate secrets against the existing disposable CA/leaf pairs and
 # validate the exact resulting role bytes with the root Python setup policy.
 prepare_dir=temp/'owned-bundle-prepare';prepare_dir.mkdir(mode=0o700)
 kernel_envelope=json.loads(envelopes['kernel'].read_text());api_envelope=json.loads(envelopes['api'].read_text())
 shared={k:kernel_envelope['profile']['env'][k] for k in ('TA_PROFILE','TA_RUNTIME','B03_HOST','B03_PORT','TA_IDENTITY_STORE','TA_EXECUTION_MODE')}
 shared['B03_PORT']='5432'
 flags={'TA_MARKET_PICKS':'0','TA_INTELLIGENCE_PICKS':'0','TA_ONCHAIN_SPOT_PICKS':'1','TA_SYNTHETIC_PICKS':'1','TA_STRATEGY_SIMULATION':'1'}
 api_values={k:api_envelope['profile']['env'][k] for k in ('PORT','TA_ORIGIN','TA_OIDC_ISSUER','TA_OIDC_CLIENT_ID','TA_OIDC_CLIENT_AUTH_METHOD')}
 api_values.update(flags);api_values.update({'TA_DELTA_INDIA_PRODUCTION_READ':'0','TA_GROWW_PRODUCTION_READ':'0','TA_BREEZE_PRODUCTION_READ':'0'})
 artifact={'release':N,'artifactDigest':a1['artifact']['digest'],'nodeDigest':'1'*64,'entrypointDigest':'2'*64,'supervisorFragmentDigest':'3'*64,
  'unitFragments':{'kernel':'4'*64,'api-a':'5'*64,'paper':'6'*64},'stopSeconds':{'kernel':10,'api-a':10,'paper':10},
  'closureHelperDigest':'7'*64,'bootstrapDigest':'8'*64,'custodyHelperDigest':'9'*64,'unitPolicyDigest':'a'*64}
 identities={'kernelUid':2101,'apiUid':2102,'paperUid':2105,'socketGid':2103,'paperGid':2104}
 legacy={'shared':shared,'kernel':{'TA_TESTNET_SECRET_KEY':kernel_envelope['profile']['env']['TA_TESTNET_SECRET_KEY'],'TA_TESTNET_ARMED':'1'},
  'api':api_values,'paper':flags,'workspace':{'paperEncryptedRows':0,'backtestEncryptedRows':0,'keyMode':'legacy_testnet_fallback'},
  'newsConfigured':True,'newsProfile':api_envelope['newsProfile'],'tickerMode':'existing_delta_india_testnet_public','legacyRoleCredentials':['synthetic-old-db-token-only']}
 prepare_input=profile_file('owned-bundle-prepare-input',{'artifact':artifact,'identities':identities,'legacy':legacy,'peers':{'kernel':kernel_envelope['peer'],'api':api_envelope['peer']}})
 bundle_js='''import assert from "node:assert/strict";import{readFileSync,writeFileSync,existsSync}from "node:fs";import{randomBytes}from "node:crypto";
const home="/fixture/"+process.argv[1];assert.ok(!existsSync(home+"/docs"));const {buildStagedSplitRolePlan}=await import(home+"/dist/runtime/stagedSplitRolePlan.js");const {buildProtectedSplitBundle}=await import(home+"/dist/runtime/protectedSplitBundlePreparer.js");
const i=JSON.parse(readFileSync("/fixture/prepare-input.json","utf8")),plan=buildStagedSplitRolePlan(i.legacy.paper),token=()=>randomBytes(48).toString("base64url");
assert.equal(plan.credentials.length,15);assert.equal(plan.roles.length,21);i.newCredentials={roleTokens:Object.fromEntries(plan.credentials.map(x=>[x.key,token()])),workspaceKey:token()};
const result=buildProtectedSplitBundle(i);assert.equal(Object.keys(result.files).length,9);assert.equal(result.loginCount,15);assert.equal(result.roleCount,21);
for(const mutate of [v=>v.legacy.workspace.paperEncryptedRows=1,v=>delete v.legacy.kernel.TA_TESTNET_SECRET_KEY,v=>v.legacy.paper.TA_MARKET_PICKS="1",v=>v.peers.api.key=v.peers.kernel.key,v=>v.legacy.api.TA_MARKET_PICKS="1",v=>v.legacy.api.TA_OIDC_CLIENT_SECRET=token(),v=>v.legacy.kernel.TA_TESTNET_ARMED="0"]){const v=structuredClone(i);mutate(v);assert.throws(()=>buildProtectedSplitBundle(v),/Protected split bundle projection unavailable/);}
const k=JSON.parse(result.files["kernel.profile.json"]),a=JSON.parse(result.files["api-a.profile.json"]),p=JSON.parse(result.files["paper.profile-template.json"]);
assert.equal(k.profile.env.TA_TESTNET_SECRET_KEY,i.legacy.kernel.TA_TESTNET_SECRET_KEY);assert.notEqual(a.profile.env.TA_WORKSPACE_SECRET_KEY,k.profile.env.TA_TESTNET_SECRET_KEY);
assert.equal(a.profile.env.TA_OIDC_CLIENT_AUTH_METHOD,"none");assert.deepEqual(a.newsProfile,i.legacy.newsProfile);assert.ok(!("newsProfile" in k)&&!("newsProfile" in p)&&!("kernelOwner" in p));
writeFileSync("/fixture/prepare-output/result.json",JSON.stringify(result),{flag:"wx",mode:0o400});console.log("HOSTED_PACKAGED_SPLIT_BUNDLE_PASS");'''
 assert docker('run','--rm','--network','none',*base,'--mount',f'type=bind,source={temp}/{N},target=/fixture/{N},readonly',
  '--mount',f'type=bind,source={prepare_input},target=/fixture/prepare-input.json,readonly','--mount',f'type=bind,source={prepare_dir},target=/fixture/prepare-output',
  image,'node','--input-type=module','-e',bundle_js,N,timeout=30)=='HOSTED_PACKAGED_SPLIT_BUNDLE_PASS'
 prepared_bundle=json.loads((prepare_dir/'result.json').read_text());prepare_policy=module('owned_bundle_setup_policy','installed-split-setup.py')
 raw_templates={k:v.encode('ascii') for k,v in prepared_bundle['files'].items()}
 proposal={'release':N,'artifactDigest':artifact['artifactDigest'],'identities':identities,'supervisorFragmentDigest':artifact['supervisorFragmentDigest'],'unitFragments':artifact['unitFragments'],
  'roleFiles':prepared_bundle['roleFiles'],'helpers':{'kernel-closure.mjs':artifact['closureHelperDigest'],'installed-split-bootstrap.py':artifact['bootstrapDigest'],
    'kernel-host-custody.py':artifact['custodyHelperDigest'],'staged-split-unit-fragments.py':artifact['unitPolicyDigest']}}
 checked=prepare_policy.validate_templates(proposal,raw_templates);assert set(checked)==set(prepare_policy.ROLE_FILES) and all('approvalDigest' not in checked[x+'.selection-unbound.json'] for x in prepare_policy.SLOTS)
 print('HOSTED_PROTECTED_BUNDLE_TEMPLATES_PASS packaged_exact_role_manifest_no_docs synthetic_distinct_cert_credentials canonical_python_setup_validation no_provider',flush=True)
 # Mandatory exact standalone denial, serialized in the owned isolated PID
 # namespace instead of nested in npm's parallel test children. No FD9, no
 # provider egress, actual compiled entrypoint and bounded Node resources.
 assert local(info(anchor))==1
 rejected=subprocess.run(['docker','run','--rm','--network','none','--pid','container:'+a['Id'],*base,
  '--mount',f'type=bind,source={temp}/{N},target=/opt/tradeastra/{N},readonly','--entrypoint','/usr/bin/env',image,'-i','PATH=/usr/local/bin:/usr/bin:/bin','UV_THREADPOOL_SIZE=2',
  '/usr/local/bin/node','--max-old-space-size=160','--v8-pool-size=2','/opt/tradeastra/'+N+'/dist/runtime/installedSplitService.js','api-a'],capture_output=True,text=True,timeout=15)
 if rejected.returncode!=1 or rejected.stdout or rejected.stderr.strip()!='tradeastra_split_role_unavailable':
  print('installed-standalone-denial-diagnostic:',{'exitCode':rejected.returncode,'stdoutEmpty':not bool(rejected.stdout),
   'fixedStderr':rejected.stderr.strip()=='tradeastra_split_role_unavailable','threadResourceFailure':any(x in rejected.stderr for x in ('pthread_create','uv_thread_create','Resource temporarily unavailable','DelayedTaskScheduler')),'heapExhausted':'heap out of memory' in rejected.stderr},flush=True)
 assert rejected.returncode==1 and rejected.stdout=='' and rejected.stderr.strip()=='tradeastra_split_role_unavailable'
 print('HOSTED_INSTALLED_STANDALONE_DENIAL_PASS actual_compiled_exit1_no_fd9_scrubbed_env_no_provider',flush=True)
 # Production-shaped fixed launcher policy is source-only. Normal invocation
 # from this checkout must refuse before touching real /etc/systemd/host.
 bootstrap=module('full_fixture_installed_bootstrap','installed-split-bootstrap.py')
 fragments=module('full_fixture_installed_fragments','staged-split-unit-fragments.py')
 request={'release':N,'archiveDigest':'b'*64,'approvalDigest':'c'*64}
 def synthetic_selector(slot):
  fragment=fragments.render_installed_role_unit(slot,N,10)
  assert '/usr/local/lib/tradeastra/split/installed-split-bootstrap.py '+slot in fragment['fragment'] and 'Restart=no' in fragment['fragment'] and fragment['activation']=='FORBIDDEN'
  return {'revision':'b29-installed-role-selector.1','slot':slot,'release':N,'closureDigest':a1['artifact']['digest'],'uid':roles['api' if slot.startswith('api-') else slot][0],
   'gid':roles['api' if slot.startswith('api-') else slot][1],'profileDigest':'d'*64,'nodeDigest':'e'*64,'entrypointDigest':'f'*64,'closureHelperDigest':'1'*64,'bootstrapDigest':'2'*64,'custodyHelperDigest':'3'*64,
   'unitPolicyDigest':'4'*64,'unitFragmentDigest':fragment['fragmentDigest'],'supervisorFragmentDigest':'5'*64,'approvalDigest':request['approvalDigest'],'stopSeconds':10}
 selectors={slot:synthetic_selector(slot) for slot in ('kernel','paper','api-a','api-b')}
 digests={slot:hashlib.sha256(bootstrap.wire(selector)).hexdigest() for slot,selector in selectors.items()}
 ownership={'release':N,'closureDigest':a1['artifact']['digest'],'kernelUid':2101,'socketGid':2103,'kernel':{'pid':200,'starttime':10,'cgroup':'/system.slice/tradeastra-split-kernel.service','cwd':[1,2],'exe':[1,3]},'lockFd':7,'lockIdentity':[1,4]}
 review={'revision':'b29-installed-bootstrap-approval.1','scope':'protected_first_adoption.1','approvalDigest':request['approvalDigest'],'selectors':{'kernel':digests['kernel']},
  'supervisorFragmentDigest':'5'*64,'legacyFenceDigest':'6'*64,'legacyExit':{'api':{'pid':201,'starttime':20,'cgroup':bootstrap.LEGACY_CGROUPS['api']},'worker':{'pid':202,'starttime':21,'cgroup':bootstrap.LEGACY_CGROUPS['worker']},'child':{'pid':203,'starttime':22,'cgroup':bootstrap.LEGACY_CGROUPS['child']}},'kernelOwner':None}
 preparing={'revision':'b29-protected-lifecycle.1','state':'preparing','kind':'first-adoption','phase':'split-start-admitted','request':request,'prior':None,'plan':{'artifactDigest':a1['artifact']['digest'],'installedBootstrap':review}}
 assert bootstrap.qualify_policy('kernel',preparing,selectors['kernel'],digests['kernel'])==review
 aux={**review,'selectors':{x:digests[x] for x in ('kernel','paper','api-a')},'kernelOwner':ownership}
 auxiliary={**preparing,'phase':'split-aux-start-admitted','plan':{**preparing['plan'],'installedBootstrap':aux}}
 for slot in ('paper','api-a'):assert bootstrap.qualify_policy(slot,auxiliary,selectors[slot],digests[slot])==aux
 old={'state':'active','api':{'slot':'a'}}
 repin_review={**review,'scope':'protected_api_slot.1','selectors':{'api-b':digests['api-b']},'kernelOwner':ownership}
 replacing={**preparing,'state':'replacing','kind':'api-slot','phase':'target-start-admitted','prior':old,'plan':{'fromSlot':'a','toSlot':'b','apiRelease':N,'apiClosureDigest':a1['artifact']['digest'],'installedBootstrap':repin_review}}
 assert bootstrap.qualify_policy('api-b',replacing,selectors['api-b'],digests['api-b'])==repin_review
 for slot,marker,selector_digest in [('kernel',{**preparing,'state':'active'},digests['kernel']),('kernel',{**preparing,'state':'held'},digests['kernel']),
  ('kernel',auxiliary,digests['kernel']),('paper',preparing,digests['paper']),('api-a',replacing,digests['api-a']),('api-b',replacing,'0'*64),
  ('kernel',{**preparing,'plan':{**preparing['plan'],'installedBootstrap':{**review,'scope':'owned_disposable_only'}}},digests['kernel']),('kernel',{**preparing,'plan':{**preparing['plan'],'installedBootstrap':{**review,'legacyExit':{'api':review['legacyExit']['api']}}}},digests['kernel'])]:
  try:bootstrap.qualify_policy(slot,marker,selectors[slot],selector_digest)
  except bootstrap.Unqualified:pass
  else:raise RuntimeError('Unapproved installed bootstrap policy accepted')
 result=subprocess.run([sys.executable,'-B',str(repo/'deploy/gcp/installed-split-bootstrap.py'),'kernel'],capture_output=True,text=True,timeout=5)
 assert result.returncode==1 and result.stdout=='' and result.stderr.strip()=='installed-split-bootstrap-unavailable'
 print('HOSTED_FIXED_INSTALLED_BOOTSTRAP_POLICY_PASS exact_role_selector_split_owner_phase_aux_pin active_restart_wrong_slot_fixture_refused no_install',flush=True)


 tls=certs()
 joint=['--network','container:'+a['Id'],'--pid','container:'+a['Id'],*base,*caps,*fixture]
 service_joint=['--network','container:'+a['Id'],'--pid','container:'+a['Id'],*base,'--cap-add','SETUID','--cap-add','SETGID',*fixture]
 nodeDigest=docker('run','--rm','--network','none',*base,image,'python3','-c','import hashlib;print(hashlib.file_digest(open("/usr/local/bin/node","rb"),"sha256").hexdigest())')
 assert len(nodeDigest)==64;helperDigest=hashlib.sha256((repo/'deploy/gcp/kernel-closure.mjs').read_bytes()).hexdigest()
 selections={}
 def fixture_mounts(release,f,selector):
  return [*service_joint,'--mount',f'type=bind,source={temp}/{release},target=/opt/tradeastra/{release},readonly',
   '--mount',f'type=bind,source={f},target=/fixture/profile.json,readonly','--mount',f'type=bind,source={selector},target=/fixture/selection.json,readonly']
 def service(role,name,release,artifact,kernelOwner=None):
  config={**profiles[role],'release':release,'closureDigest':artifact['digest']}
  if role in tls:config['peer']=tls[role]
  if kernelOwner is not None:config['kernelOwner']=kernelOwner
  f=profile_file(name,config);uid,gid=roles[role]
  value={'revision':'b29-role-selector.1','mode':'owned_disposable_only','role':role,'uid':uid,'gid':gid,'release':release,
   'closureDigest':artifact['digest'],'nodeDigest':nodeDigest,'entrypointDigest':hashlib.sha256((temp/release/'dist/runtime/b29-host-composition-service.mjs').read_bytes()).hexdigest(),'closureHelperDigest':helperDigest}
  selector=profile_file(name+'-selector',value);selections[role]=(release,f,selector,value)
  launch(name,[*fixture_mounts(release,f,selector),image,'python3','/fixture/bootstrap.py',role])
 def verify_selection(role):
  release,f,selector,value=selections[role]
  result=json.loads(docker('run','--rm',*fixture_mounts(release,f,selector),image,'python3','/fixture/bootstrap.py',role,'verify',timeout=100))
  assert result=={'role':role,'release':release,'closureDigest':value['closureDigest']}
  return result
 def expect_selector_refusal(role,source_role,change=None,verify=True):
  release,f,selector,value=selections[source_role]
  if change is not None:selector=profile_file(prefix+'-invalid-'+uuid.uuid4().hex,{**value,**change})
  name=prefix+'-negative-'+uuid.uuid4().hex[:8]
  children.append(name)
  args=['docker','run','--rm','--name',name,'--label','b29.fixture='+prefix,*fixture_mounts(release,f,selector),image,'python3','/fixture/bootstrap.py',role]
  if verify:args.append('verify')
  result=subprocess.run(args,text=True,capture_output=True,timeout=100)
  assert result.returncode==1 and 'staged-bootstrap-refused' in result.stderr.splitlines()
  children.remove(name)
 kn=prefix+'-kernel';an=prefix+'-api';pn=prefix+'-paper'
 service('kernel',kn,R,a0['artifact']);wait_marker(kn,'full-kernel-awaiting-owner')
 kernel=info(kn);kp=identity(kernel,a,'kernel',R)
 lock=(Path('/proc')/str(pid(kernel))/'fd/7').stat();li=(lock.st_dev,lock.st_ino)
 expected={'release':R,'closureDigest':a0['artifact']['digest'],'kernelUid':2101,'socketGid':2103,'kernel':kp,'lockFd':7,'lockIdentity':li}
 publisher=Publisher(kernel,a,expected,a0['artifact']);publisher.start_physical();wait_marker(kn,'full-kernel-ready');print('full-composition-phase:actual-kernel',flush=True)
 service('api',an,R,a0['artifact']);wait_marker(an,'full-api-awaiting-admission')
 api=info(an);ap=identity(api,a,'api',R);expected.update(apiUid=2102,api=ap);verify_startup_responsive(expected,a0['artifact'])
 publisher.admit(api,ap,R,a0['artifact']['digest']);publisher.start_scan();wait_marker(an,'full-api-ready');print('full-composition-phase:actual-api',flush=True)
 pin={'release':R,'closureDigest':a0['artifact']['digest'],'kernelPid':local(kernel),'kernelStartTime':str(kp['starttime']),'lockDev':str(li[0]),'lockInode':str(li[1]),'paperUid':2105,'paperGid':2104}
 approval={'revision':'b29-independent-api-repin.1','kernelRelease':R,'kernelClosureDigest':a0['artifact']['digest'],'apiRelease':N,'apiClosureDigest':a1['artifact']['digest'],'apiFragmentDigest':hashlib.sha256(b'disposable-compiled-api-unit').hexdigest(),'apiUid':2102,**compat0}

 # The same durable lifecycle sequence owns the actual disposable
 # stop/physical exit/gap/closed target/re-pin/admission. This root marker
 # belongs only to the owned fixture, never production mode or deployment.
 import fcntl
 lifecycle_lock=os.open(temp/'fixture-release.lock',os.O_CREAT|os.O_EXCL|os.O_RDWR|os.O_NOFOLLOW,0o600)
 fcntl.flock(lifecycle_lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
 try:
  # Real digest loader on an owned ephemeral hosted root-only directory, not
  # actual installed paths. The following actual SCM_RIGHTS+lock fixture and
  # protected journal now share this one verified module graph.
  loader_parent=Path('/root');parent_st=loader_parent.lstat();assert loader_parent.resolve(strict=True)==loader_parent and stat.S_ISDIR(parent_st.st_mode) and parent_st.st_uid==parent_st.st_gid==0 and not parent_st.st_mode&0o7022
  loader_temp=tempfile.TemporaryDirectory(prefix='b29-owned-control-loader-',dir=str(loader_parent))
  loader_root=Path(loader_temp.name);loader_root.chmod(0o700)
  helper_names=('staged-root-control-channel.py','staged-root-slot-supervisor.py','kernel-host-custody.py','staged-api-replacement.py','split-privilege-plan.py','staged-unit-independence.py','installed-split-bootstrap.py','staged-protected-lifecycle.py','installed-first-adoption.py','installed-slot-release.py','staged-split-release.py','staged-split-unit-fragments.py','kernel-closure.mjs','control-abi-content.mjs')
  root_service='installed-root-control-service.py';dispatcher='installed-split-dispatcher.py';receiver_source='receive.py';legacy_source='activate.py'
  for name in (*helper_names,root_service,dispatcher,receiver_source,legacy_source):
   write_metadata(loader_root/name,(repo/'deploy/gcp'/name).read_bytes())
  def sha_file(path):return hashlib.sha256(path.read_bytes()).hexdigest()
  control_manifest={'revision':'b29-root-control-install.1','socketGid':2103,'receiverDigest':sha_file(loader_root/receiver_source),'legacyHelperDigest':sha_file(loader_root/legacy_source),'dispatcherDigest':sha_file(loader_root/dispatcher),'supervisorDigest':sha_file(loader_root/root_service),'unitFragmentDigest':'1'*64,'approvedCaps':'0'*16,'helpers':{name:sha_file(loader_root/name) for name in helper_names}}
  manifest_path=loader_root/'supervisor.control.json';write_metadata(manifest_path,json.dumps(control_manifest,sort_keys=True,separators=(',',':')).encode());manifest_path.chmod(0o400)
  spec=importlib.util.spec_from_file_location('owned_shared_root_loader',loader_root/root_service);loaded_root=importlib.util.module_from_spec(spec);sys.modules[spec.name]=loaded_root;spec.loader.exec_module(loaded_root)
  loaded_root.HELPERS=loader_root;loaded_root.MANIFEST=manifest_path;loaded_root.SUPERVISOR=loader_root/root_service;loaded_root.DISPATCHER=loader_root/dispatcher;loaded_root.RECEIVER=loader_root/receiver_source;loaded_root.LEGACY_HELPER=loader_root/legacy_source
  lifecycle=loaded_root.load_shared_lifecycle(control_manifest)
  assert lifecycle.custody is lifecycle.dynamic.custody and loaded_root.manifest()==control_manifest
  print('HOSTED_SHARED_ROOT_LIFECYCLE_LOADER_PASS exact_root_owned_helper_digests_shared_authority_types no_install',flush=True)
  journal=lifecycle.ProtectedModeJournal(temp,temp/'fixture-release.lock',lifecycle_lock,fixture=True)
  prior={'revision':'b29-split-owner.1','state':'active','kernel':{'release':R,'closureDigest':a0['artifact']['digest'],'pid':pid(kernel),'starttime':kp['starttime'],
   'cgroup':kp['cgroup'],'lockDev':li[0],'lockInode':li[1]},'paper':{'release':R,'closureDigest':a0['artifact']['digest']},'api':{'slot':'a','release':R,'closureDigest':a0['artifact']['digest']},
   'dispatcherDigest':hashlib.sha256(b'owned-disposable-only').hexdigest()}
  request={'release':N,'archiveDigest':a1['artifact']['digest'],'approvalDigest':hashlib.sha256(b'owned-disposable-approval-only').hexdigest()}

  # Actual receiver's post-signature proof writer, with only disposable
  # nonce and held release-lock paths substituted. The fixture deliberately
  # does not manufacture an OIDC token or assert real protected approval.
  receiver=module('full_fixture_protected_receiver','receive.py')
  receiver.NONCE_DIRECTORY=temp/'fixture-nonces';receiver.NONCE_DIRECTORY.mkdir(mode=0o700);receiver.RELEASE_LOCK=temp/'fixture-release.lock'
  nonce=request['approvalDigest'];write_metadata(receiver.NONCE_DIRECTORY/nonce,b'')
  with os.fdopen(os.dup(lifecycle_lock),'r+') as held:
   assert receiver.record_split_dispatch_proof(nonce,N,request['archiveDigest'],held)==nonce
   record=json.loads((receiver.NONCE_DIRECTORY/nonce).read_text())
   start=receiver.process_starttime(os.getpid());lock_id=receiver.lock_identity(held.fileno())
   assert lifecycle.checked_dispatch_request(record,N,request['archiveDigest'],nonce,os.getpid(),start,lock_id)==request
   for wrong in ({'release':R},{'archiveDigest':'0'*64},{'approvalDigest':'0'*64},{'receiverPid':os.getpid()+1},{'receiverStarttime':'1'},{'lockInode':lock_id[1]+1}):
    try:lifecycle.checked_dispatch_request({**record,**wrong},N,request['archiveDigest'],nonce,os.getpid(),start,lock_id)
    except lifecycle.UnqualifiedLifecycle:pass
    else:raise RuntimeError('Wrong protected dispatch proof accepted')
   try:receiver.record_split_dispatch_proof(nonce,N,request['archiveDigest'],held)
   except ValueError:pass
   else:raise RuntimeError('Consumed signed dispatch proof overwritten')
   # Exact first-adoption scratch helper against three disposable root-owned
   # directories; the real held fixture lock and exact signed proof survive
   # every probe. No installed service or production path is used.
   first=loaded_root.load('owned_first_adoption_probe_source',loader_root/'installed-first-adoption.py',control_manifest['helpers']['installed-first-adoption.py'])
   proof_file=receiver.NONCE_DIRECTORY/nonce;signed_stamp=first.stamp(proof_file.lstat());signed_bytes=proof_file.read_bytes()
   probes=tuple(loader_root/('owned-probe-'+str(n)) for n in range(3))
   for directory in probes:directory.mkdir(mode=0o700)
   observations=[]
   def current_probe_authority():
    assert receiver.lock_identity(held.fileno())==lock_id and first.stamp(proof_file.lstat())==signed_stamp and proof_file.read_bytes()==signed_bytes
    observations.append(True)
   assert first.verify_owned_write_probes(probes,current_probe_authority) is None
   assert len(observations)==6 and all(not list(directory.iterdir()) for directory in probes)
   current_probe_authority()
   # Actual exclusive empty kernel lock creation in root-only disposable
   # directories; authorization withdrawal, duplicate and substituted inode
   # do not create/reuse an owner or alter the held receiver proof.
   lock_root=loader_root/'owned-first-lock';lock_root.mkdir(mode=0o700);lock_file=lock_root/'.kernel-owner.lock'
   def denied_start():raise loaded_root.Refused()
   try:loaded_root.create_first_kernel_lock(lock_root,denied_start)
   except loaded_root.Refused:pass
   else:raise RuntimeError('Denied first lock creation accepted')
   assert not lock_file.exists() and not lock_file.is_symlink()
   first_lock=loaded_root.create_first_kernel_lock(lock_root,current_probe_authority)
   st=lock_file.lstat();assert (st.st_dev,st.st_ino)==first_lock and st.st_uid==st.st_gid==0 and stat.S_IMODE(st.st_mode)==0o600 and st.st_nlink==1 and st.st_size==0
   loaded_root.assert_first_kernel_lock(lock_root,first_lock)
   try:loaded_root.create_first_kernel_lock(lock_root,current_probe_authority)
   except FileExistsError:pass
   else:raise RuntimeError('Existing first lock reused')
   loaded_root.assert_first_kernel_lock(lock_root,first_lock)
   hard=lock_root/'owned-hardlink';os.link(lock_file,hard)
   try:loaded_root.assert_first_kernel_lock(lock_root,first_lock)
   except loaded_root.Refused:pass
   else:raise RuntimeError('Multiply linked first lock accepted')
   hard.unlink();loaded_root.assert_first_kernel_lock(lock_root,first_lock)
   link_root=loader_root/'owned-symlink-lock';link_root.mkdir(mode=0o700);(link_root/'.kernel-owner.lock').symlink_to(lock_file)
   try:loaded_root.create_first_kernel_lock(link_root,current_probe_authority)
   except FileExistsError:pass
   else:raise RuntimeError('Symlink first lock accepted')
   loaded_root.assert_first_kernel_lock(lock_root,first_lock)
   alternate=lock_root/'owned-replacement';write_metadata(alternate,b'');alternate.chmod(0o600)
   assert alternate.lstat().st_ino!=first_lock[1];os.replace(alternate,lock_file)
   try:loaded_root.assert_first_kernel_lock(lock_root,first_lock)
   except loaded_root.Refused:pass
   else:raise RuntimeError('Substituted first lock accepted')
   # A loss after durable admission retains the new file for protected
   # recovery, never automatic cleanup or retry.
   interrupted=loader_root/'owned-interrupted-lock';interrupted.mkdir(mode=0o700);calls=[]
   def interrupted_authority():
    current_probe_authority();calls.append(True)
    if len(calls)==3:raise loaded_root.Refused()
   try:loaded_root.create_first_kernel_lock(interrupted,interrupted_authority)
   except loaded_root.Refused:pass
   else:raise RuntimeError('Withdrawn first lock admission accepted')
   assert (interrupted/'.kernel-owner.lock').is_file()
   current_probe_authority()
   print('HOSTED_FIRST_ADOPTION_LOCK_AND_PROBES_PASS signed_proof_and_release_fd_preserved exclusive_durable_lock wrong_link_duplicate_replacement_withdrawal_refused no_owner_start',flush=True)
  print('HOSTED_PROTECTED_DISPATCH_BINDING_PASS actual_root_nonce_inode_exact_archive_receiver_lock_replay_refused disposable_approval_only',flush=True)
  control=lifecycle.dynamic.control
  (temp/'fixture-root-control').mkdir(mode=0o700)
  root_control=control.RootControlServer(0,prior['dispatcherDigest'],fixture_root=temp);root_control.listener.settimeout(3)
  # Direct owned subprocess rather than fork in a process with heartbeat
  # threads. Original root receiver is still its actual parent.
  client_code='import sys,json,os,socket,array,importlib.util;sp=importlib.util.spec_from_file_location("owned_root_control_client",sys.argv[1]);m=importlib.util.module_from_spec(sp);sp.loader.exec_module(m);payload=json.loads(sys.argv[3]);fd=int(sys.argv[4]);extra=sys.argv[5]=="yes"\ntry:\n if extra:\n  with socket.socket(socket.AF_UNIX,socket.SOCK_SEQPACKET) as sock:\n   sock.connect(sys.argv[2]+"/fixture-root-control/root-slot-control.sock");anc=array.array("i",[fd,fd]);sock.sendmsg([m.wire(payload)],[(socket.SOL_SOCKET,socket.SCM_RIGHTS,anc)]);sock.settimeout(3);assert sock.recv(2049)==b""\n  sys.exit(12)\n value=m.send_request(sys.argv[2]+"/fixture-root-control/root-slot-control.sock",payload,fd,fixture_root=sys.argv[2]);sys.exit(0 if value=={"revision":"b29-root-slot-response.1","status":"staged_only"} else 11)\nexcept Exception:sys.exit(12)'
  def wait_owned(child,expected_status):
   try:status=child.wait(timeout=6)
   except subprocess.TimeoutExpired:
    child.kill();child.wait();raise RuntimeError('Owned disposable control child timeout')
   assert status==expected_status
  control_children=[]
  def child_request(payload,descriptor,expected_status,extra=False):
   child=subprocess.Popen([sys.executable,'-B','-c',client_code,str(repo/'deploy/gcp/staged-root-control-channel.py'),str(temp),json.dumps(payload,separators=(',',':')),str(descriptor),'yes' if extra else 'no'],
    pass_fds=(descriptor,),stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,env={'PATH':'/usr/bin:/bin','GITHUB_ACTIONS':'true','RUNNER_ENVIRONMENT':'github-hosted','B29_HOSTED_FIXTURE':'1'});control_children.append(child);return child
  def reject_control(payload,descriptor,extra=False):
   before=root_control.accepted_count;child=child_request(payload,descriptor,12,extra)
   try:unexpected_conn,unexpected_authority=root_control.accept_once()
   except Exception:pass
   else:
    unexpected_authority.close();unexpected_conn.close();raise RuntimeError('Unqualified root control request accepted')
   wait_owned(child,12);assert root_control.accepted_count==before+1
  try:
   payload={'revision':'b29-root-slot-control.1',**request}
   child=child_request(payload,lifecycle_lock,0)
   conn,authority=root_control.accept_once()
   assert authority.claimed and authority.verify()==request and authority.receiver==os.getpid()
   # No initial production API admission may use the disposable control
   # channel even if all caller-provided shape values pretend active.
   try:lifecycle.dynamic.RootSlotApiAdmission.admit_initial(object(),authority,{}, {}, {}, {}, {})
   except lifecycle.dynamic.custody.Unverified:pass
   else:raise RuntimeError('Synthetic control promoted to installed admission')
   root_control.reply_staged_only(conn,authority);wait_owned(child,0)
   reject_control(payload,lifecycle_lock)
   second={**request,'approvalDigest':uuid.uuid4().hex+uuid.uuid4().hex}
   write_metadata(receiver.NONCE_DIRECTORY/second['approvalDigest'],b'')
   with os.fdopen(os.dup(lifecycle_lock),'r+') as held:receiver.record_split_dispatch_proof(second['approvalDigest'],N,second['archiveDigest'],held)
   second_payload={'revision':'b29-root-slot-control.1',**second}
   wrong=os.open(temp/'fixture-release.lock',os.O_RDWR|os.O_NOFOLLOW)
   try:reject_control(second_payload,wrong)
   finally:os.close(wrong)
   reject_control({**second_payload,'archiveDigest':'0'*64},lifecycle_lock)
   reject_control(second_payload,lifecycle_lock,extra=True)
   assert not (receiver.NONCE_DIRECTORY/(second['approvalDigest']+'.slot-claim')).exists()
   child=child_request(second_payload,lifecycle_lock,0)
   conn,authority=root_control.accept_once();assert authority.verify()==second
   root_control.reply_staged_only(conn,authority);wait_owned(child,0)
  finally:
   root_control.close()
   for child in control_children:
    if child.poll() is None:child.kill();child.wait()
  print('HOSTED_ROOT_CONTROL_FD_PASS actual_root_peer_parent_signed_nonce_exact_held_flock_scm_rights wrong_fd_digest_extra_fd_replay_refused staged_only',flush=True)
  # Initial API-admission marker policy: separate initial slot-a/actual
  # kernel pin scope; no fixture's claimed success, active marker or repin
  # can manufacture an installed startup admission.
  ip={**expected,'api':{**expected['api'],'cgroup':'/system.slice/tradeastra-split-api-a.service'}}
  physical={k:ip[k] for k in ('release','closureDigest','kernelUid','socketGid','kernel','lockFd','lockIdentity')}
  first_request={'release':R,'archiveDigest':a0['artifact']['digest'],'approvalDigest':'7'*64}
  first_approval={'revision':'b29-initial-slot-admission.1','slot':'a','release':R,'closureDigest':a0['artifact']['digest'],'fragmentDigest':'8'*64,'apiUid':2102,'port':3000,'timeoutStop':'10s','approvalDigest':'7'*64}
  first_plan={'artifactDigest':a0['artifact']['digest'],'installedBootstrap':{'revision':'b29-installed-bootstrap-approval.1','scope':'protected_first_adoption.1','approvalDigest':'7'*64,
   'selectors':{'kernel':'1'*64,'paper':'2'*64,'api-a':'3'*64},'kernelOwner':json.loads(json.dumps(physical)),'legacyExit':{role:{'pid':300+i,'starttime':20+i,'cgroup':cgroup} for i,(role,cgroup) in enumerate(lifecycle.dynamic.installed_bootstrap.LEGACY_CGROUPS.items())},'legacyFenceDigest':'4'*64,'supervisorFragmentDigest':'5'*64}}
  first_marker={'revision':'b29-protected-lifecycle.1','state':'preparing','kind':'first-adoption','phase':'split-aux-start-admitted','request':first_request,'prior':None,'plan':first_plan}
  assert lifecycle.dynamic.initial_marker_policy(first_marker,first_request,first_approval,ip,a0['artifact'])=='3'*64
  for invalid,invalid_approval in (({**first_marker,'state':'active'},first_approval),({**first_marker,'phase':'split-start-admitted'},first_approval),
    ({**first_marker,'plan':{**first_plan,'installedBootstrap':{**first_plan['installedBootstrap'],'scope':'owned_disposable_only'}}},first_approval),(first_marker,{**first_approval,'slot':'b'})):
   try:lifecycle.dynamic.initial_marker_policy(invalid,first_request,invalid_approval,ip,a0['artifact'])
   except Exception:pass
   else:raise RuntimeError('Unqualified initial API admission policy accepted')
  print('HOSTED_INITIAL_API_ADMISSION_POLICY_PASS exact_first_adoption_aux_slot_a_kernel_pin_fixture_active_repin_refused source_only',flush=True)
  # Actual production-shaped wrapper invocation from an uninstalled
  # checkout must refuse immediately; never open host root service socket.
  for script,args,error in (('installed-split-dispatcher.py',[N,'0'*64,'3','f'*64],'split-dispatch-staged-only-or-unqualified'),
   ('installed-root-control-service.py',[],'installed-root-control-unavailable')):
   result=subprocess.run([sys.executable,'-B',str(repo/'deploy/gcp'/script),*args],capture_output=True,text=True,timeout=5)
   assert result.returncode==1 and result.stdout=='' and result.stderr.strip()==error
  print('HOSTED_UNINSTALLED_ROOT_WRAPPERS_REFUSE_PASS fixed_helper_supervisor_checkout_denied no_host_action',flush=True)



  # All unrelated disposable controls are verified before the real PAPER
  # consumer starts. Never publish a synthetic active lifecycle marker
  # before its actual role is running. All live handover assertions remain.
  service('paper',pn,R,a0['artifact'],pin);wait_marker(pn,'full-paper-ready');paper=info(pn);pp=identity(paper,a,'paper',R)
  assert len({kp['cgroup'],ap['cgroup'],pp['cgroup']})==3;print('full-composition-phase:actual-paper',flush=True)
  # API selector can advance shared legacy current; independent role selectors
  # remain immutable. A foreign API selector or modified executable digest
  # must refuse, and a second valid kernel may never acquire retained FD7.
  docker('run','--rm',*joint,image,'python3','/fixture/container.py','switch-current')
  assert os.readlink(Path('/proc')/str(pid(kernel))/'root/opt/tradeastra/current')==N
  assert verify_selection('kernel')['release']==R and verify_selection('paper')['release']==R
  expect_selector_refusal('kernel','api');expect_selector_refusal('paper','api')
  expect_selector_refusal('kernel','kernel',{'nodeDigest':'0'*64})
  expect_selector_refusal('kernel','kernel',verify=False)
  assert info(kn)['State']['Pid']==pid(kernel) and info(pn)['State']['Pid']==pid(paper);print('full-composition-phase:independent-selectors',flush=True)
  bot=action(anchor,'create')['id'];before=wait_cursor(anchor,bot,0)
  journal.compare_replace(None,prior)
  class OwnedLifecycle:
   def preflight(self):
    assert journal.read()==prior and info(kn)['State']['Pid']==pid(kernel) and info(pn)['State']['Pid']==pid(paper) and info(an)['State']['Pid']==pid(api)
    m._verify_current_readiness_owner(expected,a0['artifact'])
   def preapprove(self):
    global gap
    gap=g.StagedApiReplacement(expected,a0['artifact'],approval,a1['artifact'],compat0,compat1)
    with publisher.mu:publisher.window=gap
   def withdraw_stop_old(self):
    assert journal.read()['phase']=='old-stop-admitted'
    publisher.admission.withdraw()
    docker('stop','--time','4',an);assert docker('logs',an).splitlines().count('full-api-zero-provider-calls')==1;remove(an)
   def prove_old_exit(self):
    with publisher.mu:gap.confirm_old_exit()
   def observe_gap(self):
    absent_since=mono();time.sleep(1.7);self.during=wait_cursor(anchor,bot,before)
    assert mono()-absent_since>=1500 and info(pn)['State']['Pid']==pid(paper) and info(kn)['State']['Pid']==pid(kernel)
    assert 'full-paper-withdrawn' not in docker('logs',pn).splitlines();print('full-composition-phase:api-gap-cursor',flush=True)
   def start_closed_target(self):
    global an2,api2,ap2
    assert journal.read()['phase']=='target-start-admitted'
    an2=prefix+'-api2';service('api',an2,N,a1['artifact']);wait_marker(an2,'full-api-awaiting-admission')
    assert selections['api'][0]==N and selections['kernel'][0]==selections['paper'][0]==R
    assert 'full-api-ready' not in docker('logs',an2).splitlines();api2=info(an2);ap2=identity(api2,a,'api',N)
   def repin_target(self):
    def target_observation():
     current=identity(info(an2),a,'api',N)
     return {'artifact':a1['artifact'],'unitId':m.STAGED_API_UNIT,'fragmentPath':m.STAGED_API_FRAGMENT,'fragmentDigest':approval['apiFragmentDigest'],
      'compatibility':compat1,'releaseIdentity':current['cwd'],'pin':current,'observedMonoMs':mono()}
    with publisher.mu:
     try:assert gap.accept_repin(target_observation(),target_observation())['activation']=='FORBIDDEN'
     except Exception:
      prior_wire=publisher.last_scan_wire;prior_publication=publisher.paper.last is not None
      publisher.paper.withdraw();publisher.last_scan_wire=None
      publisher.scan_diagnostic("target_repin",prior_wire,prior_publication);raise
     expected['api']=ap2
   def publish_target_admission(self):
    assert journal.read()['phase']=='target-repinned'
    with publisher.mu:publisher.admit(api2,ap2,N,a1['artifact']['digest'])
   def verify_target_health(self):
    wait_marker(an2,'full-api-ready');result=action(anchor,'verify',bot);assert result['cursor']>=self.during
    assert info(pn)['State']['Pid']==pid(paper) and info(kn)['State']['Pid']==pid(kernel);print('full-composition-phase:exact-repin',flush=True)
  assert lifecycle.rehearse_api_slot_lifecycle(journal,request,candidate_plan,prior,OwnedLifecycle())=={'status':'rehearsed','activation':'FORBIDDEN'}
  assert journal.read()['state']=='rehearsed' and journal.read()['phase']=='rehearsed' and journal.read()['prior']==prior
  try:journal.begin('api-slot',request,candidate_plan,prior)
  except lifecycle.UnqualifiedLifecycle:pass
  else:raise RuntimeError('stale lifecycle replay accepted')
 finally:os.close(lifecycle_lock)
 print('HOSTED_PROTECTED_SLOT_LIFECYCLE_PASS real_stop_exit_gap_cursor_closed_target_repin_admission durable_marker_replay_refused no_activation',flush=True)
 # First-adoption sequence and durable failure negatives are a separate
 # synthetic controller rehearsal, not real legacy systemd/venue evidence.
 for fail_at in ('backup','physical-exit','masks','none'):
  with tempfile.TemporaryDirectory(prefix='b29-full-composition-') as owned:
   adoption_root=Path(owned);lf=os.open(adoption_root/'fixture-release.lock',os.O_CREAT|os.O_EXCL|os.O_RDWR|os.O_NOFOLLOW,0o600)
   try:
    fcntl.flock(lf,fcntl.LOCK_EX|fcntl.LOCK_NB)
    journal=lifecycle.ProtectedModeJournal(adoption_root,adoption_root/'fixture-release.lock',lf,fixture=True)
    approval={'revision':'b29-first-adoption.1',**request,'legacyRelease':R,'artifactDigest':a1['artifact']['digest'],'roleBundleDigest':'c'*64,'legacyFenceDigest':'d'*64,'dispatcherDigest':'e'*64,'scope':'owned_disposable_only'}
    events=[]
    class SyntheticAdoption:
     def preflight(self):events.append('preflight')
     def verify_legacy_restart_fence(self):assert journal.read()['state']=='preparing';events.append('restart-fence')
     def fresh_flat_drain(self):events.append('flat-drain')
     def verified_backup(self):
      events.append('backup')
      if fail_at=='backup':raise RuntimeError('disposable backup failure')
     def stop_legacy(self):assert journal.read()['phase']=='legacy-stop-admitted';events.append('stop')
     def prove_legacy_physical_exit(self):
      events.append('physical-exit')
      if fail_at=='physical-exit':raise RuntimeError('disposable uncertain physical exit')
     def install_and_verify_legacy_masks(self):
      assert journal.read()['phase']=='legacy-exited';events.append('persistent-masks')
      if fail_at=='masks':raise RuntimeError('disposable masks uncertainty')
     def start_exact_kernel(self):assert journal.read()['phase']=='split-start-admitted';events.append('start-kernel')
     def verify_kernel_pin(self):events.append('kernel-pin')
     def start_exact_auxiliary_roles(self):assert journal.read()['phase']=='split-aux-start-admitted';events.append('start-split')
     def verify_split_readiness(self):events.append('verify-split')
    try:lifecycle.rehearse_first_adoption(journal,request,{**approval,'approvalDigest':'0'*64},SyntheticAdoption())
    except lifecycle.UnqualifiedLifecycle:pass
    else:raise RuntimeError('Unsigned adoption scope accepted')
    assert journal.read() is None and not events
    if fail_at=='none':
     assert lifecycle.rehearse_first_adoption(journal,request,approval,SyntheticAdoption())=={'status':'rehearsed','activation':'FORBIDDEN'}
     assert journal.read()['state']=='rehearsed' and events==['preflight','restart-fence','flat-drain','backup','stop','physical-exit','persistent-masks','start-kernel','kernel-pin','start-split','verify-split']
    else:
     try:lifecycle.rehearse_first_adoption(journal,request,approval,SyntheticAdoption())
     except RuntimeError:pass
     else:raise RuntimeError('Explicit first-adoption failure not fenced')
     assert journal.read()['state']=='held' and 'start-split' not in events
     assert ('stop' in events)==(fail_at in ('physical-exit','masks')) and 'start-kernel' not in events
     try:journal.advance('split-start-admitted')
     except lifecycle.UnqualifiedLifecycle:pass
     else:raise RuntimeError('Held state advanced')
   finally:os.close(lf)
 print('HOSTED_PROTECTED_FIRST_ADOPTION_SEQUENCE_PASS synthetic_separate_approval durable_preparing_restart_fence_flat_backup physical_gate failure_held no_activation',flush=True)

 # Physically stop exact disposable kernel, actual reader must withdraw.
 docker('stop','--time','4',kn);assert docker('logs',kn).splitlines().count('full-kernel-zero-provider-calls')==1
 end=time.monotonic()+12
 while time.monotonic()<end and inspect(pn)['State']['Running']:time.sleep(.08)
 assert inspect(pn)['State']['ExitCode']==12 and 'full-paper-withdrawn' in docker('logs',pn).splitlines() and 'full-paper-zero-provider-calls' in docker('logs',pn).splitlines()
 docker('stop','--time','4',an2);assert docker('logs',an2).splitlines().count('full-api-zero-provider-calls')==1
 assert publisher.error is None and publisher.retained_count>0 and publisher.withdraw_count>0
 print('HOSTED_DYNAMIC_ROOT_RECEIPT_POLICY_PASS retained_only_fresh_no_peer_timeout actual_owner_loss_withdrawal')
 publisher.close();publisher=None;gap.close();gap=None
 for name in (an2,pn,kn):remove(name)
 docker('stop','--time','20',anchor,timeout=30);assert inspect(anchor)['State']['ExitCode']==0;remove(anchor)
 print('HOSTED_INDEPENDENT_BOOTSTRAP_PASS root_role_selector fixed_sha full_artifact_node_entrypoint_measure old_current_ignored foreign_role_wrong_digest_duplicate_kernel_refused closed_api_admission shared_actual_entrypoints')
 print('HOSTED_ACTUAL_FULL_COMPOSITION_PASS sealed_artifacts real_pg_roles real_mtls retained_fd7 translated_root_scan actual_paper_receipts api_absence_cursor exact_repin kernel_loss_withdrawal zero_provider_calls no_activation')
finally:
 errors=[]
 if loader_temp is not None:
  try:loader_temp.cleanup()
  except Exception:errors.append('owned loader')
 if publisher is not None:
  if sys.exc_info()[0] is not None:
   print('full-composition-bounded-rejections:',publisher.last_physical_rejection,publisher.last_scan_rejection,publisher.physical_failures,publisher.scan_failures,publisher.scan_details,flush=True)
   print('full-composition-rotation-diagnostic:',{'successfulRotations':min(100000,publisher.rotation_count),'maxRotationGapMs':publisher.max_rotation_gap_ms,'minPublicationRemainingMs':publisher.min_publication_remaining_ms,'lastPublicationRemainingMs':None if publisher.last_expiry_ms is None else max(-60000,min(1500,publisher.last_expiry_ms-mono()))},flush=True)
   if 'pn' in globals():
    try:
     child=inspect(pn);assert child['Config']['Labels']['b29.fixture']==prefix
     log=docker('logs',pn).splitlines()
     print('full-composition-paper-diagnostic:',{'running':child['State']['Running'],'exitCode':child['State']['ExitCode'],'ready':'full-paper-ready' in log,'withdrawn':'full-paper-withdrawn' in log},flush=True)
    except Exception:print('full-composition-paper-diagnostic:unavailable',flush=True)
  try:publisher.close()
  except Exception:errors.append('publisher')
 if gap is not None:
  try:gap.close()
  except Exception:errors.append('gap')
 for name in reversed(children):
  try:owned=inspect(name)['Config']['Labels']['b29.fixture']==prefix
  except Exception:owned=False
  if owned:
   try:subprocess.run(['docker','rm','-f',name],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30)
   except Exception:errors.append('child')
 for v in reversed(volumes):
  try:subprocess.run(['docker','volume','rm',v],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30)
  except Exception:errors.append('volume')
 if built:
  try:subprocess.run(['docker','image','rm',pgimage],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=30)
  except Exception:errors.append('image')
 try:shutil.rmtree(temp)
 except Exception:errors.append('artifact')
 assert not errors,'Disposable full composition cleanup failed'
