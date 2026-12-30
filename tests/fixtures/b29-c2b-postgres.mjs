// Standalone disposable fixture ONLY. Never accepts credentials, a connection
// string, endpoint, database name, schema or role names from the caller.
// Requires local PG16 binaries and creates/removes its own cluster.
import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import {mkdtempSync,realpathSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {spawnSync} from "node:child_process";
import {createServer} from "node:net";
import {Client,Pool} from "pg";
import {verifier} from "../../db/scripts/admin.mjs";
import {createPostgresTestnetStore} from "../../src/testnet/store.ts";

const root=realpathSync(new URL("../../",import.meta.url));
const manifest=JSON.parse(readFileSync(join(root,"docs/runtime/fixtures/b29-c2b-capabilities.json")));
const bin=realpathSync(process.argv[2]??"");
assert.equal(process.argv.length,3,"Supply only local PostgreSQL 16 binary directory");
const tmp=realpathSync(mkdtempSync(join(tmpdir(),"b29-c2b-fixture-")));
const data=join(tmp,"data"),rolesFile=join(tmp,"roles"),secret=()=>randomBytes(32).toString("hex");
const password=secret();
const roleNames={executor:"c2b_fixture_executor",quota:"c2b_fixture_quota",identity:"c2b_fixture_identity"};
const pass=Object.fromEntries(Object.values(roleNames).map(r=>[r,secret()]));
const shellEnv={PATH:process.env.PATH??"/usr/bin:/bin",HOME:tmp,LANG:"C",
  ...(process.env.LD_LIBRARY_PATH?{LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH}:{})};
function execute(program,args,env=shellEnv){
  const result=spawnSync(program,args,{env,cwd:root,stdio:"ignore",timeout:120000});
  if(result.status!==0)throw Error("Disposable fixture subprocess failed: "+program.split("/").pop());
}
const port=await new Promise((done,reject)=>{
  const s=createServer();s.once("error",reject);s.listen(0,"127.0.0.1",()=>{const n=s.address().port;s.close(()=>done(n));});
});
const config={host:"127.0.0.1",port,database:"ta_paper",user:"postgres",password,ssl:false,connectionTimeoutMillis:3000};
const sorted=v=>[...v].sort();
function normalized(v){return JSON.stringify(Object.fromEntries(Object.keys(v).sort().map(k=>[k,sorted(v[k])])));}
const empty={tables:{},columns:{},sequences:[],functions:[]};
const tables=["SELECT","INSERT","UPDATE","DELETE","TRUNCATE","REFERENCES","TRIGGER"];
const columns=["SELECT","INSERT","UPDATE","REFERENCES"];
const sequences=["SELECT","UPDATE","USAGE"];
async function inventory(db,role,schema){
  const r=await db.query(`
  select c.oid,c.relname,c.relkind,
   array(select p from unnest($3::text[]) p where has_table_privilege($1,c.oid,p)) as privileges
   from pg_class c join pg_namespace n on n.oid=c.relnamespace
   where n.nspname=$2 and c.relkind in ('r','v','m','p','f') order by c.relname`,[role,schema,tables]);
  const out={tables:{},columns:{},sequences:[],functions:[]};
  for(const x of r.rows)if(x.privileges.length)out.tables[x.relname]=x.privileges;
  const c=await db.query(`
    select c.relname,a.attname,array(select p from unnest($3::text[]) p
      where has_column_privilege($1,c.oid,a.attnum,p) and not has_table_privilege($1,c.oid,p)) as privileges
    from pg_class c join pg_namespace n on n.oid=c.relnamespace join pg_attribute a on a.attrelid=c.oid
    where n.nspname=$2 and c.relkind in ('r','v','m','p','f') and a.attnum>0 and not a.attisdropped`,[role,schema,columns]);
  for(const x of c.rows)if(x.privileges.length)out.columns[x.relname+"."+x.attname]=x.privileges;
  const seq=await db.query(`select c.relname,array(select p from unnest($3::text[]) p where has_sequence_privilege($1,c.oid,p)) as privileges
    from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname=$2 and c.relkind='S'`,[role,schema,sequences]);
  for(const x of seq.rows)if(x.privileges.length){assert.deepEqual(x.privileges,["USAGE"]);out.sequences.push(x.relname);}
  const fn=await db.query(`select p.oid::regprocedure::text as name from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname=$2 and has_function_privilege($1,p.oid,'EXECUTE')`,[role,schema]);
  out.functions=fn.rows.map(x=>x.name.replace(schema+".","").replaceAll(", ",","));
  return out;
}
function equalInventory(actual,expected){
  assert.equal(normalized(actual.tables),normalized(expected.tables));
  assert.equal(normalized(actual.columns),normalized(expected.columns));
  assert.deepEqual(sorted(actual.sequences),sorted(expected.sequences));
  assert.deepEqual(sorted(actual.functions),sorted(expected.functions));
}
const identifier=name=>{assert.match(name,/^[a-z_][a-z0-9_]*$/);return name;};
function signature(name){assert.match(name,/^[a-z_][a-z0-9_]*\([a-z_.,0-9]*\)$/);return name;}
async function grantInventory(db,role,rights){
  for(const [name,ps] of Object.entries(rights.tables))await db.query("grant "+ps.join(",")+" on ta_testnet."+identifier(name)+" to "+role);
  for(const [name,ps] of Object.entries(rights.columns)){
    const [table,col]=name.split(".");await db.query("grant "+ps.join(",")+"("+identifier(col)+") on ta_testnet."+identifier(table)+" to "+role);
  }
  for(const name of rights.sequences)await db.query("grant usage on sequence ta_testnet."+identifier(name)+" to "+role);
  for(const fn of rights.functions)await db.query("grant execute on function ta_testnet."+signature(fn)+" to "+role);
}
async function assertRole(db,role,schemas){
  const {rows:[r]}=await db.query(`select rolcanlogin,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolinherit,rolreplication,
    exists(select from pg_auth_members where member=pg_roles.oid or roleid=pg_roles.oid) as memberships,
    exists(select from pg_database where datallowconn and datname<>'ta_paper' and has_database_privilege($1,oid,'CONNECT')) as foreign_connect,
    has_database_privilege($1,'ta_paper','CONNECT') as paper_connect,
    has_database_privilege($1,'ta_paper','CREATE,TEMPORARY') as db_create,
    exists(select from pg_namespace where nspname not like 'pg_%' and nspname<>'information_schema' and has_schema_privilege($1,oid,'CREATE')) as schema_create,
    exists(select from pg_class c where c.relowner=pg_roles.oid) or exists(select from pg_proc p where p.proowner=pg_roles.oid) or
    exists(select from pg_namespace n where n.nspowner=pg_roles.oid) or exists(select from pg_database d where d.datdba=pg_roles.oid) as owner,
    exists(select from pg_default_acl a,lateral aclexplode(a.defaclacl) x where x.grantee=pg_roles.oid or x.grantee=0) as default_acl
    from pg_roles where rolname=$1`,[role]);
  assert.deepEqual(r,{rolcanlogin:true,rolsuper:false,rolbypassrls:false,rolcreatedb:false,rolcreaterole:false,rolinherit:false,rolreplication:false,
    memberships:false,foreign_connect:false,paper_connect:true,db_create:false,schema_create:false,owner:false,default_acl:false});
  for(const n of ["ta","ta_testnet"])assert.equal((await db.query("select has_schema_privilege($1,$2,'USAGE') as ok",[role,n])).rows[0].ok,schemas.includes(n));
}
const deny=async(client,query,args=[])=>assert.rejects(client.query(query,args),{code:"42501"});
let db,clients=[];
try{
  writeFileSync(join(tmp,"pw"),password+"\n",{mode:0o600});
  execute(join(bin,"initdb"),["-D",data,"--auth=scram-sha-256","--username=postgres","--pwfile="+join(tmp,"pw"),"--no-locale"]);
  execute(join(bin,"pg_ctl"),["-D",data,"-l",join(tmp,"server.log"),"-o",`-h 127.0.0.1 -p ${port} -c unix_socket_directories='' -c shared_buffers=32MB -c max_connections=40`,"-w","start"]);
  // No ambient database environment passed to bootstrap. Generated cluster only.
  const adminEnv={...shellEnv,B03_HOST:"127.0.0.1",B03_PORT:String(port),B03_ADMIN_USER:"postgres",B03_ADMIN_PASSWORD:password,TA_BOOTSTRAP:"fresh-dedicated-pg16"};
  const check=new Client({...config,database:"postgres"});await check.connect();
  try{assert.equal((await check.query("show data_directory")).rows[0].data_directory,data);}finally{await check.end();}
  execute(process.execPath,["--input-type=module","-e",'import {bootstrap} from "./deploy/gcp/bootstrap.mjs"; await bootstrap(process.argv[1]);',rolesFile],adminEnv);
  db=new Client(config);await db.connect();await db.query("set search_path=pg_catalog");
  assert.equal((await db.query("show data_directory")).rows[0].data_directory,data);
  assert.equal((await db.query("select max(version) as v from b03_admin.migrations")).rows[0].v,46);
  const legacy="ta_paper_operator";
  const paperBefore=await inventory(db,legacy,"ta");
  equalInventory(await inventory(db,legacy,"ta_testnet"),manifest.legacyTestnet);
  for(const fn of manifest.paperRetainedFunctions)assert.ok(paperBefore.functions.includes(fn),fn);
  for(const role of Object.values(roleNames)){
    await db.query("create role "+role+" login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '"+verifier(pass[role])+"'");
    await db.query("grant connect on database ta_paper to "+role);
  }
  const {executor,quota,identity}=roleNames;
  await db.query("grant usage on schema ta_testnet to "+executor+","+quota+","+identity);
  await grantInventory(db,executor,manifest.executor);
  // Distinct non-login, non-superuser wrapper owners. Each may delegate
  // only its one underlying function; no table, runtime-role or other owner
  // memberships. Global defaults for these dedicated owners deny PUBLIC
  // EXECUTE even for future functions (schema-local revoke is insufficient).
  const quotaOwner="c2b_fixture_quota_definer",identityOwner="c2b_fixture_identity_definer";
  for(const owner of [quotaOwner,identityOwner]){
    await db.query("create role "+owner+" nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication");
    await db.query("alter default privileges for role "+owner+" revoke execute on functions from public");
    await db.query("grant usage,create on schema ta_testnet to "+owner);
  }
  await db.query("grant execute on function ta_testnet.admit_request(text,integer) to "+quotaOwner);
  await db.query("grant usage on schema ta to "+identityOwner);
  await db.query("grant execute on function ta.runtime_bindings(text,text,uuid,uuid) to "+identityOwner);
  await db.query(`set role ${quotaOwner};
    create function ta_testnet.c2b_fixture_admit_poll(c integer) returns boolean
      language sql security definer set search_path=pg_catalog as
      $$select ta_testnet.admit_request('poll',c)$$;
    reset role;
    grant execute on function ta_testnet.c2b_fixture_admit_poll(integer) to ${quota};
    set role ${identityOwner};
    create function ta_testnet.c2b_fixture_bindings(t uuid,u uuid) returns setof ta.runtime_binding
      language sql strict security definer set search_path=pg_catalog as
      $$select * from ta.runtime_bindings(null,null,t,u) where t is not null and u is not null$$;
    reset role;
    grant execute on function ta_testnet.c2b_fixture_bindings(uuid,uuid) to ${identity}`);
  for(const owner of [quotaOwner,identityOwner]){
    await db.query("revoke create on schema ta_testnet from "+owner);
    const {rows:[o]}=await db.query(`select rolcanlogin,rolsuper,rolbypassrls,rolcreatedb,rolcreaterole,rolinherit,rolreplication,
      exists(select from pg_auth_members where member=pg_roles.oid or roleid=pg_roles.oid) as memberships,
      has_schema_privilege(rolname,'ta_testnet','CREATE') as create_schema
      from pg_roles where rolname=$1`,[owner]);
    assert.deepEqual(o,{rolcanlogin:false,rolsuper:false,rolbypassrls:false,rolcreatedb:false,rolcreaterole:false,rolinherit:false,rolreplication:false,memberships:false,create_schema:false});
  }
  const {rows:wrappers}=await db.query(`select p.proname,pg_get_userbyid(p.proowner) as owner,p.prosecdef,p.proconfig,
    exists(select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0) as public_acl
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='ta_testnet' and p.proname in ('c2b_fixture_admit_poll','c2b_fixture_bindings')
    order by p.proname`);
  assert.deepEqual(wrappers,[
    {proname:"c2b_fixture_admit_poll",owner:quotaOwner,prosecdef:true,proconfig:["search_path=pg_catalog"],public_acl:false},
    {proname:"c2b_fixture_bindings",owner:identityOwner,prosecdef:true,proconfig:["search_path=pg_catalog"],public_acl:false}
  ]);
  await assertRole(db,executor,["ta_testnet"]);await assertRole(db,quota,["ta_testnet"]);await assertRole(db,identity,["ta_testnet"]);
  equalInventory(await inventory(db,executor,"ta_testnet"),manifest.executor);
  equalInventory(await inventory(db,quota,"ta_testnet"),{...empty,functions:[manifest.quota.fixtureFunction]});
  // Existing PUBLIC grants in ta are visible at object ACL level but cannot
  // execute without schema USAGE. Never grant any of these roles USAGE on ta.
  for(const role of [executor,quota,identity])equalInventory(await inventory(db,role,"ta"),{...empty,functions:manifest.baselinePublicTaFunctions});
  equalInventory(await inventory(db,identity,"ta_testnet"),{...empty,functions:[manifest.identity.fixtureFunction]});
  equalInventory(await inventory(db,quotaOwner,"ta_testnet"),{...empty,functions:["admit_request(text,integer)",manifest.quota.fixtureFunction]});
  equalInventory(await inventory(db,identityOwner,"ta_testnet"),{...empty,functions:[manifest.identity.fixtureFunction]});
  equalInventory(await inventory(db,quotaOwner,"ta"),{...empty,functions:manifest.baselinePublicTaFunctions});
  equalInventory(await inventory(db,identityOwner,"ta"),{...empty,functions:[...manifest.baselinePublicTaFunctions,manifest.identity.underlyingFunction]});
  const connect=async role=>{const c=new Client({...config,user:role,password:pass[role]});await c.connect();clients.push(c);return c;};
  const e=await connect(executor),q=await connect(quota),i=await connect(identity);
  for(const c of [e,q,i]){await deny(c,"set role ta_paper_operator");await deny(c,"select ta.intelligence_step('fixture')");}
  await deny(e,"delete from ta_testnet.broker_account");await deny(e,"update ta_testnet.release_admission set attempt_sha=null");
  await deny(e,"select * from ta_testnet.owner_resolution");await deny(e,"select * from ta_testnet.command_receipt");
  await deny(e,"select ta_testnet.retire(null,null,null,null,null,null,null)");
  await deny(e,"update ta_testnet.event set kind='unknown'");await deny(e,"delete from ta_testnet.fill");
  await deny(e,"select * from ta.web_session");await deny(q,"select * from ta_testnet.broker_account");
  await deny(q,"select ta_testnet.admit_request('emergency',0)");await deny(q,"select * from ta_testnet.request_budget");
  await deny(i,"select * from ta.web_session");await deny(i,"select * from ta.runtime_bindings(null,null,null,null)");
  assert.equal((await i.query("select * from ta_testnet.c2b_fixture_bindings(null,null)")).rowCount,0);
  assert.equal((await i.query("select * from ta_testnet.c2b_fixture_bindings($1,$2)",[randomUUID(),randomUUID()])).rowCount,0);
  // Execute existing storage operations through the restricted role (synthetic records, no transport).
  const scope={tenantId:randomUUID(),memberId:randomUUID()},other={tenantId:randomUUID(),memberId:randomUUID()};
  for(const [sc,state] of [[scope,"ready"],[other,"revoked"]]){
    const issuer="https://fixture.invalid",subject=randomUUID();
    await db.query("insert into ta.tenant values($1,'active')",[sc.tenantId]);
    await db.query("insert into ta.member values($1,$2,$3,$4,'active')",[sc.tenantId,sc.memberId,issuer,subject]);
    await db.query("insert into ta.runtime_binding(issuer,subject,tenant_id,member_id,paper_id,backtest_id,state) values($1,$2,$3,$4,$5,$6,$7)",
      [issuer,subject,sc.tenantId,sc.memberId,randomUUID(),randomUUID(),state]);
    const rows=(await i.query("select tenant_id,member_id,state from ta_testnet.c2b_fixture_bindings($1,$2)",[sc.tenantId,sc.memberId])).rows;
    assert.deepEqual(rows,[{tenant_id:sc.tenantId,member_id:sc.memberId,state}]);
  }
  assert.equal((await i.query("select * from ta_testnet.c2b_fixture_bindings($1,$2)",[scope.tenantId,other.memberId])).rowCount,0);
  await db.query(`insert into ta_testnet.broker_account(tenant_id,member_id,provider,environment,encrypted_credentials,account_hint,verified_venue_id,state)
    values($1,$2,'delta-india','india-testnet','fixture'::bytea,'fixture','123456','connected')`,[scope.tenantId,scope.memberId]);
  const bot={...scope,id:randomUUID(),revision:1,state:"stopped",instrumentId:"17",symbol:"fixture",strategyId:"trend",frame:"5m",
    positionSize:"1",maxPositionSize:"1",maxDailyLoss:"1",stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null};
  const legacyPassword=readFileSync(rolesFile,"utf8").match(/^B10_OPERATOR_PASSWORD=(\w+)$/m)?.[1];
  assert.ok(legacyPassword);
  const old=createPostgresTestnetStore(new Pool({...config,user:legacy,password:legacyPassword}));
  const store=createPostgresTestnetStore(new Pool({...config,user:executor,password:pass[executor]}));
  try{
    await old.insertBot(bot);
    const account=await store.getBroker(scope);assert.equal(account.generation,"1");
    assert.equal(await store.refreshBroker({...account,lastError:"fixture"}),true);
    assert.equal((await store.listBots(scope)).length,1);
    await store.appendActivity(bot.id,scope,"fixture","fixture");
    assert.equal(await store.entryAdmissionOpen(),true);
    assert.equal(await store.isQuarantined(bot.id),false);
    assert.equal(await store.instrumentBlocked(scope,"17","fixture"),false);
    assert.equal(await store.beginDailyRiskEvaluation(bot,"2026-12-30"),"pending");
    assert.equal(await store.completeDailyRiskEvaluation(bot,"2026-12-30",false),true);
    const intent={...scope,botId:bot.id,clientId:randomUUID().replaceAll("-",""),instrumentId:"17",
      terms:{action:"close",product:"17",side:"sell",size:1,limit:null},reservation:"1"};
    await store.beginIntent(intent);assert.equal((await store.listUnresolvedIntents(bot.id)).length,1);
    // One persisted budget shared by wrapper and executor, not mock priorities.
    const before=await store.requestMetrics();
    assert.equal((await q.query("select ta_testnet.c2b_fixture_admit_poll(0) as ok")).rows[0].ok,true);
    assert.equal(await store.admitRequest("poll",0),true);
    assert.equal(Number((await store.requestMetrics()).admitted)-Number(before.admitted),2);
    // Fill the disposable persisted window exactly to each original ceiling.
    // No provider request; seed the fixture budget only. Next narrower
    // priority must deny, next higher priority can still admit.
    for(const [kind,next] of [["poll","entry"],["entry","reconcile"],["reconcile","emergency"],["emergency",null]]){
      await db.query("update ta_testnet.request_budget set admissions=array_fill(clock_timestamp(),array[$1::int]),blocked_until='-infinity' where provider='delta-india-testnet'",[manifest.quota.limits[kind]]);
      assert.equal(kind==="poll"?(await q.query("select ta_testnet.c2b_fixture_admit_poll(0) as ok")).rows[0].ok:await store.admitRequest(kind,0),false);
      if(next)assert.equal(await store.admitRequest(next,0),true);
    }
    assert.equal((await q.query("select ta_testnet.c2b_fixture_admit_poll(1) as ok")).rows[0].ok,false);
    assert.equal(await store.admitRequest("emergency",0),false);
    await assert.rejects(q.query("select ta_testnet.c2b_fixture_admit_poll(86401)"));
  }finally{await Promise.all([old.close(),store.close()]);}
  // Only this ephemeral cluster simulates revoking legacy TESTNET rights.
  await db.query("revoke all on all tables in schema ta_testnet from ta_paper_operator");
  await db.query("revoke select(bot_id) on ta_testnet.owner_resolution from ta_paper_operator");
  await db.query("revoke all on all sequences in schema ta_testnet from ta_paper_operator");
  await db.query("revoke all on all functions in schema ta_testnet from ta_paper_operator");
  await db.query("revoke all on schema ta_testnet from ta_paper_operator");
  equalInventory(await inventory(db,legacy,"ta_testnet"),empty);
  equalInventory(await inventory(db,legacy,"ta"),paperBefore);
  const oldClient=new Client({...config,user:legacy,password:legacyPassword});await oldClient.connect();clients.push(oldClient);
  assert.equal((await oldClient.query("select mode from ta.environment")).rows[0].mode,"PAPER");
  await deny(oldClient,"select * from ta_testnet.broker_account");
  await deny(oldClient,"select ta_testnet.admit_request('poll',0)");
  console.log("PASS: disposable PG16 inventory, executor store, scoped identity, shared poll quota, legacy PAPER ACL and denies");
}finally{
  await Promise.allSettled([...clients.map(c=>c.end()),...(db?[db.end()]:[])]);
  const stopped=spawnSync(join(bin,"pg_ctl"),["-D",data,"-m","immediate","-w","stop"],{env:shellEnv,stdio:"ignore",timeout:15000});
  const status=spawnSync(join(bin,"pg_ctl"),["-D",data,"status"],{env:shellEnv,stdio:"ignore",timeout:5000});
  if(stopped.status!==0&&status.status!==3&&status.status!==4)throw Error("Disposable fixture cleanup needs attention");
  rmSync(tmp,{recursive:true,force:true});
}
