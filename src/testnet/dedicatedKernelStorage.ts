// Unwired B29 dedicated kernel pool. Expected effective privileges match
// docs/runtime/fixtures/b29-kernel-privileges.json (schema 001–050 rehearsal).
// No DDL, grants, privilege changes, legacy credential or runtime fallback.
import {Pool,type PoolConfig} from "pg";
const role="ta_paper_testnet_kernel";
const passwordPattern=/^[A-Za-z0-9_-]{32,256}$/;
export const dedicatedKernelPrivilegeFacts=Object.freeze([
  "column:ta_testnet.activity.bot_id:INSERT",
  "column:ta_testnet.activity.detail:INSERT",
  "column:ta_testnet.activity.event:INSERT",
  "column:ta_testnet.activity.member_id:INSERT",
  "column:ta_testnet.activity.tenant_id:INSERT",
  "column:ta_testnet.bot.cumulative_loss:INSERT",
  "column:ta_testnet.bot.cumulative_loss:UPDATE",
  "column:ta_testnet.bot.frame:INSERT",
  "column:ta_testnet.bot.id:INSERT",
  "column:ta_testnet.bot.instrument_id:INSERT",
  "column:ta_testnet.bot.last_error:INSERT",
  "column:ta_testnet.bot.last_error:UPDATE",
  "column:ta_testnet.bot.last_signal:INSERT",
  "column:ta_testnet.bot.last_signal:UPDATE",
  "column:ta_testnet.bot.leverage:INSERT",
  "column:ta_testnet.bot.max_daily_loss:INSERT",
  "column:ta_testnet.bot.max_position_size:INSERT",
  "column:ta_testnet.bot.member_id:INSERT",
  "column:ta_testnet.bot.position_size:INSERT",
  "column:ta_testnet.bot.revision:INSERT",
  "column:ta_testnet.bot.revision:UPDATE",
  "column:ta_testnet.bot.state:INSERT",
  "column:ta_testnet.bot.state:UPDATE",
  "column:ta_testnet.bot.stop_loss_pct:INSERT",
  "column:ta_testnet.bot.stop_pending:UPDATE",
  "column:ta_testnet.bot.strategy_id:INSERT",
  "column:ta_testnet.bot.symbol:INSERT",
  "column:ta_testnet.bot.take_profit_pct:INSERT",
  "column:ta_testnet.bot.tenant_id:INSERT",
  "column:ta_testnet.bot.updated_at:INSERT",
  "column:ta_testnet.bot.updated_at:UPDATE",
  "column:ta_testnet.broker_account.account_hint:INSERT",
  "column:ta_testnet.broker_account.account_hint:UPDATE",
  "column:ta_testnet.broker_account.encrypted_credentials:INSERT",
  "column:ta_testnet.broker_account.encrypted_credentials:UPDATE",
  "column:ta_testnet.broker_account.environment:INSERT",
  "column:ta_testnet.broker_account.generation:UPDATE",
  "column:ta_testnet.broker_account.last_error:INSERT",
  "column:ta_testnet.broker_account.last_error:UPDATE",
  "column:ta_testnet.broker_account.last_verified_at:INSERT",
  "column:ta_testnet.broker_account.last_verified_at:UPDATE",
  "column:ta_testnet.broker_account.member_id:INSERT",
  "column:ta_testnet.broker_account.provider:INSERT",
  "column:ta_testnet.broker_account.snapshot:INSERT",
  "column:ta_testnet.broker_account.snapshot:UPDATE",
  "column:ta_testnet.broker_account.state:INSERT",
  "column:ta_testnet.broker_account.state:UPDATE",
  "column:ta_testnet.broker_account.tenant_id:INSERT",
  "column:ta_testnet.broker_account.updated_at:UPDATE",
  "column:ta_testnet.broker_account.verified_venue_id:INSERT",
  "column:ta_testnet.broker_account.verified_venue_id:UPDATE",
  "column:ta_testnet.command_receipt.fingerprint:INSERT",
  "column:ta_testnet.command_receipt.member_id:INSERT",
  "column:ta_testnet.command_receipt.request_key:INSERT",
  "column:ta_testnet.command_receipt.response:INSERT",
  "column:ta_testnet.command_receipt.response:UPDATE",
  "column:ta_testnet.command_receipt.tenant_id:INSERT",
  "column:ta_testnet.daily_risk_day.bot_id:INSERT",
  "column:ta_testnet.daily_risk_day.member_id:INSERT",
  "column:ta_testnet.daily_risk_day.state:INSERT",
  "column:ta_testnet.daily_risk_day.state:UPDATE",
  "column:ta_testnet.daily_risk_day.tenant_id:INSERT",
  "column:ta_testnet.daily_risk_day.utc_day:INSERT",
  "column:ta_testnet.event.client_id:INSERT",
  "column:ta_testnet.event.facts:INSERT",
  "column:ta_testnet.event.kind:INSERT",
  "column:ta_testnet.fill.bot_id:INSERT",
  "column:ta_testnet.fill.client_id:INSERT",
  "column:ta_testnet.fill.facts:INSERT",
  "column:ta_testnet.fill.venue_id:INSERT",
  "column:ta_testnet.intent.bot_id:INSERT",
  "column:ta_testnet.intent.client_id:INSERT",
  "column:ta_testnet.intent.instrument_id:INSERT",
  "column:ta_testnet.intent.member_id:INSERT",
  "column:ta_testnet.intent.reservation:INSERT",
  "column:ta_testnet.intent.state:INSERT",
  "column:ta_testnet.intent.state:UPDATE",
  "column:ta_testnet.intent.tenant_id:INSERT",
  "column:ta_testnet.intent.terms:INSERT",
  "column:ta_testnet.intent.updated_at:UPDATE",
  "column:ta_testnet.intent.venue_order_id:UPDATE",
  "column:ta_testnet.owner_resolution.bot_id:SELECT",
  "function:ta.intelligence_grant_guard():EXECUTE",
  "function:ta.intelligence_step(text):EXECUTE",
  "function:ta.linear_journal_boundary():EXECUTE",
  "function:ta.onchain_spot_grant_guard():EXECUTE",
  "function:ta.onchain_spot_quality_guard():EXECUTE",
  "function:ta_testnet.admit_request(text,integer):EXECUTE",
  "function:ta_testnet.emergency_complete(ta_testnet.bot):EXECUTE",
  "function:ta_testnet.instrument_blocked(uuid,uuid,text,text):EXECUTE",
  "function:ta_testnet.release_entry_allowed():EXECUTE",
  "function:ta_testnet.retire(uuid,uuid,uuid,integer,bigint,text,jsonb):EXECUTE",
  "sequence:ta_testnet.activity_sequence_seq:USAGE",
  "sequence:ta_testnet.event_sequence_seq:USAGE",
  "table:ta_testnet.activity:SELECT",
  "table:ta_testnet.bot:SELECT",
  "table:ta_testnet.broker_account:SELECT",
  "table:ta_testnet.command_receipt:SELECT",
  "table:ta_testnet.daily_risk_day:SELECT",
  "table:ta_testnet.event:SELECT",
  "table:ta_testnet.fill:SELECT",
  "table:ta_testnet.intent:SELECT",
  "table:ta_testnet.release_admission:SELECT",
  "table:ta_testnet.request_metrics:SELECT",
  "table:ta_testnet.retirement:SELECT",
  "table:ta_testnet.retirement_admin:SELECT",
  "table:ta_testnet.valid_owner_resolution:SELECT"
] as const);
const unavailable=()=>Error("Dedicated TESTNET kernel storage unavailable");
const configError=()=>Error("Dedicated TESTNET kernel storage configuration required");
// Only the protected execution-only map, not process.env. Separate service
// profiles/retirement authority and their secrets are deliberately absent.
const configurationKeys=new Set(["B03_HOST","B03_PORT","TA_PROFILE","TA_RUNTIME","TA_IDENTITY_STORE","TA_EXECUTION_MODE","TA_TESTNET_ARMED",
  "TA_TESTNET_KERNEL_PASSWORD","TA_TESTNET_AUTHORITY_PASSWORD","TA_TESTNET_SECRET_KEY"]);
export function validateDedicatedKernelCredentialEnvironment(env:NodeJS.ProcessEnv){
  const port=env.B03_PORT,kernel=env.TA_TESTNET_KERNEL_PASSWORD,authority=env.TA_TESTNET_AUTHORITY_PASSWORD,key=env.TA_TESTNET_SECRET_KEY;
  if(env.B03_HOST!=="127.0.0.1"||!port||!/^[1-9]\d{0,4}$/.test(port)||Number(port)>65535||
    !kernel||!authority||!passwordPattern.test(kernel)||!passwordPattern.test(authority)||kernel===authority||
    !key||key.length<32||key.length>4096||key.trim()!==key||/[\x00-\x1f\x7f]/.test(key)||key===kernel||key===authority||
    Object.keys(env).some(name=>!configurationKeys.has(name))||
    env.TA_PROFILE!==undefined&&env.TA_PROFILE!=="gcp-loopback"||
    env.TA_RUNTIME!==undefined&&env.TA_RUNTIME!=="postgres"||
    env.TA_IDENTITY_STORE!=="database"||
    env.TA_EXECUTION_MODE!==undefined&&env.TA_EXECUTION_MODE!=="PAPER"||
    env.TA_TESTNET_ARMED!==undefined&&!["0","1"].includes(env.TA_TESTNET_ARMED))
      throw configError();
}
export function createDedicatedTestnetKernelPool(env:NodeJS.ProcessEnv):Pool{
  validateDedicatedKernelCredentialEnvironment(env);
  const config:PoolConfig={host:"127.0.0.1",port:Number(env.B03_PORT),database:"ta_paper",user:role,
    password:env.TA_TESTNET_KERNEL_PASSWORD,ssl:false,max:6,connectionTimeoutMillis:3000,query_timeout:5000,
    options:"-c search_path=pg_catalog -c statement_timeout=5s"};
  try{const pool=new Pool(config);pool.on("error",()=>{});return pool;}catch{throw unavailable();}
}
// Single catalog snapshot: exact role and effective table/column/sequence/
// function capability set. The ta PUBLIC functions are visible by ACL but
// cannot be invoked without schema USAGE. Reject excess or missing rights,
// privilege grants/options, membership, ownership and foreign database access.
const readySql=`
with r as (select * from pg_roles where rolname=$1),
ns as (select * from pg_namespace where left(nspname,3)<>'pg_' and nspname<>'information_schema'),
rel as (select c.*,n.nspname from pg_class c join ns n on n.oid=c.relnamespace),
facts as (
 select 'table:'||c.nspname||'.'||c.relname||':'||p.priv as fact
 from rel c cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p(priv)
 where c.relkind in ('r','p','v','m','f') and has_table_privilege($1,c.oid,p.priv)
 union all
 select 'column:'||c.nspname||'.'||c.relname||'.'||a.attname||':'||p.priv
 from rel c join pg_attribute a on a.attrelid=c.oid
 cross join unnest(array['SELECT','INSERT','UPDATE','REFERENCES']) p(priv)
 where c.relkind in ('r','p','v','m','f') and a.attnum>0 and not a.attisdropped
 and has_column_privilege($1,c.oid,a.attnum,p.priv) and not has_table_privilege($1,c.oid,p.priv)
 union all
 select 'sequence:'||c.nspname||'.'||c.relname||':'||p.priv from rel c
 cross join unnest(array['USAGE','SELECT','UPDATE']) p(priv)
 where c.relkind='S' and has_sequence_privilege($1,c.oid,p.priv)
 union all
 select 'function:'||p.oid::regprocedure::text||':EXECUTE' from pg_proc p join ns n on n.oid=p.pronamespace
 where has_function_privilege($1,p.oid,'EXECUTE')
 and (n.nspname in ('ta','ta_testnet') or has_schema_privilege($1,n.oid,'USAGE')
 or exists(select from r cross join lateral aclexplode(p.proacl) x where x.grantee=r.oid))
)
select current_database()='ta_paper' and current_user=$1 and session_user=$1
 and current_setting('search_path')='pg_catalog'
 and current_setting('transaction_read_only')='off'
 and (select count(*) from r)=1 and exists(select from r where rolcanlogin and not
   (rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication))
 and not exists(select from pg_auth_members a join r on a.member=r.oid or a.roleid=r.oid)
 and has_database_privilege($1,'ta_paper','CONNECT')
 and not exists(select from pg_database d where d.datallowconn and ((d.datname<>'ta_paper' and has_database_privilege($1,d.oid,'CONNECT')) or has_database_privilege($1,d.oid,'CREATE,TEMPORARY')))
 and has_schema_privilege($1,'ta_testnet','USAGE')
 and not exists(select from ns n where has_schema_privilege($1,n.oid,'CREATE') or
  (n.nspname not in ('public','ta_testnet') and has_schema_privilege($1,n.oid,'USAGE')))
 and not exists(select from pg_class c join r on c.relowner=r.oid)
 and not exists(select from pg_proc c join r on c.proowner=r.oid)
 and not exists(select from pg_namespace c join r on c.nspowner=r.oid)
 and not exists(select from pg_database c join r on c.datdba=r.oid)
 and not exists(select from pg_type c join r on c.typowner=r.oid)
 and not exists(select from pg_default_acl d cross join lateral aclexplode(d.defaclacl) x join r on d.defaclrole=r.oid or x.grantee=r.oid)
 and not exists(select from pg_class c cross join lateral aclexplode(c.relacl) x join r on x.grantee=r.oid where x.is_grantable)
 and not exists(select from pg_attribute c cross join lateral aclexplode(c.attacl) x join r on x.grantee=r.oid where x.is_grantable)
 and not exists(select from pg_proc c cross join lateral aclexplode(c.proacl) x join r on x.grantee=r.oid where x.is_grantable)
 and not exists(select from pg_namespace c cross join lateral aclexplode(c.nspacl) x join r on x.grantee=r.oid where x.is_grantable)
 and not exists(select from pg_database c cross join lateral aclexplode(c.datacl) x join r on x.grantee=r.oid where x.is_grantable)
 and not exists(select from pg_proc p cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) x where p.pronamespace=to_regnamespace('ta_testnet') and x.grantee=0)
 and not exists(select from rel c cross join lateral aclexplode(c.relacl) x where c.nspname='ta_testnet' and x.grantee=0)
 and not exists(select from rel c join pg_attribute a on a.attrelid=c.oid cross join lateral aclexplode(a.attacl) x where c.nspname='ta_testnet' and x.grantee=0)
 and exists(select from pg_constraint where conrelid=to_regclass('ta_testnet.intent') and conname='intent_outcome_check')
 and exists(select from pg_constraint where conrelid=to_regclass('ta_testnet.intent') and conname='intent_local_abort_check')
 and (select coalesce(array_agg(fact order by fact),array[]::text[]) from facts)=(select array_agg(x order by x) from unnest($2::text[]) x)
 as ready`;
export async function validateDedicatedTestnetKernelPool(pool:Pick<Pool,"query">):Promise<void>{
  try{
    const r=await pool.query<{ready:boolean}>(readySql,[role,dedicatedKernelPrivilegeFacts]);
    if(r.rows.length!==1||r.rows[0]?.ready!==true)throw unavailable();
  }catch{throw unavailable();}
}
