// B29 offline staged ports. No production composition, DDL or fallback.
// The fixed authority capability is a worker predicate only. The attestation
// capability belongs to the trusted session-fenced retirement authority,
// never an API request field, generic SQL RPC, or broker credential holder.
import {Pool,type PoolConfig} from "pg";
import {createHash} from "node:crypto";
import {validateContract} from "../contracts/validation.js";
import type {Session,createSessionAuthority} from "../session/authority.js";
import type {TestnetScope} from "./service.js";

export const executionAuthorityBody="select count(*)=1 from ta.runtime_bindings(null,null,t,u) b where t is not null and u is not null and b.state='ready' and b.tenant_id=t and b.member_id=u and array['bot.manage','audit.read']::text[] <@ b.permissions";
export const retirementAttestationBody=`with active as (
 select s.tenant_id,s.user_id from ta.web_session s
 cross join lateral ta.runtime_bindings(s.issuer,s.subject,s.tenant_id,s.user_id) b
 where s.token_hash=token_digest and octet_length(token_digest)=32
 and s.revision=session_revision and s.idle_until>clock_timestamp() and s.expires_at>clock_timestamp()
 and b.state='ready' and b.tenant_id=s.tenant_id and b.member_id=s.user_id
 and array['bot.manage','audit.read']::text[] <@ b.permissions
 and proof#>>'{scope,tenantId}'=s.tenant_id::text and proof#>>'{scope,memberId}'=s.user_id::text
), witness as (
 insert into ta.retirement_attestation(tx,digest)
 select target_tx,sha256(convert_to(proof::text,'UTF8')) from active
 where (select count(*) from active)=1 and target_tx is not null
 and jsonb_typeof(proof)='object' and octet_length(proof::text)<=65536
 and jsonb_typeof(proof->'scope')='object'
 and proof->>'confirmation' in ('archive','delete','manual_close','quarantine')
 and proof->>'id' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
 and proof->>'request' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
 and jsonb_typeof(proof->'revision')='string' and proof->>'revision' ~ '^[1-9][0-9]{0,9}$'
 and jsonb_typeof(proof->'generation')='string' and proof->>'generation' ~ '^[1-9][0-9]{0,18}$'
 and jsonb_typeof(proof->'verifiedAt')='string' and proof->>'localDigest' ~ '^[a-f0-9]{64}$'
 on conflict do nothing returning 1
) select count(*)=1 from witness`;

const specs={
 authority:{caller:"ta_paper_testnet_authority",key:"TA_TESTNET_AUTHORITY_PASSWORD",fn:"execution_scope_allowed(uuid,uuid)",args:["t","u"],body:executionAuthorityBody,volatile:"s"},
 attestation:{caller:"ta_paper_testnet_attestation",key:"TA_TESTNET_ATTESTATION_PASSWORD",fn:"attest_retirement(xid8,bytea,bigint,jsonb)",args:["target_tx","token_digest","session_revision","proof"],body:retirementAttestationBody,volatile:"v"}
} as const;
type Kind=keyof typeof specs;
type Lane=Pick<Pool,"query"|"end"|"on">;
type Factory=(options:PoolConfig)=>Lane;
const allowedColumns={
 authority:[],
 attestation:["web_session.token_hash.SELECT","web_session.tenant_id.SELECT","web_session.user_id.SELECT","web_session.issuer.SELECT",
 "web_session.subject.SELECT","web_session.revision.SELECT","web_session.expires_at.SELECT","web_session.idle_until.SELECT",
 "retirement_attestation.tx.INSERT","retirement_attestation.digest.INSERT"]
};
// No application schema USAGE for caller. The NOLOGIN definer can execute only
// the existing scoped underlying function plus harmless baseline PUBLIC
// functions visible in ta, and has exactly the listed column rights.
const readySql=`
with roles as (select oid,rolname from pg_roles where rolname in ($1,$2)),
proc as (select p.* from pg_proc p where p.oid=to_regprocedure('ta_testnet.'||$3)),
cols as (
 select c.relname||'.'||a.attname||'.'||v.priv as fact
 from roles r cross join pg_class c join pg_namespace n on n.oid=c.relnamespace
 join pg_attribute a on a.attrelid=c.oid
 cross join unnest(array['SELECT','INSERT','UPDATE','REFERENCES']) v(priv)
 where r.rolname=$2 and n.nspname='ta' and c.relkind in ('r','p','v','m','f')
 and a.attnum>0 and not a.attisdropped and has_column_privilege(r.oid,c.oid,a.attnum,v.priv)
)
select current_database()='ta_paper' and current_user=$1 and session_user=$1
 and (select count(*) from roles)=2
 and exists(select from pg_roles where rolname=$1 and rolcanlogin)
 and exists(select from pg_roles where rolname=$2 and not rolcanlogin)
 and not exists(select from pg_roles r join roles using(oid) where r.rolsuper or r.rolbypassrls or r.rolcreatedb or r.rolcreaterole or r.rolinherit or r.rolreplication)
 and not exists(select from pg_auth_members a join roles r on (r.oid=a.member or r.oid=a.roleid))
 and exists(select from proc p join roles r on p.proowner=r.oid join pg_language l on l.oid=p.prolang
 where r.rolname=$2 and p.prosecdef and p.provolatile=$4 and l.lanname='sql' and p.prorettype='boolean'::regtype
 and p.proargnames=$5::text[] and not p.proretset and p.proconfig=array['search_path=pg_catalog, pg_temp']::text[] and p.prosrc=$6)
 and exists(select from proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
 join roles r on r.oid=a.grantee where r.rolname=$1 and a.privilege_type='EXECUTE' and not a.is_grantable)
 and not exists(select from proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
 where a.grantee<>p.proowner and (a.grantee<>(select oid from roles where rolname=$1) or a.is_grantable))
 and has_database_privilege($1,'ta_paper','CONNECT') and not has_database_privilege($2,'ta_paper','CONNECT')
 and not exists(select from roles r cross join pg_database d where d.datallowconn
 and ((d.datname<>'ta_paper' and has_database_privilege(r.oid,d.oid,'CONNECT')) or has_database_privilege(r.oid,d.oid,'CREATE,TEMPORARY')))
 and has_schema_privilege($1,'ta_testnet','USAGE') and has_schema_privilege($2,'ta_testnet','USAGE')
 and has_schema_privilege($2,'ta','USAGE') and not has_schema_privilege($1,'ta','USAGE')
 and not exists(select from roles r cross join pg_namespace n where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema'
 and (has_schema_privilege(r.oid,n.oid,'CREATE') or (n.nspname not in ('ta_testnet','public','ta') and has_schema_privilege(r.oid,n.oid,'USAGE'))))
 and not exists(select from roles r join pg_class c on c.relowner=r.oid)
 and not exists(select from roles r join pg_namespace n on n.nspowner=r.oid)
 and not exists(select from roles r join pg_database d on d.datdba=r.oid)
 and not exists(select from roles r join pg_type t on t.typowner=r.oid)
 and not exists(select from roles r join pg_proc p on p.proowner=r.oid where p.oid is distinct from (select oid from proc))
 and not exists(select from roles r cross join pg_class c join pg_namespace n on n.oid=c.relnamespace
 where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and case when c.relkind='S' then has_sequence_privilege(r.oid,c.oid,'SELECT,UPDATE,USAGE')
 when c.relkind in ('r','p','v','m','f') then has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 or ((r.rolname=$1 or n.nspname<>'ta') and has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')) else false end)
 and (select coalesce(array_agg(fact order by fact),array[]::text[]) from cols)=(select coalesce(array_agg(x order by x),array[]::text[]) from unnest($7::text[]) x)
 and not exists(select from roles r cross join pg_attribute a cross join lateral aclexplode(a.attacl) x where x.grantee=r.oid and x.is_grantable)
 and not exists(select from roles r cross join pg_class c cross join lateral aclexplode(c.relacl) x where x.grantee=r.oid and x.is_grantable)
 and not exists(select from roles r cross join pg_proc c cross join lateral aclexplode(c.proacl) x where x.grantee=r.oid and x.is_grantable)
 and not exists(select from roles r cross join pg_namespace c cross join lateral aclexplode(c.nspacl) x where x.grantee=r.oid and x.is_grantable)
 and not exists(select from roles r cross join pg_database c cross join lateral aclexplode(c.datacl) x where x.grantee=r.oid and x.is_grantable)
 and exists(select from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='ta' and p.proname='runtime_bindings' and p.proargtypes='25 25 2950 2950'::oidvector and has_function_privilege($2,p.oid,'EXECUTE'))
 and not exists(select from roles r cross join pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and has_schema_privilege(r.oid,n.oid,'USAGE') and has_function_privilege(r.oid,p.oid,'EXECUTE')
 and p.oid is distinct from (select oid from proc)
 and not (r.rolname=$2 and n.nspname='ta' and ((p.proname='runtime_bindings' and p.proargtypes='25 25 2950 2950'::oidvector)
 or (p.proname='intelligence_step' and p.proargtypes='25'::oidvector)
 or (p.proname in ('intelligence_grant_guard','linear_journal_boundary','onchain_spot_quality_guard','onchain_spot_grant_guard') and p.pronargs=0))))
 and exists(select from pg_default_acl d join roles r on r.oid=d.defaclrole where r.rolname=$2 and d.defaclnamespace=0 and d.defaclobjtype='f')
 and not exists(select from roles r cross join pg_default_acl d cross join lateral aclexplode(d.defaclacl) a where (a.grantee=r.oid and d.defaclrole<>r.oid) or (d.defaclrole=r.oid and a.grantee<>r.oid))
 as ready`;
async function open(kind:Kind,env:NodeJS.ProcessEnv,make:Factory){
 const s=specs[kind],password=env[s.key],port=env.B03_PORT;
 if(env.B03_HOST!=="127.0.0.1"||!port||!/^[1-9][0-9]{0,4}$/.test(port)||Number(port)>65535||!password||!/^[A-Za-z0-9_-]{32,256}$/.test(password)||
 Object.entries(env).some(([k,v])=>k!==s.key&&v===password&&/(?:PASSWORD|SECRET|SECRET_KEY|TOKEN|API_KEY)$/.test(k)))throw Error("Dedicated TESTNET identity configuration required");
 let pool:Lane;
 try{pool=make({host:"127.0.0.1",port:Number(port),database:"ta_paper",user:s.caller,password,ssl:false,max:2,connectionTimeoutMillis:3000,
 query_timeout:5000,options:"-c search_path=pg_catalog -c statement_timeout=5s"+(kind==="authority"?" -c default_transaction_read_only=on":"")});}
 catch{throw Error("Dedicated TESTNET identity unavailable");}
 const args=[s.caller,s.caller+"_definer",s.fn,s.volatile,s.args,s.body,allowedColumns[kind]];
 const ready=async()=>{const r=await pool.query<{ready:boolean}>(readySql,args);return r.rows.length===1&&r.rows[0]?.ready===true;};
 try{pool.on("error",()=>{});if(!await ready())throw Error("unready");}catch{await pool.end().catch(()=>{});throw Error("Dedicated TESTNET identity unavailable");}
 let closed=false,closing:Promise<void>|undefined;
 return {async call(sql:string,values:unknown[]){
   try {
     // The worker interprets Boolean false as verified revocation and can
     // pause bots. Preserve its old unavailable/error semantic: malformed,
     // failed/closed or drifted authority is NOT a confirmed denial.
     if(closed||!await ready()||closed)throw Error("unavailable");
     const r=await pool.query<{ok:boolean}>(sql,values);
     if(closed||r.rows.length!==1||typeof r.rows[0]?.ok!=="boolean")throw Error("unavailable");
     return r.rows[0].ok;
   } catch {
     if(kind==="authority")throw Error("Dedicated TESTNET identity unavailable");
     return false;
   }
 },close(){closed=true;return closing??=pool.end().catch(()=>{throw Error("Dedicated TESTNET identity close failed");});}};
}
const id=(s:unknown):s is string=>typeof s==="string"&&validateContract("Id",s);
export async function createTestnetScopeAuthority(env:NodeJS.ProcessEnv,make:Factory=o=>new Pool(o)){
 const lane=await open("authority",env,make);
 return Object.freeze({allowed:async(scope:TestnetScope)=>id(scope?.tenantId)&&id(scope?.memberId)&&await lane.call("select ta_testnet.execution_scope_allowed($1,$2) as ok",[scope.tenantId,scope.memberId]),close:lane.close});
}
type Authority=Pick<ReturnType<typeof createSessionAuthority>,"withSession">;
type Witness=(tx:string,proof:Record<string,unknown>)=>Promise<void>;
export async function createTestnetRetirementAttester(env:NodeJS.ProcessEnv,make:Factory=o=>new Pool(o)){
 const lane=await open("attestation",env,make);
 return Object.freeze({
 // The authority is the trusted existing session implementation, not an
 // untrusted request. The witness is one use inside its current fence and
 // does not escape to a later transaction. No raw token is sent to DB.
 async withWitness<T>(auth:Authority,token:string,session:Session,work:(witness:Witness)=>Promise<T>):Promise<T>{
   if(!/^[A-Za-z0-9_-]{43}$/.test(token)||!validateContract("Session",session)||!["account.read","bot.manage","audit.read"].every(p=>session.permissions.includes(p)))throw Error("Retirement authority denied");
   const digest=createHash("sha256").update(token).digest();
   return auth.withSession(token,session,async()=>{
     let active=true,used=false,pending:Promise<void>|undefined;
     const witness:Witness=(tx,proof)=>{
       const run=async()=>{
       if(!active||used||!/^([1-9][0-9]{0,19})$/.test(tx)||Date.parse(session.expiresAt)<=Date.now())throw Error("Retirement authority denied");
       used=true;
       const scope=(proof?.scope??{}) as Record<string,unknown>;
       if(scope.tenantId!==session.tenantId||scope.memberId!==session.userId||!id(proof?.id)||!id(proof?.request)||
       !["archive","delete","manual_close","quarantine"].includes(String(proof?.confirmation)))throw Error("Retirement authority denied");
       let text:string;try{text=JSON.stringify(proof);}catch{throw Error("Retirement authority denied");}
       if(Buffer.byteLength(text)>65536||!await lane.call("select ta_testnet.attest_retirement($1::xid8,$2,$3::bigint,$4::jsonb) as ok",[tx,digest,session.sessionRevision,text]))throw Error("Retirement authority denied");
       };
       if(!active||used)return Promise.reject(Error("Retirement authority denied"));
       pending=run();void pending.catch(()=>{});return pending;
     };
     try{const result=await work(witness);await pending;return result;}
     finally{active=false;await pending?.catch(()=>{});}
   });
 },close:lane.close});
}
