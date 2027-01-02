"""Fixed, non-activating split setup bundle policy. Source-only until separately
approved helper installation and actual owned-host qualification. No role or
credential generation, provider, order, service start/stop, or legacy masks.
"""
import hashlib,json,re,time
ROLE_FILES=('kernel.preflight.json','api.preflight.json','paper.preflight.json',
 'kernel.profile.json','api-a.profile.json','paper.profile-template.json',
 'kernel.selection-unbound.json','api-a.selection-unbound.json','paper.selection-unbound.json')
HELPERS=('staged-root-control-channel.py','staged-root-slot-supervisor.py','kernel-host-custody.py',
 'staged-api-replacement.py','split-privilege-plan.py','staged-unit-independence.py',
 'installed-split-bootstrap.py','staged-protected-lifecycle.py','installed-first-adoption.py',
 'installed-slot-release.py','staged-split-release.py','staged-split-unit-fragments.py',
 'kernel-closure.mjs','control-abi-content.mjs')
SLOTS=('kernel','api-a','paper')
LEGACY_CGROUPS={'api':'/system.slice/system-tradeastra.slice/tradeastra@api.service',
 'worker':'/system.slice/system-tradeastra.slice/tradeastra@worker.service',
 'child':'/system.slice/system-tradeastra.slice/tradeastra@worker.service'}
SETUP_KEYS=('revision','scope','release','archiveDigest','setupApprovalDigest','legacyRelease',
 'artifactDigest','schema','clusterFingerprint','rolePlanDigest','roleBundleDigest','roleFiles','receiverDigest',
 'legacyHelperDigest','dispatcherDigest','supervisorDigest','supervisorFragmentDigest',
 'setupHelperDigest','roleInstallerDigest','approvedCaps','helpers','kernelSelectorTemplateDigest','identities',
 'legacyExit','unitFragments','issuedAtMs','expiresAtMs')
SELECTOR_KEYS=('revision','slot','release','closureDigest','uid','gid','profileDigest','nodeDigest',
 'entrypointDigest','closureHelperDigest','bootstrapDigest','custodyHelperDigest','unitPolicyDigest',
 'unitFragmentDigest','supervisorFragmentDigest','stopSeconds')
class UnqualifiedSetup(Exception):pass
def require(ok):
 if not ok:raise UnqualifiedSetup()
def exact(v,keys):return type(v) is dict and set(v)==set(keys)
def hexv(v,n=64):return type(v) is str and re.fullmatch('[a-f0-9]{'+str(n)+'}',v) is not None
def wire(v):return json.dumps(v,sort_keys=True,separators=(',',':')).encode('utf8')
def digest(raw):return hashlib.sha256(raw).hexdigest()
def parse(raw,limit=262144):
 require(type(raw) is bytes and 0<len(raw)<=limit)
 v=json.loads(raw.decode('utf8'));require(type(v) is dict and wire(v)==raw);return v
def pins(value):
 require(exact(value,LEGACY_CGROUPS))
 for role,group in LEGACY_CGROUPS.items():
  p=value[role];require(exact(p,('pid','starttime','cgroup')) and type(p['pid']) is int and p['pid']>1 and type(p['starttime']) is int and p['starttime']>0 and p['cgroup']==group)
 require(len({p['pid'] for p in value.values()})==3)
def current_window(v,now):
 require(type(now) is int and type(v['issuedAtMs']) is int and type(v['expiresAtMs']) is int and
  0<v['issuedAtMs']<=now<v['expiresAtMs']<=v['issuedAtMs']+30*60*1000)
def validate_setup(raw,now=None):
 v=parse(raw,32768);require(exact(v,SETUP_KEYS) and v['revision']=='b29-protected-split-setup.1' and
  v['scope']=='protected_split_setup.1' and v['schema']=='051-strategy-history.sql')
 require(hexv(v['release'],40) and hexv(v['legacyRelease'],40) and v['release']!=v['legacyRelease'])
 names=('archiveDigest','setupApprovalDigest','artifactDigest','clusterFingerprint','rolePlanDigest','roleBundleDigest','receiverDigest','legacyHelperDigest',
  'dispatcherDigest','supervisorDigest','supervisorFragmentDigest','setupHelperDigest','roleInstallerDigest','kernelSelectorTemplateDigest')
 require(all(hexv(v[k]) for k in names) and v['approvedCaps']=='000000000008000d')
 require(exact(v['roleFiles'],ROLE_FILES) and all(hexv(x) for x in v['roleFiles'].values()) and digest(wire(v['roleFiles']))==v['roleBundleDigest'] and
  v['kernelSelectorTemplateDigest']==v['roleFiles']['kernel.selection-unbound.json'])
 require(exact(v['helpers'],HELPERS) and all(hexv(x) for x in v['helpers'].values()))
 require(exact(v['unitFragments'],SLOTS) and all(hexv(x) for x in v['unitFragments'].values()))
 ids=v['identities'];require(exact(ids,('kernelUid','apiUid','paperUid','socketGid','paperGid')) and all(type(x) is int and 1000<=x<=2147483647 for x in ids.values()) and
  len({ids[x] for x in ('kernelUid','apiUid','paperUid')})==3 and ids['socketGid']!=ids['paperGid'])
 pins(v['legacyExit'])
 require(type(v['issuedAtMs']) is int and type(v['expiresAtMs']) is int and 0<v['issuedAtMs']<v['expiresAtMs']<=v['issuedAtMs']+30*60*1000)
 if now is not None:current_window(v,now)
 return v
def validate_templates(v,raw_files):
 require(exact(raw_files,ROLE_FILES) and all(type(raw_files[k]) is bytes and digest(raw_files[k])==v['roleFiles'][k] for k in ROLE_FILES))
 result={k:parse(raw_files[k]) for k in ROLE_FILES}
 common=None
 for role,slot in (('kernel','kernel'),('api','api-a'),('paper','paper')):
  before=result[role+'.preflight.json'];filename=slot+('.profile-template.json' if role=='paper' else '.profile.json')
  profile=result[filename];selector=result[slot+'.selection-unbound.json'];gid=v['identities']['paperGid' if role=='paper' else 'socketGid']
  require(exact(before,('revision','role','release','gid','profile','expected')) and before['revision']=='b29-installed-role-preflight.1' and
   before['role']==role and before['release']==v['release'] and before['gid']==gid)
  require(exact(profile,('revision','slot','release','closureDigest','gid','socketGid','profile','expected',*(() if role=='paper' else ('peer',)),*(('newsProfile','tickerMode') if role=='api' else ()))) and profile['socketGid']==v['identities']['socketGid'] and profile['revision']=='b29-installed-role-envelope.1' and profile['slot']==slot and profile['release']==v['release'] and
   profile['closureDigest']==v['artifactDigest'] and profile['expected']==before['expected'] and profile['profile']==before['profile'] and profile['gid']==before['gid'])
  require('kernelOwner' not in profile and type(profile['profile']) is dict and profile['profile'].get('uid')==v['identities'][role+'Uid'])
  if common is None:common=before['expected']
  else:require(common==before['expected'])
  fields=set(SELECTOR_KEYS)-({'profileDigest'} if role=='paper' else set())
  require(exact(selector,fields) and selector['revision']=='b29-installed-role-selector.1' and selector['slot']==slot and
   selector['release']==v['release'] and selector['closureDigest']==v['artifactDigest'] and selector['uid']==v['identities'][role+'Uid'] and
   selector['gid']==gid and selector['supervisorFragmentDigest']==v['supervisorFragmentDigest'] and
   selector['unitFragmentDigest']==v['unitFragments'][slot] and type(selector['stopSeconds']) is int and 1<=selector['stopSeconds']<=20)
  for field,helper in (('closureHelperDigest','kernel-closure.mjs'),('bootstrapDigest','installed-split-bootstrap.py'),
   ('custodyHelperDigest','kernel-host-custody.py'),('unitPolicyDigest','staged-split-unit-fragments.py')):
   require(selector[field]==v['helpers'][helper])
  require(hexv(selector['nodeDigest']) and hexv(selector['entrypointDigest']))
  if role!='paper':require(selector['profileDigest']==v['roleFiles'][filename])
 return result
def seal_template_bundle(v,raw_files,signed_nonce):
 """Pure deterministic conversion, not authority or filesystem mutation.
 Caller must prove current separately approved first-adoption intent and the
 actual signed request under the inherited receiver lock before publication.
 """
 require(hexv(signed_nonce) and signed_nonce!=v['setupApprovalDigest'])
 templates=validate_templates(v,raw_files)
 sealed={k:raw_files[k] for k in ROLE_FILES if '.selection-unbound.' not in k}
 for slot in SLOTS:
  target=slot+('.selection-template.json' if slot=='paper' else '.selection.json')
  sealed[target]=wire({**templates[slot+'.selection-unbound.json'],'approvalDigest':signed_nonce})
 hashes={k:digest(raw) for k,raw in sealed.items()}
 return sealed,hashes,digest(wire(hashes))

def validate_role_receipt(setup_raw,v,receipt_raw,now,signed_stage_receipt_digest):
 receipt=parse(receipt_raw,8192)
 names=('revision','status','setupApprovalDigest','setupManifestDigest','release','schema','clusterFingerprint',
  'rolePlanDigest','roleBundleDigest','signedStageReceiptDigest','loginCount','roleCount','installedAtMs')
 require(exact(receipt,names) and receipt['revision']=='b29-split-role-install-receipt.1' and
  receipt['status']=='installed_not_activated' and receipt['setupManifestDigest']==digest(setup_raw) and
  hexv(signed_stage_receipt_digest) and receipt['signedStageReceiptDigest']==signed_stage_receipt_digest)
 require(all(receipt[k]==v[k] for k in ('setupApprovalDigest','release','schema','clusterFingerprint','rolePlanDigest','roleBundleDigest')))
 require(type(receipt['loginCount']) is int and type(receipt['roleCount']) is int and (receipt['loginCount'],receipt['roleCount']) in ((14,19),(15,21)) and type(receipt['installedAtMs']) is int and
  v['issuedAtMs']<=receipt['installedAtMs']<=now and receipt['installedAtMs']<v['expiresAtMs'])
 return receipt

# Fixed target/source locations. No caller-supplied path, filename, command or
# credential. Protected root installer approval is separate from the ordinary
# signed release and from first-adoption intent.
import os,stat,fcntl,subprocess,sys,importlib.util,importlib.machinery
from pathlib import Path
sys.dont_write_bytecode=True
BASE=Path('/opt/tradeastra');ETC=Path('/etc/tradeastra/split');CD=Path('/var/lib/tradeastra-cd')
BUNDLE=CD/'split-setup.bundle';APPROVAL=CD/'split-setup.approval.json';ROLE_RECEIPT=CD/'split-role-install.receipt.json'
SIGNED_STAGE_RECEIPT=CD/'split-signed-stage.receipt.json'
SETUP_JOURNAL=CD/'split-setup.preparing.json';SETUP_RECEIPT=CD/'split-setup.receipt.json'
HELPER_ROOT=Path('/usr/local/lib/tradeastra/split');SELF=Path('/usr/local/libexec/tradeastra-split-setup')
RECEIVER=Path('/usr/local/sbin/tradeastra-release');LEGACY_HELPER=Path('/usr/local/libexec/tradeastra-activate')
DISPATCHER=Path('/usr/local/libexec/tradeastra-split-release');ROOT_SERVICE='installed-root-control-service.py'
UNITS=Path('/etc/systemd/system');CONTROL=Path('/run/tradeastra-control');READINESS=Path('/run/tradeastra-kernel-readiness')
def stamp(s):return s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns
def absent(path):
 try:path.lstat();return False
 except FileNotFoundError:return True
def root_dir(path,mode=None,gid=None):
 require(path.is_absolute() and path.resolve(strict=True)==path)
 for parent in path.parents:
  s=parent.lstat();require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o7022)
 s=path.lstat();require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o7022 and
  (mode is None or stat.S_IMODE(s.st_mode)==mode) and (gid is None or s.st_gid==gid))
 return s
def root_read(path,limit,mode=None):
 root_dir(path.parent);s=path.lstat();require(path.resolve(strict=True)==path and stat.S_ISREG(s.st_mode) and s.st_uid==s.st_gid==0 and
  s.st_nlink==1 and not s.st_mode&0o7022 and (mode is None or stat.S_IMODE(s.st_mode)==mode) and 0<s.st_size<=limit)
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
 try:
  require(stamp(s)==stamp(os.fstat(fd)));raw=os.read(fd,limit+1);require(len(raw)==s.st_size and stamp(s)==stamp(os.fstat(fd))==stamp(path.lstat()))
  return raw
 finally:os.close(fd)
def load_root(name,path,expected):
 require(digest(root_read(path,2*1024**2))==expected)
 loader=importlib.machinery.SourceFileLoader(name,str(path));spec=importlib.util.spec_from_loader(name,loader);m=importlib.util.module_from_spec(spec)
 sys.modules[name]=m;loader.exec_module(m);require(digest(root_read(path,2*1024**2))==expected);return m
def publish_new_file(directory_fd,name,raw,mode,uid,gid):
 """Fixed internal primitive, no overwrite and no arbitrary path component.
 On uncertain write/fsync retain failed file and durable preparing marker;
 no automatic cleanup/retry. Owned disposable tests use synthetic bytes.
 """
 require(type(name) is str and re.fullmatch('[a-zA-Z0-9_.-]{1,128}',name) and name not in ('.','..') and type(raw) is bytes and 0<len(raw)<=2*1024**2)
 require(mode in (0o400,0o600,0o644,0o755))
 directory=os.fstat(directory_fd);require(stat.S_ISDIR(directory.st_mode) and directory.st_uid==uid and not directory.st_mode&0o7022)
 fd=os.open(name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600,dir_fd=directory_fd)
 try:
  s=os.fstat(fd);require(stat.S_ISREG(s.st_mode) and s.st_uid==uid and s.st_nlink==1)
  with os.fdopen(os.dup(fd),'wb') as out:out.write(raw);out.flush()
  if s.st_gid!=gid:os.fchown(fd,uid,gid)
  os.fchmod(fd,mode);os.fsync(fd);s=os.fstat(fd);named=os.stat(name,dir_fd=directory_fd,follow_symlinks=False)
  require(stamp(s)==stamp(named) and s.st_uid==uid and s.st_gid==gid and stat.S_IMODE(s.st_mode)==mode and s.st_size==len(raw) and s.st_nlink==1)
  os.fsync(directory_fd)
 finally:os.close(fd)
def fixed_write(path,raw,mode):
 root_dir(path.parent);fd=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC)
 try:require(os.fstat(fd).st_ino==path.parent.lstat().st_ino and os.fstat(fd).st_dev==path.parent.lstat().st_dev);publish_new_file(fd,path.name,raw,mode,0,0)
 finally:os.close(fd)
 require(root_read(path,2*1024**2,mode)==raw)
def fixed_mkdir(path,uid,gid,mode):
 root_dir(path.parent);require(absent(path));os.mkdir(path,0o700);os.chown(path,uid,gid);os.chmod(path,mode)
 s=path.lstat();require(stat.S_ISDIR(s.st_mode) and path.resolve(strict=True)==path and s.st_uid==uid and s.st_gid==gid and stat.S_IMODE(s.st_mode)==mode)
 fd=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC)
 try:os.fsync(fd)
 finally:os.close(fd)
def legacy_identity(v):
 require((BASE/'current').is_symlink() and (BASE/'current').resolve(strict=True)==BASE/v['legacyRelease'])
 require(not any(not absent(BASE/name) for name in ('maintenance.hold','.recovery','.rolling','.spot-config','.split-owner','.kernel-owner.lock')))
 old=v['legacyExit']
 for role,p in old.items():
  proc=Path('/proc')/str(p['pid']);s=(proc/'stat').read_text();prefix,sep,fields=s.rpartition(')')
  require(sep==')' and prefix.startswith(str(p['pid'])+' ('));fields=fields.split()
  require(fields[0] in ('R','S') and int(fields[19])==p['starttime'] and (proc/'cgroup').read_text().splitlines()==['0::'+p['cgroup']])
  if role=='child':require(int(fields[1])==old['worker']['pid'])
  else:
   result=subprocess.run(['/usr/bin/systemctl','show','--no-pager','--property=MainPID','--property=ActiveState','--property=ControlGroup','tradeastra@'+role+'.service'],
    stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
   require(result.returncode==0 and set(result.stdout.splitlines())=={'MainPID='+str(p['pid']),'ActiveState=active','ControlGroup='+p['cgroup']})
def read_package(v):
 root_dir(BUNDLE,0o700,0);require({x.name for x in BUNDLE.iterdir()}=={'roles','helpers','units','installed-split-dispatcher.py'})
 for sub in ('roles','helpers','units'):root_dir(BUNDLE/sub,0o700,0)
 require({x.name for x in (BUNDLE/'roles').iterdir()}==set(ROLE_FILES))
 require({x.name for x in (BUNDLE/'helpers').iterdir()}==set(HELPERS)|{ROOT_SERVICE})
 unit_names={'tradeastra-split-'+x+'.service' for x in SLOTS}|{'tradeastra-split-supervisor.service'}
 require({x.name for x in (BUNDLE/'units').iterdir()}==unit_names)
 profiles={k:root_read(BUNDLE/'roles'/k,262144,0o400) for k in ROLE_FILES};validate_templates(v,profiles)
 helpers={k:root_read(BUNDLE/'helpers'/k,2*1024**2,0o400) for k in (*HELPERS,ROOT_SERVICE)}
 require(all(digest(helpers[k])==v['helpers'][k] for k in HELPERS) and digest(helpers[ROOT_SERVICE])==v['supervisorDigest'])
 dispatcher=root_read(BUNDLE/'installed-split-dispatcher.py',2*1024**2,0o400);require(digest(dispatcher)==v['dispatcherDigest'])
 policy=load_root('staged_setup_verified_unit_policy',BUNDLE/'helpers'/'staged-split-unit-fragments.py',v['helpers']['staged-split-unit-fragments.py'])
 units={k:root_read(BUNDLE/'units'/k,8192,0o400) for k in unit_names}
 for slot in SLOTS:
  selector=parse(profiles[slot+'.selection-unbound.json'])
  exact_unit=policy.render_installed_role_unit(slot,v['release'],selector['stopSeconds'])
  require(exact_unit['fragmentDigest']==v['unitFragments'][slot] and units[exact_unit['unit']]==exact_unit['fragment'].encode())
 supervisor=policy.render_installed_root_supervisor();require(supervisor['fragmentDigest']==v['supervisorFragmentDigest'] and
  supervisor['approvedCapsCandidate']==v['approvedCaps'] and units[supervisor['unit']]==supervisor['fragment'].encode())
 return profiles,helpers,dispatcher,units
def fixed_manifest(v):
 return {'revision':'b29-root-control-install.1','socketGid':v['identities']['socketGid'],'receiverDigest':v['receiverDigest'],
  'legacyHelperDigest':v['legacyHelperDigest'],'dispatcherDigest':v['dispatcherDigest'],'supervisorDigest':v['supervisorDigest'],
  'unitFragmentDigest':v['supervisorFragmentDigest'],'approvedCaps':v['approvedCaps'],'helpers':v['helpers']}

ROLE_INSTALLER=Path('/usr/local/libexec/tradeastra-split-role-install')
NODE=Path('/usr/bin/node')
def digest_file(path,limit=256*1024**2):
 root_dir(path.parent);s=path.lstat();require(path.resolve(strict=True)==path and stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o7022 and 0<s.st_size<=limit)
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
 try:
  require(stamp(s)==stamp(os.fstat(fd)));h=hashlib.sha256();total=0
  while True:
   chunk=os.read(fd,65536)
   if not chunk:break
   total+=len(chunk);require(total<=s.st_size);h.update(chunk)
  require(total==s.st_size and stamp(s)==stamp(os.fstat(fd))==stamp(path.lstat()));return h.hexdigest()
 finally:os.close(fd)
def verify_artifact(v,profiles,helper):
 release=BASE/v['release'];root_dir(release)
 require(digest_file(helper,2*1024**2)==v['helpers']['kernel-closure.mjs'])
 entry=release/'dist/runtime/installedSplitService.js'
 node=digest_file(NODE);entry_digest=digest_file(entry)
 for slot in SLOTS:
  selector=parse(profiles[slot+'.selection-unbound.json'])
  require(selector['nodeDigest']==node and selector['entrypointDigest']==entry_digest)
 # Fixed trusted source path either protected setup bundle or installed helper.
 require(helper in (BUNDLE/'helpers'/'kernel-closure.mjs',HELPER_ROOT/'kernel-closure.mjs'))
 js='import {measureInstalledKernelArtifact} from '+json.dumps(str(helper))+';console.log(JSON.stringify(measureInstalledKernelArtifact(process.argv[1],process.argv[2])));'
 result=subprocess.run([str(NODE),'--max-old-space-size=128','--input-type=module','-e',js,str(release),v['release']],cwd='/',env={'PATH':'/usr/bin:/bin'},stdin=subprocess.DEVNULL,capture_output=True,timeout=90)
 require(result.returncode==0 and result.stderr==b'' and 0<len(result.stdout)<=2048)
 value=json.loads(result.stdout);require(exact(value,('format','release','digest','entries','bytes')) and value['format']=='tradeastra-kernel-full-artifact-v1' and
  value['release']==v['release'] and value['digest']==v['artifactDigest'] and type(value['entries']) is int and value['entries']>0 and type(value['bytes']) is int and value['bytes']>0)
 require(digest_file(helper,2*1024**2)==v['helpers']['kernel-closure.mjs'] and digest_file(entry)==entry_digest and digest_file(NODE)==node)
 return value
def scoped_role_preflight(v,profiles,current):
 target=BASE/v['release'];entry=target/'dist/runtime/installedRolePreflight.js';require(entry.resolve(strict=True)==entry)
 for role in ('kernel','api','paper'):
  current();name=role+'.preflight.json';path=ETC/name;before=parse(profiles[name])
  uid=before['profile']['uid'];gid=before['gid'];require(root_read(path,262144,0o400)==profiles[name])
  fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
  try:
   st=os.fstat(fd);require(stamp(st)==stamp(path.lstat()) and st.st_uid==st.st_gid==0 and stat.S_IMODE(st.st_mode)==0o400 and st.st_nlink==1)
   raw=os.read(fd,262145);require(raw==profiles[name] and stamp(st)==stamp(os.fstat(fd)));del raw;os.lseek(fd,0,os.SEEK_SET)
   command=[str(NODE),str(entry),role,str(fd)]
   result=subprocess.run(command,stdin=subprocess.DEVNULL,capture_output=True,timeout=40,cwd=target,env={'PATH':'/usr/bin:/bin'},user=uid,group=gid,extra_groups=[],umask=0o077,pass_fds=(fd,))
   require(result.returncode==0 and result.stdout==b'tradeastra_installed_role_preflight_verified\n' and result.stderr==b'' and stamp(st)==stamp(os.fstat(fd))==stamp(path.lstat()))
  finally:os.close(fd)
 current();validate_templates(v,{k:root_read(ETC/k,262144,0o400) for k in ROLE_FILES})
def verify_installed_files(v,profiles,helpers,dispatcher,units):
 require(all(root_read(ETC/k,262144,0o400)==profiles[k] for k in ROLE_FILES))
 require(all(root_read(HELPER_ROOT/k,2*1024**2,0o644)==helpers[k] for k in helpers))
 require(root_read(DISPATCHER,2*1024**2,0o755)==dispatcher)
 require(all(root_read(UNITS/k,8192,0o644)==units[k] for k in units))
 require(root_read(ETC/'supervisor.control.json',32768,0o400)==wire(fixed_manifest(v)))
 ids=v['identities'];root_dir(ETC,0o700,0);root_dir(HELPER_ROOT,0o755,0)
 root_dir(CONTROL,0o750,ids['socketGid']);root_dir(READINESS,0o750,ids['paperGid'])
 s=(CONTROL/'sockets').lstat();require(stat.S_ISDIR(s.st_mode) and (CONTROL/'sockets').resolve(strict=True)==CONTROL/'sockets' and
  s.st_uid==ids['kernelUid'] and s.st_gid==ids['socketGid'] and stat.S_IMODE(s.st_mode)==0o750 and not list((CONTROL/'sockets').iterdir()))
 require(not list(READINESS.iterdir()) and {x.name for x in CONTROL.iterdir()}=={'sockets'})
 require({x.name for x in ETC.iterdir()}==set(ROLE_FILES)|{'supervisor.control.json'})

OS_NAMES={'kernel':'tradeastra-split-kernel','api':'tradeastra-split-api','paper':'tradeastra-split-paper'}
SOCKET_GROUP='tradeastra-split-sockets';PAPER_GROUP='tradeastra-split-paper'
def qualify_os_identities(v,accounts,groups,memberships,legacy_uid):
 ids=v['identities'];require(exact(accounts,OS_NAMES) and exact(groups,('socket','paper')) and exact(memberships,OS_NAMES) and
  type(legacy_uid) is int and legacy_uid>=1000 and legacy_uid not in {ids[role+'Uid'] for role in OS_NAMES})
 require(groups=={'socket':{'name':SOCKET_GROUP,'gid':ids['socketGid']},'paper':{'name':PAPER_GROUP,'gid':ids['paperGid']}})
 for role,name in OS_NAMES.items():
  a=accounts[role];gid=ids['paperGid' if role=='paper' else 'socketGid']
  require(exact(a,('name','uid','gid','shell')) and a['name']==name and a['uid']==ids[role+'Uid'] and a['gid']==gid and
   a['shell'] in ('/usr/sbin/nologin','/sbin/nologin','/bin/false') and memberships[role]==[gid])
def os_identity_preflight(v):
 import pwd,grp
 accounts={};memberships={}
 for role,name in OS_NAMES.items():
  a=pwd.getpwnam(name);require(pwd.getpwuid(a.pw_uid).pw_name==name and sum(x.pw_uid==a.pw_uid for x in pwd.getpwall())==1)
  accounts[role]={'name':a.pw_name,'uid':a.pw_uid,'gid':a.pw_gid,'shell':a.pw_shell};memberships[role]=sorted(set(os.getgrouplist(name,a.pw_gid)))
 groups={}
 for key,name in (('socket',SOCKET_GROUP),('paper',PAPER_GROUP)):
  g=grp.getgrnam(name);require(grp.getgrgid(g.gr_gid).gr_name==name and sum(x.gr_gid==g.gr_gid for x in grp.getgrall())==1)
  groups[key]={'name':g.gr_name,'gid':g.gr_gid}
 qualify_os_identities(v,accounts,groups,memberships,pwd.getpwnam('tradeastra').pw_uid)


SIGNED_STAGE_FIELDS=('revision','status','setupManifestDigest','setupApprovalDigest','release','archiveDigest','artifactDigest','roleBundleDigest',
 'clusterFingerprint','approvalDigest','signedProofDigest','receiverPid','receiverStarttime','lockDev','lockInode','stagedAtMs')
SIGNED_PROOF_FIELDS=('revision','release','archiveDigest','approvalDigest','receiverPid','receiverStarttime','lockDev','lockInode')
def validate_signed_stage_receipt(setup_raw,v,receipt_raw,proof_raw,now):
 """Historical signed-stage evidence. Does not authorize activation or DDL.
 Current protected wrapper separately verifies fresh lock, approval, pins,
 immutable artifact and OS/database prerequisites.
 """
 require(validate_setup(setup_raw)==v and type(now) is int)
 r=parse(receipt_raw,8192);proof=parse(proof_raw,8192)
 require(exact(r,SIGNED_STAGE_FIELDS) and r['revision']=='b29-split-signed-stage-receipt.1' and r['status']=='signed_staged_not_activated' and
  r['setupManifestDigest']==digest(setup_raw) and r['signedProofDigest']==digest(proof_raw))
 require(all(r[k]==v[k] for k in ('setupApprovalDigest','release','archiveDigest','artifactDigest','roleBundleDigest','clusterFingerprint')))
 require(hexv(r['approvalDigest']) and r['approvalDigest']!=v['setupApprovalDigest'] and type(r['receiverPid']) is int and r['receiverPid']>1 and
  type(r['receiverStarttime']) is str and re.fullmatch('[1-9][0-9]{0,30}',r['receiverStarttime']) and
  type(r['lockDev']) is int and r['lockDev']>=0 and type(r['lockInode']) is int and r['lockInode']>0)
 require(exact(proof,SIGNED_PROOF_FIELDS) and proof['revision']=='b29-signed-dispatch.1' and
  all(type(proof[k]) is type(r[k]) and proof[k]==r[k] for k in ('release','archiveDigest','approvalDigest','receiverPid','receiverStarttime','lockDev','lockInode')))
 require(type(r['stagedAtMs']) is int and v['issuedAtMs']<=r['stagedAtMs']<=now and r['stagedAtMs']<v['expiresAtMs'])
 return r
def verify_signed_stage_receipt(v,setup_raw,now=None):
 """Fixed root-protected receipt/proof reader, never writes or activates."""
 if now is None:now=time.time_ns()//1000000
 raw=root_read(SIGNED_STAGE_RECEIPT,8192,0o400);r=parse(raw,8192)
 nonce=r.get('approvalDigest');require(hexv(nonce))
 proof=root_read(CD/nonce,8192,0o600)
 result=validate_signed_stage_receipt(setup_raw,v,raw,proof,now)
 require(root_read(SIGNED_STAGE_RECEIPT,8192,0o400)==raw and root_read(CD/nonce,8192,0o600)==proof and root_read(APPROVAL,32768,0o400)==setup_raw)
 return result,digest(raw)

def stage_setup():
 """Actual fixed-path source-only installer. Not invoked by existing releases.
 Independently reviewed helper/root role approval + real host qualification
 remain explicit external prerequisites. Does NOT start, reload or enable units.
 """
 require(os.geteuid()==os.getuid()==os.getgid()==os.getegid()==0 and Path(__file__).resolve(strict=True)==SELF and len(sys.argv)==1)
 root_dir(CD,0o700,0);setup_raw=root_read(APPROVAL,32768,0o400);v=validate_setup(setup_raw,time.time_ns()//1000000)
 require(digest_file(SELF,2*1024**2)==v['setupHelperDigest'] and digest_file(LEGACY_HELPER,2*1024**2)==v['legacyHelperDigest'] and
  digest_file(ROLE_INSTALLER,2*1024**2)==v['roleInstallerDigest'])
 receiver=load_root('protected_setup_receiver',RECEIVER,v['receiverDigest'])
 require(receiver.ROOT==BASE and not absent(Path('/run/tradeastra-release.lock')))
 with receiver.acquire_release_lock() as lock:
  lock_id=receiver.lock_identity(lock.fileno());stage,stage_digest=verify_signed_stage_receipt(v,setup_raw);role_raw=root_read(ROLE_RECEIPT,8192,0o400)
  receipt=validate_role_receipt(setup_raw,v,role_raw,time.time_ns()//1000000,stage_digest);require(receipt['installedAtMs']>=stage['stagedAtMs'])
  profiles,helpers,dispatcher,units=read_package(v)
  control=load_root('protected_setup_installer_lock',BUNDLE/'helpers'/'staged-root-control-channel.py',v['helpers']['staged-root-control-channel.py'])
  require(control.verify_held_flock(lock.fileno(),control.RELEASE_LOCK)==lock_id);control.verify_global_receiver_lock(lock_id,os.getpid())
  spot=parse(profiles['paper.preflight.json'])['profile']['env']['TA_ONCHAIN_SPOT_PICKS']
  require(spot in ('0','1') and (receipt['loginCount'],receipt['roleCount'])==((15,21) if spot=='1' else (14,19)))
  def current():
   require(receiver.lock_identity(lock.fileno())==lock_id and control.verify_held_flock(lock.fileno(),control.RELEASE_LOCK)==lock_id and root_read(APPROVAL,32768,0o400)==setup_raw and
    root_read(ROLE_RECEIPT,8192,0o400)==role_raw and verify_signed_stage_receipt(v,setup_raw)==(stage,stage_digest) and digest_file(RECEIVER,2*1024**2)==v['receiverDigest'] and
    digest_file(LEGACY_HELPER,2*1024**2)==v['legacyHelperDigest'] and digest_file(SELF,2*1024**2)==v['setupHelperDigest'] and
    digest_file(ROLE_INSTALLER,2*1024**2)==v['roleInstallerDigest'])
   control.verify_global_receiver_lock(lock_id,os.getpid());current_window(v,time.time_ns()//1000000);legacy_identity(v)
  current();os_identity_preflight(v);require(receiver.legacy_split_absent(BASE) and all(absent(path) for path in (SETUP_JOURNAL,SETUP_RECEIPT,HELPER_ROOT,DISPATCHER)))
  measured=verify_artifact(v,profiles,BUNDLE/'helpers'/'kernel-closure.mjs');current()
  # Exact one-time preparing journal is durable BEFORE the first partial
  # host staging change; never auto-remove it or overwrite a target.
  base_receipt={'setupApprovalDigest':v['setupApprovalDigest'],'setupManifestDigest':digest(setup_raw),'roleReceiptDigest':digest(role_raw),'signedStageReceiptDigest':stage_digest,
   'release':v['release'],'archiveDigest':v['archiveDigest'],'artifactDigest':v['artifactDigest'],'clusterFingerprint':v['clusterFingerprint']}
  fixed_write(SETUP_JOURNAL,wire({'revision':'b29-split-setup-preparing.1',**base_receipt}),0o400)
  ids=v['identities'];parent=HELPER_ROOT.parent
  if absent(parent):current();fixed_mkdir(parent,0,0,0o755)
  else:root_dir(parent,0o755,0)
  # The split config indicator is installed first: updated receiver and
  # updated direct legacy helper now fail closed if setup is interrupted.
  current();fixed_mkdir(ETC,0,0,0o700)
  current();fixed_mkdir(HELPER_ROOT,0,0,0o755)
  current();fixed_mkdir(CONTROL,0,ids['socketGid'],0o750)
  current();fixed_mkdir(CONTROL/'sockets',ids['kernelUid'],ids['socketGid'],0o750)
  current();fixed_mkdir(READINESS,0,ids['paperGid'],0o750)
  for name in ROLE_FILES:current();fixed_write(ETC/name,profiles[name],0o400)
  for name in helpers:current();fixed_write(HELPER_ROOT/name,helpers[name],0o644)
  current();fixed_write(DISPATCHER,dispatcher,0o755)
  current();fixed_write(ETC/'supervisor.control.json',wire(fixed_manifest(v)),0o400)
  for name in sorted(units):current();fixed_write(UNITS/name,units[name],0o644)
  verify_installed_files(v,profiles,helpers,dispatcher,units);current()
  require(verify_artifact(v,profiles,HELPER_ROOT/'kernel-closure.mjs')==measured)
  scoped_role_preflight(v,profiles,current);verify_installed_files(v,profiles,helpers,dispatcher,units);os_identity_preflight(v);current()
  # Still no first-adoption approval, owner lock, live unit or start claim.
  require(absent(ETC/'first-adoption.approval.json') and absent(BASE/'.kernel-owner.lock') and absent(BASE/'.split-owner'))
  fixed_write(SETUP_RECEIPT,wire({'revision':'b29-split-setup-receipt.1','status':'files_staged_not_activated',**base_receipt,
    'roleBundleDigest':v['roleBundleDigest'],'supervisorFragmentDigest':v['supervisorFragmentDigest'],'installedAtMs':time.time_ns()//1000000}),0o400)
  print('split_setup_files_staged_not_activated')

INTENT=CD/'split-first-adoption.intent.json';SEAL_JOURNAL=CD/'split-first-adoption.sealing.json'
FIRST_APPROVAL=ETC/'first-adoption.approval.json'
def validate_setup_receipt(v,setup_raw,role_raw,setup_receipt_raw,signed_stage_receipt_digest):
 r=parse(setup_receipt_raw,8192)
 fields=('revision','status','setupApprovalDigest','setupManifestDigest','roleReceiptDigest','signedStageReceiptDigest','release','archiveDigest','artifactDigest',
  'clusterFingerprint','roleBundleDigest','supervisorFragmentDigest','installedAtMs')
 require(exact(r,fields) and r['revision']=='b29-split-setup-receipt.1' and r['status']=='files_staged_not_activated' and
  r['setupManifestDigest']==digest(setup_raw) and r['roleReceiptDigest']==digest(role_raw) and
  hexv(signed_stage_receipt_digest) and r['signedStageReceiptDigest']==signed_stage_receipt_digest)
 require(all(r[k]==v[k] for k in ('setupApprovalDigest','release','archiveDigest','artifactDigest','clusterFingerprint','roleBundleDigest','supervisorFragmentDigest')))
 require(type(r['installedAtMs']) is int and v['issuedAtMs']<=r['installedAtMs']<v['expiresAtMs'])
 return r
def validate_first_intent(v,setup_raw,role_raw,setup_receipt_raw,intent_raw,release,archive,now,signed_stage_receipt_digest):
 r=validate_setup_receipt(v,setup_raw,role_raw,setup_receipt_raw,signed_stage_receipt_digest)
 i=parse(intent_raw,16384);fields=('revision','scope','intentApprovalDigest','setupApprovalDigest','setupManifestDigest','setupReceiptDigest','roleReceiptDigest',
  'release','archiveDigest','artifactDigest','roleBundleDigest','legacyRelease','legacyExit','issuedAtMs','expiresAtMs')
 require(exact(i,fields) and i['revision']=='b29-protected-first-adoption-intent.1' and i['scope']=='protected_first_adoption.1' and
  hexv(i['intentApprovalDigest']) and i['intentApprovalDigest']!=v['setupApprovalDigest'])
 require(all(i[k]==v[k] for k in ('setupApprovalDigest','release','archiveDigest','artifactDigest','roleBundleDigest','legacyRelease')) and
  (i['release'],i['archiveDigest'])==(release,archive) and i['setupManifestDigest']==digest(setup_raw) and i['setupReceiptDigest']==digest(setup_receipt_raw) and
  i['roleReceiptDigest']==digest(role_raw))
 pins(i['legacyExit']);current_window(i,now);require(i['issuedAtMs']>=r['installedAtMs'])
 return i
def first_approval_bytes(v,i,nonce,hashes,role_bundle):
 require(hexv(nonce) and nonce not in (v['setupApprovalDigest'],i['intentApprovalDigest']))
 fence=digest(wire([['tradeastra@api.service','/dev/null'],['tradeastra@worker.service','/dev/null']]))
 return wire({'revision':'b29-protected-first-adoption.1','scope':'protected_first_adoption.1','release':v['release'],
  'archiveDigest':v['archiveDigest'],'approvalDigest':nonce,'legacyRelease':v['legacyRelease'],'artifactDigest':v['artifactDigest'],
  'roleBundleDigest':role_bundle,'legacyFenceDigest':fence,'dispatcherDigest':v['dispatcherDigest'],'legacyHelperDigest':v['legacyHelperDigest'],
  'supervisorFragmentDigest':v['supervisorFragmentDigest'],'kernelSelectorDigest':hashes['kernel.selection.json'],'legacyExit':i['legacyExit']})

def qualify_signed_staging(receiver,release,archive,nonce,lock):
 # Only called by verified signed receiver after exact archive publication;
 # no runtime activation. Only a fixed durable signed-stage receipt and
 # its actual consumed nonce proof are published. Old owners stay untouched.
 require(os.geteuid()==0 and receiver.ROOT==BASE and hexv(nonce) and hexv(release,40) and hexv(archive))
 raw=root_read(APPROVAL,32768,0o400);v=validate_setup(raw,time.time_ns()//1000000)
 require((release,archive)==(v['release'],v['archiveDigest']) and nonce!=v['setupApprovalDigest'] and
  digest_file(RECEIVER,2*1024**2)==v['receiverDigest'] and digest_file(SELF,2*1024**2)==v['setupHelperDigest'] and
  digest_file(LEGACY_HELPER,2*1024**2)==v['legacyHelperDigest'])
 require(receiver.legacy_split_absent(BASE) and absent(SIGNED_STAGE_RECEIPT) and absent(SETUP_JOURNAL) and absent(SETUP_RECEIPT) and absent(INTENT) and absent(FIRST_APPROVAL))
 # Validate the actual receiver-owned exclusive flock and the freshly
 # consumed OIDC nonce file (empty before a dispatch proof).
 control=load_root('protected_setup_stage_lock',BUNDLE/'helpers'/'staged-root-control-channel.py',v['helpers']['staged-root-control-channel.py'])
 lock_id=control.verify_held_flock(lock.fileno(),control.RELEASE_LOCK);control.verify_global_receiver_lock(lock_id,os.getpid())
 marker=CD/nonce;root_dir(CD,0o700,0);m=marker.lstat();require(stat.S_ISREG(m.st_mode) and m.st_uid==m.st_gid==0 and
  stat.S_IMODE(m.st_mode)==0o600 and m.st_nlink==1 and m.st_size==0)
 profiles,_,_,_=read_package(v);legacy_identity(v);verify_artifact(v,profiles,BUNDLE/'helpers'/'kernel-closure.mjs')
 require(root_read(APPROVAL,32768,0o400)==raw and control.verify_held_flock(lock.fileno(),control.RELEASE_LOCK)==lock_id)
 control.verify_global_receiver_lock(lock_id,os.getpid());current_window(v,time.time_ns()//1000000);legacy_identity(v)
 # Existing verified receiver writes its exact current process/flock proof
 # into the consumed nonce file once. Root receipt binds that exact proof.
 require(receiver.record_split_dispatch_proof(nonce,release,archive,lock)==nonce)
 request={'release':release,'archiveDigest':archive,'approvalDigest':nonce}
 proof,proof_stamp=control.approval_for(request,os.getpid(),lock_id,control.NONCES)
 proof_raw=root_read(marker,8192,0o600);require(wire(proof)==proof_raw)
 value={'revision':'b29-split-signed-stage-receipt.1','status':'signed_staged_not_activated',
  'setupManifestDigest':digest(raw),'signedProofDigest':digest(proof_raw),'stagedAtMs':time.time_ns()//1000000,
  **{k:v[k] for k in ('setupApprovalDigest','release','archiveDigest','artifactDigest','roleBundleDigest','clusterFingerprint')},
  **{k:proof[k] for k in ('approvalDigest','receiverPid','receiverStarttime','lockDev','lockInode')}}
 receipt_raw=wire(value);validate_signed_stage_receipt(raw,v,receipt_raw,proof_raw,time.time_ns()//1000000)
 require(root_read(APPROVAL,32768,0o400)==raw and control.verify_held_flock(lock.fileno(),control.RELEASE_LOCK)==lock_id and
  control.approval_for(request,os.getpid(),lock_id,control.NONCES)==(proof,proof_stamp))
 control.verify_global_receiver_lock(lock_id,os.getpid());legacy_identity(v);current_window(v,time.time_ns()//1000000)
 fixed_write(SIGNED_STAGE_RECEIPT,receipt_raw,0o400)
 require(verify_signed_stage_receipt(v,raw)==(value,digest(receipt_raw)) and control.verify_held_flock(lock.fileno(),control.RELEASE_LOCK)==lock_id and
  control.approval_for(request,os.getpid(),lock_id,control.NONCES)==(proof,proof_stamp))
 control.verify_global_receiver_lock(lock_id,os.getpid());legacy_identity(v);current_window(v,time.time_ns()//1000000)

def seal_first_adoption(receiver,release,archive,nonce,lock):
 """Only the current signed receiver may call after nonce consumption and
 exact archive staging. Setup alone never authorizes this transition.
 Protected current explicit first-adoption intent is required; publish
 actual selectors and approval once under the SAME inherited release lock.
 """
 require(os.geteuid()==os.getuid()==os.getegid()==os.getgid()==0 and receiver.ROOT==BASE and hexv(release,40) and hexv(archive) and hexv(nonce))
 setup_raw=root_read(APPROVAL,32768,0o400);v=validate_setup(setup_raw)
 require(digest_file(SELF,2*1024**2)==v['setupHelperDigest'] and digest_file(RECEIVER,2*1024**2)==v['receiverDigest'] and
  digest_file(LEGACY_HELPER,2*1024**2)==v['legacyHelperDigest'] and digest_file(ROLE_INSTALLER,2*1024**2)==v['roleInstallerDigest'])
 stage,stage_digest=verify_signed_stage_receipt(v,setup_raw)
 role_raw=root_read(ROLE_RECEIPT,8192,0o400);role_receipt=validate_role_receipt(setup_raw,v,role_raw,time.time_ns()//1000000,stage_digest);require(role_receipt['installedAtMs']>=stage['stagedAtMs'])
 receipt_raw=root_read(SETUP_RECEIPT,8192,0o400);journal_raw=root_read(SETUP_JOURNAL,8192,0o400);intent_raw=root_read(INTENT,16384,0o400)
 i=validate_first_intent(v,setup_raw,role_raw,receipt_raw,intent_raw,release,archive,time.time_ns()//1000000,stage_digest)
 r=validate_setup_receipt(v,setup_raw,role_raw,receipt_raw,stage_digest);require(r['installedAtMs']>=role_receipt['installedAtMs'])
 require(parse(journal_raw)=={'revision':'b29-split-setup-preparing.1',**{k:r[k] for k in ('setupApprovalDigest','setupManifestDigest','roleReceiptDigest','signedStageReceiptDigest','release','archiveDigest','artifactDigest','clusterFingerprint')}})
 require(nonce not in (v['setupApprovalDigest'],i['intentApprovalDigest'],stage['approvalDigest']) and absent(SEAL_JOURNAL) and absent(FIRST_APPROVAL))
 control=load_root('protected_setup_signed_control',HELPER_ROOT/'staged-root-control-channel.py',v['helpers']['staged-root-control-channel.py'])
 lock_id=control.verify_held_flock(lock.fileno(),control.RELEASE_LOCK)
 request={'release':release,'archiveDigest':archive,'approvalDigest':nonce}
 proof,proof_stamp=control.approval_for(request,os.getpid(),lock_id,control.NONCES)
 control.verify_global_receiver_lock(lock_id,os.getpid())
 pins_now={**v,'legacyExit':i['legacyExit']}
 def current():
  require(control.verify_held_flock(lock.fileno(),control.RELEASE_LOCK)==lock_id and control.approval_for(request,os.getpid(),lock_id,control.NONCES)==(proof,proof_stamp) and root_read(APPROVAL,32768,0o400)==setup_raw and
   root_read(ROLE_RECEIPT,8192,0o400)==role_raw and verify_signed_stage_receipt(v,setup_raw)==(stage,stage_digest) and root_read(SETUP_RECEIPT,8192,0o400)==receipt_raw and root_read(SETUP_JOURNAL,8192,0o400)==journal_raw and root_read(INTENT,16384,0o400)==intent_raw and
   digest_file(RECEIVER,2*1024**2)==v['receiverDigest'] and digest_file(LEGACY_HELPER,2*1024**2)==v['legacyHelperDigest'])
  control.verify_global_receiver_lock(lock_id,os.getpid());current_window(i,time.time_ns()//1000000);legacy_identity(pins_now)
 current()
 # Setup package remains exact; deployment-independent profile templates are
 # immutable and any sealed selector already present is a recovery incident.
 profiles,helpers,dispatcher,units=read_package(v)
 require(all(root_read(ETC/k,262144,0o400)==profiles[k] for k in ROLE_FILES) and
  all(root_read(HELPER_ROOT/k,2*1024**2,0o644)==helpers[k] for k in helpers) and root_read(DISPATCHER,2*1024**2,0o755)==dispatcher and
  all(root_read(UNITS/k,8192,0o644)==units[k] for k in units) and root_read(ETC/'supervisor.control.json',32768,0o400)==wire(fixed_manifest(v)))
 require({x.name for x in ETC.iterdir()}==set(ROLE_FILES)|{'supervisor.control.json'})
 # Supervisor must have been separately started/qualified on the actual
 # host. Do not launch it here or infer it from installed files.
 bootstrap=load_root('protected_setup_actual_bootstrap',HELPER_ROOT/'installed-split-bootstrap.py',v['helpers']['installed-split-bootstrap.py'])
 custody=load_root('protected_setup_actual_custody',HELPER_ROOT/'kernel-host-custody.py',v['helpers']['kernel-host-custody.py'])
 bootstrap.verify_supervisor({'supervisorFragmentDigest':v['supervisorFragmentDigest']},custody)
 policy=load_root('protected_setup_actual_unit',HELPER_ROOT/'staged-split-unit-fragments.py',v['helpers']['staged-split-unit-fragments.py'])
 p=bootstrap.systemd('tradeastra-split-supervisor.service',('MainPID',));pid=int(p['MainPID']);require(pid>1)
 effective=subprocess.run(['/usr/bin/systemctl','show','--no-pager',*['--property='+k for k in policy.SUPERVISOR_FIXED],policy.SUPERVISOR],
  stdin=subprocess.DEVNULL,capture_output=True,text=True,timeout=3,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
 require(effective.returncode==0 and policy.parse_installed_root_supervisor(effective.stdout,pid)['activation']=='FORBIDDEN')
 physical=custody.process_snapshot(pid);require(physical['uids']==physical['gids']==(0,0,0,0) and physical['cgroup']=='/system.slice/'+policy.SUPERVISOR and
  physical['state'] in ('R','S') and physical['noNewPrivs']==1 and physical['capInh']==0 and physical['capEff']==physical['capPrm']==int(v['approvedCaps'],16))
 os_identity_preflight(v);verify_artifact(v,profiles,HELPER_ROOT/'kernel-closure.mjs');scoped_role_preflight(v,profiles,current);current()
 sealed,hashes,bundle_digest=seal_template_bundle(v,profiles,nonce)
 actual=first_approval_bytes(v,i,nonce,hashes,bundle_digest)
 # Durable single-use seal claim before any of the three files. A partial
 # write or lost acknowledgement leaves held recovery, not a second nonce.
 fixed_write(SEAL_JOURNAL,wire({'revision':'b29-first-adoption-sealing.1','intentDigest':digest(intent_raw),'setupManifestDigest':digest(setup_raw),
  'release':release,'archiveDigest':archive,'approvalDigest':nonce}),0o400)
 for slot in SLOTS:
  name=slot+('.selection-template.json' if slot=='paper' else '.selection.json')
  current();fixed_write(ETC/name,sealed[name],0o400)
 current();require(all(root_read(ETC/k,262144,0o400)==raw for k,raw in sealed.items()));fixed_write(FIRST_APPROVAL,actual,0o400)
 current();require(receiver.first_adoption_approval(release,archive,nonce)==parse(actual))


def verify_adoption_cluster_binding(approval,legacy):
 """Read-only current DB target proof in the short-lived signed dispatcher.
 The persistent root supervisor never receives this admin helper or secrets.
 Caller has separately checked its current signed proof and inherited lock.
 """
 setup_raw=root_read(APPROVAL,32768,0o400);v=validate_setup(setup_raw)
 stage,stage_digest=verify_signed_stage_receipt(v,setup_raw)
 role_raw=root_read(ROLE_RECEIPT,8192,0o400);role_receipt=validate_role_receipt(setup_raw,v,role_raw,time.time_ns()//1000000,stage_digest);require(role_receipt['installedAtMs']>=stage['stagedAtMs'])
 receipt_raw=root_read(SETUP_RECEIPT,8192,0o400);intent_raw=root_read(INTENT,16384,0o400)
 i=validate_first_intent(v,setup_raw,role_raw,receipt_raw,intent_raw,approval['release'],approval['archiveDigest'],time.time_ns()//1000000,stage_digest)
 nonce=approval['approvalDigest'];require(nonce!=stage['approvalDigest'] and validate_setup_receipt(v,setup_raw,role_raw,receipt_raw,stage_digest)['installedAtMs']>=role_receipt['installedAtMs']);claim=parse(root_read(SEAL_JOURNAL,8192,0o400))
 require(claim=={'revision':'b29-first-adoption-sealing.1','intentDigest':digest(intent_raw),'setupManifestDigest':digest(setup_raw),
  'release':approval['release'],'archiveDigest':approval['archiveDigest'],'approvalDigest':nonce})
 profiles={k:root_read(ETC/k,262144,0o400) for k in ROLE_FILES};sealed,hashes,bundle=seal_template_bundle(v,profiles,nonce)
 final=first_approval_bytes(v,i,nonce,hashes,bundle);require(parse(final)==approval and root_read(FIRST_APPROVAL,16384,0o400)==final and
  all(root_read(ETC/k,262144,0o400)==raw for k,raw in sealed.items()))
 require(digest_file(LEGACY_HELPER,2*1024**2)==v['legacyHelperDigest'] and digest_file(SELF,2*1024**2)==v['setupHelperDigest'])
 verified=load_root('protected_setup_role_cluster_verifier',ROLE_INSTALLER,v['roleInstallerDigest'])
 require(verified.verify_current_cluster_fingerprint(legacy,v['clusterFingerprint']) is True)
 require(root_read(APPROVAL,32768,0o400)==setup_raw and root_read(ROLE_RECEIPT,8192,0o400)==role_raw and verify_signed_stage_receipt(v,setup_raw)==(stage,stage_digest) and
  root_read(SETUP_RECEIPT,8192,0o400)==receipt_raw and root_read(INTENT,16384,0o400)==intent_raw and root_read(FIRST_APPROVAL,16384,0o400)==final)

if __name__=='__main__':
 sys.dont_write_bytecode=True
 try:stage_setup()
 except Exception:sys.exit('protected_split_setup_unavailable')
