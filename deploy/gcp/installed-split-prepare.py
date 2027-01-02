#!/usr/bin/python3 -I
"""Uninstalled, separately approved root-local bundle preparation only.
No DDL, service setup/start, masks, provider/trading or setup authorization.
Exact existing helper/candidate bytes and current old physical proof required.
"""
import os,sys,stat,re,json,hashlib,subprocess,importlib.util,importlib.machinery,time,tempfile,secrets,base64
from pathlib import Path
sys.dont_write_bytecode=True
CD=Path('/var/lib/tradeastra-cd');BASE=Path('/opt/tradeastra');ETC=Path('/etc/tradeastra')
SELF=Path('/usr/local/libexec/tradeastra-split-prepare');LEGACY=Path('/usr/local/libexec/tradeastra-activate')
RECEIVER=Path('/usr/local/sbin/tradeastra-release');SETUP=Path('/usr/local/libexec/tradeastra-split-setup')
ROLE_INSTALLER=Path('/usr/local/libexec/tradeastra-split-role-install');NODE=Path('/usr/bin/node')
APPROVAL=CD/'split-prepare.approval.json';SOURCE=CD/'split-prepare.source';BUNDLE=CD/'split-setup.bundle'
CLAIM=CD/'split-prepare.preparing.json';RECEIPT=CD/'split-prepare.receipt.json'
SETUP_APPROVAL=CD/'split-setup.approval.json'
class Refused(Exception):pass
def require(ok):
 if not ok:raise Refused()
def exact(v,keys):return type(v) is dict and set(v)==set(keys)
def wire(v):return json.dumps(v,sort_keys=True,separators=(',',':')).encode('utf8')
def digest(raw):return hashlib.sha256(raw).hexdigest()
def hexv(v,n=64):return type(v) is str and re.fullmatch('[a-f0-9]{'+str(n)+'}',v) is not None
def stamp(s):return s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns
def root_dir(path,mode=None):
 require(path.is_absolute() and path.resolve(strict=True)==path)
 for parent in (*reversed(path.parents),path):
  s=parent.lstat();require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o7022)
 s=path.lstat();require(s.st_uid==s.st_gid==0 and (mode is None or stat.S_IMODE(s.st_mode)==mode))
def absent(path):
 try:path.lstat();return False
 except FileNotFoundError:return True
def root_bytes(path,limit,mode=None):
 root_dir(path.parent);s=path.lstat();require(path.resolve(strict=True)==path and stat.S_ISREG(s.st_mode) and s.st_uid==s.st_gid==0 and
  s.st_nlink==1 and not s.st_mode&0o7022 and (mode is None or stat.S_IMODE(s.st_mode)==mode) and 0<s.st_size<=limit)
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
 try:
  require(stamp(s)==stamp(os.fstat(fd)));out=bytearray()
  while len(out)<s.st_size:
   chunk=os.read(fd,min(65536,s.st_size-len(out)));require(chunk);out.extend(chunk)
  require(stamp(s)==stamp(os.fstat(fd))==stamp(path.lstat()));return bytes(out)
 finally:os.close(fd)
def hash_file(path,limit):
 root_dir(path.parent);s=path.lstat();require(path.resolve(strict=True)==path and stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o7022 and 0<s.st_size<=limit)
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC)
 try:
  require(stamp(s)==stamp(os.fstat(fd)));h=hashlib.sha256();total=0
  while True:
   b=os.read(fd,65536)
   if not b:break
   total+=len(b);require(total<=s.st_size);h.update(b)
  require(total==s.st_size and stamp(s)==stamp(os.fstat(fd))==stamp(path.lstat()));return h.hexdigest()
 finally:os.close(fd)
def load_root(name,path,expected):
 require(hash_file(path,2*1024**2)==expected)
 loader=importlib.machinery.SourceFileLoader(name,str(path));spec=importlib.util.spec_from_loader(loader.name,loader);m=importlib.util.module_from_spec(spec);sys.modules[name]=m;loader.exec_module(m)
 require(hash_file(path,2*1024**2)==expected);return m
def parse(raw):
 v=json.loads(raw.decode('utf8'));require(type(v) is dict and wire(v)==raw);return v
def current_window(v):
 now=time.time_ns()//1000000;require(type(v['issuedAtMs']) is int and type(v['expiresAtMs']) is int and 0<v['issuedAtMs']<=now<v['expiresAtMs']<=v['issuedAtMs']+30*60*1000)
def verify_prepare_approval(raw,setup):
 # This is bundle creation permission only; setup/role/adoption require
 # later separately issued approvals. No activation fields accepted.
 v=parse(raw);keys=('revision','scope','prepareApprovalDigest','prepareHelperDigest','release','archiveDigest','artifactDigest','legacyRelease',
  'clusterFingerprint','apiConfigProvenanceDigest','schema','receiverDigest','legacyHelperDigest','setupHelperDigest','roleInstallerDigest','dispatcherDigest','supervisorDigest','helpers',
  'nodeDigest','entrypointDigest','builderDigest','identities','legacyExit','stopSeconds','certDays','issuedAtMs','expiresAtMs')
 require(exact(v,keys) and v['revision']=='b29-protected-split-prepare.1' and v['scope']=='protected_split_prepare.1' and v['schema']=='051-strategy-history.sql')
 require(hexv(v['release'],40) and hexv(v['legacyRelease'],40) and v['release']!=v['legacyRelease'])
 require(all(hexv(v[k]) for k in ('prepareApprovalDigest','prepareHelperDigest','archiveDigest','artifactDigest','clusterFingerprint','apiConfigProvenanceDigest','receiverDigest',
  'legacyHelperDigest','setupHelperDigest','roleInstallerDigest','dispatcherDigest','supervisorDigest','nodeDigest','entrypointDigest','builderDigest')))
 require(exact(v['helpers'],setup.HELPERS) and all(hexv(h) for h in v['helpers'].values()))
 require(exact(v['stopSeconds'],setup.SLOTS) and all(type(n) is int and 1<=n<=20 for n in v['stopSeconds'].values()) and type(v['certDays']) is int and 1<=v['certDays']<=90)
 ids=v['identities'];require(exact(ids,('kernelUid','apiUid','paperUid','socketGid','paperGid')) and all(type(n) is int and 1000<=n<=2147483647 for n in ids.values()) and
  len({ids[k] for k in ('kernelUid','apiUid','paperUid')})==3 and ids['socketGid']!=ids['paperGid'])
 setup.pins(v['legacyExit']);current_window(v);return v
def check_absent_setup(setup):
 paths=(CLAIM,RECEIPT,BUNDLE,SETUP_APPROVAL,setup.SIGNED_STAGE_RECEIPT,CD/'split-role-install.claim.json',setup.ROLE_RECEIPT,setup.SETUP_JOURNAL,setup.SETUP_RECEIPT,setup.INTENT,setup.SEAL_JOURNAL,setup.FIRST_APPROVAL,ETC/'split')
 require(all(absent(p) for p in paths))
SHARED={'TA_PROFILE':'gcp-loopback','TA_RUNTIME':'postgres','B03_HOST':'127.0.0.1','B03_PORT':'5432','TA_IDENTITY_STORE':'database','TA_EXECUTION_MODE':'PAPER'}
FLAGS=('TA_MARKET_PICKS','TA_INTELLIGENCE_PICKS','TA_ONCHAIN_SPOT_PICKS','TA_SYNTHETIC_PICKS','TA_STRATEGY_SIMULATION')
PROD_FLAGS=('TA_DELTA_INDIA_PRODUCTION_READ','TA_GROWW_PRODUCTION_READ','TA_BREEZE_PRODUCTION_READ')
NEWS=('TA_INTELLIGENCE_ENTITLEMENTS','GEMINI_API_KEY','TA_INTELLIGENCE_AI_PER_HOUR','TA_NEWS_DISCOVERY_PROVIDER','TA_NEWS_ANALYSIS_PROVIDER',
 'TA_NEWS_DISCOVERY_MODEL','TA_NEWS_ANALYSIS_MODEL','TA_NEWS_GEMINI_DISPLAY','TA_NEWS_WEIGHTS','TA_NEWS_FALLBACK')
API_KEYS=('PORT','TA_ORIGIN','TA_OIDC_ISSUER','TA_OIDC_CLIENT_ID','TA_OIDC_CLIENT_AUTH_METHOD','TA_OIDC_CLIENT_SECRET','TA_WORKSPACE_SECRET_KEY')
SELECTED=set(SHARED)|set(FLAGS)|set(PROD_FLAGS)|set(NEWS)|set(API_KEYS)|{'TA_TESTNET_SECRET_KEY','TA_TESTNET_ARMED'}
def selected_process_env(pid):
 # Read only this allowlisted projection from the pinned old process.
 # Never return, print, record or forward the entire environment.
 path=Path('/proc')/str(pid)/'environ'
 with path.open('rb') as stream:raw=stream.read(1024**2+1)
 require(len(raw)<=1024**2)
 selected={}
 for item in raw.split(b'\0'):
  if not item:continue
  key,sep,value=item.partition(b'=');require(sep==b'=')
  try:name=key.decode('ascii')
  except UnicodeError:continue
  if name in SELECTED:
   require(name not in selected);selected[name]=value.decode('ascii')
 return selected
# Exact loaded API EnvironmentFile precedence is runtime, roles, optional
# API override. Approval binds only protected filesystem identity metadata;
# no credential values or credential hashes appear in approval/receipts.
API_CONFIG_FILES=('runtime.env','roles.env','api.env')
def api_config_provenance():
 root_dir(ETC)
 stamps={}
 for name in API_CONFIG_FILES:
  path=ETC/name
  if name=='api.env' and absent(path):stamps[name]=None;continue
  s=path.lstat()
  require(path.resolve(strict=True)==path and stat.S_ISREG(s.st_mode) and s.st_uid==s.st_gid==0 and
   s.st_nlink==1 and stat.S_IMODE(s.st_mode) in (0o400,0o600) and 0<s.st_size<=1024**2)
  stamps[name]=list(stamp(s))
 return digest(wire(stamps))
def compare_api_projection(selected,files,node=NODE):
 # Local pure comparison uses the same Node util.parseEnv merge semantics as
 # the existing protected worker host_environment verifier. Input is bounded
 # private stdin, never command arguments, stdout, logs or a secret digest.
 require(type(selected) is dict and set(selected)<=SELECTED and all(type(v) is str for v in selected.values()))
 require(type(files) is list and len(files) in (2,3) and all(type(v) is str and 0<len(v)<=1024**2 for v in files))
 js=r"""
const {parseEnv}=require('node:util'),{readFileSync}=require('node:fs');
try{
 const {keys,active,files}=JSON.parse(readFileSync(0,'utf8'));
 const configured=Object.assign(Object.create(null),...files.map(f=>parseEnv(f)));
 for(const key of keys){
  if(Object.hasOwn(active,key)!==Object.hasOwn(configured,key)||active[key]!==configured[key])process.exit(1);
 }
}catch{process.exit(1);}
"""
 result=subprocess.run([str(node),'-e',js],input=wire({'keys':sorted(SELECTED),'active':selected,'files':files}),
  cwd='/',env={'PATH':'/usr/bin:/bin','LC_ALL':'C'},capture_output=True,timeout=10)
 require(result.returncode==0 and result.stdout==result.stderr==b'')
def verify_api_unit_config(legacy):
 # This property contains only fixed path/optional markers, not values.
 expected='/etc/tradeastra/runtime.env (ignore_errors=no) /etc/tradeastra/roles.env (ignore_errors=no) /etc/tradeastra/api.env (ignore_errors=yes)'
 require(legacy.run('systemctl','show','-p','EnvironmentFiles','--value',legacy.UNITS[0])==expected)
def verified_api_projection(pid,approved_digest):
 require(hexv(approved_digest) and api_config_provenance()==approved_digest)
 files=[]
 for name in API_CONFIG_FILES:
  path=ETC/name
  if name=='api.env' and absent(path):continue
  files.append(root_bytes(path,1024**2).decode('utf8'))
 selected=selected_process_env(pid)
 require(api_config_provenance()==approved_digest)
 compare_api_projection(selected,files)
 require(api_config_provenance()==approved_digest)
 return selected
def flag(env,key):
 value=env.get(key,'0');require(value in ('0','1'));return value
def project_legacy(api,worker,workspace_rows,old_secrets):
 # Pure projection of already independently verified effective values.
 # Exact source flags treat missing values as false; existing API uses
 # ClientSecretBasic only when a real client secret exists, otherwise None.
 require(type(api) is dict and type(worker) is dict and all(api.get(k)==worker.get(k)==value for k,value in SHARED.items()))
 require(api.get('TA_TESTNET_SECRET_KEY')==worker.get('TA_TESTNET_SECRET_KEY') and type(worker.get('TA_TESTNET_SECRET_KEY')) is str and len(worker['TA_TESTNET_SECRET_KEY'])>=32)
 require(flag(api,'TA_TESTNET_ARMED')==flag(worker,'TA_TESTNET_ARMED')=='1')
 flags={k:flag(worker,k) for k in FLAGS};require(all(flag(api,k)==v for k,v in flags.items()) and flags['TA_MARKET_PICKS']==flags['TA_INTELLIGENCE_PICKS']=='0')
 prod={k:flag(api,k) for k in PROD_FLAGS};require(all(v=='0' for v in prod.values()))
 require(exact(workspace_rows,('paperEncryptedRows','backtestEncryptedRows')) and all(type(v) is int and v==0 for v in workspace_rows.values()))
 workspace=api.get('TA_WORKSPACE_SECRET_KEY');require('TA_WORKSPACE_SECRET_KEY' not in worker or worker['TA_WORKSPACE_SECRET_KEY']==workspace)
 if workspace is not None:require(type(workspace) is str and len(workspace)>=32 and workspace!=worker['TA_TESTNET_SECRET_KEY'])
 method='client_secret_basic' if api.get('TA_OIDC_CLIENT_SECRET') else 'none'
 require('TA_OIDC_CLIENT_AUTH_METHOD' not in api or api['TA_OIDC_CLIENT_AUTH_METHOD']==method)
 require('TA_OIDC_CLIENT_SECRET' not in api or api['TA_OIDC_CLIENT_SECRET']!='')
 api_profile={k:api[k] for k in ('PORT','TA_ORIGIN','TA_OIDC_ISSUER','TA_OIDC_CLIENT_ID')}
 require(api_profile['PORT']=='3000' and api_profile['TA_ORIGIN']=='https://tradeastra.solutioneers.in' and api_profile['TA_OIDC_ISSUER']=='https://auth.solutioneers.in')
 api_profile.update(flags);api_profile.update(prod);api_profile['TA_OIDC_CLIENT_AUTH_METHOD']=method
 if method=='client_secret_basic':api_profile['TA_OIDC_CLIENT_SECRET']=api['TA_OIDC_CLIENT_SECRET']
 if workspace is not None:api_profile['TA_WORKSPACE_SECRET_KEY']=workspace
 has_news=[k for k in NEWS if k in api];require(not any(k in worker for k in NEWS) and len(has_news) in (0,len(NEWS)))
 news={'revision':'b29-api-news-profile.1','env':{k:api[k] for k in NEWS}} if has_news else None
 # Existing active API always uses the existing Delta India TESTNET
 # public ticker source. No new provider or rights are inferred.
 require(type(old_secrets) is list and len(old_secrets)>0 and all(type(s) is str and s for s in old_secrets))
 return {'shared':dict(SHARED),'kernel':{'TA_TESTNET_SECRET_KEY':worker['TA_TESTNET_SECRET_KEY'],'TA_TESTNET_ARMED':'1'},
  'api':api_profile,'paper':flags,'workspace':{**workspace_rows,'keyMode':'independent' if workspace is not None else 'legacy_testnet_fallback'},
  'newsConfigured':bool(has_news),'newsProfile':news,'tickerMode':'existing_delta_india_testnet_public','legacyRoleCredentials':old_secrets}
def legacy_credentials():
 # Existing role admin writes canonical KEY=token lines. Refuse unknown
 # quoting/duplicates instead of misreading a legacy secret and reusing it.
 values={};raw=root_bytes(ETC/'roles.env',65536,0o600).decode('ascii')
 for line in raw.splitlines():
  if not line or line.startswith('#'):continue
  key,sep,value=line.partition('=');require(sep=='=' and re.fullmatch('[A-Z_][A-Z0-9_]*',key) and key not in values and re.fullmatch('[A-Za-z0-9_-]{24,256}',value));values[key]=value
 admin=root_bytes(ETC/'deploy-password',4096,0o600).decode('ascii').removesuffix('\n')
 require(re.fullmatch('[A-Za-z0-9_-]{24,256}',admin) and values)
 return [admin,*values.values()]
def workspace_zero(legacy):
 rows={}
 for db,key in (('ta_paper','paperEncryptedRows'),('ta_backtest','backtestEncryptedRows')):
  sql="BEGIN READ ONLY; SET LOCAL statement_timeout='3s'; SET LOCAL lock_timeout='250ms'; SELECT count(*) FROM ta.workspace_broker; ROLLBACK;"
  result=legacy.query(db,sql);require(result=='0');rows[key]=0
 return rows
def cert_bundle(directory,days):
 # Private CA and two distinct leaf keys never leave this owned root-only
 # scratch directory except own leaf PEM in its intended protected profile.
 def cmd(*args,output=False):
  result=subprocess.run(['/usr/bin/openssl',*map(str,args)],cwd=directory,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE if output else subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=20,env={'PATH':'/usr/bin:/bin','LC_ALL':'C'})
  require(result.returncode==0);return result.stdout
 ca_key=directory/'ca.key';ca_cert=directory/'ca.pem'
 cmd('req','-x509','-newkey','rsa:2048','-nodes','-days',days,'-subj','/CN=tradeastra-split-local-ca','-addext','basicConstraints=critical,CA:TRUE','-keyout',ca_key,'-out',ca_cert)
 ext=directory/'leaf.ext';ext.write_text('basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth,clientAuth\n')
 leaf={}
 for i,role in enumerate(('kernel','api'),start=1):
  key=directory/(role+'.key');csr=directory/(role+'.csr');crt=directory/(role+'.pem')
  cmd('req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=tradeastra-split-'+role,'-keyout',key,'-out',csr)
  cmd('x509','-req','-in',csr,'-CA',ca_cert,'-CAkey',ca_key,'-set_serial',i,'-days',days,'-extfile',ext,'-out',crt)
  leaf[role]={'cert':base64.b64encode(crt.read_bytes()).decode('ascii'),'key':base64.b64encode(key.read_bytes()).decode('ascii'),
   'fingerprint':cmd('x509','-in',crt,'-sha256','-fingerprint','-noout',output=True).decode('ascii').strip().split('=',1)[1]}
 ca=base64.b64encode(ca_cert.read_bytes()).decode('ascii')
 return {role:{'ca':ca,'cert':leaf[role]['cert'],'key':leaf[role]['key'],'peerCert':leaf[other]['cert'],
  'ownFingerprint256':leaf[role]['fingerprint'],'peerFingerprint256':leaf[other]['fingerprint']} for role,other in (('kernel','api'),('api','kernel'))}

def measure_source(v,setup):
 root_dir(SOURCE,0o700);require({p.name for p in SOURCE.iterdir()}=={'release.tgz',v['release']})
 require(stat.S_IMODE((SOURCE/'release.tgz').lstat().st_mode)==0o400 and hash_file(SOURCE/'release.tgz',300*1024**2)==v['archiveDigest'])
 release=SOURCE/v['release'];root_dir(release);closure=release/'deploy/gcp/kernel-closure.mjs'
 require(hash_file(closure,2*1024**2)==v['helpers']['kernel-closure.mjs'] and hash_file(NODE,256*1024**2)==v['nodeDigest'])
 require(hash_file(release/'dist/runtime/installedSplitService.js',2*1024**2)==v['entrypointDigest'] and
  hash_file(release/'dist/runtime/protectedSplitBundlePreparer.js',2*1024**2)==v['builderDigest'])
 code='import {measureKernelArtifact} from '+json.dumps(str(closure))+';console.log(JSON.stringify(measureKernelArtifact(process.argv[1],process.argv[2],0)));'
 result=subprocess.run([str(NODE),'--max-old-space-size=128','--input-type=module','-e',code,str(release),v['release']],cwd='/',env={'PATH':'/usr/bin:/bin'},stdin=subprocess.DEVNULL,capture_output=True,timeout=90)
 require(result.returncode==0 and result.stderr==b'' and 0<len(result.stdout)<=2048)
 measured=json.loads(result.stdout);require(exact(measured,('format','release','digest','entries','bytes')) and measured['format']=='tradeastra-kernel-full-artifact-v1' and
  measured['release']==v['release'] and measured['digest']==v['artifactDigest'] and type(measured['entries']) is int and measured['entries']>0 and type(measured['bytes']) is int and measured['bytes']>0)
 require(hash_file(closure,2*1024**2)==v['helpers']['kernel-closure.mjs'] and hash_file(SOURCE/'release.tgz',300*1024**2)==v['archiveDigest'])
 helpers={name:root_bytes(release/'deploy/gcp'/name,2*1024**2) for name in (*setup.HELPERS,'installed-root-control-service.py')}
 require(all(digest(helpers[k])==v['helpers'][k] for k in setup.HELPERS) and digest(helpers['installed-root-control-service.py'])==v['supervisorDigest'])
 dispatcher=root_bytes(release/'deploy/gcp/installed-split-dispatcher.py',2*1024**2);require(digest(dispatcher)==v['dispatcherDigest'])
 policy=load_root('verified_prepare_unit_policy',release/'deploy/gcp/staged-split-unit-fragments.py',v['helpers']['staged-split-unit-fragments.py'])
 units={};unit_digests={}
 for slot in setup.SLOTS:
  rendered=policy.render_installed_role_unit(slot,v['release'],v['stopSeconds'][slot]);units[rendered['unit']]=rendered['fragment'].encode();unit_digests[slot]=rendered['fragmentDigest']
 supervisor=policy.render_installed_root_supervisor();units[supervisor['unit']]=supervisor['fragment'].encode()
 artifact={'release':v['release'],'artifactDigest':v['artifactDigest'],'nodeDigest':v['nodeDigest'],'entrypointDigest':v['entrypointDigest'],
  'supervisorFragmentDigest':supervisor['fragmentDigest'],'unitFragments':unit_digests,'stopSeconds':v['stopSeconds'],
  'closureHelperDigest':v['helpers']['kernel-closure.mjs'],'bootstrapDigest':v['helpers']['installed-split-bootstrap.py'],
  'custodyHelperDigest':v['helpers']['kernel-host-custody.py'],'unitPolicyDigest':v['helpers']['staged-split-unit-fragments.py']}
 return release,helpers,dispatcher,units,artifact,supervisor['approvedCapsCandidate']
def build_local_bundle(release,v,artifact,legacy,peers,directory):
 # Actual secrets are generated only in the separately approved root
 # operation. Input/output are private inherited descriptors; stdout/stderr
 # cannot contain credentials. The pure builder has no standalone CLI.
 builder=release/'dist/runtime/protectedSplitBundlePreparer.js';plan=release/'dist/runtime/stagedSplitRolePlan.js'
 require(hash_file(builder,2*1024**2)==v['builderDigest'])
 code='''import {readFileSync,writeFileSync,fstatSync} from "node:fs";
import {randomBytes} from "node:crypto";
import {buildProtectedSplitBundle} from '''+json.dumps(str(builder))+''';
import {buildStagedSplitRolePlan} from '''+json.dumps(str(plan))+''';
const fd=Number(process.argv[1]),st=fstatSync(fd);
if(!Number.isSafeInteger(fd)||fd<3||fd>1024||!st.isFile()||st.uid!==0||st.gid!==0||(st.mode&0o7777)!==0o600||st.nlink!==1||st.size!==0)process.exit(1);
const i=JSON.parse(readFileSync(0,"utf8")),p=buildStagedSplitRolePlan(i.legacy.paper),token=()=>randomBytes(48).toString("base64url");
i.newCredentials={roleTokens:Object.fromEntries(p.credentials.map(x=>[x.key,token()])),workspaceKey:i.legacy.workspace.keyMode==="legacy_testnet_fallback"?token():null};
const result=buildProtectedSplitBundle(i);writeFileSync(fd,JSON.stringify(result));'''
 path=directory/'bundle-output';fd=os.open(path,os.O_RDWR|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600)
 try:
  payload=wire({'artifact':artifact,'identities':v['identities'],'legacy':legacy,'peers':peers})
  require(len(payload)<=1024*1024)
  result=subprocess.run([str(NODE),'--max-old-space-size=128','--input-type=module','-e',code,str(fd)],cwd=release,env={'PATH':'/usr/bin:/bin'},input=payload,capture_output=True,timeout=60,pass_fds=(fd,))
  require(result.returncode==0 and result.stdout==result.stderr==b'' and hash_file(builder,2*1024**2)==v['builderDigest'])
  s=os.fstat(fd);require(stat.S_ISREG(s.st_mode) and s.st_uid==s.st_gid==0 and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1 and 0<s.st_size<=4*1024**2 and stamp(s)==stamp(path.lstat()))
  os.lseek(fd,0,os.SEEK_SET);raw=os.read(fd,s.st_size+1);require(len(raw)==s.st_size and stamp(s)==stamp(os.fstat(fd))==stamp(path.lstat()))
  return json.loads(raw.decode('utf8'))
 finally:os.close(fd)
def write_prepared_bundle(setup,v,result,helpers,dispatcher,units,artifact,caps,current):
 require(exact(result,('files','roleFiles','roleBundleDigest','kernelSelectorTemplateDigest','rolePlanDigest','loginCount','roleCount')) and
  exact(result['files'],setup.ROLE_FILES) and exact(result['roleFiles'],setup.ROLE_FILES))
 files={k:result['files'][k].encode('ascii') for k in setup.ROLE_FILES}
 require({k:digest(raw) for k,raw in files.items()}==result['roleFiles'] and digest(wire(result['roleFiles']))==result['roleBundleDigest'] and
  result['kernelSelectorTemplateDigest']==result['roleFiles']['kernel.selection-unbound.json'] and hexv(result['rolePlanDigest']) and
  (result['loginCount'],result['roleCount']) in ((14,19),(15,21)))
 # A proposed setup record is inert; the actual separately approved setup
 # file is NEVER generated or published by this preparation procedure.
 proposal={'revision':'b29-protected-split-setup.1','scope':'protected_split_setup.1','release':v['release'],'archiveDigest':v['archiveDigest'],
  'legacyRelease':v['legacyRelease'],'artifactDigest':v['artifactDigest'],'schema':v['schema'],'clusterFingerprint':v['clusterFingerprint'],
  'rolePlanDigest':result['rolePlanDigest'],'roleBundleDigest':result['roleBundleDigest'],'roleFiles':result['roleFiles'],
  'receiverDigest':v['receiverDigest'],'legacyHelperDigest':v['legacyHelperDigest'],'dispatcherDigest':v['dispatcherDigest'],
  'supervisorDigest':v['supervisorDigest'],'supervisorFragmentDigest':artifact['supervisorFragmentDigest'],'setupHelperDigest':v['setupHelperDigest'],
  'roleInstallerDigest':v['roleInstallerDigest'],'approvedCaps':caps,'helpers':v['helpers'],'kernelSelectorTemplateDigest':result['kernelSelectorTemplateDigest'],
  'identities':v['identities'],'legacyExit':v['legacyExit'],'unitFragments':artifact['unitFragments']}
 # Validate the exact template bindings, without manufacturing a setup
 # approval/operational nonce. Independent operator issues them later.
 setup.validate_templates(proposal,files);current();require(absent(BUNDLE))
 setup.fixed_mkdir(BUNDLE,0,0,0o700)
 for name in ('roles','helpers','units'):current();setup.fixed_mkdir(BUNDLE/name,0,0,0o700)
 for name,raw in files.items():current();setup.fixed_write(BUNDLE/'roles'/name,raw,0o400)
 for name,raw in helpers.items():current();setup.fixed_write(BUNDLE/'helpers'/name,raw,0o400)
 for name,raw in units.items():current();setup.fixed_write(BUNDLE/'units'/name,raw,0o400)
 current();setup.fixed_write(BUNDLE/'installed-split-dispatcher.py',dispatcher,0o400)
 require(all(root_bytes(BUNDLE/'roles'/k,262144,0o400)==raw for k,raw in files.items()) and
  all(root_bytes(BUNDLE/'helpers'/k,2*1024**2,0o400)==raw for k,raw in helpers.items()) and
  all(root_bytes(BUNDLE/'units'/k,8192,0o400)==raw for k,raw in units.items()) and root_bytes(BUNDLE/'installed-split-dispatcher.py',2*1024**2,0o400)==dispatcher)
 setup.validate_templates(proposal,{k:root_bytes(BUNDLE/'roles'/k,262144,0o400) for k in setup.ROLE_FILES});current()
 return proposal
def main():
 os.umask(0o077);require(os.getuid()==os.geteuid()==os.getgid()==os.getegid()==0 and Path(__file__).resolve(strict=True)==SELF and len(sys.argv)==2 and hexv(sys.argv[1]))
 root_dir(CD,0o700);raw=root_bytes(APPROVAL,32768,0o400);draft=parse(raw)
 require(digest(raw)==sys.argv[1] and hexv(draft.get('setupHelperDigest')))
 setup=load_root('verified_bundle_setup',SETUP,draft['setupHelperDigest']);v=verify_prepare_approval(raw,setup)
 require(hash_file(SELF,2*1024**2)==v['prepareHelperDigest'] and hash_file(LEGACY,2*1024**2)==v['legacyHelperDigest'] and
  hash_file(RECEIVER,2*1024**2)==v['receiverDigest'] and hash_file(ROLE_INSTALLER,2*1024**2)==v['roleInstallerDigest'])
 legacy=load_root('verified_bundle_legacy',LEGACY,v['legacyHelperDigest']);receiver=load_root('verified_bundle_receiver',RECEIVER,v['receiverDigest'])
 role=load_root('verified_bundle_role_cluster',ROLE_INSTALLER,v['roleInstallerDigest'])
 require(legacy.BASE==BASE and receiver.ROOT==BASE and legacy.RELEASE_LOCK==receiver.RELEASE_LOCK==Path('/run/tradeastra-release.lock') and not absent(legacy.RELEASE_LOCK))
 with legacy.acquire_release_lock() as lock:
  identity=legacy.lock_identity(lock.fileno())
  control=load_root('verified_bundle_release_lock',SOURCE/v['release']/'deploy/gcp/staged-root-control-channel.py',v['helpers']['staged-root-control-channel.py'])
  require(control.RELEASE_LOCK==legacy.RELEASE_LOCK and control.verify_held_flock(lock.fileno(),control.RELEASE_LOCK)==identity)
  def current():
   require(legacy.lock_identity(lock.fileno())==identity and control.verify_held_flock(lock.fileno(),control.RELEASE_LOCK)==identity and root_bytes(APPROVAL,32768,0o400)==raw and
    hash_file(SELF,2*1024**2)==v['prepareHelperDigest'] and hash_file(SETUP,2*1024**2)==v['setupHelperDigest'] and
    hash_file(LEGACY,2*1024**2)==v['legacyHelperDigest'] and hash_file(RECEIVER,2*1024**2)==v['receiverDigest'] and hash_file(ROLE_INSTALLER,2*1024**2)==v['roleInstallerDigest'])
   control.verify_global_receiver_lock(identity,os.getpid());current_window(v);setup.legacy_identity(v)
   require(api_config_provenance()==v['apiConfigProvenanceDigest'])
  current();verify_api_unit_config(legacy);check_absent_setup(setup);require(receiver.legacy_split_absent(BASE));setup.os_identity_preflight(v)
  release,helpers,dispatcher,units,artifact,caps=measure_source(v,setup);current()
  # Exact existing long-lived worker supervisor environment and physical
  # owner are checked without starting/restarting any service.
  old=BASE/v['legacyRelease'];worker=Path('/proc')/str(v['legacyExit']['worker']['pid'])
  legacy.host_environment(worker)
  invocation=legacy.run('systemctl','show','-p','InvocationID','--value',legacy.UNITS[1])
  require(legacy.supervised(worker) and legacy.worker_owner(worker,invocation)==old)
  require(role.verify_current_cluster_fingerprint(legacy,v['clusterFingerprint']) is True)
  legacy_values=project_legacy(verified_api_projection(v['legacyExit']['api']['pid'],v['apiConfigProvenanceDigest']),selected_process_env(v['legacyExit']['child']['pid']),workspace_zero(legacy),legacy_credentials())
  current();setup.os_identity_preflight(v);require(receiver.legacy_split_absent(BASE));check_absent_setup(setup)
  with tempfile.TemporaryDirectory(prefix='b29-owned-prepare-',dir=str(CD)) as scratch:
   directory=Path(scratch);root_dir(directory,0o700);peers=cert_bundle(directory,v['certDays'])
   result=build_local_bundle(release,v,artifact,legacy_values,peers,directory)
   current()
   # Fresh actual same scope/zero rows and exact effective config again
   # immediately before any persistent bundle creation.
   verify_api_unit_config(legacy)
   refreshed=project_legacy(verified_api_projection(v['legacyExit']['api']['pid'],v['apiConfigProvenanceDigest']),selected_process_env(v['legacyExit']['child']['pid']),workspace_zero(legacy),legacy_credentials())
   require(refreshed==legacy_values and role.verify_current_cluster_fingerprint(legacy,v['clusterFingerprint']) is True)
   current();setup.os_identity_preflight(v);check_absent_setup(setup);require(receiver.legacy_split_absent(BASE))
   setup.fixed_write(CLAIM,wire({'revision':'b29-split-prepare-preparing.1','prepareManifestDigest':digest(raw),'prepareApprovalDigest':v['prepareApprovalDigest'],'apiConfigProvenanceDigest':v['apiConfigProvenanceDigest'],'release':v['release'],'archiveDigest':v['archiveDigest'],'artifactDigest':v['artifactDigest']}),0o400)
   proposal=write_prepared_bundle(setup,v,result,helpers,dispatcher,units,artifact,caps,current)
   current();require(absent(SETUP_APPROVAL) and absent(setup.SIGNED_STAGE_RECEIPT) and absent(setup.ROLE_RECEIPT) and absent(setup.FIRST_APPROVAL))
   receipt={'revision':'b29-split-prepare-receipt.1','status':'bundle_prepared_not_authorized','prepareManifestDigest':digest(raw),
    'prepareApprovalDigest':v['prepareApprovalDigest'],'apiConfigProvenanceDigest':v['apiConfigProvenanceDigest'],'setupProposal':proposal,'preparedAtMs':time.time_ns()//1000000}
   setup.fixed_write(RECEIPT,wire(receipt),0o400)
   print('split_bundle_prepared_not_authorized '+digest(wire(receipt)))
if __name__=='__main__':
 try:main()
 except Exception:sys.exit('protected_split_bundle_prepare_unavailable_or_held')
