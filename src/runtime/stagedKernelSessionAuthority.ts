// Staged kernel RPC-only identity authority. No live provisioning, API
// registration, identity mutation, directory or legacy-role fallback.
import {createHash,timingSafeEqual} from "node:crypto";
import {Pool,type PoolClient,type PoolConfig} from "pg";
import {validateContract} from "../contracts/validation.js";
import type {Session,SessionScope} from "../session/authority.js";

export const kernelSessionRole="ta_paper_testnet_session";
export const kernelSessionDefiner=kernelSessionRole+"_definer";
export const kernelSessionPassword="TA_TESTNET_SESSION_PASSWORD";
export const kernelSessionFunction="kernel_session_current(bytea,boolean)";
const permissions=["account.read","stream.read","bot.manage","audit.read"];
const id=(v:unknown):v is string=>typeof v==="string"&&validateContract("Id",v);
const tokenValid=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{43}$/.test(v);
const hash=(v:string)=>createHash("sha256").update(v).digest();
const csrfFor=(token:string)=>hash("csrf-v1:"+token).toString("base64url");
const exact=(v:Record<string,unknown>,ks:string[])=>Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const unavailable=()=>Error("Dedicated TESTNET session unavailable");
const denied=()=>Error("unauthorized");

const projection=`select jsonb_build_object('tenantId',s.tenant_id,'userId',s.user_id,
 'sessionRevision',s.revision::text,'expiresAt',to_char(s.expires_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
 'paperAccountId',b.paper_id) into result
 from ta.web_session s
 join ta.runtime_binding b on b.issuer=s.issuer and b.subject=s.subject and b.tenant_id=s.tenant_id and b.member_id=s.user_id
 join ta.tenant t on t.tenant_id=s.tenant_id
 join ta.member m on m.tenant_id=s.tenant_id and m.user_id=s.user_id and m.issuer=s.issuer and m.subject=s.subject
 join ta.account a on a.tenant_id=s.tenant_id and a.account_id=b.paper_id
 join ta.account_grant g on g.tenant_id=s.tenant_id and g.account_id=b.paper_id and g.user_id=s.user_id
 join ta.b11_anchor h on h.tenant_id=s.tenant_id and h.account_id=b.paper_id and h.controller=s.user_id
 where s.token_hash=token_digest and s.expires_at>clock_timestamp() and s.idle_until>clock_timestamp()
 and s.issuer<>'fixture' and b.state='ready' and t.state='active' and m.state='active'
 and b.permissions @> array['bot.manage','audit.read']::text[] and a.mode='PAPER' and a.state in ('ready','paused','draining')`;
export const kernelSessionBody=`declare result jsonb;
begin
 if current_database()<>'ta_paper' or token_digest is null or octet_length(token_digest)<>32 or hold_rows is null then return null; end if;
 if hold_rows then
 ${projection} for share of s,b,t,m,a,g,h;
 else
 ${projection};
 end if;
 return result;
end`;
// Row locks need column UPDATE privilege on each referenced table. The
// NOLOGIN definer owns only the fixed SELECT function; no writable API.
// FORCE-RLS tables require explicit read/lock policies with false write check.
export const kernelSessionColumns={
 web_session:{select:["token_hash","tenant_id","user_id","issuer","subject","revision","expires_at","idle_until"],lock:"idle_until",rls:false},
 runtime_binding:{select:["issuer","subject","tenant_id","member_id","paper_id","permissions","state"],lock:"state",rls:false},
 tenant:{select:["tenant_id","state"],lock:"state",rls:true},
 member:{select:["tenant_id","user_id","issuer","subject","state"],lock:"state",rls:true},
 account:{select:["tenant_id","account_id","mode","state"],lock:"state",rls:true},
 account_grant:{select:["tenant_id","account_id","user_id"],lock:"user_id",rls:true},
 b11_anchor:{select:["tenant_id","account_id","controller"],lock:"controller",rls:true}
} as const;
const columnFacts=Object.entries(kernelSessionColumns).flatMap(([table,spec])=>[
 ...spec.select.map(c=>table+"."+c+".SELECT"),table+"."+spec.lock+".UPDATE"
]);
// Exact PUBLIC scoped policies on these five FORCE-RLS tables at the
// reviewed schema. Any added/changed PUBLIC policy fails readiness as well
// as the role-specific restrictive UPDATE guard denying real writes.
const publicPolicies=[
 {table:"account",qual:"((tenant_id = ta.tenant_key()) AND (account_id = ta.account_key()) AND ta.authorized())",check:"((tenant_id = ta.tenant_key()) AND (account_id = ta.account_key()) AND ta.authorized())"},
 {table:"account_grant",qual:"((tenant_id = ta.tenant_key()) AND (account_id = ta.account_key()) AND (user_id = ta.member_key()))",check:"((tenant_id = ta.tenant_key()) AND (account_id = ta.account_key()) AND (user_id = ta.member_key()))"},
 {table:"b11_anchor",qual:"((tenant_id = ta.tenant_key()) AND (account_id = ta.account_key()) AND ta.authorized())",check:null},
 {table:"member",qual:"((tenant_id = ta.tenant_key()) AND (user_id = ta.member_key()))",check:"((tenant_id = ta.tenant_key()) AND (user_id = ta.member_key()))"},
 {table:"tenant",qual:"(tenant_id = ta.tenant_key())",check:"(tenant_id = ta.tenant_key())"}
];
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
 where r.rolname=$2 and p.prosecdef and p.provolatile=$4 and l.lanname='plpgsql' and p.prorettype='jsonb'::regtype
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
 and not exists(select from roles r cross join pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and has_schema_privilege(r.oid,n.oid,'USAGE') and has_function_privilege(r.oid,p.oid,'EXECUTE')
 and p.oid is distinct from (select oid from proc)
 and not (r.rolname=$2 and n.nspname='ta' and ((p.proname='intelligence_step' and p.proargtypes='25'::oidvector)
 or (p.proname in ('intelligence_grant_guard','linear_journal_boundary','onchain_spot_quality_guard','onchain_spot_grant_guard') and p.pronargs=0))))
 and exists(select from pg_default_acl d join roles r on r.oid=d.defaclrole where r.rolname=$2 and d.defaclnamespace=0 and d.defaclobjtype='f')
 and not exists(select from roles r cross join pg_default_acl d cross join lateral aclexplode(d.defaclacl) a where (a.grantee=r.oid and d.defaclrole<>r.oid) or (d.defaclrole=r.oid and a.grantee<>r.oid))
 and (select count(*) from pg_policy p join pg_class c on c.oid=p.polrelid join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='ta' and c.relname=any($8::text[]) and p.polroles=array[(select oid from roles where rolname=$2)]::oid[]
 and ((p.polpermissive and p.polname='b29_session_read' and p.polcmd='r' and pg_get_expr(p.polqual,p.polrelid)='true' and p.polwithcheck is null)
 or (p.polpermissive and p.polname='b29_session_lock' and p.polcmd='w' and pg_get_expr(p.polqual,p.polrelid)='true' and pg_get_expr(p.polwithcheck,p.polrelid)='false')
 or (not p.polpermissive and p.polname='b29_session_no_write' and p.polcmd='w' and pg_get_expr(p.polqual,p.polrelid)='true' and pg_get_expr(p.polwithcheck,p.polrelid)='false')))=3*cardinality($8::text[])
 and not exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='ta' and c.relname=any($8::text[]) and (not c.relrowsecurity or not c.relforcerowsecurity))
 and (select count(*) from pg_policy p join pg_class c on c.oid=p.polrelid join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='ta' and c.relname=any($8::text[]) and 0=any(p.polroles))=cardinality($8::text[])
 and (select count(*) from pg_policy p join pg_class c on c.oid=p.polrelid join pg_namespace n on n.oid=c.relnamespace
 join jsonb_to_recordset($9::jsonb) e("table" text,qual text,"check" text) on e."table"=c.relname
 where n.nspname='ta' and p.polroles=array[0]::oid[] and p.polname='scoped' and p.polpermissive and p.polcmd='*'
 and pg_get_expr(p.polqual,p.polrelid)=e.qual and pg_get_expr(p.polwithcheck,p.polrelid) is not distinct from e."check")=cardinality($8::text[])
 and not exists(select from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='ta' and c.relname in ('web_session','runtime_binding') and (c.relrowsecurity or c.relforcerowsecurity))
 and not exists(select from pg_policy p join pg_class c on c.oid=p.polrelid join pg_namespace n on n.oid=c.relnamespace
 where (select oid from roles where rolname=$2)=any(p.polroles) and
 (n.nspname<>'ta' or not(c.relname=any($8::text[])) or p.polname not in ('b29_session_read','b29_session_lock','b29_session_no_write')))
 as ready`;

type ConfigFactory=(config:PoolConfig)=>Pool;
type Current={session:Session;paperAccountId:string};
function decode(row:unknown,token:string):Current|null{
 if(row===null)return null;
 if(!record(row)||!exact(row,["tenantId","userId","sessionRevision","expiresAt","paperAccountId"])||
    !id(row.tenantId)||!id(row.userId)||!id(row.paperAccountId)||typeof row.sessionRevision!=="string"||
    !/^[1-9][0-9]{0,18}$/.test(row.sessionRevision)||typeof row.expiresAt!=="string")throw unavailable();
 if(!Number.isFinite(Date.parse(row.expiresAt))||new Date(row.expiresAt).toISOString()!==row.expiresAt)throw unavailable();
 if(Date.parse(row.expiresAt)<=Date.now())return null;
 const session={tenantId:row.tenantId,userId:row.userId,sessionRevision:row.sessionRevision,expiresAt:row.expiresAt,
   csrfToken:csrfFor(token),permissions:[...permissions]};
 if(!validateContract("Session",session))throw unavailable();
 return {session,paperAccountId:row.paperAccountId};
}
const same=(expected:Session,current:Session)=>expected.tenantId===current.tenantId&&expected.userId===current.userId&&
 expected.sessionRevision===current.sessionRevision&&expected.expiresAt===current.expiresAt&&
 expected.permissions.length===current.permissions.length&&current.permissions.every(p=>expected.permissions.includes(p))&&
 tokenValid(expected.csrfToken)&&timingSafeEqual(Buffer.from(expected.csrfToken),Buffer.from(current.csrfToken));
export async function createKernelSessionAuthority(env:NodeJS.ProcessEnv,make:ConfigFactory=o=>new Pool(o)){
 const password=env[kernelSessionPassword],port=env.B03_PORT;
 if(env.B03_HOST!=="127.0.0.1"||!port||!/^[1-9][0-9]{0,4}$/.test(port)||Number(port)>65535||!password||
    !/^[A-Za-z0-9_-]{32,256}$/.test(password)||Object.entries(env).some(([k,v])=>k!==kernelSessionPassword&&v===password&&/(?:PASSWORD|SECRET|SECRET_KEY|TOKEN|API_KEY)$/.test(k)))
    throw Error("Dedicated TESTNET session configuration required");
 let pool:Pool;
 try{pool=make({host:"127.0.0.1",port:Number(port),database:"ta_paper",user:kernelSessionRole,password,ssl:false,max:4,
   connectionTimeoutMillis:3000,query_timeout:5000,options:"-c search_path=pg_catalog -c statement_timeout=3s -c lock_timeout=1s -c idle_in_transaction_session_timeout=0"});}
 catch{throw unavailable();}
 const args=[kernelSessionRole,kernelSessionDefiner,kernelSessionFunction,"v",["token_digest","hold_rows"],kernelSessionBody,columnFacts,
   Object.entries(kernelSessionColumns).filter(([,s])=>s.rls).map(([table])=>table),JSON.stringify(publicPolicies)];
 let closed=false,closing:Promise<void>|undefined;
 const ready=async(client:Pool|PoolClient)=>{const r=await client.query<{ready:boolean}>(readySql,args);if(r.rows.length!==1||r.rows[0]?.ready!==true)throw unavailable();};
 try{pool.on("error",()=>{});await ready(pool);}catch{await pool.end().catch(()=>{});throw unavailable();}
 const query=async(client:PoolClient,token:string,hold:boolean)=>{
   if(closed)throw unavailable();
   await ready(client);
   const r=await client.query<{current:unknown}>("select ta_testnet.kernel_session_current($1,$2) as current",[hash(token),hold]);
   if(closed||r.rows.length!==1)throw unavailable();
   return decode(r.rows[0].current,token);
 };
 const passive=async(token:string)=>{
   if(!tokenValid(token))return null;
   let c:PoolClient|undefined;
   try{if(closed)throw unavailable();c=await pool.connect();return await query(c,token,false);}
   catch{throw unavailable();}finally{c?.release();}
 };
 return Object.freeze({
   async readPassive(token:string):Promise<Session|null>{return (await passive(token))?.session??null;},
   async authorize(token:string,scope:SessionScope){
     if(!validateContract("Scope",scope)||scope.mode!=="PAPER")return false;
     const tenantId=scope.tenantId,accountId=scope.accountId;
     const c=await passive(token);return !!c&&c.session.tenantId===tenantId&&c.paperAccountId===accountId;
   },
   async canonicalPaperAnchor(expected:Pick<Session,"tenantId"|"userId">,token:string){
     if(!id(expected?.tenantId)||!id(expected?.userId))return null;
     const tenantId=expected.tenantId,userId=expected.userId;
     const c=await passive(token);return c&&c.session.tenantId===tenantId&&c.session.userId===userId?c.paperAccountId:null;
   },
   async withSession<T>(token:string,expected:Session,work:()=>Promise<T>,paperAccount?:string):Promise<T>{
     if(!tokenValid(token)||!validateContract("Session",expected)||paperAccount!==undefined&&!id(paperAccount))throw denied();
     const bound=structuredClone(expected);
     let client:PoolClient|undefined,discard=false;
     try{if(closed)throw unavailable();client=await pool.connect();await client.query("begin");}
     catch{client?.release(true);throw unavailable();}
     try{
       let current:Current|null;
       try{current=await query(client,token,true);}catch{throw unavailable();}
       if(!current||!same(bound,current.session)||paperAccount!==undefined&&paperAccount!==current.paperAccountId)throw denied();
       // Trusted kernel local transaction only. Hold the row locks until
       // work settles; never release early due to a timer while independent
       // local work may still commit. No provider GET preparation under it.
       const result=await work();
       // Keep the same transaction and locks through the final current cut.
       // An idle/absolute expiry or connection failure after independent
       // local work may already have committed must not disclose success.
       let final:Current|null;
       try{final=await query(client,token,true);}catch{throw unavailable();}
       if(!final||!same(bound,final.session)||final.paperAccountId!==current.paperAccountId)throw unavailable();
       try{await client.query("commit");}catch{discard=true;throw unavailable();}
       return result;
     }catch(error){try{await client.query("rollback");}catch{discard=true;}throw error;}
     finally{client.release(discard);}
   },
   close(){closed=true;return closing??=pool.end().catch(()=>{throw unavailable();});}
 });
}
