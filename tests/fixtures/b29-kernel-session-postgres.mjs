// Self-owned disposable native PG16 only. Creates fixture-only roles and
// function; never applies production migration or uses supplied credentials.
import assert from "node:assert/strict";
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
const bin=realpathSync(process.argv[2]??"");assert.equal(process.argv.length,3);
const root=realpathSync(new URL("../../",import.meta.url)),tmp=realpathSync(mkdtempSync(join(tmpdir(),"b29-kernel-session-"))),data=join(tmp,"data");
const pw=()=>randomBytes(32).toString("hex"),adminPassword=pw(),password=pw();
const shellEnv={PATH:process.env.PATH??"/usr/bin:/bin",HOME:tmp,LANG:"C",...(process.env.LD_LIBRARY_PATH?{LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH}:{})};
function execute(program,args,env=shellEnv){const r=spawnSync(program,args,{cwd:root,env,stdio:"ignore",timeout:120000});if(r.status!==0)throw Error("Disposable fixture subprocess failed: "+program.split("/").pop());}
const port=await new Promise((done,reject)=>{const s=createServer();s.once("error",reject);s.listen(0,"127.0.0.1",()=>{const n=s.address().port;s.close(()=>done(n));});});
const config={host:"127.0.0.1",port,database:"ta_paper",user:"postgres",password:adminPassword,ssl:false};
const env={B03_HOST:"127.0.0.1",B03_PORT:String(port),[kernelSessionPassword]:password};
let db,raw,authority,auth,started=false;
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
 await db.query("update ta.web_session set idle_until=clock_timestamp()+interval '400 milliseconds' where token_hash=$1",[digest(short.token)]);
 const shortSession=await authority.readPassive(short.token);assert.ok(shortSession);
 await assert.rejects(authority.withSession(short.token,shortSession,async()=>{await new Promise(r=>setTimeout(r,600));return "no disclosure";}),/unavailable/);
 assert.equal(await authority.readPassive(short.token),null);
 console.log("PASS disposable PG16 token-bound primary session, exact canonical PAPER grant, passive no-touch, seven-row revocation lock, ACL drift denied");
}finally{
 await authority?.close().catch(()=>{});await auth?.close().catch(()=>{});await raw?.end().catch(()=>{});await db?.end().catch(()=>{});
 if(started)execute(join(bin,"pg_ctl"),["-D",data,"-m","immediate","-w","stop"]);rmSync(tmp,{recursive:true,force:true});
}
