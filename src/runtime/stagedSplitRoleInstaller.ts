// Non-runtime, fixture-only staged role installer. The same fixed grant
// plan is qualified against an isolated local PostgreSQL. No production
// entrypoint is registered; the protected signed root installer still needs
// exact target/approval and separate host role-bundle custody qualification.
import {existsSync,readdirSync,realpathSync,readFileSync,lstatSync,statSync,fstatSync,readlinkSync,openSync,closeSync,writeSync,constants} from "node:fs";
import {createHash,createHmac,pbkdf2Sync,randomBytes} from "node:crypto";
import {Client} from "pg";
import {pathToFileURL} from "node:url";
import {parentStarttime,exclusiveInheritedLockEvidence} from "./protectedRoleInstallAuthority.js";
import {dirname} from "node:path";
import {bindProtectedSplitRoleInstall,canonicalSplitSetup,protectedSplitClusterFingerprint} from "./protectedSplitRoleInstallPlan.js";
import {attestSplitConfiguration,validateSplitPaperProfile} from "./splitConfigAttestation.js";
import {buildStagedSplitRolePlan} from "./stagedSplitRolePlan.js";
const unavailable=()=>Error("Owned split role installation unavailable");
const require=(v:unknown)=>{if(!v)throw unavailable();};
type Profile=Readonly<{uid:number;env:NodeJS.ProcessEnv}>;
type Profiles=Readonly<{kernel:Profile;api:Profile;paper:Profile}>;
type Clients=Readonly<{ta_paper:Client;ta_backtest:Client}>;
const valid=(s:unknown):s is string=>typeof s==="string"&&/^[A-Za-z0-9_-]{32,256}$/.test(s);
// Same SCRAM-SHA-256 verifier construction as reviewed db/scripts/admin.mjs.
// Never send raw passwords as SQL or print the resulting verifier.
function verifier(secret:string){
 const salt=randomBytes(16),salted=pbkdf2Sync(secret,salt,4096,32,"sha256");
 const derive=(label:string)=>createHmac("sha256",salted).update(label).digest();
 const stored=createHash("sha256").update(derive("Client Key")).digest("base64");
 return "SCRAM-SHA-256$4096:"+salt.toString("base64")+"$"+stored+":"+derive("Server Key").toString("base64");
}
async function tx(db:Client,statements:readonly string[],check=()=>{}){
 check();
 await db.query("begin");
 try{
  await db.query("set local statement_timeout='5s';set local lock_timeout='250ms'");
  for(const sql of statements){check();await db.query(sql);}
  check();await db.query("commit");
 }catch{await db.query("rollback").catch(()=>{});throw unavailable();}
}
// Compare existing roles and ACLs without emitting any password/verifier or
// catalog evidence. New role grants are excluded; old privileges, owner and
// policy definitions must remain byte-for-byte unchanged.
async function snapshot(db:Client,oldRoles:string[]){
 const a=(await db.query("select oid,rolname,rolsuper,rolinherit,rolcreaterole,rolcreatedb,rolcanlogin,rolreplication,rolbypassrls,rolconnlimit,rolvaliduntil,rolpassword from pg_authid where rolname=any($1) order by rolname",[oldRoles])).rows;
 const b=(await db.query(`with o as (
 select 'schema' k,n.oid,n.nspowner owner,coalesce(n.nspacl,acldefault('n',n.nspowner)) acl from pg_namespace n where n.nspname in ('ta','ta_testnet')
 union all select 'relation',c.oid,c.relowner,coalesce(c.relacl,acldefault(case when c.relkind='S' then 's'::"char" else 'r'::"char" end,c.relowner)) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('ta','ta_testnet') and c.relkind in ('r','v','m','p','f','S')
 union all select 'function',p.oid,p.proowner,coalesce(p.proacl,acldefault('f',p.proowner)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('ta','ta_testnet')
 union all select 'database',d.oid,d.datdba,coalesce(d.datacl,acldefault('d',d.datdba)) from pg_database d where d.datname=current_database())
 select o.k,o.oid::text,o.owner::text,x.grantor::text,x.grantee::text,x.privilege_type,x.is_grantable from o cross join lateral aclexplode(o.acl) x
 where x.grantee=0 or x.grantee in(select oid from pg_roles where rolname=any($1))
 order by 1,2,3,4,5,6,7`,[oldRoles])).rows;
 const c=(await db.query(`select a.attrelid::text,a.attnum,x.grantor::text,x.grantee::text,x.privilege_type,x.is_grantable from pg_attribute a
 join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace cross join lateral aclexplode(a.attacl) x
 where n.nspname in ('ta','ta_testnet') and (x.grantee=0 or x.grantee in(select oid from pg_roles where rolname=any($1))) order by 1,2,3,4,5,6`,[oldRoles])).rows;
 const d=(await db.query(`select p.polrelid::text,p.polname,p.polcmd,p.polpermissive,p.polroles::text,pg_get_expr(p.polqual,p.polrelid) qual,pg_get_expr(p.polwithcheck,p.polrelid) withcheck
 from pg_policy p join pg_class c on c.oid=p.polrelid join pg_namespace n on n.oid=c.relnamespace
 where n.nspname in ('ta','ta_testnet') and (0=any(p.polroles) or exists(select from pg_roles r where r.rolname=any($1) and r.oid=any(p.polroles))) order by 1,2`,[oldRoles])).rows;
 const e=(await db.query(`select m.roleid::text,m.member::text,m.grantor::text,m.admin_option,m.inherit_option,m.set_option from pg_auth_members m
 where m.roleid in(select oid from pg_roles where rolname=any($1)) or m.member in(select oid from pg_roles where rolname=any($1))
 order by 1,2,3,4,5,6`,[oldRoles])).rows;
 const f=(await db.query(`select setdatabase::text,setrole::text,setconfig from pg_db_role_setting where setrole=0 or setrole in(select oid from pg_roles where rolname=any($1)) order by 1,2`,[oldRoles])).rows;
 return [a,b,c,d,e,f];
}
export async function installOwnedSplitRolePlan(options:Readonly<{clients:Clients;profiles:Profiles;ownedDataDirectory:string;legacySecrets:readonly string[]}>){
 // Deliberate fixture boundary; do not bypass to install real roles.
 require(process.env.B29_PG_ROLE_DISPOSABLE==="1"&&existsSync("/.dockerenv")&&typeof process.getuid==="function"&&process.getuid()!==0&&
   readdirSync("/sys/class/net").sort().join(",")==="lo");
 const {ownedDataDirectory}=options;
 require(/^\/tmp\/b29-additive-role-[A-Za-z0-9]+\/data$/.test(ownedDataDirectory)&&realpathSync(ownedDataDirectory)===ownedDataDirectory);
 return executeFixedRolePlan(options,{kind:"owned-fixture",directory:ownedDataDirectory,apply:true});
}
// Fixed transactional primitive, private to this module; production callers
// are not registered until the separate protected wrapper is completed.
type FixedRoleOptions=Readonly<{clients:Clients;profiles:Profiles;legacySecrets:readonly string[]}>;
type Target=Readonly<{kind:"owned-fixture";directory:string;apply:true}|{kind:"protected";clusterFingerprint:string;expiresAtMs:number;authority:()=>void;apply:boolean}>;
async function executeFixedRolePlan(options:FixedRoleOptions,target:Target){
 let phase="preflight";
 const {clients,profiles,legacySecrets}=options;
 const stillApproved=()=>{if(target.kind==="protected"){require(Number.isSafeInteger(target.expiresAtMs)&&Date.now()<target.expiresAtMs);target.authority();}};
 try{
  stillApproved();
  const expected=attestSplitConfiguration(profiles),plan=buildStagedSplitRolePlan(validateSplitPaperProfile(profiles.paper,expected).flags);
  const secrets=plan.credentials.map(slot=>profiles[slot.lane].env[slot.key]);
  require(secrets.every(valid)&&new Set(secrets).size===secrets.length&&Array.isArray(legacySecrets)&&legacySecrets.every(x=>typeof x==="string")&&secrets.every(x=>!legacySecrets.includes(x!)));
  let systemId:string|undefined;const ledgers=Object.create(null) as Record<"ta_paper"|"ta_backtest",{version:number;name:string;digest:string}[]>;
  for(const name of ["ta_paper","ta_backtest"] as const){
   const db=clients[name];
   const check=(await db.query("select current_database() db,current_user username,current_setting('data_directory') directory,system_identifier::text sid from pg_control_system()")).rows[0];
   require(check&&check.db===name&&(target.kind==="owned-fixture"?check.username==="postgres"&&check.directory===target.directory:check.username==="tradeastra_admin"&&typeof check.directory==="string"&&check.directory.startsWith("/"))&&typeof check.sid==="string"&&(!systemId||check.sid===systemId));systemId=check.sid;
   ledgers[name]=(await db.query("select version,name,digest from b03_admin.migrations order by version")).rows;
   require(ledgers[name].at(-1)?.name===plan.requiredSchema);
  }
  if(target.kind==="protected")require(systemId&&protectedSplitClusterFingerprint(systemId,{ta_paper:ledgers.ta_paper,ta_backtest:ledgers.ta_backtest})===target.clusterFingerprint);
  const paper=clients.ta_paper,oldRoles=(await paper.query("select rolname from pg_roles order by rolname")).rows.map(r=>r.rolname) as string[];
  const before=await Promise.all(Object.values(clients).map(db=>snapshot(db,oldRoles)));
  require((await paper.query("select count(*)::int n from pg_roles where rolname=any($1)",[plan.roles])).rows[0]?.n===0);
  for(const object of plan.newObjects){
   const db=clients[object.database];
   if(object.kind==="function")require((await db.query("select to_regprocedure($1) is null absent",[object.name])).rows[0]?.absent===true);
   else{const [schema,table,name]=object.name.split(".");require((await db.query("select count(*)::int n from pg_policy where polrelid=to_regclass($1) and polname=$2",[schema+"."+table,name])).rows[0]?.n===0);}
  }
  if(!target.apply)return Object.freeze({status:"protected_preflight_only",activation:"FORBIDDEN",loginCount:plan.credentials.length,roleCount:plan.roles.length});
  // One transactional cluster/PAPER phase and one BACKTEST grant phase.
  // A failed second phase leaves only exact newly-created NOLOGIN roles;
  // never automatically delete, reuse, retry, or change an existing role.
  phase="paper_grants";await tx(paper,[...plan.clusterCreateNoLogin,...plan.db.ta_paper],stillApproved);
  phase="backtest_grants";await tx(clients.ta_backtest,plan.db.ta_backtest,stillApproved);
  phase="before_login_legacy_proof";
  require((await paper.query("select count(*)::int n from pg_roles where rolname=any($1) and not rolcanlogin",[plan.roles])).rows[0]?.n===plan.roles.length);
  require(JSON.stringify(await Promise.all(Object.values(clients).map(db=>snapshot(db,oldRoles))))===JSON.stringify(before));
  phase="new_login_enable";
  await tx(paper,plan.credentials.map((slot,i)=>"alter role "+slot.role+" login password '"+verifier(secrets[i]!)+"'"),stillApproved);
  phase="after_login_legacy_proof";
  require(JSON.stringify(await Promise.all(Object.values(clients).map(db=>snapshot(db,oldRoles))))===JSON.stringify(before));
  require((await paper.query("select count(*)::int n from pg_roles where rolname=any($1) and rolcanlogin",[plan.roles])).rows[0]?.n===plan.credentials.length);
  return Object.freeze({status:target.kind==="owned-fixture"?"owned_fixture_rehearsed":"protected_roles_installed_not_activated",activation:"FORBIDDEN",loginCount:plan.credentials.length,roleCount:plan.roles.length});
 }catch{throw Error("Owned split role installation failed at "+phase);}
}

// Root-only fixed CLI invoked by the independently protected installer, never
// from the application/service runtime. The parent owns and checks the actual
// release flock, approval custody and immutable artifact before spawning Node.
// No standalone mutable env or externally supplied SQL is accepted.
const setupRoot="/var/lib/tradeastra-cd",approvalPath=setupRoot+"/split-setup.approval.json",signedStagePath=setupRoot+"/split-signed-stage.receipt.json",claimPath=setupRoot+"/split-role-install.claim.json";
function protectedBytes(path:string,limit:number,mode:number){
 for(let dir=dirname(path);;dir=dirname(dir)){const st=lstatSync(dir);require(st.isDirectory()&&st.uid===0&&!(st.mode&0o7022)&&realpathSync(dir)===dir);if(dir===dirname(dir))break;}
 const s=lstatSync(path,{bigint:true});require(realpathSync(path)===path&&s.isFile()&&s.uid===0n&&s.gid===0n&&(s.mode&0o7777n)===BigInt(mode)&&s.nlink===1n&&s.size>0&&s.size<=limit);
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{const m=fstatSync(fd,{bigint:true});require(m.dev===s.dev&&m.ino===s.ino&&m.mtimeNs===s.mtimeNs&&m.ctimeNs===s.ctimeNs);const bytes=readFileSync(fd);const n=lstatSync(path,{bigint:true});require(BigInt(bytes.length)===s.size&&n.dev===s.dev&&n.ino===s.ino&&n.mtimeNs===s.mtimeNs&&n.ctimeNs===s.ctimeNs);return bytes;}finally{closeSync(fd);}
}
async function protectedMain(){
 const [,,action,approvalDigest,stageDigest,fdRaw,receiptFdRaw,...extra]=process.argv;
 require(process.platform==="linux"&&process.getuid?.()===0&&process.geteuid?.()===0&&process.getgid?.()===0&&process.getegid?.()===0&&Object.keys(process.env).every(k=>k==="PATH")&&process.env.PATH==="/usr/bin:/bin"&&extra.length===0&&(action==="inspect"||action==="apply")&&typeof approvalDigest==="string"&&/^[a-f0-9]{64}$/.test(approvalDigest)&&typeof stageDigest==="string"&&/^[a-f0-9]{64}$/.test(stageDigest)&&typeof fdRaw==="string"&&/^[1-9][0-9]{0,3}$/.test(fdRaw)&&typeof receiptFdRaw==="string"&&/^[1-9][0-9]{0,3}$/.test(receiptFdRaw));
 const fd=Number(fdRaw),receiptFd=Number(receiptFdRaw),lock="/run/tradeastra-release.lock",ls=lstatSync(lock,{bigint:true}),held=fstatSync(fd,{bigint:true});
 require(fd>=3&&fd<=1024&&readlinkSync("/proc/self/fd/"+fd)===lock&&ls.dev===held.dev&&ls.ino===held.ino&&ls.uid===0n&&ls.gid===0n&&(ls.mode&0o7777n)===0o600n&&ls.nlink===1n&&ls.isFile());
 const receiptInfo=fstatSync(receiptFd),receiptFlags=readFileSync("/proc/self/fdinfo/"+receiptFd,"utf8").match(/^flags:\s+([0-7]+)$/m);require(receiptFd>=3&&receiptFd<=1024&&receiptFd!==fd&&receiptInfo.isFIFO()&&receiptFlags!==null&&(parseInt(receiptFlags[1]!,8)&3)===1);
 const parentPid=process.ppid,parentProc="/proc/"+parentPid,started=parentStarttime(readFileSync(parentProc+"/stat","utf8"));
 const parent=readFileSync(parentProc+"/cmdline","utf8").split("\0");require(parent.includes("/usr/local/libexec/tradeastra-split-role-install")&&(parent.includes(action)||(action==="inspect"&&parent.includes("apply")))&&parent.includes(approvalDigest));
 const stageRaw=protectedBytes(signedStagePath,65536,0o400),stage=JSON.parse(stageRaw.toString("utf8"));require(canonicalSplitSetup(stage)===stageRaw.toString("utf8")&&createHash("sha256").update(stageRaw).digest("hex")===stageDigest&&stage.revision==="b29-split-signed-stage-receipt.1"&&stage.status==="signed_staged_not_activated"&&stage.setupManifestDigest===approvalDigest&&typeof stage.approvalDigest==="string"&&/^[a-f0-9]{64}$/.test(stage.approvalDigest)&&typeof stage.signedProofDigest==="string"&&/^[a-f0-9]{64}$/.test(stage.signedProofDigest));
 const signedProofPath=setupRoot+"/"+stage.approvalDigest;
 const claimBytes=action==="apply"?protectedBytes(claimPath,4096,0o400):null;
 const authority=()=>{
  require(process.ppid===parentPid&&parentStarttime(readFileSync(parentProc+"/stat","utf8"))===started&&readFileSync(parentProc+"/cmdline","utf8").split("\0").join("\0")===parent.join("\0"));
  const named=lstatSync(lock,{bigint:true}),child=fstatSync(fd,{bigint:true}),other=statSync(parentProc+"/fd/"+fd,{bigint:true});
  require([named,child,other].every(x=>x.dev===ls.dev&&x.ino===ls.ino&&x.uid===0n&&x.gid===0n&&x.nlink===1n&&(x.mode&0o7777n)===0o600n&&x.isFile()));
  require(readlinkSync(parentProc+"/fd/"+fd)===lock&&readlinkSync("/proc/self/fd/"+fd)===lock);
  const own=exclusiveInheritedLockEvidence(readFileSync("/proc/self/fdinfo/"+fd,"utf8"),parentPid,ls.ino),heldByParent=exclusiveInheritedLockEvidence(readFileSync(parentProc+"/fdinfo/"+fd,"utf8"),parentPid,ls.ino);require(own===heldByParent);
  require(createHash("sha256").update(protectedBytes(approvalPath,65536,0o400)).digest("hex")===approvalDigest&&createHash("sha256").update(protectedBytes(signedStagePath,65536,0o400)).digest("hex")===stageDigest&&createHash("sha256").update(protectedBytes(signedProofPath,4096,0o600)).digest("hex")===stage.signedProofDigest&&(!claimBytes||protectedBytes(claimPath,4096,0o400).equals(claimBytes))&&process.ppid===parentPid&&parentStarttime(readFileSync(parentProc+"/stat","utf8"))===started);
 };authority();
 const raw=protectedBytes(approvalPath,65536,0o400),a=JSON.parse(raw.toString("utf8"));require(canonicalSplitSetup(a)===raw.toString("utf8")&&createHash("sha256").update(raw).digest("hex")===approvalDigest);
 const release="/opt/tradeastra/"+a.release;require(/^[a-f0-9]{40}$/.test(a.release)&&process.cwd()===release&&process.argv[1]===release+"/dist/runtime/stagedSplitRoleInstaller.js"&&realpathSync(release)===release);
 if(action==="apply")require(claimBytes?.toString("utf8")===canonicalSplitSetup({revision:"b29-split-role-install-claim.1",setupManifestDigest:approvalDigest,setupApprovalDigest:a.setupApprovalDigest,signedStageReceiptDigest:stageDigest}));
 const directory=setupRoot+"/split-setup.bundle/roles",files=Object.fromEntries(readdirSync(directory).sort().map(name=>[name,protectedBytes(directory+"/"+name,262144,0o400)]));
 const profiles=Object.fromEntries(["kernel","api","paper"].map(role=>[role,JSON.parse(files[role+".preflight.json"]!.toString("utf8")).profile])) as Profiles;
 // Read only the existing deploy/role secrets locally; no environment or
 // process args contain credentials. This never logs plaintext or verifiers.
 const adminRaw=protectedBytes("/etc/tradeastra/deploy-password",4096,0o600).toString("utf8").replace(/\n$/,""),legacyFile=protectedBytes("/etc/tradeastra/roles.env",65536,0o600).toString("utf8");
 require(adminRaw.length>=24&&!/[\r\n\0]/.test(adminRaw));const legacySecrets=[adminRaw,...legacyFile.split("\n").filter(x=>/^[A-Z_][A-Z0-9_]*=/.test(x)).map(x=>x.slice(x.indexOf("=")+1))];
 const common={host:"127.0.0.1",port:5432,user:"tradeastra_admin",password:adminRaw,ssl:false,connectionTimeoutMillis:5000,statement_timeout:5000,query_timeout:6000,options:action==="inspect"?"-c default_transaction_read_only=on":"-c lock_timeout=250ms"};
 const clients={ta_paper:new Client({...common,database:"ta_paper"}),ta_backtest:new Client({...common,database:"ta_backtest"})};
 try{
  await clients.ta_paper.connect();await clients.ta_backtest.connect();let systemId:string|undefined;const ledgers={} as Record<"ta_paper"|"ta_backtest",{version:number;name:string;digest:string}[]>;
  for(const name of ["ta_paper","ta_backtest"] as const){const db=clients[name],v=(await db.query("select current_database() db,current_user username,system_identifier::text sid from pg_control_system()")).rows[0];require(v?.db===name&&v.username==="tradeastra_admin"&&typeof v.sid==="string"&&(!systemId||systemId===v.sid));systemId=v.sid;ledgers[name]=(await db.query("select version,name,digest from b03_admin.migrations order by version")).rows;}
  require(systemId);const clusterFingerprint=protectedSplitClusterFingerprint(systemId!,{ta_paper:ledgers.ta_paper,ta_backtest:ledgers.ta_backtest});
  const binding=bindProtectedSplitRoleInstall(a,files,clusterFingerprint,Date.now());
  const result=await executeFixedRolePlan({clients,profiles,legacySecrets},{kind:"protected",clusterFingerprint,expiresAtMs:a.expiresAtMs,authority,apply:action==="apply"});
  authority();require(result.loginCount===binding.loginCount&&result.roleCount===binding.roleCount);
  // Parent validates exact sanitized receipt and publishes only after success.
  const receipt=Buffer.from(canonicalSplitSetup({revision:"b29-split-role-install-receipt.1",status:action==="apply"?"installed_not_activated":"protected_preflight_only",setupApprovalDigest:binding.setupApprovalDigest,setupManifestDigest:binding.setupManifestDigest,signedStageReceiptDigest:stageDigest,release:binding.release,schema:binding.schema,clusterFingerprint:binding.clusterFingerprint,rolePlanDigest:binding.rolePlanDigest,roleBundleDigest:binding.roleBundleDigest,loginCount:binding.loginCount,roleCount:binding.roleCount,installedAtMs:Date.now()}),"utf8");require(receipt.length<4096&&writeSync(receiptFd,receipt)===receipt.length);closeSync(receiptFd);
 }finally{await Promise.allSettled(Object.values(clients).map(c=>c.end()));}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)protectedMain().catch(()=>{console.error("protected_split_role_install_unavailable");process.exitCode=1;});
