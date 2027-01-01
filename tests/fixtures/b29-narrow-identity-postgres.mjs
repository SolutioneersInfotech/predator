import assert from "node:assert/strict";
import {randomBytes,randomUUID,createHash} from "node:crypto";
import {mkdtempSync,realpathSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {createServer} from "node:net";
import {Client,Pool} from "pg";
import {verifier} from "../../db/scripts/admin.mjs";
import {createSessionAuthority} from "../../src/session/authority.ts";
import {identityDirectory} from "../../src/runtime/directory.ts";
import {executionScopeAuthority} from "../../src/runtime/executionKernel.ts";
import {permissionsForIdentity,mergeBindings} from "../../src/runtime/config.ts";
import {createTestnetScopeAuthority,createTestnetRetirementAttester,executionAuthorityBody,retirementAttestationBody} from "../../src/testnet/narrowIdentityPorts.ts";
// Only self-owned disposable local PG16. No external endpoints or supplied
// credentials; all role DDL in this file is fixture-only.
const bin=realpathSync(process.argv[2]??"");assert.equal(process.argv.length,3);
const root=realpathSync(new URL("../../",import.meta.url));
const tmp=realpathSync(mkdtempSync(join(tmpdir(),"b29-identity-ports-"))),data=join(tmp,"data");
const pw=()=>randomBytes(32).toString("hex"),adminPassword=pw(),authorityPassword=pw(),attestationPassword=pw();
const shellEnv={PATH:process.env.PATH??"/usr/bin:/bin",HOME:tmp,LANG:"C",...(process.env.LD_LIBRARY_PATH?{LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH}:{})};
function execute(program,args,env=shellEnv){const r=spawnSync(program,args,{cwd:root,env,stdio:"ignore",timeout:120000});if(r.status!==0)throw Error("Disposable fixture subprocess failed: "+program.split("/").pop());}
const port=await new Promise((done,reject)=>{const s=createServer();s.once("error",reject);s.listen(0,"127.0.0.1",()=>{const n=s.address().port;s.close(()=>done(n));});});
const config={host:"127.0.0.1",port,database:"ta_paper",user:"postgres",password:adminPassword,ssl:false};
const env={B03_HOST:"127.0.0.1",B03_PORT:String(port),TA_TESTNET_AUTHORITY_PASSWORD:authorityPassword,TA_TESTNET_ATTESTATION_PASSWORD:attestationPassword};
let db,authority,attester,auth,directory,kernel,started=false;const clients=[];
const scope=()=>({tenantId:randomUUID(),memberId:randomUUID()});
const deny=(c,q)=>assert.rejects(c.query(q),{code:"42501"});
try{
 writeFileSync(join(tmp,"pw"),adminPassword+"\n",{mode:0o600});
 execute(join(bin,"initdb"),["-D",data,"--auth=scram-sha-256","--username=postgres","--pwfile="+join(tmp,"pw"),"--no-locale"]);
 execute(join(bin,"pg_ctl"),["-D",data,"-l",join(tmp,"server.log"),"-o",`-h 127.0.0.1 -p ${port} -c unix_socket_directories='' -c shared_buffers=16MB -c max_connections=32`,"-w","start"]);started=true;
 const check=new Client({...config,database:"postgres"});await check.connect();try{assert.equal((await check.query("show data_directory")).rows[0].data_directory,data);}finally{await check.end();}
 execute(process.execPath,["--input-type=module","-e",'import {bootstrap} from "./deploy/gcp/bootstrap.mjs"; await bootstrap(process.argv[1]);',join(tmp,"roles")],{...shellEnv,B03_HOST:"127.0.0.1",B03_PORT:String(port),B03_ADMIN_USER:"postgres",B03_ADMIN_PASSWORD:adminPassword,TA_BOOTSTRAP:"fresh-dedicated-pg16"});
 db=new Client(config);await db.connect();assert.equal((await db.query("show data_directory")).rows[0].data_directory,data);
 assert.equal((await db.query("select max(version) v from b03_admin.migrations")).rows[0].v,50);
 await assert.rejects(createTestnetScopeAuthority(env),/unavailable/);await assert.rejects(createTestnetRetirementAttester(env),/unavailable/);
 const roles=Object.fromEntries(readFileSync(join(tmp,"roles.vault"),"utf8").trim().split("\n").map(s=>s.split("=")));
 const identityEnv={...env,B04_PAPER_PASSWORD:roles.B04_PAPER_PASSWORD,B04_BACKTEST_PASSWORD:roles.B04_BACKTEST_PASSWORD};
 const oldPassword=roles.B10_OPERATOR_PASSWORD;assert.ok(oldPassword);
 for(const [kind,password,fn,params,body,volatility] of [
  ["authority",authorityPassword,"execution_scope_allowed","t uuid,u uuid",executionAuthorityBody,"stable"],
  ["attestation",attestationPassword,"attest_retirement","target_tx xid8,token_digest bytea,session_revision bigint,proof jsonb",retirementAttestationBody,"volatile"]
 ]){
  const role="ta_paper_testnet_"+kind,owner=role+"_definer",signature=kind==="authority"?"uuid,uuid":"xid8,bytea,bigint,jsonb";
  await db.query(`create role ${role} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(password)}';
  create role ${owner} nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
  grant connect on database ta_paper to ${role};
  grant usage on schema ta_testnet to ${role},${owner};
  grant usage on schema ta to ${owner};
  grant execute on function ta.runtime_bindings(text,text,uuid,uuid) to ${owner};
  alter default privileges for role ${owner} revoke execute on functions from public;
  grant create on schema ta_testnet to ${owner}`);
  if(kind==="attestation")await db.query(`grant select(token_hash,tenant_id,user_id,issuer,subject,revision,expires_at,idle_until) on ta.web_session to ${owner};
   grant insert(tx,digest) on ta.retirement_attestation to ${owner}`);
  await db.query(`create function ta_testnet.${fn}(${params}) returns boolean language sql ${volatility} security definer set search_path=pg_catalog,pg_temp as $body$${body}$body$;
   revoke all on function ta_testnet.${fn}(${signature}) from public;
   alter function ta_testnet.${fn}(${signature}) owner to ${owner};
   revoke create on schema ta_testnet from ${owner};
   grant execute on function ta_testnet.${fn}(${signature}) to ${role}`);
  const c=new Client({...config,user:role,password});await c.connect();clients.push(c);
  for(const q of ["select * from ta.runtime_binding","select * from ta.web_session","select * from ta.member","select * from ta.account","select * from ta.workspace_broker","insert into ta.retirement_attestation values('1','x')","select * from ta.runtime_bindings(null,null,null,null)","select * from ta_testnet.broker_account","set role "+owner,"set role ta_paper_operator","set role ta_paper_identity"])await deny(c,q);
  const foreign=new Client({...config,user:role,password,database:"ta_backtest"});try{await assert.rejects(foreign.connect(),{code:"42501"});}finally{await foreign.end().catch(()=>{});}
 }
 authority=await createTestnetScopeAuthority(env);attester=await createTestnetRetirementAttester(env);
 const issuer="https://fixture.invalid",subject=randomUUID(),primary=scope(),other=scope(),guest={tenantId:primary.tenantId,memberId:randomUUID()},pending=scope(),revoked=scope();
 const insert=async(s,sub,state,permissions=["bot.manage","audit.read"])=>{
  await db.query("insert into ta.tenant values($1,'active') on conflict do nothing",[s.tenantId]);
  await db.query("insert into ta.member values($1,$2,$3,$4,'active')",[s.tenantId,s.memberId,issuer,sub]);
  const paper=randomUUID(),back=randomUUID();
  await db.query("insert into ta.runtime_binding(issuer,subject,tenant_id,member_id,paper_id,backtest_id,permissions,state) values($1,$2,$3,$4,$5,$6,$7,$8)",[issuer,sub,s.tenantId,s.memberId,paper,back,permissions,state]);
  // Build actual exact PAPER anchor + grant as expected by runtime identities.
  await db.query("insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state) values($1,$2,'PAPER','fixture',$3,'netted','USD','ready')",[s.tenantId,paper,randomBytes(32).toString("hex")]);
  await db.query("insert into ta.account_grant values($1,$2,$3)",[s.tenantId,paper,s.memberId]);
  await db.query("insert into ta.b11_anchor values($1,$2,$3)",[s.tenantId,paper,s.memberId]);return paper;
 };
 await db.query(readFileSync(join(root,"integration/seed.sql"),"utf8"));
 const paper=await insert(primary,subject,"ready"),otherSubject=randomUUID();await insert(other,otherSubject,"ready",["audit.read"]);
 await insert(pending,randomUUID(),"pending");await insert(revoked,randomUUID(),"revoked");
 await db.query("insert into ta.member values($1,$2,$3,$4,'active')",[guest.tenantId,guest.memberId,issuer,otherSubject]);
 const guestPaper=randomUUID();
 await db.query("insert into ta.workspace_guest(tenant_id,member_id,issuer,subject,paper_id,backtest_id,access_role,state) values($1,$2,$3,$4,$5,$6,'admin','ready')",[guest.tenantId,guest.memberId,issuer,otherSubject,guestPaper,randomUUID()]);
 await db.query("insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state) values($1,$2,'PAPER','fixture',$3,'netted','USD','ready')",[guest.tenantId,guestPaper,randomBytes(32).toString("hex")]);
 await db.query("insert into ta.account_grant values($1,$2,$3)",[guest.tenantId,guestPaper,guest.memberId]);
 await db.query("insert into ta.b11_anchor values($1,$2,$3)",[guest.tenantId,guestPaper,guest.memberId]);
 await assert.rejects(db.query("insert into ta.runtime_binding(issuer,subject,tenant_id,member_id,paper_id,backtest_id,state) values($1,$2,$3,$4,$5,$6,'ready')",[issuer,randomUUID(),primary.tenantId,primary.memberId,randomUUID(),randomUUID()]),{code:"23505"});
 directory=identityDirectory(identityEnv);const baseline=executionScopeAuthority([],directory);
 for(const [s,ok] of [[primary,true],[other,false],[guest,false],[pending,false],[revoked,false],[scope(),false],[{tenantId:primary.tenantId,memberId:other.memberId},false]]){
  assert.equal(await authority.allowed(s),ok);assert.equal(await baseline(s),ok);
 }
 assert.equal(await authority.allowed({tenantId:null,memberId:primary.memberId}),false);
 await db.query("update ta.runtime_binding set permissions=array['audit.read'] where tenant_id=$1",[primary.tenantId]);assert.equal(await authority.allowed(primary),false);
 await db.query("update ta.runtime_binding set permissions=array['bot.manage','audit.read'] where tenant_id=$1",[primary.tenantId]);assert.equal(await authority.allowed(primary),true);
 await db.query("update ta.member set state='revoked' where tenant_id=$1 and user_id=$2",[primary.tenantId,primary.memberId]);assert.equal(await authority.allowed(primary),false);
 await db.query("update ta.member set state='active' where tenant_id=$1 and user_id=$2",[primary.tenantId,primary.memberId]);assert.equal(await authority.allowed(primary),true);
 // Real current session authority, with the existing exact identity/anchor
 // fence preserved and no attester access to identity mutation.
 auth=createSessionAuthority(identityEnv,false,[],{allowFixture:false,permissions:async r=>permissionsForIdentity(mergeBindings([],await directory.list(r.issuer,r.subject),await directory.memberships(r.issuer,r.subject)),r)});
 const issued=await auth.issue(issuer,subject,primary.tenantId),foreign=await auth.issue(issuer,otherSubject,other.tenantId),guestSession=await auth.issue(issuer,otherSubject,guest.tenantId);
 assert.ok(issued.session.permissions.includes("bot.manage"));
 // Existing operator only in this disposable fixture is used to create an
 // actual live retirement transaction. New dedicated kernel manifest tested
 // separately. No exchange or order operations occur.
 kernel=new Client({...config,user:"ta_paper_operator",password:oldPassword});await kernel.connect();
 const bot=randomUUID(),request=randomUUID(),verifiedAt=new Date().toISOString(),proof={scope:primary,id:bot,revision:"1",generation:"1",confirmation:"delete",verifiedAt,localDigest:"a".repeat(64),request};
 await db.query(`insert into ta_testnet.broker_account(tenant_id,member_id,provider,environment,encrypted_credentials,account_hint,verified_venue_id,state,last_verified_at,snapshot)
 values($1,$2,'delta-india','india-testnet','fixture'::bytea,'fixture','123','connected',$3,$4)`,[primary.tenantId,primary.memberId,verifiedAt,{state:"connected",orders:[],positions:[]}]);
 await db.query(`insert into ta_testnet.bot(id,tenant_id,member_id,revision,state,instrument_id,symbol,strategy_id,frame,position_size,max_position_size,max_daily_loss,stop_loss_pct,take_profit_pct,leverage,cumulative_loss)
 values($1,$2,$3,1,'stopped','91','BTCUSD','trend','5m','1','2','10','1','2','1','0')`,[bot,primary.tenantId,primary.memberId]);
 const begin=async()=>{await kernel.query("begin");await kernel.query("insert into ta_testnet.command_receipt values($1,$2,$3,'fixture',null)",[primary.tenantId,primary.memberId,request]);return (await kernel.query("select pg_current_xact_id()::text tx")).rows[0].tx;};
 const retire=()=>kernel.query("select ta_testnet.retire($1,$2,$3,1,1,'delete',$4)",[primary.tenantId,primary.memberId,bot,proof]);
 let tx=await begin();await assert.rejects(retire(),/invalid retirement evidence/);await kernel.query("rollback");
 tx=await begin();await assert.rejects(attester.withWitness(auth,foreign.token,foreign.session,w=>w(tx,proof)),/denied/);await kernel.query("rollback");
 tx=await begin();await assert.rejects(attester.withWitness(auth,guestSession.token,guestSession.session,w=>w(tx,{...proof,scope:guest})),/denied/);
 // Direct fixed wrapper cannot accept fabricated caller scope, old
 // revision, guest membership or digest with no session.
 const raw=clients[1],call=(token,revision,p)=>raw.query("select ta_testnet.attest_retirement($1::xid8,$2,$3::bigint,$4::jsonb) ok",[tx,createHash("sha256").update(token).digest(),revision,p]);
 for(const [token,revision,p] of [[guestSession.token,guestSession.session.sessionRevision,{...proof,scope:guest}],[foreign.token,foreign.session.sessionRevision,{...proof,scope:other}],[issued.token,"999",proof],[issued.token,issued.session.sessionRevision,{...proof,scope:other}],[randomUUID(),"1",proof]])assert.equal((await call(token,revision,p)).rows[0].ok,false);
 await kernel.query("rollback");
 tx=await begin();await assert.rejects(attester.withWitness(auth,issued.token,{...issued.session,sessionRevision:"999"},w=>w(tx,proof)));await kernel.query("rollback");
 tx=await begin();await assert.rejects(attester.withWitness(auth,issued.token,issued.session,w=>w(tx,{...proof,scope:other})),/denied/);await kernel.query("rollback");
 // Wrong digest does not satisfy actual retirement even with valid session.
 tx=await begin();await attester.withWitness(auth,issued.token,issued.session,async w=>{await w(tx,{...proof,localDigest:"b".repeat(64)});await assert.rejects(retire(),/invalid retirement evidence/);});await kernel.query("rollback");
 tx=await begin();let escaped;await attester.withWitness(auth,issued.token,issued.session,async w=>{
  escaped=w;await w(tx,proof);await assert.rejects(w(tx,proof),/denied/);await retire();await kernel.query("update ta_testnet.command_receipt set response='{}' where tenant_id=$1 and member_id=$2 and request_key=$3",[primary.tenantId,primary.memberId,request]);await kernel.query("commit");
 });
 await assert.rejects(escaped(tx,proof),/denied/);
 assert.equal((await db.query("select count(*)::int n from ta_testnet.retirement where bot_id=$1",[bot])).rows[0].n,1);
 const before=(await db.query("select count(*)::int n from ta.retirement_attestation")).rows[0].n;
 const live=await auth.issue(issuer,subject,primary.tenantId);
 await auth.revoke(issued.token,issued.session.csrfToken);await assert.rejects(attester.withWitness(auth,issued.token,issued.session,w=>w(tx,proof)));
 assert.equal((await db.query("select count(*)::int n from ta.retirement_attestation")).rows[0].n,before);
 // Live drift closes each port. Any function alteration/ACL leak denied.
 for(const [role,fn,portFactory,run] of [
  ["ta_paper_testnet_authority","execution_scope_allowed(uuid,uuid)",createTestnetScopeAuthority,async()=>{await assert.rejects(authority.allowed(primary),/unavailable/);return false;}],
  ["ta_paper_testnet_attestation","attest_retirement(xid8,bytea,bigint,jsonb)",createTestnetRetirementAttester,async()=>{await kernel.query("begin");const liveTx=(await kernel.query("select pg_current_xact_id()::text tx")).rows[0].tx;try{await assert.rejects(attester.withWitness(auth,live.token,live.session,w=>w(liveTx,proof)),/denied/);return false;}finally{await kernel.query("rollback");}}]
 ]){
  for(const [add,remove] of [
   ["grant usage on schema ta to "+role,"revoke usage on schema ta from "+role],
   ["grant execute on function ta_testnet."+fn+" to public","revoke execute on function ta_testnet."+fn+" from public"],
   ["alter function ta_testnet."+fn+" security invoker","alter function ta_testnet."+fn+" security definer"]
  ]){await db.query(add);try{assert.equal(await run(),false);await assert.rejects(portFactory(env),/unavailable/);}finally{await db.query(remove);}}
 }
 console.log("PASS disposable PG16 exact narrow worker authority parity, separate session-bound transaction retirement witness, revoked/foreign/guest/permission drift denied");
}finally{
 await kernel?.end().catch(()=>{});await authority?.close().catch(()=>{});await attester?.close().catch(()=>{});await auth?.close().catch(()=>{});await directory?.close().catch(()=>{});
 await Promise.allSettled(clients.map(c=>c.end()));await db?.end().catch(()=>{});
 if(started)execute(join(bin,"pg_ctl"),["-D",data,"-m","immediate","-w","stop"]);rmSync(tmp,{recursive:true,force:true});
}
