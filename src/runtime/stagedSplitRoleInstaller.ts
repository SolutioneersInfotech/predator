// Non-runtime, fixture-only staged role installer. The same fixed grant
// plan is qualified against an isolated local PostgreSQL. No production
// entrypoint is registered; the protected signed root installer still needs
// exact target/approval and separate host role-bundle custody qualification.
import {existsSync,readdirSync,realpathSync} from "node:fs";
import {createHash,createHmac,pbkdf2Sync,randomBytes} from "node:crypto";
import type {Client} from "pg";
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
async function tx(db:Client,statements:readonly string[]){
 await db.query("begin");
 try{
  await db.query("set local statement_timeout='5s';set local lock_timeout='250ms'");
  for(const sql of statements)await db.query(sql);
  await db.query("commit");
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
 const {clients,profiles,ownedDataDirectory,legacySecrets}=options;
 require(/^\/tmp\/b29-additive-role-[A-Za-z0-9]+\/data$/.test(ownedDataDirectory)&&realpathSync(ownedDataDirectory)===ownedDataDirectory);
 let phase="preflight";
 try{
  const expected=attestSplitConfiguration(profiles),plan=buildStagedSplitRolePlan(validateSplitPaperProfile(profiles.paper,expected).flags);
  const secrets=plan.credentials.map(slot=>profiles[slot.lane].env[slot.key]);
  require(secrets.every(valid)&&new Set(secrets).size===secrets.length&&Array.isArray(legacySecrets)&&legacySecrets.every(x=>typeof x==="string")&&secrets.every(x=>!legacySecrets.includes(x!)));
  let systemId:string|undefined;
  for(const name of ["ta_paper","ta_backtest"] as const){
   const db=clients[name];
   const check=(await db.query("select current_database() db,current_user username,current_setting('data_directory') directory,system_identifier::text sid from pg_control_system()")).rows[0];
   require(check&&check.db===name&&check.username==="postgres"&&check.directory===ownedDataDirectory&&typeof check.sid==="string"&&(!systemId||check.sid===systemId));systemId=check.sid;
   require((await db.query("select name from b03_admin.migrations order by version desc limit 1")).rows[0]?.name===plan.requiredSchema);
  }
  const paper=clients.ta_paper,oldRoles=(await paper.query("select rolname from pg_roles order by rolname")).rows.map(r=>r.rolname) as string[];
  const before=await Promise.all(Object.values(clients).map(db=>snapshot(db,oldRoles)));
  require((await paper.query("select count(*)::int n from pg_roles where rolname=any($1)",[plan.roles])).rows[0]?.n===0);
  for(const object of plan.newObjects){
   const db=clients[object.database];
   if(object.kind==="function")require((await db.query("select to_regprocedure($1) is null absent",[object.name])).rows[0]?.absent===true);
   else{const [schema,table,name]=object.name.split(".");require((await db.query("select count(*)::int n from pg_policy where polrelid=to_regclass($1) and polname=$2",[schema+"."+table,name])).rows[0]?.n===0);}
  }
  // One transactional cluster/PAPER phase and one BACKTEST grant phase.
  // A failed second phase leaves only exact newly-created NOLOGIN roles;
  // never automatically delete, reuse, retry, or change an existing role.
  phase="paper_grants";await tx(paper,[...plan.clusterCreateNoLogin,...plan.db.ta_paper]);
  phase="backtest_grants";await tx(clients.ta_backtest,plan.db.ta_backtest);
  phase="before_login_legacy_proof";
  require((await paper.query("select count(*)::int n from pg_roles where rolname=any($1) and not rolcanlogin",[plan.roles])).rows[0]?.n===plan.roles.length);
  require(JSON.stringify(await Promise.all(Object.values(clients).map(db=>snapshot(db,oldRoles))))===JSON.stringify(before));
  phase="new_login_enable";
  await tx(paper,plan.credentials.map((slot,i)=>"alter role "+slot.role+" login password '"+verifier(secrets[i]!)+"'"));
  phase="after_login_legacy_proof";
  require(JSON.stringify(await Promise.all(Object.values(clients).map(db=>snapshot(db,oldRoles))))===JSON.stringify(before));
  require((await paper.query("select count(*)::int n from pg_roles where rolname=any($1) and rolcanlogin",[plan.roles])).rows[0]?.n===plan.credentials.length);
  return Object.freeze({status:"owned_fixture_rehearsed",activation:"FORBIDDEN",loginCount:plan.credentials.length,roleCount:plan.roles.length});
 }catch{throw Error("Owned split role installation failed at "+phase);}
}
