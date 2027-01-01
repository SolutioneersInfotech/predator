// Offline only: a self-owned ephemeral PG16 cluster, no external endpoint,
// credentials, role names, migrations or activation input accepted.
import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import {mkdtempSync,realpathSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {createServer} from "node:net";
import {Client,Pool} from "pg";
import {verifier} from "../../db/scripts/admin.mjs";
import {paperOperator} from "../../src/paper/store.ts";
import {createPostgresTestnetStore} from "../../src/testnet/store.ts";
import {createTestnetControlService} from "../../src/testnet/service.ts";
import {createDedicatedPollBudget} from "../../src/testnet/pollBudget.ts";
import {createDedicatedSpotAdmission} from "../../src/testnet/spotAdmission.ts";
const caller="ta_paper_testnet_kernel";
const bin=realpathSync(process.argv[2]??"");
assert.equal(process.argv.length,3);
const root=realpathSync(new URL("../../",import.meta.url));
const tmp=realpathSync(mkdtempSync(join(tmpdir(),"b29-kernel-privileges-")));
const data=join(tmp,"data"),pw=()=>randomBytes(32).toString("hex"),adminPassword=pw(),password=pw();
const shellEnv={PATH:process.env.PATH??"/usr/bin:/bin",HOME:tmp,LANG:"C",
 ...(process.env.LD_LIBRARY_PATH?{LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH}:{})};
function execute(program,args,env=shellEnv){
 const r=spawnSync(program,args,{cwd:root,env,stdio:"ignore",timeout:120000});
 if(r.status!==0)throw Error("Disposable fixture subprocess failed: "+program.split("/").pop());
}
const port=await new Promise((done,reject)=>{
 const s=createServer();s.once("error",reject);s.listen(0,"127.0.0.1",()=>{const n=s.address().port;s.close(()=>done(n));});
});
const config={host:"127.0.0.1",port,database:"ta_paper",user:"postgres",password:adminPassword,ssl:false};
const env={B03_HOST:"127.0.0.1",B03_PORT:String(port),TA_TESTNET_KERNEL_PASSWORD:password};
const manifest=JSON.parse(readFileSync(join(root,"docs/runtime/fixtures/b29-kernel-privileges.json"),"utf8"));
const legacy="ta_paper_operator",empty={tables:{},columns:{},sequences:[],functions:[]};
const tablePrivs=["SELECT","INSERT","UPDATE","DELETE","TRUNCATE","REFERENCES","TRIGGER"],columnPrivs=["SELECT","INSERT","UPDATE","REFERENCES"];
const sorted=a=>[...a].sort();
function canonical(v){return JSON.stringify(Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,Array.isArray(v)?sorted(v):JSON.parse(canonical(v))])));}
function equal(a,b){assert.equal(canonical(a),canonical(b));}
async function inventory(db,role,schema){
 const out={tables:{},columns:{},sequences:[],functions:[]};
 for(const r of (await db.query(`select c.relname,array(select p from unnest($3::text[]) p where has_table_privilege($1,c.oid,p)) as rights
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname=$2 and c.relkind in ('r','v','m','p','f')`,[role,schema,tablePrivs])).rows)if(r.rights.length)out.tables[r.relname]=r.rights;
 for(const r of (await db.query(`select c.relname,a.attname,array(select p from unnest($3::text[]) p
 where has_column_privilege($1,c.oid,a.attnum,p) and not has_table_privilege($1,c.oid,p)) as rights
 from pg_class c join pg_namespace n on n.oid=c.relnamespace join pg_attribute a on a.attrelid=c.oid
 where n.nspname=$2 and c.relkind in ('r','v','m','p','f') and a.attnum>0 and not a.attisdropped`,[role,schema,columnPrivs])).rows)if(r.rights.length)out.columns[r.relname+"."+r.attname]=r.rights;
 for(const r of (await db.query(`select c.relname,array(select p from unnest(array['USAGE','SELECT','UPDATE']) p where has_sequence_privilege($1,c.oid,p)) as rights
 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname=$2 and c.relkind='S'`,[role,schema])).rows)if(r.rights.length){assert.deepEqual(r.rights,["USAGE"]);out.sequences.push(r.relname);}
 out.functions=(await db.query(`select p.oid::regprocedure::text as name from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname=$2 and has_function_privilege($1,p.oid,'EXECUTE')`,[role,schema])).rows.map(r=>r.name.replace(schema+".","").replaceAll(", ",","));
 return out;
}
const name=x=>{assert.match(x,/^[a-z_][a-z0-9_]*$/);return x;};
async function grants(db,role,rights){
 for(const [t,ps] of Object.entries(rights.tables))await db.query("grant "+ps.join(",")+" on ta_testnet."+name(t)+" to "+role);
 for(const [field,ps] of Object.entries(rights.columns)){
  const [t,c]=field.split(".");for(const p of ps)await db.query("grant "+p+"("+name(c)+") on ta_testnet."+name(t)+" to "+role);
 }
 for(const s of rights.sequences)await db.query("grant usage on sequence ta_testnet."+name(s)+" to "+role);
 for(const f of rights.functions){assert.match(f,/^[a-z_][a-z0-9_]*\([a-z0-9_.,]*\)$/);await db.query("grant execute on function ta_testnet."+f+" to "+role);}
}
async function readiness(db,role){
 // Rehearsal only: exact identity, privilege inventory, no inheritance,
 // application object ownership, grant options or foreign DB/schema access.
 const {rows:[r]}=await db.query(`select rolcanlogin and not (rolinherit or rolsuper or rolbypassrls or rolcreatedb or rolcreaterole or rolreplication)
 and not exists(select from pg_auth_members where member=a.oid or roleid=a.oid)
 and has_database_privilege(a.oid,'ta_paper','CONNECT')
 and not exists(select from pg_database d where d.datallowconn and ((d.datname<>'ta_paper' and has_database_privilege(a.oid,d.oid,'CONNECT')) or has_database_privilege(a.oid,d.oid,'CREATE,TEMPORARY')))
 and has_schema_privilege(a.oid,'ta_testnet','USAGE')
 and not exists(select from pg_namespace n where left(n.nspname,3)<>'pg_' and n.nspname<>'information_schema' and
  (has_schema_privilege(a.oid,n.oid,'CREATE') or (n.nspname not in ('public','ta_testnet') and has_schema_privilege(a.oid,n.oid,'USAGE'))))
 and not exists(select from pg_class where relowner=a.oid)
 and not exists(select from pg_proc where proowner=a.oid)
 and not exists(select from pg_namespace where nspowner=a.oid)
 and not exists(select from pg_database where datdba=a.oid)
 and not exists(select from pg_type where typowner=a.oid)
 and not exists(select from pg_default_acl d cross join lateral aclexplode(d.defaclacl) x where d.defaclrole=a.oid or x.grantee=a.oid)
 and not exists(select from pg_class c cross join lateral aclexplode(c.relacl) x where x.grantee=a.oid and x.is_grantable)
 and not exists(select from pg_attribute c cross join lateral aclexplode(c.attacl) x where x.grantee=a.oid and x.is_grantable)
 and not exists(select from pg_proc c cross join lateral aclexplode(c.proacl) x where x.grantee=a.oid and x.is_grantable)
 and not exists(select from pg_proc c cross join lateral aclexplode(coalesce(c.proacl,acldefault('f',c.proowner))) x
   where c.pronamespace=to_regnamespace('ta_testnet') and x.grantee=0)
 and not exists(select from pg_class c cross join lateral aclexplode(c.relacl) x where c.relnamespace=to_regnamespace('ta_testnet') and x.grantee=0)
 and not exists(select from pg_attribute c join pg_class r on r.oid=c.attrelid cross join lateral aclexplode(c.attacl) x where r.relnamespace=to_regnamespace('ta_testnet') and x.grantee=0)
 and not exists(select from pg_namespace c cross join lateral aclexplode(c.nspacl) x where x.grantee=a.oid and x.is_grantable)
 and not exists(select from pg_database c cross join lateral aclexplode(c.datacl) x where x.grantee=a.oid and x.is_grantable)
 as ready from pg_roles a where rolname=$1`,[role]);
 return role===caller&&r?.ready===true&&canonical(await inventory(db,role,"ta_testnet"))===canonical(manifest.kernel)
 &&canonical(await inventory(db,role,"ta"))===canonical({...empty,functions:manifest.publicTaFunctions});
}
let db,client,old,store,service,poll,spot,started=false;
const deny=(c,sql)=>assert.rejects(c.query(sql),{code:"42501"});
try{
 writeFileSync(join(tmp,"pw"),adminPassword+"\n",{mode:0o600});
 execute(join(bin,"initdb"),["-D",data,"--auth=scram-sha-256","--username=postgres","--pwfile="+join(tmp,"pw"),"--no-locale"]);
 execute(join(bin,"pg_ctl"),["-D",data,"-l",join(tmp,"server.log"),"-o",`-h 127.0.0.1 -p ${port} -c unix_socket_directories='' -c shared_buffers=16MB -c max_connections=32`,"-w","start"]);started=true;
 const adminEnv={...shellEnv,B03_HOST:"127.0.0.1",B03_PORT:String(port),B03_ADMIN_USER:"postgres",B03_ADMIN_PASSWORD:adminPassword,TA_BOOTSTRAP:"fresh-dedicated-pg16"};
 const check=new Client({...config,database:"postgres"});await check.connect();try{assert.equal((await check.query("show data_directory")).rows[0].data_directory,data);}finally{await check.end();}
 execute(process.execPath,["--input-type=module","-e",'import {bootstrap} from "./deploy/gcp/bootstrap.mjs"; await bootstrap(process.argv[1]);',join(tmp,"roles")],adminEnv);
 db=new Client(config);await db.connect();assert.equal((await db.query("show data_directory")).rows[0].data_directory,data);
 assert.equal((await db.query("select max(version) as v from b03_admin.migrations")).rows[0].v,manifest.basesThroughMigration);
 const paperBefore=await inventory(db,legacy,"ta"),oldPassword=readFileSync(join(tmp,"roles"),"utf8").match(/^B10_OPERATOR_PASSWORD=(\w+)$/m)?.[1];assert.ok(oldPassword);
 equal(await inventory(db,legacy,"ta_testnet"),manifest.legacyBefore);
 for(const f of manifest.paperRetainedFunctions)assert.ok(paperBefore.functions.includes(f));
 assert.equal(await readiness(db,legacy),false);
 await db.query(`create role ${caller} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(password)}';
 grant connect on database ta_paper to ${caller};grant usage on schema ta_testnet to ${caller}`);
 assert.equal(await readiness(db,caller),false);await grants(db,caller,manifest.kernel);
 assert.equal(await readiness(db,caller),true);
 client=new Client({...config,user:caller,password});await client.connect();
 assert.deepEqual((await client.query("select current_user as current_role,session_user as login,current_database() as db")).rows,[{current_role:caller,login:caller,db:"ta_paper"}]);
 const foreign=new Client({...config,user:caller,password,database:"ta_backtest"});try{await assert.rejects(foreign.connect(),{code:"42501"});}finally{await foreign.end().catch(()=>{});}
 for(const sql of ["select * from ta.web_session","select * from ta.retirement_attestation","select * from ta.runtime_bindings(null,null,null,null)","select ta.b10_status(0)","select ta.intelligence_step('fixture')","set role ta_paper_operator","set role ta_paper_identity","select * from ta_testnet.request_budget","update ta_testnet.release_admission set attempt_sha=null","update ta_testnet.intent set terms=terms","update ta_testnet.bot set strategy_id=strategy_id","update ta_testnet.command_receipt set fingerprint=fingerprint","update ta_testnet.broker_account set tenant_id=tenant_id","delete from ta_testnet.intent","update ta_testnet.event set facts=facts","insert into ta_testnet.retirement(bot_id) values(null)"])await deny(client,sql);
 for(const [grant,revoke] of [
 ["grant update on ta_testnet.intent to "+caller,"revoke update on ta_testnet.intent from "+caller],
 ["grant select on ta_testnet.request_budget to "+caller,"revoke select on ta_testnet.request_budget from "+caller],
 ["grant usage on schema ta to "+caller,"revoke usage on schema ta from "+caller],
 ["grant ta_paper_operator to "+caller,"revoke ta_paper_operator from "+caller],
 ["grant select on ta_testnet.bot to "+caller+" with grant option","revoke grant option for select on ta_testnet.bot from "+caller],
 ["grant execute on function ta_testnet.retire(uuid,uuid,uuid,integer,bigint,text,jsonb) to public","revoke execute on function ta_testnet.retire(uuid,uuid,uuid,integer,bigint,text,jsonb) from public"]
 ]){
  await db.query(grant);try{assert.equal(await readiness(db,caller),false);}finally{await db.query(revoke);await grants(db,caller,manifest.kernel);}
  assert.equal(await readiness(db,caller),true);
 }
 // Both independent infrastructure roles in same cluster, exact original ports.
 const pollPassword=pw(),spotPassword=pw();
 for(const [r,secret] of [["ta_paper_poll",pollPassword],["ta_paper_spot_admission",spotPassword]]){
  const owner=r+"_definer";await db.query(`create role ${r} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(secret)}';
  create role ${owner} nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
  grant connect on database ta_paper to ${r};grant usage on schema ta_testnet to ${r},${owner};
  alter default privileges for role ${owner} revoke execute on functions from public;
  grant create on schema ta_testnet to ${owner}`);
  const fn=r.endsWith("_poll")?"admit_poll(integer)":"spot_admission_open()";
  if(r.endsWith("_poll"))await db.query(`grant execute on function ta_testnet.admit_request(text,integer) to ${owner};alter function ta_testnet.${fn} security definer`);
  else await db.query(`grant select(singleton,attempt_sha) on ta_testnet.release_admission to ${owner};
   create function ta_testnet.spot_admission_open() returns boolean language sql stable security definer set search_path=pg_catalog,pg_temp as
   $$select coalesce((select attempt_sha is null from ta_testnet.release_admission where singleton),false)$$;
   revoke all on function ta_testnet.spot_admission_open() from public`);
  await db.query(`alter function ta_testnet.${fn} owner to ${owner};revoke create on schema ta_testnet from ${owner};grant execute on function ta_testnet.${fn} to ${r}`);
 }
 poll=await createDedicatedPollBudget({...env,TA_DELTA_POLL_PASSWORD:pollPassword});
 spot=await createDedicatedSpotAdmission({...env,TA_SPOT_ADMISSION_PASSWORD:spotPassword});
 assert.equal(await spot.open(),true);
 await db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
 assert.equal(await poll.admit(0),true);
 for(const [r,secret] of [["ta_paper_poll",pollPassword],["ta_paper_spot_admission",spotPassword]]){
  const c=new Client({...config,user:r,password:secret});await c.connect();try{
   for(const sql of ["select * from ta_testnet.broker_account","select * from ta_testnet.intent","select * from ta_testnet.release_admission","select ta_testnet.admit_request('emergency',0)","set role "+caller,"select * from ta.web_session"])await deny(c,sql);
  }finally{await c.end();}
 }
 // Remove TESTNET rights from legacy PAPER *only in this disposable cluster*.
 await db.query("revoke all on all tables in schema ta_testnet from ta_paper_operator;revoke select(bot_id) on ta_testnet.owner_resolution from ta_paper_operator;revoke all on all sequences in schema ta_testnet from ta_paper_operator;revoke all on all functions in schema ta_testnet from ta_paper_operator;revoke all on schema ta_testnet from ta_paper_operator");
 equal(await inventory(db,legacy,"ta_testnet"),empty);equal(await inventory(db,legacy,"ta"),paperBefore);
 old=new Client({...config,user:legacy,password:oldPassword});await old.connect();
 assert.equal((await old.query("select mode from ta.environment")).rows[0].mode,"PAPER");
 await db.query(readFileSync(join(root,"integration/seed.sql"),"utf8"));
 const paper=paperOperator({...env,B10_OPERATOR_PASSWORD:oldPassword});
 try{
  const actor={tenantId:"00000000-0000-4000-8000-000000000001",memberId:"00000000-0000-4000-8000-000000000002",accountId:randomUUID()};
  const at=Date.now();await paper.create(actor,actor.accountId);const st=await paper.status(actor,at);
  assert.equal(st.lifecycle,"stopped");assert.equal(st.portfolio.cashUSD,"1000");
  await paper.command(actor,"start",st.revision,at);assert.equal((await paper.status(actor,at)).lifecycle,"running");
 }finally{await paper.close();}
 for(const sql of ["select encrypted_credentials from ta_testnet.broker_account","select * from ta_testnet.intent","select * from ta_testnet.event","select * from ta_testnet.fill","select * from ta_testnet.command_receipt","update ta_testnet.intent set state='unknown'","select ta_testnet.admit_request('poll',0)","set role "+caller])await deny(old,sql);
 assert.equal(await readiness(db,caller),true);assert.equal(await spot.open(),true);assert.equal(await poll.admit(0),true);
 // Actual integrated service/store operations through new restricted kernel
 // login, synthetic fixture values, no provider transport other than mock GET.
 const scope={tenantId:randomUUID(),memberId:randomUUID()},apiKey=randomUUID(),apiSecret=randomUUID();
 await db.query("insert into ta.tenant values($1,'active')",[scope.tenantId]);await db.query("insert into ta.member values($1,$2,'fixture',$3,'active')",[scope.tenantId,scope.memberId,randomUUID()]);
 store=createPostgresTestnetStore(new Pool({...config,user:caller,password}));
 let calls=0,venue=1234567;
 service=createTestnetControlService({TA_TESTNET_ARMED:"1",TA_TESTNET_SECRET_KEY:randomUUID()},store,async(url,init)=>{
  assert.equal(init.method,"GET");calls++;
  const p=url.pathname,result=p.endsWith("balances")?[{user_id:venue,asset_symbol:"USD",balance:"100"}]:
   p.endsWith("trading_preferences")?{user_id:venue}:p.endsWith("products")?[{id:91,symbol:"BTCUSD",contract_type:"perpetual_futures",state:"live",tick_size:"0.5",contract_value:"0.001",settling_asset:{symbol:"USD"}}]:[];
  return Response.json({success:true,result,meta:{after:null}});
 });
 const reset=()=>db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
 await reset();assert.equal((await service.enroll(scope,{apiKey,apiSecret})).state,"connected");
 assert.deepEqual(await service.revealApiKey(scope),{apiKey});
 await reset();const cmd={action:"create",instrumentId:"91",strategyId:"TA-001.futures@1",frame:"5m",positionSize:"1",maxPositionSize:"2",maxDailyLoss:"10",stopLossPct:"1",takeProfitPct:"2"};
 const key=randomUUID(),created=await service.command(scope,cmd,key);assert.equal(created.bot.state,"stopped");
 const before=calls;assert.deepEqual(await service.command(scope,cmd,key),created);assert.equal(calls,before);
 await reset();assert.equal((await service.command(scope,{action:"start",id:created.bot.id,revision:created.bot.revision},randomUUID())).bot.state,"running");
 const bot=await store.getBot(scope,created.bot.id),account=await store.getBroker(scope);
 assert.equal(account.state,"connected");assert.ok(bot);
 await store.appendActivity(bot.id,scope,"fixture","fixture");
 const day=(await db.query("select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as day")).rows[0].day;
 assert.equal(await store.beginDailyRiskEvaluation(bot,day),"pending");assert.equal(await store.completeDailyRiskEvaluation(bot,day,false),true);
 const intent={...scope,botId:bot.id,clientId:randomUUID().replaceAll("-",""),instrumentId:bot.instrumentId,reservation:"1",terms:{action:"open",product:bot.instrumentId,side:"buy",size:1,limit:null,candleClose:Math.floor(Date.now()/1000),riskBasis:{currency:"USD",multiplier:"1",venueUserId:account.venueUserId,generation:account.generation,admittedAt:Date.now(),flatGenesis:true}}};
 await store.withLock(scope,bot.instrumentId,async()=>{await store.beginExecutionIntent(intent,account.generation,day);await store.recordNotDispatched(bot,intent.clientId,"expired_before_dispatch");},account.venueUserId);
 assert.equal((await store.listUnresolvedIntents(bot.id)).length,0);
 // Retirement needs the separate attestation authority; no identity
 // credential supplied and no direct identity-table grant to kernel.
 assert.ok(await store.retirementFacts(scope,bot.id));
 await reset();await assert.rejects(service.disconnect(scope,async work=>work()),{status:409});
 assert.equal((await store.getBroker(scope)).state,"connected");
 const pristine={tenantId:randomUUID(),memberId:randomUUID()};venue++;
 await db.query("insert into ta.tenant values($1,'active')",[pristine.tenantId]);await db.query("insert into ta.member values($1,$2,'fixture',$3,'active')",[pristine.tenantId,pristine.memberId,randomUUID()]);
 await reset();assert.equal((await service.enroll(pristine,{apiKey:randomUUID(),apiSecret:randomUUID()})).state,"connected");
 await reset();const fresh=await service.command(pristine,cmd,randomUUID());
 await reset();assert.equal((await service.command(pristine,{action:"start",id:fresh.bot.id,revision:fresh.bot.revision},randomUUID())).bot.state,"running");
 await reset();assert.equal((await service.disconnect(pristine,async work=>work())).state,"disconnected");
 assert.equal((await store.getBroker(pristine)).state,"disconnected");
 assert.equal((await store.getBot(pristine,fresh.bot.id)).state,"stopped");
 assert.equal(await readiness(db,caller),true);
 console.log("PASS disposable PG16 kernel exact ACL; stripped PAPER inventory; poll/spot isolation; actual enrollment/reveal/create/start/receipt/intent-abort/disconnect mock GET; independent identity attestation remains blocked");
}finally{
 await Promise.resolve().then(()=>service?.close()).catch(()=>{});await store?.close().catch(()=>{});await poll?.close().catch(()=>{});await spot?.close().catch(()=>{});
 await client?.end().catch(()=>{});await old?.end().catch(()=>{});await db?.end().catch(()=>{});
 if(started)execute(join(bin,"pg_ctl"),["-D",data,"-m","immediate","-w","stop"]);rmSync(tmp,{recursive:true,force:true});
}
