// Staged API-owned identity/session ports. Existing exact session lifecycle
// and directory semantics, but fixed separate roles without B04/B15/B10
// password aliasing, TESTNET vault access or production route registration.
import {Pool,type PoolConfig} from "pg";
import {createSessionAuthorityFromPools,type Session,type SessionScope} from "../session/authority.js";
import {identityDirectoryFromPools} from "./directory.js";
import {applyProfiles,mergeBindings,permissionsForIdentity} from "./config.js";
type Mode="PAPER"|"BACKTEST";
type Lane="paperIdentity"|"backtestIdentity"|"paperOnboarding"|"backtestOnboarding";
const identityFunctions=["ta.identity_memberships(text,text)","ta.identity_accounts(text,text,uuid)","ta.identity_capabilities(text,text,uuid,uuid)"];
const onboardingFunctions=["ta.onboard_identity(text,text,jsonb,boolean)","ta.workspace_activate(jsonb)"];
const spec=(database:string,role:string,key:string,functions:string[],sessionTable=false)=>Object.freeze({database,role,key,functions:Object.freeze(functions),sessionTable});
export const stagedApiIdentityRoles=Object.freeze({
 paperIdentity:spec("ta_paper","ta_paper_api_identity","TA_API_PAPER_IDENTITY_PASSWORD",[
   ...identityFunctions,"ta.runtime_identity_fence(uuid,uuid,text,text)","ta.runtime_bindings(text,text,uuid,uuid)",
   "ta.workspace_memberships(text,text,uuid,uuid)","ta.workspace_profile_grants(uuid,uuid)","ta.identity_workspace_labels(text,text)"],true),
 backtestIdentity:spec("ta_backtest","ta_backtest_api_identity","TA_API_BACKTEST_IDENTITY_PASSWORD",[...identityFunctions.filter(x=>!x.includes("identity_memberships"))]),
 paperOnboarding:spec("ta_paper","ta_paper_api_onboarding","TA_API_PAPER_ONBOARDING_PASSWORD",[
   ...onboardingFunctions,"ta.workspace_control(uuid,uuid,text,jsonb)","ta.workspace_profile_control(uuid,uuid,text,jsonb)",
   "ta.self_display_name(uuid,uuid,boolean,text)","ta.workspace_rename(uuid,uuid,text)"]),
 backtestOnboarding:spec("ta_backtest","ta_backtest_api_onboarding","TA_API_BACKTEST_ONBOARDING_PASSWORD",[...onboardingFunctions])
});
const names=Object.keys(stagedApiIdentityRoles) as Lane[];
const lane=(mode:Mode,onboard:boolean):Lane=>mode==="PAPER"?(onboard?"paperOnboarding":"paperIdentity"):(onboard?"backtestOnboarding":"backtestIdentity");
const unavailable=()=>Error("Dedicated API identity unavailable");
// Existing provisioned definer functions retain their reviewed security
// boundary. The staged LOGIN has only the exact listed direct EXECUTE
// grants. A direct B04/B15 role membership, schema CREATE, unrelated
// table or function grant, foreign DB CONNECT or grant option fails closed.
const readySql=`
with role as (select oid,rolname from pg_roles where rolname=$1),
 expected as (select to_regprocedure(x) oid from unnest($3::text[]) x),
 session_table as (select c.oid from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='ta' and c.relname='web_session')
select current_user=$1 and session_user=$1 and current_database()=$2 and
 exists(select from pg_roles r where r.rolname=$1 and r.rolcanlogin and not r.rolsuper and not r.rolbypassrls
 and not r.rolcreatedb and not r.rolcreaterole and not r.rolinherit and not r.rolreplication)
 and not exists(select from pg_auth_members a join role r on (r.oid=a.member or r.oid=a.roleid))
 and has_database_privilege($1,$2,'CONNECT')
 and not exists(select from role r cross join pg_database d where d.datallowconn and
   ((d.datname<>$2 and has_database_privilege(r.oid,d.oid,'CONNECT')) or has_database_privilege(r.oid,d.oid,'CREATE,TEMPORARY')))
 and has_schema_privilege($1,'ta','USAGE') and not exists(select from role r cross join pg_namespace n
 where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema'
 and (has_schema_privilege(r.oid,n.oid,'CREATE') or (n.nspname not in ('ta','public') and has_schema_privilege(r.oid,n.oid,'USAGE'))))
 and not exists(select from role r join pg_class c on c.relowner=r.oid)
 and not exists(select from role r join pg_namespace n on n.nspowner=r.oid)
 and not exists(select from role r join pg_database d on d.datdba=r.oid)
 and not exists(select from role r join pg_type t on t.typowner=r.oid)
 and not exists(select from role r join pg_proc p on p.proowner=r.oid)
 and not exists(select from role r cross join pg_class c join pg_namespace n on n.oid=c.relnamespace
 where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and
 not ($4::boolean and c.oid=(select oid from session_table)) and
 case when c.relkind='S' then has_sequence_privilege(r.oid,c.oid,'SELECT,UPDATE,USAGE')
 when c.relkind in ('r','p','v','m','f') then has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 or has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') else false end)
 and (not $4::boolean or exists(select from session_table s where
   has_table_privilege($1,s.oid,'SELECT') and has_table_privilege($1,s.oid,'INSERT')
   and has_table_privilege($1,s.oid,'UPDATE') and has_table_privilege($1,s.oid,'DELETE')
   and not has_table_privilege($1,s.oid,'TRUNCATE,REFERENCES,TRIGGER') and not has_any_column_privilege($1,s.oid,'REFERENCES')
   and exists(select from pg_class c where c.oid=s.oid and not c.relrowsecurity and not c.relforcerowsecurity)
   and (select array_agg(a.attname::text order by a.attname) from pg_attribute a where a.attrelid=s.oid and a.attnum>0 and not a.attisdropped)=
     array['expires_at','idle_until','issuer','revision','subject','tenant_id','token_hash','user_id']::text[]))
 and not exists(select from role r cross join pg_attribute a cross join lateral aclexplode(a.attacl) x where x.grantee=r.oid)
 and not exists(select from role r cross join pg_class c cross join lateral aclexplode(c.relacl) x
 where x.grantee=r.oid and (x.is_grantable or not ($4::boolean and c.oid=(select oid from session_table) and x.privilege_type in ('SELECT','INSERT','UPDATE','DELETE'))))
 and not exists(select from expected e where e.oid is null or not has_function_privilege($1,e.oid,'EXECUTE'))
 and (select count(*) from expected e join pg_proc p on p.oid=e.oid cross join lateral aclexplode(p.proacl) x join role r on r.oid=x.grantee
 where p.prosecdef and x.privilege_type='EXECUTE' and not x.is_grantable)=cardinality($3::text[])
 and not exists(select from role r cross join pg_proc p cross join lateral aclexplode(p.proacl) x where x.grantee=r.oid and
 (x.is_grantable or not exists(select from expected e where e.oid=p.oid)))
 and not exists(select from role r cross join pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and has_schema_privilege(r.oid,n.oid,'USAGE') and has_function_privilege(r.oid,p.oid,'EXECUTE')
 and not exists(select from expected e where e.oid=p.oid)
 and not (n.nspname='ta' and ((p.proname='intelligence_step' and p.proargtypes='25'::oidvector)
 or (p.proname in ('intelligence_grant_guard','linear_journal_boundary','onchain_spot_quality_guard','onchain_spot_grant_guard') and p.pronargs=0))))
 and not exists(select from role r cross join pg_namespace c cross join lateral aclexplode(c.nspacl) x where x.grantee=r.oid and x.is_grantable)
 and not exists(select from role r cross join pg_database c cross join lateral aclexplode(c.datacl) x where x.grantee=r.oid and x.is_grantable)
 and not exists(select from role r cross join pg_default_acl d cross join lateral aclexplode(d.defaclacl) a where a.grantee=r.oid or d.defaclrole=r.oid)
 as ready`;
type MakePool=(options:PoolConfig)=>Pool;
function configuration(env:NodeJS.ProcessEnv){
 const port=env.B03_PORT;
 if(env.B03_HOST!=="127.0.0.1"||env.TA_IDENTITY_STORE!=="database"||!port||!/^[1-9][0-9]{0,4}$/.test(port)||Number(port)>65535||
   Object.keys(env).some(k=>/^B(?:04|10|15)_/.test(k)||/^TA_TESTNET_/.test(k)))throw Error("Dedicated API identity configuration required");
 const secrets=new Set<string>(),result={} as Record<Lane,PoolConfig>;
 for(const name of names){
   const s=stagedApiIdentityRoles[name],password=env[s.key];
   if(!password||!/^[A-Za-z0-9_-]{32,256}$/.test(password)||secrets.has(password)||
      Object.entries(env).some(([k,v])=>k!==s.key&&v===password&&/(?:PASSWORD|SECRET|SECRET_KEY|TOKEN|API_KEY)$/.test(k)))
      throw Error("Dedicated API identity configuration required");
   secrets.add(password);
   result[name]={host:"127.0.0.1",port:Number(port),database:s.database,user:s.role,password,ssl:false,
     connectionTimeoutMillis:3000,query_timeout:5000,options:"-c search_path=pg_catalog -c statement_timeout=5s"};
 }
 return result;
}
export async function createStagedApiIdentityPorts(env:NodeJS.ProcessEnv,make:MakePool=o=>new Pool(o)){
 const configs=configuration(env),probes={} as Record<Lane,Pool>,pools=new Set<Pool>();
 let closed=false,closing:Promise<void>|undefined;
 const open=(name:Lane,max:number)=>{
   if(closed)throw unavailable();
   const pool=make({...configs[name],max});pools.add(pool);pool.on("error",()=>{});return pool;
 };
 const verify=async(...lanes:Lane[])=>{
   if(closed)throw unavailable();
   try{for(const name of lanes){
     const s=stagedApiIdentityRoles[name],r=await probes[name].query<{ready:boolean}>(readySql,[s.role,s.database,s.functions,s.sessionTable]);
     if(r.rows.length!==1||r.rows[0]?.ready!==true)throw unavailable();
   }}catch{throw unavailable();}
   if(closed)throw unavailable();
   return true as const;
 };
 const close=()=>{
   closed=true;return closing??=Promise.allSettled([...pools].map(p=>p.end())).then(results=>{if(results.some(x=>x.status==="rejected"))throw unavailable();});
 };
 try{
   for(const name of names)probes[name]=open(name,2);
   await verify(...names);
   // Directory capacity is separate from API session transactions, including
   // personal credential/profile lanes. No B04 or B15 environment alias.
   const baseDirectory=identityDirectoryFromPools((mode,enroll)=>open(lane(mode,enroll),2));
   const guard=<T extends (...args:any[])=>any>(fn:T,...names:Lane[])=>async(...args:Parameters<T>):Promise<Awaited<ReturnType<T>>>=>{await verify(...names);return fn(...args);};
   const directory={
     list:guard(baseDirectory.list,"paperIdentity"),profileGrants:guard(baseDirectory.profileGrants,"paperIdentity"),memberships:guard(baseDirectory.memberships,"paperIdentity"),
     profileControl:guard(baseDirectory.profileControl,"paperOnboarding"),control:guard(baseDirectory.control,"paperOnboarding"),
     selfDisplayName:guard(baseDirectory.selfDisplayName,"paperOnboarding"),renameWorkspace:guard(baseDirectory.renameWorkspace,"paperOnboarding"),
     activate:guard(baseDirectory.activate,"paperOnboarding","backtestOnboarding"),
     enroll:guard(baseDirectory.enroll,"paperIdentity","paperOnboarding","backtestOnboarding"),
     health:guard(baseDirectory.health,...names),close
   };
   const policy={allowFixture:false,namedWorkspaces:true,permissions:async(r:{issuer:string;subject:string;tenant_id:string;user_id:string})=>
     permissionsForIdentity(applyProfiles(mergeBindings([],await directory.list(r.issuer,r.subject),await directory.memberships(r.issuer,r.subject)),
       await directory.profileGrants(r.tenant_id,r.user_id)),r)};
   const baseAuth=createSessionAuthorityFromPools({PAPER:open("paperIdentity",4),BACKTEST:open("backtestIdentity",4)},true,[],policy);
   const auth={
     issue:guard(baseAuth.issue,"paperIdentity"),read:guard(baseAuth.read,"paperIdentity"),readPassive:guard(baseAuth.readPassive,"paperIdentity"),
     async withSession<T>(token:string,expected:Session,work:()=>Promise<T>,paperAccount?:string){await verify("paperIdentity");return baseAuth.withSession(token,expected,work,paperAccount);},
     switchTenant:guard(baseAuth.switchTenant,"paperIdentity"),revoke:guard(baseAuth.revoke,"paperIdentity"),tenants:guard(baseAuth.tenants,"paperIdentity"),
     async accounts(modeToken:string,mode:string){await verify("paperIdentity",...(mode==="BACKTEST"?["backtestIdentity" as const]:[]));return baseAuth.accounts(modeToken,mode);},
     async capabilities(token:string,mode:string,wallet?:string){await verify("paperIdentity",...(mode==="BACKTEST"?["backtestIdentity" as const]:[]));return baseAuth.capabilities(token,mode,wallet);},
     async authorize(token:string,scope:SessionScope){await verify("paperIdentity",...(scope?.mode==="BACKTEST"?["backtestIdentity" as const]:[]));return baseAuth.authorize(token,scope);},close
   };
   // Top-level composition owns close. The request-bound TESTNET client
   // uses auth.readPassive only and does not hold API locks over IPC.
   return Object.freeze({auth:Object.freeze(auth),directory:Object.freeze(directory),verify:()=>verify(...names),close});
 }catch{await close().catch(()=>{});throw unavailable();}
}
