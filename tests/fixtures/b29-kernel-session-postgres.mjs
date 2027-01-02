// Self-owned disposable native PG16 only. Creates fixture-only roles and
// function; never applies production migration or uses supplied credentials.
import assert from "node:assert/strict";
import {measured,repeated,resourceStart,resourceFinish} from "./b29-role-resource.mjs";
import {randomBytes,randomUUID,createHash} from "node:crypto";
import {mkdtempSync,realpathSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {createServer} from "node:net";
import {Client} from "pg";
import {verifier} from "../../db/scripts/admin.mjs";
import {createControlReadDispatcher,encodeControlRead,decodeControlRead,readProtocol} from "../../src/runtime/testnetControlReadV2.ts";
import {board} from "./b29-read-uds-process.mjs";
import {createSessionAuthority} from "../../src/session/authority.ts";
import {createKernelSessionAuthority,kernelSessionRole,kernelSessionDefiner,kernelSessionFunction,kernelSessionBody,kernelSessionColumns,kernelSessionPassword} from "../../src/runtime/stagedKernelSessionAuthority.ts";
import {createDedicatedTestnetKernelPool,validateDedicatedTestnetKernelPool} from "../../src/testnet/dedicatedKernelStorage.ts";
import {createTestnetRetirementAttester,retirementAttestationBody} from "../../src/testnet/narrowIdentityPorts.ts";
import {createPostgresTestnetStore} from "../../src/testnet/store.ts";
import {createTestnetControlService} from "../../src/testnet/service.ts";
import {retirementProtocol,createRetirementDispatcher,encodeRetirement,decodeRetirementReply} from "../../src/runtime/testnetControlRetirement.ts";
import {createDedicatedTestnetProcessFixture,projectDedicatedProcessEnvironment} from "../../src/runtime/dedicatedTestnetProcess.ts";
import {crossUidSocketNames} from "../../src/runtime/testnetCrossUidPath.ts";
import {executionAuthorityBody} from "../../src/testnet/narrowIdentityPorts.ts";
const bin=realpathSync(process.argv[2]??"");assert.equal(process.argv.length,3);
const root=realpathSync(new URL("../../",import.meta.url)),tmp=realpathSync(mkdtempSync(join(tmpdir(),"b29-kernel-session-"))),data=join(tmp,"data");
const pw=()=>randomBytes(32).toString("hex"),adminPassword=pw(),password=pw();
const shellEnv={PATH:process.env.PATH??"/usr/bin:/bin",HOME:tmp,LANG:"C",...(process.env.LD_LIBRARY_PATH?{LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH}:{})};
function execute(program,args,env=shellEnv){const r=spawnSync(program,args,{cwd:root,env,stdio:"ignore",timeout:120000});if(r.status!==0)throw Error("Disposable fixture subprocess failed: "+program.split("/").pop());}
const port=await new Promise((done,reject)=>{const s=createServer();s.once("error",reject);s.listen(0,"127.0.0.1",()=>{const n=s.address().port;s.close(()=>done(n));});});
const config={host:"127.0.0.1",port,database:"ta_paper",user:"postgres",password:adminPassword,ssl:false};
const env={B03_HOST:"127.0.0.1",B03_PORT:String(port),[kernelSessionPassword]:password};
let db,raw,authority,auth,store,service,attester,kernelPool,processFixture,started=false;
const role=kernelSessionRole,owner=kernelSessionDefiner;
const digest=t=>createHash("sha256").update(t).digest();
const scope=()=>({tenantId:randomUUID(),memberId:randomUUID(),paperId:randomUUID(),subject:randomUUID()});
const denied=(c,q)=>assert.rejects(c.query(q),{code:"42501"});
try{
 writeFileSync(join(tmp,"pw"),adminPassword+"\n",{mode:0o600});
 execute(join(bin,"initdb"),["-D",data,"--auth=scram-sha-256","--username=postgres","--pwfile="+join(tmp,"pw"),"--no-locale"]);
 execute(join(bin,"pg_ctl"),["-D",data,"-l",join(tmp,"server.log"),"-o",`-h 127.0.0.1 -p ${port} -c unix_socket_directories='' -c shared_buffers=16MB -c max_connections=32`,"-w","start"]);started=true;
 const check=new Client({...config,database:"postgres"});await check.connect();try{assert.equal((await check.query("show data_directory")).rows[0].data_directory,data);}finally{await check.end();}
 execute(process.execPath,["--input-type=module","-e",'import {bootstrap} from "./deploy/gcp/bootstrap.mjs"; await bootstrap(process.argv[1]);',join(tmp,"roles")],{...shellEnv,B03_HOST:"127.0.0.1",B03_PORT:String(port),B03_ADMIN_USER:"postgres",B03_ADMIN_PASSWORD:adminPassword,TA_BOOTSTRAP:"fresh-dedicated-pg16"});
 db=new Client(config);await db.connect();assert.equal((await db.query("show data_directory")).rows[0].data_directory,data);
 const roles=Object.fromEntries(readFileSync(join(tmp,"roles.vault"),"utf8").trim().split("\n").map(s=>s.split("=")));
 await assert.rejects(createKernelSessionAuthority(env),/unavailable/);
 await assert.rejects(createKernelSessionAuthority({...env,B04_PAPER_PASSWORD:password}),/configuration/);
 await db.query(`create role ${role} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(password)}';
 create role ${owner} nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
 grant connect on database ta_paper to ${role};
 grant usage on schema ta_testnet to ${role},${owner};
 grant usage on schema ta to ${owner};
 alter default privileges for role ${owner} revoke execute on functions from public;
 grant create on schema ta_testnet to ${owner};`);
 for(const [table,spec] of Object.entries(kernelSessionColumns)){
  await db.query(`grant select(${spec.select.join(",")}),update(${spec.lock}) on ta.${table} to ${owner}`);
  if(spec.rls)await db.query(`create policy b29_session_read on ta.${table} for select to ${owner} using(true);
   create policy b29_session_lock on ta.${table} for update to ${owner} using(true) with check(false);
   create policy b29_session_no_write on ta.${table} as restrictive for update to ${owner} using(true) with check(false)`);
 }
 await db.query(`create function ta_testnet.kernel_session_current(token_digest bytea,hold_rows boolean) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $body$${kernelSessionBody}$body$;
 revoke all on function ta_testnet.${kernelSessionFunction} from public;
 alter function ta_testnet.${kernelSessionFunction} owner to ${owner};
 revoke create on schema ta_testnet from ${owner};
 grant execute on function ta_testnet.${kernelSessionFunction} to ${role}`);
 raw=new Client({...config,user:role,password});await raw.connect();
 for(const q of ["select * from ta.web_session","select * from ta.runtime_binding","select * from ta.member","select * from ta.account_grant","select * from ta.account","select * from ta.b11_anchor",
  "select * from ta.runtime_bindings(null,null,null,null)","select * from ta.identity_memberships('x','y')","delete from ta.web_session","update ta.runtime_binding set state='ready'","select * from ta_testnet.broker_account","set role "+owner,"set role ta_paper_identity","set role ta_paper_operator"])await denied(raw,q);
 const foreign=new Client({...config,user:role,password,database:"ta_backtest"});try{await assert.rejects(foreign.connect(),{code:"42501"});}finally{await foreign.end().catch(()=>{});}
 authority=await createKernelSessionAuthority(env);
 const issuer="https://fixture.invalid",primary=scope(),other=scope(),pending=scope(),revoked=scope(),readOnly=scope(),legacy=scope(),fixture=scope();
 const insert=async(s,state="ready",perms=["bot.manage","audit.read"],iss=issuer,bind=true)=>{
  await db.query("insert into ta.tenant values($1,'active') on conflict do nothing",[s.tenantId]);
  await db.query("insert into ta.member values($1,$2,$3,$4,'active')",[s.tenantId,s.memberId,iss,s.subject]);
  if(bind)await db.query("insert into ta.runtime_binding(issuer,subject,tenant_id,member_id,paper_id,backtest_id,permissions,state) values($1,$2,$3,$4,$5,$6,$7,$8)",[iss,s.subject,s.tenantId,s.memberId,s.paperId,randomUUID(),perms,state]);
  await db.query("insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state) values($1,$2,'PAPER','fixture',$3,'netted','USD','ready')",[s.tenantId,s.paperId,pw()]);
  await db.query("insert into ta.account_grant values($1,$2,$3)",[s.tenantId,s.paperId,s.memberId]);await db.query("insert into ta.b11_anchor values($1,$2,$3)",[s.tenantId,s.paperId,s.memberId]);
 };
 await db.query(readFileSync(join(root,"integration/seed.sql"),"utf8"));
 await insert(primary);await insert(other);await insert(pending,"pending");await insert(revoked,"revoked");await insert(readOnly,"ready",["audit.read"]);await insert(legacy,"ready",[],issuer,false);await insert(fixture,"ready",["bot.manage","audit.read"],"fixture");
 const guest={...scope(),tenantId:primary.tenantId,subject:other.subject};await insert(guest,"ready",[],issuer,false);
 await db.query("insert into ta.workspace_guest(tenant_id,member_id,issuer,subject,paper_id,backtest_id,access_role,state) values($1,$2,$3,$4,$5,$6,'admin','ready')",[guest.tenantId,guest.memberId,issuer,guest.subject,guest.paperId,randomUUID()]);
 // Existing real session issuer for synthetic non-fixture subject only.
 auth=createSessionAuthority({...env,B04_PAPER_PASSWORD:roles.B04_PAPER_PASSWORD,B04_BACKTEST_PASSWORD:roles.B04_BACKTEST_PASSWORD},true,[],{allowFixture:false,permissions:()=>["bot.manage","audit.read"]});
 const issue=s=>auth.issue(issuer,s.subject,s.tenantId);
 const issued=await issue(primary),otherIssued=await issue(other);
 const current=await authority.readPassive(issued.token);
 assert.ok(current);assert.deepEqual(new Set(current.permissions),new Set(["account.read","stream.read","bot.manage","audit.read"]));
 assert.equal(current.tenantId,primary.tenantId);assert.equal(current.userId,primary.memberId);assert.equal(current.sessionRevision,issued.session.sessionRevision);assert.equal(current.csrfToken,issued.session.csrfToken);
 const idle=async()=>String((await db.query("select idle_until from ta.web_session where token_hash=$1",[digest(issued.token)])).rows[0].idle_until);
 const beforeIdle=await idle();
 const direct=async(token,hold=false)=>(await raw.query("select ta_testnet.kernel_session_current($1,$2) as current",[digest(token),hold])).rows[0].current;
 const rawCurrent=await direct(issued.token);assert.deepEqual(Object.keys(rawCurrent).sort(),["expiresAt","paperAccountId","sessionRevision","tenantId","userId"]);
 assert.equal(await direct(randomBytes(32).toString("base64url")),null);
 assert.equal((await raw.query("select ta_testnet.kernel_session_current($1,false) as current",[Buffer.alloc(8)])).rows[0].current,null);
 assert.deepEqual(await authority.readPassive(issued.token),current);
 assert.equal(await idle(),beforeIdle);
 for(const s of [pending,revoked,readOnly,legacy,guest])assert.equal(await authority.readPassive((await issue(s)).token),null);
 const fake=randomBytes(32).toString("base64url");
 await db.query("insert into ta.web_session values($1,$2,$3,'fixture',$4,1,clock_timestamp()+interval '1 hour',clock_timestamp()+interval '30 minutes')",[digest(fake),fixture.tenantId,fixture.memberId,fixture.subject]);
 assert.equal(await authority.readPassive(fake),null);
 for(const token of ["invalid",randomBytes(32).toString("base64url")])assert.equal(await authority.readPassive(token),null);
 const pScope={tenantId:primary.tenantId,mode:"PAPER",accountId:primary.paperId};
 assert.equal(await authority.authorize(issued.token,pScope),true);
 assert.equal(await authority.authorize(otherIssued.token,pScope),false);
 assert.equal(await authority.authorize(issued.token,{...pScope,mode:"BACKTEST"}),false);
 const extraPaper=randomUUID();
 await db.query("insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state) values($1,$2,'PAPER','fixture',$3,'netted','USD','ready')",[primary.tenantId,extraPaper,pw()]);
 await db.query("insert into ta.account_grant values($1,$2,$3)",[primary.tenantId,extraPaper,primary.memberId]);
 assert.equal(await authority.authorize(issued.token,{...pScope,accountId:extraPaper}),false);
 assert.equal(await authority.canonicalPaperAnchor(current,issued.token),primary.paperId);
 assert.equal(await authority.canonicalPaperAnchor(current,otherIssued.token),null);
 const watch=createControlReadDispatcher({board:async s=>{assert.deepEqual(s,{tenantId:primary.tenantId,memberId:primary.memberId});return board;}},
   {watermark:async s=>{assert.deepEqual(s,{tenantId:primary.tenantId,memberId:primary.memberId});return "a".repeat(64);}},authority,"https://workspace.invalid",Date.now,authority);
 const rpc=async(operation,extra={})=>{const r={protocol:readProtocol,operation,requestId:randomUUID(),sentAt:Date.now(),token:issued.token,sessionRevision:current.sessionRevision,origin:null,csrf:null,fetchSite:null,...extra};return decodeControlRead(await watch(encodeControlRead(r)),r);};
 assert.deepEqual(await rpc("board"),{ok:true,value:board});
 assert.deepEqual(await rpc("watch-watermark",{paperAccountId:primary.paperId}),{ok:true,value:"a".repeat(64)});
 assert.deepEqual(await rpc("watch-watermark",{paperAccountId:extraPaper}),{ok:false,code:"forbidden"});
 assert.deepEqual(await rpc("watch-watermark",{paperAccountId:primary.paperId,token:otherIssued.token}),{ok:false,code:"forbidden"});
 let work=0;
 for(const expected of [{...current,sessionRevision:"999"},{...current,userId:other.memberId},{...current,tenantId:other.tenantId},{...current,permissions:["account.read"]},{...current,csrfToken:"X".repeat(43)}])
  await assert.rejects(authority.withSession(issued.token,expected,async()=>{work++;}),/unauthorized/);
 await assert.rejects(authority.withSession(issued.token,current,async()=>{work++;},extraPaper),/unauthorized/);assert.equal(work,0);
 // Hold a real row-lock cut and verify concurrent revocation/change cannot
 // complete for any of the exact identity/binding/account/grant rows.
 let entered,release;const ready=new Promise(r=>{entered=r;}),wait=new Promise(r=>{release=r;});
 const locked=authority.withSession(issued.token,current,async()=>{entered();await wait;return "committed";},primary.paperId);
 await ready;
 await db.query("set lock_timeout='100ms'");
 try{
  for(const [sql,params] of [
   ["delete from ta.web_session where token_hash=$1",[digest(issued.token)]],
   ["update ta.runtime_binding set state='revoked' where tenant_id=$1",[primary.tenantId]],
   ["update ta.tenant set state=state where tenant_id=$1",[primary.tenantId]],
   ["update ta.member set state='revoked' where tenant_id=$1 and user_id=$2",[primary.tenantId,primary.memberId]],
   ["update ta.account set state='blocked' where tenant_id=$1 and account_id=$2",[primary.tenantId,primary.paperId]],
   ["delete from ta.account_grant where tenant_id=$1 and account_id=$2 and user_id=$3",[primary.tenantId,primary.paperId,primary.memberId]],
   ["update ta.b11_anchor set controller=controller where tenant_id=$1 and account_id=$2",[primary.tenantId,primary.paperId]]
  ])await assert.rejects(db.query(sql,params),{code:"55P03"});
 }finally{await db.query("reset lock_timeout");release();}
 assert.equal(await locked,"committed");assert.equal(await idle(),beforeIdle);
 // Current grant removal, active state, binding revision and expiry deny.
 await db.query("delete from ta.account_grant where tenant_id=$1 and account_id=$2 and user_id=$3",[primary.tenantId,primary.paperId,primary.memberId]);
 assert.equal(await authority.readPassive(issued.token),null);await assert.rejects(authority.withSession(issued.token,current,async()=>{work++;}),/unauthorized/);
 await db.query("insert into ta.account_grant values($1,$2,$3)",[primary.tenantId,primary.paperId,primary.memberId]);
 await db.query("update ta.runtime_binding set permissions=array['audit.read'] where tenant_id=$1",[primary.tenantId]);assert.equal(await authority.readPassive(issued.token),null);
 await db.query("update ta.runtime_binding set permissions=array['audit.read','bot.manage'] where tenant_id=$1",[primary.tenantId]);
 await db.query("update ta.web_session set revision=revision+1 where token_hash=$1",[digest(issued.token)]);
 await assert.rejects(authority.withSession(issued.token,current,async()=>{work++;}),/unauthorized/);
 const revised=await authority.readPassive(issued.token);assert.equal(revised.sessionRevision,String(BigInt(current.sessionRevision)+1n));
 await db.query("update ta.web_session set idle_until=clock_timestamp()-interval '1 sec' where token_hash=$1",[digest(issued.token)]);assert.equal(await authority.readPassive(issued.token),null);
 await db.query("update ta.web_session set idle_until=clock_timestamp()+interval '10 min',expires_at=clock_timestamp()-interval '1 sec' where token_hash=$1",[digest(issued.token)]);assert.equal(await authority.readPassive(issued.token),null);
 const fresh=await issue(primary);await auth.revoke(fresh.token,fresh.session.csrfToken);assert.equal(await authority.readPassive(fresh.token),null);
 // Restrictive guard blocks actual writes even if an admin accidentally
 // adds a permissive PUBLIC UPDATE policy. Readiness also rejects drift.
 const forbiddenDefinerUpdate=async()=>{
   await db.query("set role "+owner);
   try{await assert.rejects(db.query("update ta.account set state='ready' where tenant_id=$1 and account_id=$2",[other.tenantId,other.paperId]),{code:"42501"});}
   finally{await db.query("reset role");}
 };
 await forbiddenDefinerUpdate();
 await db.query("create policy accidental_public_update on ta.account for update to public using(true) with check(true)");
 try{
   await forbiddenDefinerUpdate();
   // Positive control: old permissive-only arrangement would permit this
   // exact UPDATE under injected PUBLIC policy. Remove restrictive guard
   // only in a disposable rollback-only transaction to prove its effect.
   await db.query("begin");
   try{
     await db.query("drop policy b29_session_no_write on ta.account");
     await db.query("set local role "+owner);
     assert.equal((await db.query("update ta.account set state='ready' where tenant_id=$1 and account_id=$2",[other.tenantId,other.paperId])).rowCount,1);
   }finally{await db.query("rollback");}
   await forbiddenDefinerUpdate();
   await assert.rejects(authority.readPassive(otherIssued.token),/unavailable/);
   await assert.rejects(createKernelSessionAuthority(env),/unavailable/);
 }finally{await db.query("drop policy accidental_public_update on ta.account");}
 assert.ok(await authority.readPassive(otherIssued.token));
 await db.query("alter policy scoped on ta.tenant using(true) with check(true)");
 try{await assert.rejects(authority.readPassive(otherIssued.token),/unavailable/);}
 finally{await db.query("alter policy scoped on ta.tenant using(tenant_id=ta.tenant_key()) with check(tenant_id=ta.tenant_key())");}
 assert.ok(await authority.readPassive(otherIssued.token));
 // Missing or permissive guard must also fail closed, even when baseline
 // PUBLIC policy has not been modified.
 await db.query("drop policy b29_session_no_write on ta.account");
 try{await assert.rejects(authority.readPassive(otherIssued.token),/unavailable/);}
 finally{await db.query(`create policy b29_session_no_write on ta.account as restrictive for update to ${owner} using(true) with check(false)`);}
 assert.ok(await authority.readPassive(otherIssued.token));
 // Role cannot be widened silently; old role aliases and ACL/body drift rejected.
 for(const [add,remove] of [
  ["grant usage on schema ta to "+role,"revoke usage on schema ta from "+role],
  ["grant execute on function ta_testnet."+kernelSessionFunction+" to public","revoke execute on function ta_testnet."+kernelSessionFunction+" from public"],
  ["grant select(issuer) on ta.runtime_binding to "+owner+" with grant option","revoke grant option for select(issuer) on ta.runtime_binding from "+owner],
  ["alter function ta_testnet."+kernelSessionFunction+" security invoker","alter function ta_testnet."+kernelSessionFunction+" security definer"]
 ]){await db.query(add);try{await assert.rejects(authority.readPassive(otherIssued.token),/unavailable/);await assert.rejects(createKernelSessionAuthority(env),/unavailable/);}finally{await db.query(remove);}}
 assert.equal(work,0);assert.ok(await authority.readPassive(otherIssued.token));
 // Idle expiry while trusted work is held: no successful disclosure.
 const short=await issue(primary);
 await db.query("update ta.web_session set idle_until=clock_timestamp()+interval '3 seconds' where token_hash=$1",[digest(short.token)]);
 const shortSession=await authority.readPassive(short.token);assert.ok(shortSession);
 let shortWork=false;await assert.rejects(authority.withSession(short.token,shortSession,async()=>{shortWork=true;await new Promise(r=>setTimeout(r,3200));return "no disclosure";}),/unavailable/);assert.equal(shortWork,true);
 assert.equal(await authority.readPassive(short.token),null);
 // Actual three distinct restricted roles; runtime has no legacy identity
 // password. The old issuer above solely creates synthetic fixture sessions.
 const kernelRole="ta_paper_testnet_kernel",kernelPassword=pw(),attestationPassword=pw(),attRole="ta_paper_testnet_attestation",attOwner=attRole+"_definer",vault=pw();
 const kernelEnv={B03_HOST:"127.0.0.1",B03_PORT:String(port),TA_TESTNET_KERNEL_PASSWORD:kernelPassword,TA_TESTNET_AUTHORITY_PASSWORD:pw(),TA_TESTNET_SECRET_KEY:vault,TA_IDENTITY_STORE:"database",TA_TESTNET_ARMED:"1"};
 const manifest=JSON.parse(readFileSync(join(root,"docs/runtime/fixtures/b29-kernel-privileges.json"),"utf8")).kernel;
 await db.query(`create role ${kernelRole} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(kernelPassword)}'; grant connect on database ta_paper to ${kernelRole};grant usage on schema ta_testnet to ${kernelRole}`);
 for(const [t,p] of Object.entries(manifest.tables))await db.query("grant "+p.join(",")+" on ta_testnet."+t+" to "+kernelRole);
 for(const [f,p] of Object.entries(manifest.columns)){const [t,c]=f.split(".");for(const v of p)await db.query("grant "+v+"("+c+") on ta_testnet."+t+" to "+kernelRole);}
 for(const f of manifest.functions)await db.query("grant execute on function ta_testnet."+f+" to "+kernelRole);
 for(const sq of manifest.sequences)await db.query("grant usage on sequence ta_testnet."+sq+" to "+kernelRole);
 await db.query(`create role ${attRole} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(attestationPassword)}';
 create role ${attOwner} nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
 grant connect on database ta_paper to ${attRole};
 grant usage on schema ta_testnet to ${attRole},${attOwner};grant usage on schema ta to ${attOwner};
 grant execute on function ta.runtime_bindings(text,text,uuid,uuid) to ${attOwner};
 grant select(token_hash,tenant_id,user_id,issuer,subject,revision,expires_at,idle_until) on ta.web_session to ${attOwner};
 grant insert(tx,digest) on ta.retirement_attestation to ${attOwner};
 alter default privileges for role ${attOwner} revoke execute on functions from public;
 grant create on schema ta_testnet to ${attOwner};
 create function ta_testnet.attest_retirement(target_tx xid8,token_digest bytea,session_revision bigint,proof jsonb) returns boolean language sql volatile security definer set search_path=pg_catalog,pg_temp as $body$${retirementAttestationBody}$body$;
 revoke all on function ta_testnet.attest_retirement(xid8,bytea,bigint,jsonb) from public;
 alter function ta_testnet.attest_retirement(xid8,bytea,bigint,jsonb) owner to ${attOwner};
 revoke create on schema ta_testnet from ${attOwner};grant execute on function ta_testnet.attest_retirement(xid8,bytea,bigint,jsonb) to ${attRole}`);
 kernelPool=createDedicatedTestnetKernelPool(kernelEnv);await validateDedicatedTestnetKernelPool(kernelPool);
 assert.throws(()=>createPostgresTestnetStore(kernelPool,{}, {retirementAttestation:"narrow"}),/configuration/);
 store=createPostgresTestnetStore(kernelPool,undefined,{retirementAttestation:"narrow"});
 attester=await createTestnetRetirementAttester({B03_HOST:"127.0.0.1",B03_PORT:String(port),TA_TESTNET_ATTESTATION_PASSWORD:attestationPassword});
 const retirementScope={tenantId:other.tenantId,memberId:other.memberId},retirementIssued=await issue(other),revocationIssued=await issue(other);
 const venue=123456;let held=false,requests=0,fences=0;
 const transport=async(url,init)=>{
  assert.equal(init.method,"GET");assert.equal(held,false);requests++;
  const p=url.pathname,result=p.endsWith("balances")?[{user_id:venue,asset_symbol:"USD",balance:"1"}]:
    p.endsWith("trading_preferences")?{user_id:venue}:p.endsWith("products")?
    [{id:91,symbol:"BTCUSD",contract_type:"perpetual_futures",state:"live",tick_size:"0.5",contract_value:"0.001",settling_asset:{symbol:"USD"}}]:[];
  return Response.json({success:true,result,meta:{after:null}});
 };
 service=createTestnetControlService(kernelEnv,store,transport);
 const resetBudget=()=>db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
 await resetBudget();assert.equal((await service.enroll(retirementScope,{apiKey:randomUUID(),apiSecret:randomUUID()})).state,"connected");
 const make=async()=> (await service.command(retirementScope,{action:"create",instrumentId:"91",strategyId:"TA-001.futures@1",frame:"5m",positionSize:"1",maxPositionSize:"2",maxDailyLoss:"10",stopLossPct:"1",takeProfitPct:"2"})).bot;
 const unused=await make(),revokedBot=await make(),driftBot=await make(),lostBot=await make();
 // Concurrent actual catalog and narrow-session checks alongside one ordinary
 // mocked GET-only refresh and scoped read board, before any retirement.
 const beforeRead=await authority.readPassive(retirementIssued.token);assert.ok(beforeRead);
 const beforeReadIdle=async()=>String((await db.query("select idle_until from ta.web_session where token_hash=$1",[digest(retirementIssued.token)])).rows[0].idle_until);
 const initialIdle=await beforeReadIdle();
 const initialBots=(await store.listBots(retirementScope)).map(b=>[b.id,b.state,b.revision]).sort();
 const countIntents=async()=>Number((await db.query("select count(*) from ta_testnet.intent")).rows[0].count);
 const initialIntents=await countIntents();
 // Ordinary urgent refresh has a real two-second verified-snapshot cache
 // window. Wait until it expires rather than bypassing production cache
 // behavior or counting a cached read as a mock transport request.
 const verifiedAt=Date.parse((await store.getBroker(retirementScope)).snapshot.lastVerifiedAt);
 assert.ok(Number.isFinite(verifiedAt)&&verifiedAt<=Date.now());
 const untilRefresh=Math.max(0,verifiedAt+2100-Date.now());assert.ok(untilRefresh<=2100);
 await new Promise(resolve=>setTimeout(resolve,untilRefresh));
 const initialRequests=requests;
 const samples={kernelCatalog:[],sessionPassivePlusAnchor:[],scopedBoard:[],mockGetRefresh:[]};
 await resetBudget();const resources=resourceStart();
 const loaded=await Promise.allSettled([
   repeated(12,2,()=>validateDedicatedTestnetKernelPool(kernelPool),samples.kernelCatalog),
   repeated(16,2,async()=>{const got=await authority.readPassive(retirementIssued.token);assert.deepEqual(got,beforeRead);
     assert.equal(await authority.canonicalPaperAnchor(got,retirementIssued.token),other.paperId);},samples.sessionPassivePlusAnchor),
   repeated(8,2,async()=>{const board=await service.board(retirementScope);assert.equal(board.mode,"TESTNET");assert.equal(board.brokerState,"connected");assert.equal(board.items.length,initialBots.length);},samples.scopedBoard),
   measured(async()=>{assert.equal((await service.refresh(retirementScope)).state,"connected");},samples.mockGetRefresh)
 ]);
 for(const item of loaded)if(item.status==="rejected")throw item.reason;
 assert.deepEqual(await authority.readPassive(retirementIssued.token),beforeRead);assert.equal(await beforeReadIdle(),initialIdle);
 assert.deepEqual((await store.listBots(retirementScope)).map(b=>[b.id,b.state,b.revision]).sort(),initialBots);
 assert.equal(await countIntents(),initialIntents);assert.ok(requests>initialRequests);
 console.log("B29_RESOURCE_SESSION "+JSON.stringify(resourceFinish(resources,samples,{mockGetRequests:requests-initialRequests,noFalseRevocation:true})));

 const origin="https://workspace.invalid";
 const withSession=(token,session,work)=>authority.withSession(token,session,async()=>{assert.equal(held,false);held=true;fences++;try{return await work();}finally{held=false;}});
 const portAuth={readPassive:authority.readPassive,withSession};
 const dispatcher=createRetirementDispatcher(service,portAuth,origin,Date.now,attester);
 const req=(bot,who=retirementIssued)=>({protocol:retirementProtocol,operation:"retirement",action:"delete",requestId:randomUUID(),sentAt:Date.now(),token:who.token,sessionRevision:who.session.sessionRevision,origin,csrf:who.session.csrfToken,fetchSite:"same-origin",idempotencyKey:randomUUID(),input:{id:bot.id,revision:"1",generation:"1",confirmation:"delete"}});
 const call=async(r,d=dispatcher)=>decodeRetirementReply(await d(encodeRetirement(r)),r);
 const replay=r=>({...r,requestId:randomUUID(),sentAt:Date.now()});
 const count=async(bot)=>(await db.query("select count(*)::int n from ta_testnet.retirement where bot_id=$1",[bot.id])).rows[0].n;
 const witnesses=async()=>(await db.query("select count(*)::int n from ta.retirement_attestation")).rows[0].n;
 const before=await witnesses(),f=fences,del=req(unused);
 await resetBudget();const receipt=await call(del);assert.deepEqual(receipt,{ok:true,value:{id:unused.id,disposition:"delete"}});assert.equal(fences,f+2);assert.equal(await count(unused),1);
 assert.equal(await witnesses(),before+1);
 const n=requests;assert.deepEqual(await call(replay(del)),receipt);assert.equal(requests,n);assert.equal(await witnesses(),before+1);
 // No optional witness, no legacy credential fallback; target txn rolls back.
 const noWitness=createRetirementDispatcher(service,portAuth,origin);
 await resetBudget();assert.equal((await call(req(driftBot),noWitness)).ok,false);assert.equal(await count(driftBot),0);
 await db.query("grant usage on schema ta to "+attRole);
 try{await resetBudget();assert.equal((await call(req(driftBot))).ok,false);assert.equal(await count(driftBot),0);}finally{await db.query("revoke usage on schema ta from "+attRole);}
 assert.equal(await witnesses(),before+1);
 // An ACK lost after the committed target transaction remains unknown; a
 // new authenticated same-key replay returns only the durable receipt.
 const lost=req(lostBot);lost.idempotencyKey=lost.idempotencyKey.toUpperCase();lost.input.id=lost.input.id.toUpperCase();
 let lostFences=0;
 const lostDispatcher=createRetirementDispatcher(service,{readPassive:authority.readPassive,withSession:async(token,session,work)=>{
   const result=await withSession(token,session,work);if(++lostFences===2)throw Error("fixture lost response");return result;
 }},origin,Date.now,attester);
 await resetBudget();assert.deepEqual(await call(lost,lostDispatcher),{ok:false,code:"outcome_unknown"});
 assert.equal(await count(lostBot),1);assert.equal(await witnesses(),before+2);
 const lostRequests=requests;assert.deepEqual(await call(replay(lost)),{ok:true,value:{id:lostBot.id,disposition:"delete"}});assert.equal(requests,lostRequests);assert.equal(await witnesses(),before+2);
 // Revoke precisely after GET preparation, before final attester fence.
 let ticks=0;const revokedDispatcher=createRetirementDispatcher(service,{readPassive:authority.readPassive,withSession:async(token,session,work)=>{
   if(++ticks===2)await auth.revoke(token,session.csrfToken);return withSession(token,session,work);
 }},origin,Date.now,attester);
 const rev=req(revokedBot,revocationIssued);
 await resetBudget();assert.deepEqual(await call(rev,revokedDispatcher),{ok:false,code:"forbidden"});assert.equal(ticks,2);assert.equal(await count(revokedBot),0);
 assert.equal((await db.query("select count(*)::int n from ta_testnet.command_receipt where tenant_id=$1 and member_id=$2 and request_key=$3",[retirementScope.tenantId,retirementScope.memberId,rev.idempotencyKey])).rows[0].n,0);
 console.log("PASS actual restricted kernel + session + narrow retirement attester command transaction: first commit, replay, no fallback, rate/GET-only, ACL and between-fence revocation");
 // Complete staged composition (direct fixture frames, no local cross-UID
 // OS privileges) with four actual restricted roles and one shared store.
 const execRole="ta_paper_testnet_authority",execOwner=execRole+"_definer";
 await db.query(`create role ${execRole} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(kernelEnv.TA_TESTNET_AUTHORITY_PASSWORD)}';
 create role ${execOwner} nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
 grant connect on database ta_paper to ${execRole};grant usage on schema ta_testnet to ${execRole},${execOwner};grant usage on schema ta to ${execOwner};
 grant execute on function ta.runtime_bindings(text,text,uuid,uuid) to ${execOwner};
 alter default privileges for role ${execOwner} revoke execute on functions from public;
 grant create on schema ta_testnet to ${execOwner};
 create function ta_testnet.execution_scope_allowed(t uuid,u uuid) returns boolean language sql stable security definer set search_path=pg_catalog,pg_temp as $body$${executionAuthorityBody}$body$;
 revoke all on function ta_testnet.execution_scope_allowed(uuid,uuid) from public;alter function ta_testnet.execution_scope_allowed(uuid,uuid) owner to ${execOwner};
 revoke create on schema ta_testnet from ${execOwner};grant execute on function ta_testnet.execution_scope_allowed(uuid,uuid) to ${execRole}`);
 await Promise.resolve(service.close());service=undefined;await store.close();store=undefined;kernelPool=undefined;
 const full={...kernelEnv,TA_TESTNET_SESSION_PASSWORD:password,TA_TESTNET_ATTESTATION_PASSWORD:attestationPassword};
 assert.deepEqual(Object.keys(projectDedicatedProcessEnvironment(full).session).sort(),["B03_HOST","B03_PORT","TA_TESTNET_SESSION_PASSWORD"]);
 assert.throws(()=>projectDedicatedProcessEnvironment({...full,B04_PAPER_PASSWORD:pw()}));assert.throws(()=>projectDedicatedProcessEnvironment({...full,TA_TESTNET_SESSION_PASSWORD:attestationPassword}));
 const ownerLost=new AbortController(),shutdown=new AbortController(),listeners=new Map(),closed=[];
 let heldAdmission=false,releaseTransport,transportEntered;
 const initOptions={env:full,origin,ownerLost:ownerLost.signal,shutdown:shutdown.signal,verifyExternalOwner:async()=>true,
  custody:{version:"testnet-cross-uid-path.1",kernelUid:2101,apiUid:2102,socketGid:2103},
  peer:{ca:Buffer.from("fixture"),cert:Buffer.from("fixture"),key:Buffer.from("fixture"),peerFingerprint256:"AA:".repeat(31)+"AA"},
  transport:async(url,init)=>{if(heldAdmission){heldAdmission=false;await new Promise(r=>{releaseTransport=r;transportEntered();});}return transport(url,init);},controls:{enroll:true,reveal:true,disconnect:true},wait:s=>new Promise(r=>{if(s.aborted)r();else s.addEventListener("abort",r,{once:true});})};
 processFixture=createDedicatedTestnetProcessFixture(initOptions,async(name,dispatch)=>{
  listeners.set(name,dispatch);return {close:async()=>{closed.push(name);},check:()=>{}};
 });
 await resetBudget();await processFixture.start();assert.deepEqual([...listeners.keys()],crossUidSocketNames);
 let status;for(let i=0;i<80;i++){status=await processFixture.observeLocalReadiness();if(status.firstScan==="completed")break;await new Promise(r=>setTimeout(r,50));}
 assert.deepEqual(status,{stage:"running",firstScan:"completed",listeners:"fixture",physicalOwner:"unverified"});
 const challenge={revision:"b29-kernel-scan-challenge.1",nonce:"a".repeat(64),issuedMonoMs:Number(process.hrtime.bigint()/1000000n)};assert.equal(await processFixture.respondToSupervisorChallenge(challenge),null);assert.equal(await processFixture.answerRootSupervisorOnce(),false);
 const who=await issue(other),base=(protocol,operation,more={})=>({protocol,operation,requestId:randomUUID(),sentAt:Date.now(),token:who.token,sessionRevision:who.session.sessionRevision,origin,csrf:who.session.csrfToken,fetchSite:"same-origin",...more});
 const send=async(name,r)=>JSON.parse((await listeners.get(name)(Buffer.from(JSON.stringify(r)))).toString());
 const boardRead=await send("control.sock",base("testnet-control-read.2","bot-count"));assert.equal(boardRead.ok,true);
 const created=await send("admission.sock",base("testnet-control-admission.1","bot-admission",{idempotencyKey:randomUUID(),command:{action:"create",instrumentId:"91",strategyId:"TA-001.futures@1",frame:"5m",positionSize:"1",maxPositionSize:"2",maxDailyLoss:"10",stopLossPct:"1",takeProfitPct:"2"}}));
 assert.equal(created.ok,true,JSON.stringify(created));const newBot=created.value.bot;
 const cmd=await send("command.sock",base("testnet-control-command.1","bot-lifecycle",{idempotencyKey:randomUUID(),command:{action:"stop",id:newBot.id,revision:String(newBot.revision)}}));
 assert.equal(cmd.ok,true,JSON.stringify(cmd));assert.equal(cmd.value.bot.state,"stopped");
 await resetBudget();const refresh=await send("refresh.sock",base("testnet-control-refresh.1","broker-refresh",{input:{},positionPnlEvidence:false}));assert.equal(refresh.ok,true,JSON.stringify(refresh));
 const reveal=await send("reveal.sock",base("testnet-control-reveal.1","broker-reveal",{input:{}}));assert.equal(reveal.ok,true,JSON.stringify({ok:reveal.ok,code:reveal.code}));
 await resetBudget();const retirement=await send("retirement.sock",base("testnet-control-retirement.1","retirement",{action:"delete",idempotencyKey:randomUUID(),input:{id:driftBot.id,revision:"1",generation:"1",confirmation:"delete"}}));assert.equal(retirement.ok,true,JSON.stringify(retirement));
 await resetBudget();const disconnect=await send("disconnect.sock",base("testnet-control-disconnect.1","broker-disconnect",{input:{}}));assert.equal(disconnect.ok,true,JSON.stringify(disconnect));
 const wrong=await send("refresh.sock",base("testnet-control-read.2","bot-count"));assert.equal(wrong.code,"invalid_request");
 await resetBudget();const enrollment=await send("enroll.sock",base("testnet-control-enroll.1","broker-enroll",{input:{provider:"delta-india",environment:"india-testnet",apiKey:pw(),apiSecret:pw()}}));assert.equal(enrollment.ok,true,JSON.stringify({ok:enrollment.ok,code:enrollment.code}));
 await new Promise(r=>setTimeout(r,2100));await resetBudget();heldAdmission=true;const enteredTransport=new Promise(r=>transportEntered=r);
 const during=send("refresh.sock",base("testnet-control-refresh.1","broker-refresh",{input:{},positionPnlEvidence:false}));void during.catch(()=>{});
 await Promise.race([enteredTransport,new Promise((_,reject)=>setTimeout(()=>reject(Error("held GET missing")),5000))]);
 const beforeWithdrawal=requests;ownerLost.abort();let drained=false;const closing=processFixture.close().then(()=>{drained=true;});
 await new Promise(r=>setTimeout(r,50));assert.equal(drained,false,"must join admitted dispatcher before closing its pool");
 releaseTransport();await assert.rejects(during,/unavailable/);await closing;assert.equal(requests,beforeWithdrawal+1);assert.deepEqual(closed,[...crossUidSocketNames].reverse());
 const after=await processFixture.observeLocalReadiness();assert.equal(after.firstScan,"pending");assert.equal(after.physicalOwner,"unverified");assert.equal(await processFixture.respondToSupervisorChallenge(challenge),null);assert.equal(await processFixture.answerRootSupervisorOnce(),false);
 await assert.rejects(send("control.sock",base("testnet-control-read.2","bot-count")),/unavailable/);
 console.log("PASS all eight fixed staged dispatchers on real isolated PG16, single pool, actual narrow roles, owner withdrawal and reverse close; no OS readiness claim for direct fixture");
 console.log("PASS disposable PG16 token-bound primary session, exact canonical PAPER grant, passive no-touch, seven-row revocation lock, ACL drift denied");
}finally{
 await processFixture?.close().catch(()=>{});await Promise.resolve(service?.close()).catch(()=>{});await store?.close().catch(()=>{});if(!store)await kernelPool?.end().catch(()=>{});await attester?.close().catch(()=>{});
 await authority?.close().catch(()=>{});await auth?.close().catch(()=>{});await raw?.end().catch(()=>{});await db?.end().catch(()=>{});
 if(started)execute(join(bin,"pg_ctl"),["-D",data,"-m","immediate","-w","stop"]);rmSync(tmp,{recursive:true,force:true});
}
