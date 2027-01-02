"""Uninstalled root-only API slot preparation. No order, DB, provider or
legacy/kernel/PAPER mutation. Exact signed request and current active owner,
immutable measured artifact/ABI and fixed inactive slot only.
"""
import os,sys,json,re,stat,hashlib,subprocess,importlib.util,secrets
from pathlib import Path
BASE=Path('/opt/tradeastra');ETC=Path('/etc/tradeastra/split');HELPERS=Path('/usr/local/lib/tradeastra/split')
class Refused(Exception):pass
def require(ok):
 if not ok:raise Refused()
def wire(v):return json.dumps(v,sort_keys=True,separators=(',',':')).encode()
def hexv(v,n):return type(v) is str and re.fullmatch('[a-f0-9]{'+str(n)+'}',v) is not None
def exact(v,keys):return type(v) is dict and set(v)==set(keys)
def stamp(s):return s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns
def fixed_nodes(root,manifest,release):
 require(hexv(release,40));p=BASE/release;require(p.resolve(strict=True)==p)
 require(root.digest(HELPERS/'kernel-closure.mjs')==manifest['helpers']['kernel-closure.mjs'] and root.digest(HELPERS/'control-abi-content.mjs')==manifest['helpers']['control-abi-content.mjs'])
 code='import {measureInstalledKernelArtifact as full} from "/usr/local/lib/tradeastra/split/kernel-closure.mjs";import {measureInstalledControlAbiContent as abi} from "/usr/local/lib/tradeastra/split/control-abi-content.mjs";const p=process.argv[1],r=process.argv[2],a=full(p,r);console.log(JSON.stringify({artifact:a,abi:abi(p,r,a.digest)}));'
 result=subprocess.run(['/usr/bin/node','--max-old-space-size=128','--input-type=module','-e',code,str(p),release],stdin=subprocess.DEVNULL,capture_output=True,timeout=90,env={'PATH':'/usr/bin:/bin'})
 require(result.returncode==0 and result.stderr==b'' and len(result.stdout)<=4096)
 value=json.loads(result.stdout);require(exact(value,('artifact','abi')) and value['artifact']['release']==release and value['abi']['fullArtifactDigest']==value['artifact']['digest'] and hexv(value['artifact']['digest'],64))
 return value
def publish(root,path,content,mode,prior):
 directory=path.parent;root.ancestors(directory);before=None
 if prior is None:require(not path.exists() and not path.is_symlink())
 else:
  require(hexv(prior,64));before=path.lstat();require(stat.S_IMODE(before.st_mode)==mode and hashlib.sha256(root.root_bytes(path,262144,mode)).hexdigest()==prior and stamp(before)==stamp(path.lstat()))
 temp=directory/('.b29-slot-'+secrets.token_hex(16));fd=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,mode);temp_id=os.fstat(fd)
 try:
  os.fchmod(fd,mode)
  with os.fdopen(os.dup(fd),'wb') as out:out.write(content);out.flush();os.fsync(out.fileno())
  st=os.fstat(fd);require(st.st_uid==st.st_gid==0 and st.st_nlink==1 and stat.S_IMODE(st.st_mode)==mode and stamp(st)==stamp(temp.lstat()))
  if before is None:
   os.link(temp,path,follow_symlinks=False);temp.unlink()
  else:
   require(stamp(before)==stamp(path.lstat()) and hashlib.sha256(root.root_bytes(path,262144,mode)).hexdigest()==prior);os.replace(temp,path)
  d=os.open(directory,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC)
  try:os.fsync(d)
  finally:os.close(d)
  require(root.root_bytes(path,262144,mode)==content)
 finally:
  os.close(fd)
  try:
   st=temp.lstat()
   if (st.st_dev,st.st_ino)==(temp_id.st_dev,temp_id.st_ino):temp.unlink()
  except FileNotFoundError:pass
def inactive(slot):
 require(slot in ('a','b'));unit='tradeastra-split-api-'+slot+'.service'
 result=subprocess.run(['/usr/bin/systemctl','show','--no-pager','--property=ActiveState','--property=SubState','--property=MainPID','--property=ControlGroup',unit],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
 require(result.returncode==0 and set(result.stdout.splitlines())=={'ActiveState=inactive','SubState=dead','MainPID=0','ControlGroup='})
 cg=Path('/sys/fs/cgroup/system.slice')/unit
 try:
  st=cg.lstat();require(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and cg.resolve(strict=True)==cg and 'populated 0' in (cg/'cgroup.events').read_text().splitlines())
 except FileNotFoundError:require(not cg.exists() and not cg.is_symlink())
def prepare_slot(root,manifest,lifecycle,receiver,request,proof,current_authority):
 current_authority()
 active=receiver.split_owner_record();require(active==proof['active'] and not any((BASE/n).exists() or (BASE/n).is_symlink() for n in ('maintenance.hold','.recovery','.rolling','.spot-config')))
 expected=proof['expected'];expected['lockIdentity']=tuple(expected['lockIdentity'])
 for k in ('kernel','api'):
  expected[k]['cwd']=tuple(expected[k]['cwd']);expected[k]['exe']=tuple(expected[k]['exe'])
 kernel_selector=json.loads(root.root_bytes(ETC/'kernel.selection.json',8192,0o400))
 first=root.load('installed_slot_digest_helper',HELPERS/'installed-first-adoption.py',manifest['helpers']['installed-first-adoption.py'])
 require(first.digest(Path('/usr/bin/node'))==kernel_selector['nodeDigest'])
 measured={};abi={};by_release={}
 for role,release in (('kernel',active['kernel']['release']),('paper',active['paper']['release']),('api',active['api']['release']),('candidate',request['release'])):
  if release not in by_release:by_release[release]=fixed_nodes(root,manifest,release)
  measured[role]=by_release[release]['artifact'];abi[role]=by_release[release]['abi']
 lifecycle.custody._verify_current_readiness_owner(expected,measured['kernel'])
 classifier=root.load('installed_slot_classifier',HELPERS/'staged-split-release.py',manifest['helpers']['staged-split-release.py'])
 plan=classifier.plan_api_slot_release(BASE,active,request['release'],measured,abi,installed=True)
 old,new=plan['fromSlot'],plan['toSlot'];inactive(new)
 paths=lambda slot:(ETC/('api-'+slot+'.profile.json'),ETC/('api-'+slot+'.selection.json'),Path('/etc/systemd/system/tradeastra-split-api-'+slot+'.service'))
 old_profile,old_selector,old_unit=paths(old);new_profile,new_selector,new_unit=paths(new)
 old_proof=proof['currentSlotFiles'];require(exact(old_proof,('profile','selector','unit')))
 raws=[root.root_bytes(path,262144,mode) for path,mode in ((old_profile,0o400),(old_selector,0o400),(old_unit,0o644))]
 require(all(hashlib.sha256(raw).hexdigest()==old_proof[key] for raw,key in zip(raws,('profile','selector','unit'))))
 profile,selector=json.loads(raws[0]),json.loads(raws[1]);require(profile['slot']=='api-'+old and selector['slot']=='api-'+old and profile['release']==selector['release']==active['api']['release'] and profile['closureDigest']==selector['closureDigest']==active['api']['closureDigest'] and selector['profileDigest']==old_proof['profile'] and selector['unitFragmentDigest']==old_proof['unit'])
 require(selector['uid']==expected['apiUid'] and selector['gid']==expected['socketGid'] and profile['gid']==expected['socketGid'])
 previous=proof['inactiveSlotFiles'];require(previous is None or exact(previous,('profile','selector','unit')))
 # No overwrite of foreign/ambiguous standby state, even if currently idle.
 for path,key,mode in ((new_profile,'profile',0o400),(new_selector,'selector',0o400),(new_unit,'unit',0o644)):
  if previous is None:require(not path.exists() and not path.is_symlink())
  else:require(hashlib.sha256(root.root_bytes(path,262144,mode)).hexdigest()==previous[key])
 renderer=root.load('installed_slot_renderer',HELPERS/'staged-split-unit-fragments.py',manifest['helpers']['staged-split-unit-fragments.py'])
 release=request['release'];digest=measured['candidate']['digest'];slot='api-'+new
 fragment=renderer.render_installed_role_unit(slot,release,selector['stopSeconds']);unit_bytes=fragment['fragment'].encode()
 profile={**profile,'slot':slot,'release':release,'closureDigest':digest};profile_bytes=wire(profile)
 selector={**selector,'slot':slot,'release':release,'closureDigest':digest,'profileDigest':hashlib.sha256(profile_bytes).hexdigest(),'entrypointDigest':hashlib.sha256(root.root_bytes(BASE/release/'dist/runtime/installedSplitService.js',2*1024**2)).hexdigest(),'unitFragmentDigest':fragment['fragmentDigest'],'approvalDigest':request['approvalDigest']}
 selector_bytes=wire(selector)
 require(receiver.split_owner_record()==active);lifecycle.custody._verify_current_readiness_owner(expected,measured['kernel']);inactive(new)
 for path,key,mode,value in ((new_profile,'profile',0o400,profile_bytes),(new_selector,'selector',0o400,selector_bytes),(new_unit,'unit',0o644,unit_bytes)):
  current_authority();require(receiver.split_owner_record()==active);inactive(new)
  publish(root,path,value,mode,previous[key] if previous is not None else None)
 current_authority();result=subprocess.run(['/usr/bin/systemctl','daemon-reload'],stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=5,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'});require(result.returncode==0)
 lifecycle.dynamic.unit_policy.read_fixed_effective_role(slot,release,str(selector['stopSeconds'])+'s');inactive(new)
 lifecycle.dynamic.unit_policy.read_fixed_effective_role('api-'+old,active['api']['release'],str(selector['stopSeconds'])+'s')
 require(receiver.split_owner_record()==active);lifecycle.custody._verify_current_readiness_owner(expected,measured['kernel'])
 return {'plan':plan,'artifact':measured['candidate'],'compatibility':{k:abi['candidate'][k] for k in ('protocols','abiContractDigest','schemaDigest')},'files':{'profile':hashlib.sha256(profile_bytes).hexdigest(),'selector':hashlib.sha256(selector_bytes).hexdigest(),'unit':fragment['fragmentDigest']},'apiUid':selector['uid'],'stopSeconds':selector['stopSeconds']}

ROOT_SERVICE=HELPERS/'installed-root-control-service.py';SELF=HELPERS/'installed-slot-release.py'
def main():
 require(os.geteuid()==os.getuid()==os.getegid()==os.getgid()==0 and Path(__file__).resolve(strict=True)==SELF and len(sys.argv)==5)
 release,archive,nonce,fd_raw=sys.argv[1:];require(hexv(release,40) and hexv(archive,64) and hexv(nonce,64) and fd_raw.isdecimal() and 3<=int(fd_raw)<=1024)
 parent=os.getppid();require(parent>1 and (Path('/proc')/str(parent)/'cgroup').read_text().splitlines()==['0::/system.slice/tradeastra-split-supervisor.service'])
 result=subprocess.run(['/usr/bin/systemctl','show','--no-pager','--property=MainPID','--value','tradeastra-split-supervisor.service'],stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'});require(result.returncode==0 and result.stdout.strip()==str(parent))
 # Manifest and individual pinned helper are independently validated in the
 # root service before this fixed child, and again here before any writes.
 spec=importlib.util.spec_from_file_location('installed_slot_root',ROOT_SERVICE);root=importlib.util.module_from_spec(spec);sys.modules[spec.name]=root;spec.loader.exec_module(root)
 manifest=root.manifest();require(root.digest(SELF)==manifest['helpers']['installed-slot-release.py'])
 lifecycle=root.load_shared_lifecycle(manifest);control=lifecycle.dynamic.control;receiver=root.load_receiver(manifest)
 request={'release':release,'archiveDigest':archive,'approvalDigest':nonce};fd=int(fd_raw)
 lock=control.verify_held_flock(fd,control.RELEASE_LOCK);proof,_=control.read_protected(control.NONCES/nonce);signed,st=control.approval_for(request,proof['receiverPid'],lock,control.NONCES);control.verify_global_receiver_lock(lock,proof['receiverPid'])
 claim,_=control.read_protected(control.NONCES/(nonce+'.slot-claim'));require(claim=={'revision':'b29-root-slot-claim.1',**request,'receiverPid':proof['receiverPid'],'receiverStarttime':proof['receiverStarttime']})
 raw=sys.stdin.buffer.read(16385);require(len(raw)<=16384);value=json.loads(raw.decode('utf8'));require(wire(value)==raw and exact(value,('active','expected','currentSlotFiles','inactiveSlotFiles')))
 os.nice(10)
 def current_authority():
  require(os.getppid()==parent and root.manifest()==manifest and control.approval_for(request,proof['receiverPid'],lock,control.NONCES)==(signed,st) and control.verify_held_flock(fd,control.RELEASE_LOCK)==lock)
  control.verify_global_receiver_lock(lock,proof['receiverPid'])
 outcome=prepare_slot(root,manifest,lifecycle,receiver,request,value,current_authority)
 current_authority()
 print(wire(outcome).decode())
if __name__=='__main__':
 sys.dont_write_bytecode=True
 try:main()
 except Exception:sys.exit('protected_api_slot_prepare_unavailable')
