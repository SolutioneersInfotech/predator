// C2b.1a staged dedicated poll capability. No production composition imports
// this adapter yet. No fallback to shared operator, trading key or local quota.
import {Pool,type PoolConfig} from "pg";
export type PollBudget=Readonly<{admit(cooldown:number):Promise<boolean>;close():Promise<void>}>;
type PollPool=Pick<Pool,"query"|"end"|"on">;
type PoolFactory=(options:PoolConfig)=>PollPool;
const caller="ta_paper_poll",definer="ta_paper_poll_definer";
const readySql=`
with roles as (
 select oid,rolname from pg_roles where rolname in ($1,$2)
), proc as (
 select p.* from pg_proc p where p.oid=to_regprocedure('ta_testnet.admit_poll(integer)')
)
select current_database()='ta_paper' and current_user=$1 and session_user=$1
 and (select count(*) from roles)=2
 and exists(select from pg_roles r where r.rolname=$1 and r.rolcanlogin)
 and exists(select from pg_roles r where r.rolname=$2 and not r.rolcanlogin)
 and not exists(select from pg_roles r join roles using(oid) where
   r.rolsuper or r.rolbypassrls or r.rolcreatedb or r.rolcreaterole or r.rolinherit or r.rolreplication)
 and not exists(select from pg_auth_members a join roles r on (r.oid=a.member or r.oid=a.roleid))
 and exists(select from proc p join roles r on p.proowner=r.oid join pg_language l on l.oid=p.prolang
   where r.rolname=$2 and p.prosecdef and p.provolatile='v' and l.lanname='sql'
     and p.prorettype='boolean'::regtype and p.proargnames=array['cooldown']::text[]
     and p.proconfig=array['search_path=pg_catalog, pg_temp']::text[]
     and p.prosrc=$$select ta_testnet.admit_request('poll',cooldown)$$)
 and exists(select from proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   join roles r on r.oid=a.grantee where r.rolname=$1 and a.privilege_type='EXECUTE' and not a.is_grantable)
 and not exists(select from proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
   where a.grantee<>p.proowner and (a.grantee<>(select oid from roles where rolname=$1) or a.is_grantable))
 and has_database_privilege($1,'ta_paper','CONNECT') and not has_database_privilege($2,'ta_paper','CONNECT')
 and not exists(select from roles r cross join pg_database d where d.datallowconn
   and ((d.datname<>'ta_paper' and has_database_privilege(r.oid,d.oid,'CONNECT'))
     or has_database_privilege(r.oid,d.oid,'CREATE,TEMPORARY')))
 and not exists(select from roles r cross join pg_namespace n where
   left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and
   (has_schema_privilege(r.oid,n.oid,'CREATE') or
     (n.nspname not in ('ta_testnet','public') and has_schema_privilege(r.oid,n.oid,'USAGE'))))
 and has_schema_privilege($1,'ta_testnet','USAGE') and has_schema_privilege($2,'ta_testnet','USAGE')
 and not exists(select from roles r join pg_class c on c.relowner=r.oid)
 and not exists(select from roles r join pg_namespace n on n.nspowner=r.oid)
 and not exists(select from roles r join pg_database d on d.datdba=r.oid)
 and not exists(select from roles r join pg_type t on t.typowner=r.oid)
 and not exists(select from roles r join pg_proc p on p.proowner=r.oid where p.oid is distinct from (select oid from proc))
 and not exists(select from roles r cross join pg_class c join pg_namespace n on n.oid=c.relnamespace
   where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and case when c.relkind='S' then has_sequence_privilege(r.oid,c.oid,'SELECT,UPDATE,USAGE')
   when c.relkind in ('r','p','v','m','f') then
     has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     or has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') else false end)
 and has_function_privilege($2,'ta_testnet.admit_request(text,integer)','EXECUTE')
 and not exists(select from roles r cross join pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and has_schema_privilege(r.oid,n.oid,'USAGE')
   and has_function_privilege(r.oid,p.oid,'EXECUTE')
   and p.oid is distinct from (select oid from proc)
   and not (r.rolname=$2 and p.oid=to_regprocedure('ta_testnet.admit_request(text,integer)')))
 and exists(select from pg_default_acl d join roles r on r.oid=d.defaclrole where r.rolname=$2 and d.defaclnamespace=0 and d.defaclobjtype='f')
 and not exists(select from roles r cross join pg_default_acl d cross join lateral aclexplode(d.defaclacl) a
   where (a.grantee=r.oid and d.defaclrole<>r.oid) or (d.defaclrole=r.oid and a.grantee<>r.oid))
 as ready`;

export async function createDedicatedPollBudget(env:NodeJS.ProcessEnv,makePool:PoolFactory=options=>new Pool(options)):Promise<PollBudget>{
 const password=env.TA_DELTA_POLL_PASSWORD,rawPort=env.B03_PORT;
 if(env.B03_HOST!=="127.0.0.1"||!rawPort||!/^[1-9][0-9]{0,4}$/.test(rawPort)||Number(rawPort)>65535||
    !password||!(/^[A-Za-z0-9_-]{32,256}$/).test(password)||
    Object.entries(env).some(([key,value])=>key!=="TA_DELTA_POLL_PASSWORD"&&value===password&&
      /(?:PASSWORD|SECRET_KEY)$/.test(key)))
   throw Error("Dedicated poll quota configuration required");
 let pool:PollPool;
 try{
   pool=makePool({host:"127.0.0.1",port:Number(rawPort),database:"ta_paper",user:caller,password,
     ssl:false,max:2,connectionTimeoutMillis:3000,query_timeout:5000,options:"-c search_path=pg_catalog -c statement_timeout=5s"});
 }catch{throw Error("Dedicated poll quota unavailable");}
 try{
   pool.on("error",()=>{});
   const result=await pool.query<{ready:boolean}>(readySql,[caller,definer]);
   if(result.rows.length!==1||result.rows[0]?.ready!==true)throw Error("unready");
 }catch{
   await pool.end().catch(()=>{});
   throw Error("Dedicated poll quota unavailable");
 }
 let closed=false,closing:Promise<void>|undefined;
 return Object.freeze({
   async admit(cooldown:number){
     if(closed||!Number.isInteger(cooldown)||cooldown<0||cooldown>86400)return false;
     try{
       const result=await pool.query<{allowed:boolean}>("select ta_testnet.admit_poll($1) as allowed",[cooldown]);
       return !closed&&result.rows.length===1&&result.rows[0]?.allowed===true;
     }catch{return false;}
   },
   close(){closed=true;return closing??=pool.end().catch(()=>{throw Error("Dedicated poll quota close failed");});}
 });
}
