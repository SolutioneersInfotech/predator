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
import {createPostgresTestnetStore,TestnetBusyError,TestnetDeploymentDrainError} from "../../src/testnet/store.ts";
import {createDedicatedPollBudget} from "../../src/testnet/pollBudget.ts";

const root=realpathSync(new URL("../../",import.meta.url));
const manifest=JSON.parse(readFileSync(join(root,"docs/runtime/fixtures/b29-c2b-capabilities.json")));
const bin=realpathSync(process.argv[2]??"");
assert.equal(process.argv.length,3,"Supply only local PostgreSQL 16 binary directory");
const tmp=realpathSync(mkdtempSync(join(tmpdir(),"b29-c2b-fixture-")));
const data=join(tmp,"data"),rolesFile=join(tmp,"roles"),secret=()=>randomBytes(32).toString("hex");
const password=secret();
const roleNames={executor:"c2b_fixture_executor",quota:"c2b_fixture_quota",identity:"c2b_fixture_identity",fill:"c2b_fixture_fill"};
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
    const [table,col]=name.split(".");for(const privilege of ps)await db.query("grant "+privilege+"("+identifier(col)+") on ta_testnet."+identifier(table)+" to "+role);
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
// Isolated prototype only: one role can ingest via function, not direct
// INSERT. The durable intent/bot/account relationship is checked under row
// locks; this is not a venue receipt authentication or financial settlement.
async function scopedFillRehearsal(db,client,role,bot,scope,other,account,observed,aborted,uncertain,store,candidate){
  const owner="c2b_fixture_fill_definer",fn=manifest.scopedFillFixture.function;
  await db.query("create role "+owner+" nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication");
  await db.query("alter default privileges for role "+owner+" revoke execute on functions from public");
  await db.query("grant usage,create on schema ta_testnet to "+owner);
  // FOR SHARE on the three relations requires UPDATE on at least one
  // column. The non-login, static definer gets only updated_at for locks.
  await grantInventory(db,owner,{...empty,columns:manifest.scopedFillFixture.ownerColumns});
  await db.query(`set role ${owner};
    create function ta_testnet.c2b_fixture_ingest_fill(t uuid,m uuid,bid uuid,product text,gen text,c text,fid text,facts jsonb)
    returns boolean language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
    declare r record; prior record; canon text;
    begin
      if t is null or m is null or bid is null or product is null or gen is null or c is null or fid is null or facts is null
        or product !~ '^[1-9][0-9]{0,19}$' or gen !~ '^[1-9][0-9]{0,18}$' or c !~ '^[a-f0-9]{32}$'
        or fid !~ '^([a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$'
        or jsonb_typeof(facts)<>'object' or octet_length(facts::text)>65536
        then raise exception 'fixture fill held'; end if;
      canon:=replace(fid,'-','');
      -- Fixture-only alias serialization; no claim of the existing venue
      -- ownership lock or compatibility with other direct writers.
      perform pg_advisory_xact_lock(hashtextextended('c2b-fixture-fill:'||canon,0));
      select i.state,i.venue_order_id,i.terms,b.symbol,a.verified_venue_id,a.generation,a.state as account_state
        into r from ta_testnet.intent i
        join ta_testnet.bot b on (b.id,b.tenant_id,b.member_id,b.instrument_id)=(i.bot_id,i.tenant_id,i.member_id,i.instrument_id)
        join ta_testnet.broker_account a on (a.tenant_id,a.member_id)=(i.tenant_id,i.member_id)
        where (i.client_id,i.bot_id,i.tenant_id,i.member_id,i.instrument_id)=(c,bid,t,m,product)
        for share of i,b,a;
      if not found or r.state not in ('acknowledged','observed_working','unknown','canceling','observed_filled','observed_canceled')
        or r.account_state is distinct from 'connected' or r.generation::text is distinct from gen
        or r.verified_venue_id is null or r.verified_venue_id !~ '^[1-9][0-9]{0,19}$'
        or r.venue_order_id is null or r.venue_order_id !~ '^[1-9][0-9]{0,19}$'
        or jsonb_typeof(r.terms#>'{riskBasis,generation}') is distinct from 'string'
        or jsonb_typeof(r.terms#>'{riskBasis,venueUserId}') is distinct from 'string'
        or r.terms#>>'{riskBasis,generation}' is distinct from gen
        or r.terms#>>'{riskBasis,venueUserId}' is distinct from r.verified_venue_id
        or jsonb_typeof(r.terms->'product') is distinct from 'string' or r.terms->>'product' is distinct from product
        or coalesce(r.terms->>'side','') not in ('buy','sell')
        or jsonb_typeof(facts->'id') is distinct from 'string' or facts->>'id' is distinct from fid
        or jsonb_typeof(facts->'order_id') is distinct from 'string'
        or facts->>'order_id' is distinct from r.venue_order_id
        or jsonb_typeof(facts->'product_id') is distinct from 'string'
        or facts->>'product_id' is distinct from product
        or facts->>'side' is distinct from r.terms->>'side'
        or coalesce(jsonb_typeof(facts->'size'),'') not in ('string','number') or coalesce(facts->>'size','') !~ '^[1-9][0-9]{0,14}$'
        or (facts ? 'user_id' and (jsonb_typeof(facts->'user_id') is distinct from 'string' or facts->>'user_id' is distinct from r.verified_venue_id))
        or (facts ? 'client_order_id' and (jsonb_typeof(facts->'client_order_id') is distinct from 'string' or facts->>'client_order_id' is distinct from c))
        or (facts ? 'product_symbol' and facts->>'product_symbol' is distinct from r.symbol)
        or (facts ? 'fill_type' and facts->>'fill_type' is distinct from 'normal')
        or (facts ? 'product' and (jsonb_typeof(facts->'product') is distinct from 'object'
          or (facts->'product' ? 'id' and (jsonb_typeof(facts#>'{product,id}') is distinct from 'string' or facts#>>'{product,id}' is distinct from product))
          or (facts->'product' ? 'symbol' and facts#>>'{product,symbol}' is distinct from r.symbol)))
        then raise exception 'fixture fill held'; end if;
      -- Same raw ID, exact client/bot and equal persisted jsonb may replay.
      -- Alternate UUID spellings are held (no normalization of raw identity).
      if exists(select from ta_testnet.fill where venue_id ~* '^([a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$'
          and lower(replace(venue_id,'-',''))=canon and venue_id<>fid)
        then raise exception 'fixture fill held'; end if;
      select x.client_id,x.bot_id,x.facts into prior from ta_testnet.fill x where x.venue_id=fid;
      if found then
        if (prior.client_id,prior.bot_id,prior.facts) is distinct from (c,bid,facts) then raise exception 'fixture fill conflict'; end if;
        return false;
      end if;
      -- Unknown without durable venue order binding or terminal/new late
      -- evidence is deliberately held by this prototype, not discarded or
      -- treated as flat; existing reconciliation is NOT replaced.
      if r.state not in ('acknowledged','observed_working','unknown','canceling')
        then raise exception 'fixture fill held'; end if;
      insert into ta_testnet.fill(venue_id,client_id,bot_id,facts) values(fid,c,bid,facts) on conflict do nothing;
      if found then return true; end if;
      select x.client_id,x.bot_id,x.facts into prior from ta_testnet.fill x where x.venue_id=fid;
      if not found or (prior.client_id,prior.bot_id,prior.facts) is distinct from (c,bid,facts)
        then raise exception 'fixture fill conflict'; end if;
      return false;
    end $$;
    reset role;
    grant execute on function ta_testnet.${fn} to ${role}`);
  await db.query("revoke create on schema ta_testnet from "+owner);
  equalInventory(await inventory(db,role,"ta_testnet"),{...empty,functions:[fn]});
  equalInventory(await inventory(db,owner,"ta_testnet"),{...empty,columns:manifest.scopedFillFixture.ownerColumns,functions:[fn]});
  const {rows:[definer]}=await db.query(`select p.prosecdef,p.proconfig,pg_get_userbyid(p.proowner) as owner,
      r.rolcanlogin,r.rolsuper,r.rolbypassrls,r.rolinherit,r.rolcreatedb,r.rolcreaterole,r.rolreplication,
      exists(select from pg_auth_members where member=r.oid or roleid=r.oid) as membership,
      has_schema_privilege(r.rolname,'ta_testnet','CREATE') as create_schema,
      exists(select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0) as public_acl
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace join pg_roles r on r.oid=p.proowner
    where n.nspname='ta_testnet' and p.proname='c2b_fixture_ingest_fill'`);
  assert.deepEqual(definer,{prosecdef:true,proconfig:["search_path=pg_catalog, pg_temp"],owner,rolcanlogin:false,rolsuper:false,
    rolbypassrls:false,rolinherit:false,rolcreatedb:false,rolcreaterole:false,rolreplication:false,membership:false,create_schema:false,public_acl:false});
  await deny(client,"insert into ta_testnet.fill(venue_id,client_id,bot_id,facts) values('fixture','fixture',null,'{}')");
  await deny(client,"select * from ta_testnet.intent");
  await deny(client,"select * from ta_testnet.broker_account");
  await deny(client,"set role "+owner);
  await deny(client,"select ta_testnet.admit_request('emergency',0)");
  const id=randomUUID(),make=(fid=id)=>({id:fid,order_id:"777",product_id:"17",side:"buy",size:"1",user_id:account.venueUserId,
    client_order_id:observed.clientId,product:{id:"17",symbol:bot.symbol},fill_type:"normal",opaque:{source:"synthetic"}});
  const args=(patch={})=>{
    const v={tenant:scope.tenantId,member:scope.memberId,bot:bot.id,product:"17",gen:account.generation,c:observed.clientId,fid:id,facts:make(),...patch};
    return [v.tenant,v.member,v.bot,v.product,v.gen,v.c,v.fid,v.facts];
  };
  const call=async (patch,peer=client)=>(await peer.query("select ta_testnet.c2b_fixture_ingest_fill($1,$2,$3,$4,$5,$6,$7,$8) as inserted",args(patch))).rows[0].inserted;
  const count=async()=>Number((await db.query("select count(*) from ta_testnet.fill")).rows[0].count);
  // Legacy row IDs are free text: a case variant of a documented UUID
  // must not become a second fill even though new IDs are lowercase only.
  const uppercase=randomUUID().toUpperCase();
  await db.query("insert into ta_testnet.fill(venue_id,client_id,bot_id,facts) values($1,$2,$3,$4)",
    [uppercase,observed.clientId,bot.id,make(uppercase)]);
  const start=await count();
  const otherBot=randomUUID(),crossIntent=randomUUID().replaceAll("-","");
  await db.query(`insert into ta_testnet.bot(id,tenant_id,member_id,revision,state,instrument_id,symbol,strategy_id,frame,position_size,max_position_size,max_daily_loss,stop_loss_pct,take_profit_pct,leverage)
    select $1,$2,$3,1,'stopped',instrument_id,symbol,strategy_id,frame,position_size,max_position_size,max_daily_loss,stop_loss_pct,take_profit_pct,leverage from ta_testnet.bot where id=$4`,
    [otherBot,other.tenantId,other.memberId,bot.id]);
  // Existing schema independent FKs permit this synthetic inconsistent
  // attribution; the prototype must reject even when every ID exists.
  await db.query(`insert into ta_testnet.intent(client_id,bot_id,tenant_id,member_id,instrument_id,terms,reservation,state,venue_order_id)
    select $1,$2,tenant_id,member_id,instrument_id,terms,reservation,'observed_working',venue_order_id from ta_testnet.intent where client_id=$3`,
    [crossIntent,otherBot,observed.clientId]);
  const hold=async patch=>{const before=await count();await assert.rejects(call(patch),/fixture fill held/);assert.equal(await count(),before);};
  const lowercase=uppercase.toLowerCase().replaceAll("-","");
  await hold({fid:lowercase,facts:make(lowercase)});
  await hold({fid:uppercase,facts:make(uppercase)});
  for(const patch of [{tenant:other.tenantId},{member:other.memberId},{bot:randomUUID()},{bot:otherBot},{bot:otherBot,c:crossIntent,facts:{...make(),client_order_id:crossIntent}},{product:"18"},{gen:"2"},
    {facts:{...make(),id:randomUUID()}},{facts:{...make(),order_id:"0777"}},{facts:{...make(),order_id:777}},{facts:{...make(),product_id:"18"}},{facts:{...make(),product_id:17}},
    {facts:{...make(),product:{id:"18"}}},{facts:{...make(),product_symbol:"other"}},{facts:{...make(),side:"sell"}},
    {facts:{...make(),user_id:"999"}},{facts:{...make(),client_order_id:"0".repeat(32)}},{facts:{...make(),fill_type:"liquidation"}},
    {facts:{...make(),size:"0"}},{facts:{...make(),product:null}},{c:aborted.clientId},{c:uncertain.clientId}])await hold(patch);
  assert.equal(await call({}),true);
  assert.equal(await call({}),false);
  assert.equal(await count(),start+1);
  await assert.rejects(call({facts:{...make(),opaque:{source:"different"}}}),/fixture fill conflict/);
  assert.equal(await count(),start+1);
  const alias=id.replaceAll("-","");
  await hold({fid:alias,facts:make(alias)});
  const persisted=(await db.query("select facts from ta_testnet.fill where venue_id=$1",[id])).rows[0].facts;
  assert.deepEqual(persisted,make());
  // Two independent sessions racing the same raw ID and UUID aliases.
  const peer=new Client({...config,user:role,password:pass[role]});await peer.connect();
  try{
    const concurrent=randomUUID(),payload={fid:concurrent,facts:make(concurrent)};
    assert.deepEqual(sorted(await Promise.all([call(payload),call(payload,peer)])),[false,true]);
    const raced=randomUUID(),compact=raced.replaceAll("-","");
    const outcomes=await Promise.allSettled([call({fid:raced,facts:make(raced)}),call({fid:compact,facts:make(compact)},peer)]);
    assert.equal(outcomes.filter(x=>x.status==="fulfilled"&&x.value===true).length,1);
    assert.equal(outcomes.filter(x=>x.status==="rejected"&&/fixture fill held/.test(x.reason.message)).length,1);
  }finally{await peer.end();}
  assert.equal(await count(),start+3);
  // A same-ID retry of already recorded evidence is harmless after terminal
  // observation; new late evidence is held pending independent recovery.
  // Discrepancy is not idempotent evidence, even for a previously stored ID.
  await store.recordEvent(observed.clientId,"unknown","discrepancy",{venueId:"777",reason:"fixture"},"777");
  await hold({});
  // Synthetic recovery to a proven terminal state permits exact replay only.
  await store.recordEvent(observed.clientId,"observed","observed_filled",{venueId:"777"},"777");
  assert.equal(await call({}),false);
  const late=randomUUID();await hold({fid:late,facts:make(late)});
  // Legacy and generation mismatch remain held; not interpreted as absent.
  const old=candidate({terms:{action:"close",product:"17",side:"buy",size:1,limit:null}});
  await store.beginIntent(old);
  await store.recordEvent(old.clientId,"observed","observed_working",{venueId:"778"},"778");
  await hold({c:old.clientId,fid:late,facts:{...make(late),order_id:"778",client_order_id:old.clientId}});
  await db.query("update ta_testnet.broker_account set generation=generation+1 where tenant_id=$1 and member_id=$2",[scope.tenantId,scope.memberId]);
  await hold({});await hold({gen:"2"});
  await db.query("update ta_testnet.broker_account set generation=generation-1 where tenant_id=$1 and member_id=$2",[scope.tenantId,scope.memberId]);
  assert.equal(await count(),start+3);
}
// Activation rehearsal ONLY within this already-created disposable cluster;
// actual migration is inert. No external role/password/endpoints accepted.
async function dedicatedPollRehearsal(db,legacyPassword,store){
 const caller="ta_paper_poll",owner="ta_paper_poll_definer",pw=secret();
 const env={B03_HOST:"127.0.0.1",B03_PORT:String(port),TA_DELTA_POLL_PASSWORD:pw};
 await assert.rejects(createDedicatedPollBudget(env),/Dedicated poll quota unavailable/);
 const legacyProbe=new Client({...config,user:"ta_paper_operator",password:legacyPassword});await legacyProbe.connect();
 try{await deny(legacyProbe,"select ta_testnet.admit_poll(0)");}finally{await legacyProbe.end();}
 // No production provisioning routine. These names exist only in this
 // fresh fixture so the actual dedicated factory is exercised as written.
 await db.query("create role "+caller+" login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '"+verifier(pw)+"'");
 await db.query("create role "+owner+" nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication");
 await db.query("grant connect on database ta_paper to "+caller);
 await db.query("grant usage on schema ta_testnet to "+caller+","+owner);
 await assert.rejects(createDedicatedPollBudget(env),/Dedicated poll quota unavailable/);
 await db.query("alter default privileges for role "+owner+" revoke execute on functions from public");
 await db.query("grant create on schema ta_testnet to "+owner);
 await db.query("grant execute on function ta_testnet.admit_request(text,integer) to "+owner);
 await db.query("alter function ta_testnet.admit_poll(integer) owner to "+owner);
 await db.query("revoke create on schema ta_testnet from "+owner);
 await db.query("alter function ta_testnet.admit_poll(integer) security definer");
 await db.query("grant execute on function ta_testnet.admit_poll(integer) to "+caller);
 await assertRole(db,caller,["ta_testnet"]);
 equalInventory(await inventory(db,caller,"ta_testnet"),{...empty,functions:["admit_poll(integer)"]});
 equalInventory(await inventory(db,owner,"ta_testnet"),{...empty,functions:["admit_poll(integer)","admit_request(text,integer)"]});
 const direct=new Client({...config,user:caller,password:pw});await direct.connect();
 try{
   for(const sql of ["select ta_testnet.admit_request('emergency',0)","select * from ta_testnet.request_budget",
     "select * from ta_testnet.broker_account","select * from ta.web_session","set role "+owner,"set role ta_paper_operator"])
     await deny(direct,sql);
 }finally{await direct.end();}
 const foreign=new Client({...config,user:caller,password:pw,database:"ta_backtest"});
 try{await assert.rejects(foreign.connect(),{code:"42501"});}finally{await foreign.end().catch(()=>{});}
 const budget=await createDedicatedPollBudget(env);
 try{
   await db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity' where provider='delta-india-testnet'");
   const before=await store.requestMetrics();
   assert.equal(await budget.admit(0),true);
   assert.equal(await store.admitRequest("poll",0),true);
   assert.equal(Number((await store.requestMetrics()).admitted)-Number(before.admitted),2);
   for(const [kind,next] of [["poll","entry"],["entry","reconcile"],["reconcile","emergency"],["emergency",null]]){
     await db.query("update ta_testnet.request_budget set admissions=array_fill(clock_timestamp(),array[$1::int]),blocked_until='-infinity' where provider='delta-india-testnet'",[manifest.quota.limits[kind]]);
     assert.equal(kind==="poll"?await budget.admit(0):await store.admitRequest(kind,0),false);
     if(next)assert.equal(await store.admitRequest(next,0),true);
   }
   assert.equal(await budget.admit(1),false);
   assert.equal(await store.admitRequest("emergency",0),false);
 }finally{await budget.close();}
 // Startup proof rejects excessive privileges and altered ABI. Existing
 // admitted port must be closed before any role/config changes in rollout.
 for(const [add,remove] of [
   ["grant execute on function ta_testnet.admit_request(text,integer) to "+caller,"revoke execute on function ta_testnet.admit_request(text,integer) from "+caller],
   ["grant select(encrypted_credentials) on ta_testnet.broker_account to "+caller,"revoke select(encrypted_credentials) on ta_testnet.broker_account from "+caller],
   ["grant usage on schema ta to "+caller,"revoke usage on schema ta from "+caller],
   ["grant connect on database ta_paper to "+owner,"revoke connect on database ta_paper from "+owner],
   ["alter default privileges for role "+owner+" grant execute on functions to public","alter default privileges for role "+owner+" revoke execute on functions from public"],
   ["grant ta_paper_operator to "+caller,"revoke ta_paper_operator from "+caller],
   ["grant execute on function ta_testnet.admit_poll(integer) to public","revoke execute on function ta_testnet.admit_poll(integer) from public"],
   ["alter function ta_testnet.admit_poll(integer) security invoker","alter function ta_testnet.admit_poll(integer) security definer"]
 ]){
   await db.query(add);
   try{await assert.rejects(createDedicatedPollBudget(env),/Dedicated poll quota unavailable/);}
   finally{await db.query(remove);}
 }
 // PostgreSQL LIKE 'pg_%' treats "_" as wildcard; non-system names
 // such as pgprivate must not escape either namespace or object checks.
 await db.query("create schema pgprivate; create table pgprivate.fixture(x integer); create function pgprivate.fixture() returns integer language sql as 'select 1'; revoke all on function pgprivate.fixture() from public");
 for(const [grant,revoke] of [
   ["grant usage on schema pgprivate to "+caller,"revoke usage on schema pgprivate from "+caller],
   ["grant select on pgprivate.fixture to "+caller,"revoke select on pgprivate.fixture from "+caller],
   ["grant usage on schema pgprivate to "+caller+"; grant execute on function pgprivate.fixture() to "+caller,
    "revoke execute on function pgprivate.fixture() from "+caller+"; revoke usage on schema pgprivate from "+caller]
 ]){
   await db.query(grant);
   try{await assert.rejects(createDedicatedPollBudget(env),/Dedicated poll quota unavailable/);}
   finally{await db.query(revoke);}
 }
 await db.query("drop schema pgprivate cascade");
 const restored=await createDedicatedPollBudget(env);await restored.close();
}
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
  assert.equal((await db.query("select max(version) as v from b03_admin.migrations")).rows[0].v,manifest.basesThroughMigration);
  const {rows:[inert]}=await db.query(`select p.prosecdef,exists(select from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
    where a.grantee<>p.proowner) as other_grants,
    exists(select from pg_roles where rolname in ('ta_paper_poll','ta_paper_poll_definer')) as roles
    from pg_proc p where p.oid=to_regprocedure('ta_testnet.admit_poll(integer)')`);
  assert.deepEqual(inert,{prosecdef:false,other_grants:false,roles:false});
  // Simulate hostile pre-existing default ACL in a rollback-only transaction
  // on the disposable cluster. Migration must abort, not leave a grant.
  await db.query("begin");
  try{
    await db.query("drop function ta_testnet.admit_poll(integer)");
    await db.query("alter default privileges grant execute on functions to ta_paper_operator");
    const sql=readFileSync(join(root,"db/derivative-migrations/047-testnet-poll-port.sql"),"utf8");
    await assert.rejects(db.query(sql),/unexpected poll ABI privileges/);
  }finally{await db.query("rollback");}
  const back=new Client({...config,database:"ta_backtest"});await back.connect();
  try{
    assert.equal((await back.query("select max(version) as v from b03_admin.migrations")).rows[0].v,manifest.basesThroughMigration);
    assert.equal((await back.query("select to_regprocedure('ta_testnet.admit_poll(integer)') as fn")).rows[0].fn,null);
  }finally{await back.end();}
  const legacy="ta_paper_operator";
  const paperBefore=await inventory(db,legacy,"ta");
  equalInventory(await inventory(db,legacy,"ta_testnet"),manifest.legacyTestnet);
  for(const fn of manifest.paperRetainedFunctions)assert.ok(paperBefore.functions.includes(fn),fn);
  for(const role of Object.values(roleNames)){
    await db.query("create role "+role+" login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '"+verifier(pass[role])+"'");
    await db.query("grant connect on database ta_paper to "+role);
  }
  const {executor,quota,identity,fill}=roleNames;
  await db.query("grant usage on schema ta_testnet to "+executor+","+quota+","+identity+","+fill);
  await grantInventory(db,executor,manifest.columnExecutor);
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
  await assertRole(db,executor,["ta_testnet"]);await assertRole(db,quota,["ta_testnet"]);await assertRole(db,identity,["ta_testnet"]);await assertRole(db,fill,["ta_testnet"]);
  equalInventory(await inventory(db,executor,"ta_testnet"),manifest.columnExecutor);
  equalInventory(await inventory(db,quota,"ta_testnet"),{...empty,functions:[manifest.quota.fixtureFunction]});
  // Existing PUBLIC grants in ta are visible at object ACL level but cannot
  // execute without schema USAGE. Never grant any of these roles USAGE on ta.
  for(const role of [executor,quota,identity,fill])equalInventory(await inventory(db,role,"ta"),{...empty,functions:manifest.baselinePublicTaFunctions});
  equalInventory(await inventory(db,identity,"ta_testnet"),{...empty,functions:[manifest.identity.fixtureFunction]});
  equalInventory(await inventory(db,quotaOwner,"ta_testnet"),{...empty,functions:["admit_request(text,integer)",manifest.quota.fixtureFunction]});
  equalInventory(await inventory(db,identityOwner,"ta_testnet"),{...empty,functions:[manifest.identity.fixtureFunction]});
  equalInventory(await inventory(db,quotaOwner,"ta"),{...empty,functions:manifest.baselinePublicTaFunctions});
  equalInventory(await inventory(db,identityOwner,"ta"),{...empty,functions:[...manifest.baselinePublicTaFunctions,manifest.identity.underlyingFunction]});
  const connect=async role=>{const c=new Client({...config,user:role,password:pass[role]});await c.connect();clients.push(c);return c;};
  const e=await connect(executor),q=await connect(quota),i=await connect(identity),f=await connect(fill);
  for(const c of [e,q,i,f]){await deny(c,"set role ta_paper_operator");await deny(c,"select ta.intelligence_step('fixture')");}
  // Column grants remove otherwise-valid direct writes to immutable and
  // control fields, including timestamp/sequence injection on append.
  for(const sql of [
    "update ta_testnet.broker_account set encrypted_credentials=encrypted_credentials",
    "update ta_testnet.broker_account set generation=generation",
    "update ta_testnet.broker_account set verified_venue_id=verified_venue_id",
    "update ta_testnet.broker_account set member_id=member_id",
    "update ta_testnet.bot set instrument_id=instrument_id",
    "update ta_testnet.bot set strategy_id=strategy_id",
    "update ta_testnet.bot set max_daily_loss=max_daily_loss",
    "update ta_testnet.intent set terms=terms",
    "update ta_testnet.intent set reservation=reservation",
    "update ta_testnet.intent set bot_id=bot_id",
    "update ta_testnet.daily_risk_day set utc_day=utc_day",
    "insert into ta_testnet.event(client_id,kind,sequence) overriding system value values('00000000000000000000000000000000','unknown',1)",
    "insert into ta_testnet.fill(venue_id,client_id,bot_id,facts,recorded_at) values('fixture','fixture',null,'{}',now())",
    "insert into ta_testnet.activity(bot_id,tenant_id,member_id,event,detail,recorded_at) values(null,null,null,'fixture','fixture',now())",
    "insert into ta_testnet.bot(id) values(null)",
    "insert into ta_testnet.broker_account(tenant_id) values(null)"
  ])await deny(e,sql);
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
    positionSize:"1",maxPositionSize:"10",maxDailyLoss:"1",stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null};
  const legacyPassword=readFileSync(rolesFile,"utf8").match(/^B10_OPERATOR_PASSWORD=(\w+)$/m)?.[1];
  assert.ok(legacyPassword);
  const old=createPostgresTestnetStore(new Pool({...config,user:legacy,password:legacyPassword}));
  const store=createPostgresTestnetStore(new Pool({...config,user:executor,password:pass[executor]}));
  try{
    await old.insertBot({...bot,state:"running"});
    const account=await store.getBroker(scope);assert.equal(account.generation,"1");
    assert.equal(await store.refreshBroker({...account,lastError:"fixture"}),true);
    assert.equal((await store.listBots(scope)).length,1);
    await store.appendActivity(bot.id,scope,"fixture","fixture");
    assert.equal(await store.entryAdmissionOpen(),true);
    assert.equal(await store.isQuarantined(bot.id),false);
    assert.equal(await store.instrumentBlocked(scope,"17","fixture"),false);
    const running={...bot,state:"running"},day=(await db.query("select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD') as day")).rows[0].day;
    assert.equal(await store.updateBot({...running,lastError:"fixture"},running.revision),true);
    assert.equal(await store.updateBot({...running,lastError:"stale"},running.revision+1),false);
    assert.equal(await store.beginDailyRiskEvaluation(running,day),"pending");
    assert.equal(await store.completeDailyRiskEvaluation(running,day,false),true);
    const candidate=(overrides={})=>({...scope,botId:bot.id,clientId:randomUUID().replaceAll("-",""),instrumentId:"17",
      terms:{action:"open",product:"17",side:"buy",size:1,limit:null,candleClose:Math.floor(Date.now()/1000),
        riskBasis:{currency:"USD",multiplier:"1",venueUserId:account.venueUserId,generation:account.generation,admittedAt:Date.now(),flatGenesis:true}},reservation:"1",...overrides});
    // Real worker path uses generation and current risk day, existing scope
    // lock and row lock; synthetic durable records only, never a provider.
    const uncertain=candidate(),aborted=candidate(),margin=candidate(),observed=candidate();
    observed.terms.size=10;observed.reservation="10";
    await store.withLock(scope,"17",async()=>{
      await assert.rejects(store.beginIntent(candidate(),"2",day),TestnetBusyError);
      await assert.rejects(store.beginIntent(candidate({memberId:other.memberId}),account.generation,day),TestnetBusyError);
      await assert.rejects(store.beginIntent(candidate(),account.generation,"2000-01-01"),TestnetBusyError);
      await store.beginIntent(uncertain,account.generation,day);
      await store.recordEvent(uncertain.clientId,"unknown","unknown",{reason:"fixture"});
      await store.beginIntent(aborted,account.generation,day);
      await assert.rejects(store.recordNotDispatched({...running,memberId:other.memberId},aborted.clientId,"expired_before_dispatch"),TestnetBusyError);
      await store.recordNotDispatched(running,aborted.clientId,"expired_before_dispatch");
      await assert.rejects(store.recordEvent(aborted.clientId,"unknown","unknown"),TestnetBusyError);
      await assert.rejects(store.recordFill(randomUUID(),aborted.clientId,bot.id,{size:"1"}),/local non-dispatch has no fills/);
      await store.beginIntent(margin,account.generation,day);
      await store.recordMarginRejection(running,margin.clientId,false);
      await store.beginIntent(observed,account.generation,day);
      await store.recordEvent(observed.clientId,"observed","observed_working",{venueId:"777"}, "777");
      const fillId=randomUUID(),raw={id:fillId,order_id:"777",product_id:"17",side:"buy",size:"1"};
      await store.recordFill(fillId,observed.clientId,bot.id,raw);
      await store.recordFill(fillId,observed.clientId,bot.id,raw);
      await assert.rejects(store.recordFill(fillId,observed.clientId,bot.id,{...raw,size:"2"}),/testnet_fill_conflict/);
      assert.equal((await store.dailyLossJournal(running)).fills.length,1);
      // Same existing store admission gate for new signals while protective
      // close semantics are left unchanged; no order dispatch here.
      await db.query("update ta_testnet.release_admission set attempt_sha=repeat('a',40),requested_at=clock_timestamp()");
      try{await assert.rejects(store.beginIntent(candidate(),account.generation,day),TestnetDeploymentDrainError);}
      finally{await db.query("update ta_testnet.release_admission set attempt_sha=null,requested_at=null");}
    },account.venueUserId);
    assert.equal((await store.dailyLossJournal(running)).intents.length,4);
    assert.equal((await store.listUnresolvedIntents(bot.id)).length,2);
    assert.equal(await store.beginDailyRiskEvaluation(running,day),"pending");
    assert.equal(await store.completeDailyRiskEvaluation(running,day,true),true);
    assert.equal(await store.beginDailyRiskEvaluation(running,day),"halted");
    assert.equal(await store.completeDailyRiskEvaluation(running,day,false),false);
    // Fixture-only raw UPDATE remains allowed for mutable state; this is
    // intentionally NOT a DB state-transition fence or compromised-role proof.
    await deny(e,"update ta_testnet.bot set max_position_size=max_position_size");
    // Separate capability with no direct fill INSERT. Role-specific function
    // prototype below exercises stored identity consistency, not venue proof.
    // Rehearse removing the direct worker fill INSERT only after parity
    // tests. Existing store cannot use the new seam without a future adapter.
    await db.query("revoke insert(venue_id,client_id,bot_id,facts) on ta_testnet.fill from "+executor);
    const after={...manifest.columnExecutor,columns:Object.fromEntries(Object.entries(manifest.columnExecutor.columns).filter(([field])=>!field.startsWith("fill.")))};
    equalInventory(await inventory(db,executor,"ta_testnet"),after);
    await assert.rejects(store.recordFill(randomUUID(),observed.clientId,bot.id,{size:"1"}),{code:"42501"});
    await scopedFillRehearsal(db,f,fill,running,scope,other,account,observed,aborted,uncertain,store,candidate);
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
    await dedicatedPollRehearsal(db,legacyPassword,store);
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
  console.log("PASS: disposable PG16 inert 047 + dedicated poll port, narrow-column executor, scoped fill, identity, shared quota and legacy PAPER ACL");
}finally{
  await Promise.allSettled([...clients.map(c=>c.end()),...(db?[db.end()]:[])]);
  const stopped=spawnSync(join(bin,"pg_ctl"),["-D",data,"-m","immediate","-w","stop"],{env:shellEnv,stdio:"ignore",timeout:15000});
  const status=spawnSync(join(bin,"pg_ctl"),["-D",data,"status"],{env:shellEnv,stdio:"ignore",timeout:5000});
  if(stopped.status!==0&&status.status!==3&&status.status!==4)throw Error("Disposable fixture cleanup needs attention");
  rmSync(tmp,{recursive:true,force:true});
}
