// Staged API data plane: fixed separate synthetic-only roles. No TESTNET
// schemas/keys, legacy role aliases, raw provider access or production registration.
import pg,{type PoolConfig} from "pg";
import {createFuturesStoreFromPool,type FuturesMode} from "../derivatives/store.js";
import {syntheticTransactionFromPool} from "../storage/syntheticTransaction.js";
import {demoStoreFromTransaction} from "../demo/store.js";
import {replayStoreFromTransaction} from "../backtest/store.js";
import {nonQueuedHistory,type HistoryBoard} from "../picks/intelligence/history.js";
import {SpotBoardBusy} from "../picks/intelligence/onchain/evaluationStore.js";
import type {StoredSpotBoard} from "../picks/intelligence/onchain/board.js";
import type {Board as IntelligenceBoard} from "../picks/intelligence/store.js";
import type {Board as StrategyBoard} from "../strategyDaily/model.js";

type Lane="paperLinear"|"backtestLinear"|"backtestReplay"|"paperOperator";
const rejected=()=>Object.assign(Error("API operation unavailable"),{code:"42501"});
const unavailable=()=>Error("Dedicated API data unavailable");
const synthetic=["ta.futures_api(text,uuid,jsonb)","ta.linear_read(bigint)","ta.linear_run_start(uuid,jsonb,integer)","ta.linear_run_action(uuid,text,uuid,jsonb)","ta.linear_run_finish(uuid,jsonb,jsonb,jsonb)"];
const wrapper=(name:string,target:string,ops:readonly string[])=>Object.freeze({
 name,signature:"ta."+name+"(text,jsonb)",target:"ta."+target+"(text,jsonb)",
 body:`begin
 if op is null or op not in (${ops.map(x=>"'"+x+"'").join(",")}) then raise insufficient_privilege; end if;
 return ta.${target}(op,p);
end`
});
// Mixed scanner/producer procedures are never granted directly to the API.
export const apiDataReadWrappers=Object.freeze([
 wrapper("api_market_picks","market_picks",["read"]),
 wrapper("api_lab_pick_scan","lab_pick_scan",["read"]),
 wrapper("api_expert_picks","expert_picks",["list","detail"]),
 wrapper("api_intelligence_job","intelligence_job",["read"]),
 wrapper("api_strategy_lab_daily_job","strategy_lab_daily_job",["read"]),
 wrapper("api_onchain_spot_eval_job","onchain_spot_eval_job",["read"])
]);
export const apiDataWrapperOwner="ta_paper_api_linear_definer";
const scopeHelpers=["ta.tenant_key()","ta.account_key()","ta.authorized()"];
const posting={table:"posting",columns:["tenant_id","account_id","journal_id","ccy","delta"]};
const allocation=[
 {table:"fill_alloc",columns:["tenant_id","account_id","fill_id","lots","bucket","intent_id"]},
 {table:"fill_fee",columns:["tenant_id","account_id","fill_id","ccy","charge"]},
 {table:"fee_alloc",columns:["tenant_id","account_id","fill_id","ccy","charge"]},
 {table:"venue_order",columns:["tenant_id","account_id","order_id","intent_id"]}
];
const spec=(database:string,role:string,key:string,functions:string[],tables=["environment"],columns:{table:string;columns:string[]}[]=[])=>Object.freeze({database,role,key,functions:Object.freeze(functions),tables:Object.freeze(tables),columns:Object.freeze(columns.map(c=>Object.freeze({table:c.table,columns:Object.freeze(c.columns)})))});
export const stagedApiDataRoles=Object.freeze({
 paperLinear:spec("ta_paper","ta_paper_api_linear","TA_API_PAPER_LINEAR_PASSWORD",[...synthetic,
  "ta.bot_dashboard(text,uuid,jsonb)","ta.paper_broker_read()","ta.market_scan_settings(text,jsonb)",
  "ta.expert_pick_command(uuid,text,jsonb)","ta.notification_inbox(jsonb,jsonb)","ta.intelligence_history(jsonb)",...apiDataReadWrappers.map(w=>w.signature)]),
 backtestLinear:spec("ta_backtest","ta_backtest_api_linear","TA_API_BACKTEST_LINEAR_PASSWORD",[...synthetic]),
 backtestReplay:spec("ta_backtest","ta_backtest_api_replay","TA_API_BACKTEST_REPLAY_PASSWORD",[
  "ta.b11_backtest(uuid,uuid,text,text,text,text,jsonb,jsonb,text)","ta.b11_read(text,uuid,timestamptz,uuid,integer)","ta.b11_fence()",
  "ta.b09_claim(uuid,uuid)","ta.b09_call(uuid,uuid,bigint,text,jsonb)","ta.b09_result(uuid)",...scopeHelpers],["environment","fill"],[posting,...allocation]),
 paperOperator:spec("ta_paper","ta_paper_api_operator","TA_API_PAPER_OPERATOR_PASSWORD",["ta.b11_paper(text,uuid,text,jsonb)","ta.b11_read(text,uuid,timestamptz,uuid,integer)",...scopeHelpers],["environment"],[posting])
});
const names=Object.keys(stagedApiDataRoles) as Lane[];
export const dedicatedSyntheticRoleReadySql=`
with role as (select oid,rolname from pg_roles where rolname=$1),
 expected as (select to_regprocedure(x) oid from unnest($3::text[]) x),
 expected_tables as (select to_regclass('ta.'||x) oid from unnest($4::text[]) x),
 expected_columns as (select to_regclass('ta.'||x.table_name) oid,a.attnum from jsonb_to_recordset($5::jsonb) x(table_name text,column_name text) left join pg_attribute a on a.attrelid=to_regclass('ta.'||x.table_name) and a.attname=x.column_name and not a.attisdropped)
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
 and not exists(select from (select oid from expected_columns union select oid from expected_tables where oid<>to_regclass('ta.environment')) e
 join pg_class c on c.oid=e.oid where not c.relrowsecurity or not c.relforcerowsecurity or
 (select count(*) from pg_policy p where p.polrelid=c.oid and p.polname='scoped' and p.polcmd='*' and p.polpermissive and p.polroles=array[0::oid]
  and pg_get_expr(p.polqual,p.polrelid)='((tenant_id = ta.tenant_key()) AND (account_id = ta.account_key()) AND ta.authorized())'
  and pg_get_expr(p.polwithcheck,p.polrelid)=pg_get_expr(p.polqual,p.polrelid))<>1
 or exists(select from pg_policy p join role r on true where p.polrelid=c.oid and p.polname<>'scoped' and (0=any(p.polroles) or r.oid=any(p.polroles))))
 and not exists(select from expected_tables e where e.oid is null or not has_table_privilege($1,e.oid,'SELECT'))
 and not exists(select from expected_columns e where e.oid is null or e.attnum is null or not has_column_privilege($1,e.oid,e.attnum,'SELECT'))
 and not exists(select from role r cross join pg_class c join pg_namespace n on n.oid=c.relnamespace
 where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and
 case when c.relkind='S' then has_sequence_privilege(r.oid,c.oid,'SELECT,UPDATE,USAGE')
 when c.relkind in ('r','p','v','m','f') then
 has_table_privilege(r.oid,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
 or has_any_column_privilege(r.oid,c.oid,'INSERT,UPDATE,REFERENCES')
 or (has_table_privilege(r.oid,c.oid,'SELECT') and not exists(select from expected_tables e where e.oid=c.oid))
 or (not exists(select from expected_tables e where e.oid=c.oid) and exists(select from pg_attribute a
 where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped and has_column_privilege(r.oid,c.oid,a.attnum,'SELECT')
 and not exists(select from expected_columns e where e.oid=c.oid and e.attnum=a.attnum)))
 else false end)
 and (select count(*) from expected_columns e join pg_attribute a on (a.attrelid,a.attnum)=(e.oid,e.attnum) cross join lateral aclexplode(a.attacl) x join role r on r.oid=x.grantee where x.privilege_type='SELECT' and not x.is_grantable)=jsonb_array_length($5::jsonb)
 and not exists(select from role r cross join pg_attribute a cross join lateral aclexplode(a.attacl) x where x.grantee=r.oid
 and (x.is_grantable or x.privilege_type<>'SELECT' or not exists(select from expected_columns e where (e.oid,e.attnum)=(a.attrelid,a.attnum))))
 and (select count(*) from expected_tables e join pg_class c on c.oid=e.oid cross join lateral aclexplode(c.relacl) x join role r on r.oid=x.grantee where x.privilege_type='SELECT' and not x.is_grantable)=cardinality($4::text[])
 and not exists(select from role r cross join pg_class c cross join lateral aclexplode(c.relacl) x
 where x.grantee=r.oid and (x.is_grantable or x.privilege_type<>'SELECT' or not exists(select from expected_tables e where e.oid=c.oid)))
 and not exists(select from expected e where e.oid is null or not has_function_privilege($1,e.oid,'EXECUTE'))
 and (select count(*) from expected e join pg_proc p on p.oid=e.oid cross join lateral aclexplode(p.proacl) x join role r on r.oid=x.grantee
 where (p.prosecdef or (p.oid in (to_regprocedure('ta.tenant_key()'),to_regprocedure('ta.account_key()')) and p.provolatile='s')) and x.privilege_type='EXECUTE' and not x.is_grantable)=cardinality($3::text[])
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

// Verify the NOLOGIN wrapper owner has no table, sequence, broad schema,
// role membership or extra underlying execution grants, and exact immutable
// staged wrapper definitions. Existing built-in PUBLIC ta helpers are
// allowlisted as in the prior role manifest.
const wrapperReadySql=`
with owner as (select oid from pg_roles where rolname=$1),
 expected as (select to_regprocedure(x) oid from unnest($2::text[]) x),
 targets as (select to_regprocedure(x) oid from unnest($3::text[]) x),
 definitions as (select to_regprocedure(x.signature) oid,x.body from jsonb_to_recordset($4::jsonb) x(signature text,body text))
select current_database()='ta_paper'
 and exists(select from pg_roles where rolname=$1 and not rolcanlogin and not rolsuper and not rolbypassrls and not rolcreatedb and not rolcreaterole and not rolinherit and not rolreplication)
 and not exists(select from pg_auth_members a join owner o on a.member=o.oid or a.roleid=o.oid)
 and not exists(select from owner o cross join pg_database d where d.datallowconn and has_database_privilege(o.oid,d.oid,'CONNECT,CREATE,TEMPORARY'))
 and has_schema_privilege($1,'ta','USAGE') and not exists(select from owner o cross join pg_namespace n
 where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and (has_schema_privilege(o.oid,n.oid,'CREATE') or (n.nspname not in ('ta','public') and has_schema_privilege(o.oid,n.oid,'USAGE'))))
 and not exists(select from owner o join pg_class c on c.relowner=o.oid)
 and not exists(select from owner o join pg_namespace n on n.nspowner=o.oid)
 and not exists(select from owner o join pg_type t on t.typowner=o.oid)
 and not exists(select from owner o join pg_database d on d.datdba=o.oid)
 and not exists(select from owner o join pg_proc p on p.proowner=o.oid where not exists(select from expected e where e.oid=p.oid))
 and (select count(*) from definitions d join pg_proc p on p.oid=d.oid join owner o on p.proowner=o.oid join pg_language l on l.oid=p.prolang
 where p.prosecdef and p.provolatile='v' and l.lanname='plpgsql' and p.prorettype='jsonb'::regtype and not p.proretset
 and p.proargnames=array['op','p']::text[] and p.proconfig=array['search_path=pg_catalog, pg_temp']::text[] and p.prosrc=d.body)=cardinality($2::text[])
 and not exists(select from definitions d join pg_proc p on p.oid=d.oid cross join lateral aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
 where a.grantee<>p.proowner and (a.grantee<>(select oid from pg_roles where rolname='ta_paper_api_linear') or a.privilege_type<>'EXECUTE' or a.is_grantable))
 and not exists(select from owner o cross join pg_class c join pg_namespace n on n.oid=c.relnamespace
 where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and case when c.relkind='S' then has_sequence_privilege(o.oid,c.oid,'SELECT,UPDATE,USAGE')
 when c.relkind in ('r','p','v','m','f') then has_table_privilege(o.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') or has_any_column_privilege(o.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') else false end)
 and (select count(*) from targets t join pg_proc p on p.oid=t.oid cross join lateral aclexplode(p.proacl) x join owner o on o.oid=x.grantee where p.prosecdef and x.privilege_type='EXECUTE' and not x.is_grantable)=cardinality($3::text[])
 and not exists(select from owner o cross join pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and has_schema_privilege(o.oid,n.oid,'USAGE') and has_function_privilege(o.oid,p.oid,'EXECUTE')
 and not exists(select from expected e where e.oid=p.oid) and not exists(select from targets t where t.oid=p.oid)
 and not (n.nspname='ta' and ((p.proname='intelligence_step' and p.proargtypes='25'::oidvector)
 or (p.proname in ('intelligence_grant_guard','linear_journal_boundary','onchain_spot_quality_guard','onchain_spot_grant_guard') and p.pronargs=0))))
 and not exists(select from owner o cross join pg_proc p cross join lateral aclexplode(p.proacl) a where a.grantee=o.oid and
 (a.is_grantable and p.proowner<>o.oid or not exists(select from expected e where e.oid=p.oid) and not exists(select from targets t where t.oid=p.oid)))
 and exists(select from pg_default_acl d join owner o on o.oid=d.defaclrole where d.defaclnamespace=0 and d.defaclobjtype='f')
 and not exists(select from owner o cross join pg_default_acl d cross join lateral aclexplode(d.defaclacl) a where (a.grantee=o.oid and d.defaclrole<>o.oid) or (d.defaclrole=o.oid and a.grantee<>o.oid))
 as ready`;

const keep=(...sql:string[])=>Object.fromEntries(sql.map(s=>[s,s]));
const linearStatements=Object.freeze({
 ...keep("select ta.linear_read($1) as value","select ta.linear_run_start($1,$2,$3) as value","select ta.linear_run_action($1,$2,$3,$4) as value","select ta.linear_run_finish($1,$2,$3,$4) as value","select ta.futures_api($1,$2,$3) as value")
});
const paperStatements=Object.freeze({...linearStatements,...keep("select ta.bot_dashboard($1,$2,$3) as value","select ta.paper_broker_read() as value","select ta.market_scan_settings($1,$2) as value","select ta.expert_pick_command($1,$2,$3) as value","select ta.notification_inbox($1,$2) as value"),
 "select ta.market_picks($1,$2) as value":"select ta.api_market_picks($1,$2) as value",
 "select ta.lab_pick_scan($1,$2) as value":"select ta.api_lab_pick_scan($1,$2) as value",
 "select ta.expert_picks($1,$2) as value":"select ta.api_expert_picks($1,$2) as value"
});
const replayStatements=Object.freeze(keep("select ta.b11_backtest($1,$2,$3,$4,$5,$6,$7,$8,$9) as value","select ta.b11_read($1,$2,$3,$4,$5) as value",
 "select ta.b11_fence() as value","select ta.b09_claim($1,$2) as value","select ta.b09_call($1,$2,$3,'fail','{}') as value","select ta.b09_call($1,$2,$3,$4,$5) as value","select ta.b09_result($1) as value"));
const operatorStatements=Object.freeze(keep("select ta.b11_paper($1,$2,$3,$4) as value","select ta.b11_read($1,$2,$3,$4,$5) as value"));
type MakePool=(config:PoolConfig)=>pg.Pool;
function configuration(env:NodeJS.ProcessEnv){
 const port=env.B03_PORT;
 if(env.B03_HOST!=="127.0.0.1"||!port||!/^[1-9][0-9]{0,4}$/.test(port)||Number(port)>65535||
    Object.keys(env).some(k=>/^B(?:04|09|10|12|15)_/.test(k)||/^TA_TESTNET_/.test(k)))throw Error("Dedicated API data configuration required");
 const used=new Set<string>(),out={} as Record<Lane,PoolConfig>;
 for(const name of names){
   const s=stagedApiDataRoles[name],password=env[s.key];
   if(!password||!/^[A-Za-z0-9_-]{32,256}$/.test(password)||used.has(password)||
      Object.entries(env).some(([k,v])=>k!==s.key&&v===password&&/(?:PASSWORD|SECRET|SECRET_KEY|TOKEN|API_KEY)$/.test(k)))
      throw Error("Dedicated API data configuration required");
   used.add(password);out[name]={host:"127.0.0.1",port:Number(port),database:s.database,user:s.role,password,ssl:false,
    connectionTimeoutMillis:4000,idleTimeoutMillis:15000,options:"-c search_path=pg_catalog -c statement_timeout=10s -c idle_in_transaction_session_timeout=15s"};
 }
 return out;
}
export async function createStagedApiDataPorts(env:NodeJS.ProcessEnv,make:MakePool=o=>new pg.Pool(o)){
 const configs=configuration(env),pools=new Set<pg.Pool>(),probes={} as Record<Lane,pg.Pool>;
 let closed=false,closing:Promise<void>|undefined;
 const ending=new Map<pg.Pool,Promise<void>>();
 const end=(pool:pg.Pool)=>{let pending=ending.get(pool);if(!pending){pending=pool.end();ending.set(pool,pending);}return pending;};
 const open=(name:Lane,max:number)=>{if(closed)throw unavailable();const p=make({...configs[name],max});p.on("error",()=>{});pools.add(p);return p;};
 const verify=async(...lanes:Lane[])=>{
  if(closed)throw unavailable();
  try{for(const name of lanes){
    const s=stagedApiDataRoles[name],r=await probes[name].query<{ready:boolean}>(dedicatedSyntheticRoleReadySql,[s.role,s.database,s.functions,s.tables,JSON.stringify(s.columns.flatMap(t=>t.columns.map(c=>({table_name:t.table,column_name:c}))))]);
    if(r.rows.length!==1||r.rows[0]?.ready!==true)throw unavailable();
    if(name==="paperLinear"){
      const w=await probes[name].query<{ready:boolean}>(wrapperReadySql,[apiDataWrapperOwner,apiDataReadWrappers.map(x=>x.signature),apiDataReadWrappers.map(x=>x.target),JSON.stringify(apiDataReadWrappers.map(x=>({signature:x.signature,body:x.body})))]);
      if(w.rows.length!==1||w.rows[0]?.ready!==true)throw unavailable();
    }
  }}catch{throw unavailable();}
  if(closed)throw unavailable();return true as const;
 };
 const close=()=>{closed=true;return closing??=Promise.allSettled([...pools].map(end)).then(results=>{if(results.some(r=>r.status==="rejected"))throw unavailable();});};
 try{
  for(const n of names)probes[n]=open(n,2);
  await verify(...names);
  const futures=(mode:FuturesMode,connections=2)=>{
    if(mode!=="PAPER"&&mode!=="BACKTEST"||!Number.isInteger(connections)||connections<1||connections>4)throw rejected();
    const n=mode==="PAPER"?"paperLinear":"backtestLinear";
    const p=open(n,connections),store=createFuturesStoreFromPool(mode,p,stagedApiDataRoles[n].role,mode==="PAPER"?paperStatements:linearStatements,()=>verify(n));return {...store,close:()=>end(p)};
  };
  const replayTx=()=>{const p=open("backtestReplay",2);return {...syntheticTransactionFromPool("BACKTEST",p,stagedApiDataRoles.backtestReplay.role,replayStatements,()=>verify("backtestReplay")),close:()=>end(p)};};
  const operatorTx=()=>{const p=open("paperOperator",2);return {...syntheticTransactionFromPool("PAPER",p,stagedApiDataRoles.paperOperator.role,operatorStatements,()=>verify("paperOperator")),close:()=>end(p)};};
  const demo=(mode:FuturesMode)=>{
    if(mode!=="PAPER"&&mode!=="BACKTEST")throw rejected();
    return demoStoreFromTransaction(mode==="BACKTEST"?replayTx():operatorTx());
  };
  const replay=()=>replayStoreFromTransaction(replayTx(),true);
  // Global API readers use dedicated independent capacity; no arbitrary job
  // operation, no producer claim/commit methods are exposed.
  const strategy=()=>{
    const p=open("paperLinear",1);
    return {read:async()=>{await verify("paperLinear");return (await p.query<{value:Pick<StrategyBoard,"cut"|"modelHash"|"periods"|"lastSuccess"|"nextRefresh"|"status">}>("select ta.api_strategy_lab_daily_job('read','{}'::jsonb) as value")).rows[0]!.value;},close:()=>end(p)};
  };
  const intelligence=()=>{
    const p=open("paperLinear",1);
    const history=nonQueuedHistory(()=>p.waitingCount===0&&p.totalCount===p.idleCount,async r=>{
      await verify("paperLinear");return (await p.query<{value:HistoryBoard}>("select ta.intelligence_history($1) as value",[JSON.stringify(r)])).rows[0]!.value;});
    return {history,read:async()=>{await verify("paperLinear");return (await p.query<{value:Omit<IntelligenceBoard,"source">}>("select ta.api_intelligence_job('read','{}'::jsonb) as value")).rows[0]!.value;},close:()=>end(p)};
  };
  const spot=()=>{
    const p=open("paperLinear",1);let reading=false;
    return {read:async()=>{if(reading||p.waitingCount!==0||p.totalCount!==p.idleCount)throw new SpotBoardBusy("Spot board busy");
      reading=true;try{await verify("paperLinear");return (await p.query<{value:StoredSpotBoard}>("select ta.api_onchain_spot_eval_job('read','{}'::jsonb) as value")).rows[0]!.value;}finally{reading=false;}},close:()=>end(p)};
  };
  return Object.freeze({futures,demo,replay,strategy,intelligence,spot,verify:()=>verify(...names),close});
 }catch{await close().catch(()=>{});throw unavailable();}
}
