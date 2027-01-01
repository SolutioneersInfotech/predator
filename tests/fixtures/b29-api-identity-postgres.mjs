// Self-owned native disposable PG16 only. No production role/DDL, external
// identity provider, user credentials, broker access or order actions.
import assert from "node:assert/strict";
import {randomBytes,randomUUID,createHash} from "node:crypto";
import {mkdtempSync,realpathSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {createServer} from "node:net";
import {Client} from "pg";
import {verifier} from "../../db/scripts/admin.mjs";
import {createStagedApiIdentityPorts,stagedApiIdentityRoles} from "../../src/runtime/stagedApiIdentity.ts";
import {createStagedPrivateTestnetApi} from "../../src/runtime/testnetControlApi.ts";
import {board} from "./b29-read-uds-process.mjs";
const bin=realpathSync(process.argv[2]??"");assert.equal(process.argv.length,3);
const root=realpathSync(new URL("../../",import.meta.url)),tmp=realpathSync(mkdtempSync(join(tmpdir(),"b29-api-identity-"))),data=join(tmp,"data");
const pw=()=>randomBytes(32).toString("hex"),adminPassword=pw();
const shellEnv={PATH:process.env.PATH??"/usr/bin:/bin",HOME:tmp,LANG:"C",...(process.env.LD_LIBRARY_PATH?{LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH}:{})};
function execute(program,args,env=shellEnv){const r=spawnSync(program,args,{cwd:root,env,stdio:"ignore",timeout:120000});if(r.status!==0)throw Error("Disposable fixture subprocess failed: "+program.split("/").pop());}
const port=await new Promise((done,reject)=>{const s=createServer();s.once("error",reject);s.listen(0,"127.0.0.1",()=>{const n=s.address().port;s.close(()=>done(n));});});
const config={host:"127.0.0.1",port,user:"postgres",password:adminPassword,ssl:false};
const env={B03_HOST:"127.0.0.1",B03_PORT:String(port),TA_IDENTITY_STORE:"database",...Object.fromEntries(Object.values(stagedApiIdentityRoles).map(s=>[s.key,pw()]))};
let paper,back,ports,started=false;const clients=[];
const denied=(c,q)=>assert.rejects(c.query(q),{code:"42501"});
try{
 writeFileSync(join(tmp,"pw"),adminPassword+"\n",{mode:0o600});
 execute(join(bin,"initdb"),["-D",data,"--auth=scram-sha-256","--username=postgres","--pwfile="+join(tmp,"pw"),"--no-locale"]);
 execute(join(bin,"pg_ctl"),["-D",data,"-l",join(tmp,"server.log"),"-o",`-h 127.0.0.1 -p ${port} -c unix_socket_directories='' -c shared_buffers=16MB -c max_connections=48`,"-w","start"]);started=true;
 const check=new Client({...config,database:"postgres"});await check.connect();try{assert.equal((await check.query("show data_directory")).rows[0].data_directory,data);}finally{await check.end();}
 execute(process.execPath,["--input-type=module","-e",'import {bootstrap} from "./deploy/gcp/bootstrap.mjs"; await bootstrap(process.argv[1]);',join(tmp,"roles")],{...shellEnv,B03_HOST:"127.0.0.1",B03_PORT:String(port),B03_ADMIN_USER:"postgres",B03_ADMIN_PASSWORD:adminPassword,TA_BOOTSTRAP:"fresh-dedicated-pg16"});
 paper=new Client({...config,database:"ta_paper"});back=new Client({...config,database:"ta_backtest"});await paper.connect();await back.connect();
 for(const db of [paper,back])assert.equal((await db.query("show data_directory")).rows[0].data_directory,data);
 await assert.rejects(createStagedApiIdentityPorts(env),/unavailable/);
 await assert.rejects(createStagedApiIdentityPorts({...env,B04_PAPER_PASSWORD:pw()}),/configuration/);
 await assert.rejects(createStagedApiIdentityPorts({...env,TA_TESTNET_SECRET_KEY:pw()}),/configuration/);
 await assert.rejects(createStagedApiIdentityPorts({...env,TA_API_BACKTEST_IDENTITY_PASSWORD:env.TA_API_PAPER_IDENTITY_PASSWORD}),/configuration/);
 for(const s of Object.values(stagedApiIdentityRoles)){
   const db=s.database==="ta_paper"?paper:back;
   await db.query(`create role ${s.role} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(env[s.key])}';
   grant connect on database ${s.database} to ${s.role};grant usage on schema ta to ${s.role};grant execute on function ${s.functions.join(",")} to ${s.role}`);
   if(s.sessionTable)await db.query(`grant select,insert,update,delete on ta.web_session to ${s.role}`);
   const raw=new Client({...config,database:s.database,user:s.role,password:env[s.key]});await raw.connect();clients.push(raw);
   for(const q of ["select * from ta.runtime_binding","select * from ta.member","select * from ta.account","select * from ta.account_grant","select * from ta.workspace_broker",
    "update ta.runtime_binding set state='ready'","set role ta_paper_identity","set role ta_paper_operator","set role ta_paper_onboarding"])
    await denied(raw,q);
   if(!s.sessionTable&&s.database==="ta_paper")await denied(raw,"select * from ta.web_session");
   if(!s.role.endsWith("_onboarding"))await denied(raw,"select ta.onboard_identity('x','y',null,false)");
   if(s.database==="ta_paper")await denied(raw,"select * from ta_testnet.broker_account");
   const foreign=new Client({...config,database:s.database==="ta_paper"?"ta_backtest":"ta_paper",user:s.role,password:env[s.key]});
   try{await assert.rejects(foreign.connect(),{code:"42501"});}finally{await foreign.end().catch(()=>{});}
 }
 // Real existing onboarding policy only in this fixture, on two DBs.
 const issuer="https://fixture.invalid";
 for(const db of [paper,back]){
   await db.query(readFileSync(join(root,"integration/seed.sql"),"utf8"));
   await db.query("insert into ta.onboarding_policy values($1,true,clock_timestamp()+interval '1 hour',10,'synthetic-paper-v1')",[issuer]);
 }
 ports=await createStagedApiIdentityPorts(env);
 const {auth,directory}=ports;
 assert.equal(await ports.verify(),true);
 const a=await directory.enroll(issuer,randomUUID()),b=await directory.enroll(issuer,randomUUID());
 assert.equal(a.state,"ready");assert.equal(b.state,"ready");assert.notEqual(a.tenantId,b.tenantId);
 assert.deepEqual(await directory.enroll(a.issuer,a.subject),a);
 const sa=await auth.issue(a.issuer,a.subject,a.tenantId),sb=await auth.issue(b.issuer,b.subject,b.tenantId);
 assert.deepEqual(new Set(sa.session.permissions),new Set(["catalog.read","account.read","stream.read","bot.manage","audit.read"]));
 assert.equal((await auth.readPassive(sa.token)).userId,a.memberId);
 const digest=t=>createHash("sha256").update(t).digest();
 const idle=async()=>(await paper.query("select idle_until from ta.web_session where token_hash=$1",[digest(sa.token)])).rows[0].idle_until.toISOString();
 const originalIdle=await idle();await auth.readPassive(sa.token);assert.equal(await idle(),originalIdle);
 await paper.query("update ta.web_session set idle_until=clock_timestamp()+interval '1 min' where token_hash=$1",[digest(sa.token)]);
 const shortened=await idle();assert.ok(await auth.read(sa.token));assert.notEqual(await idle(),shortened);
 for(const mode of ["PAPER","BACKTEST"]){
   const account={tenantId:a.tenantId,accountId:a.accounts[mode],mode};
   assert.equal(await auth.authorize(sa.token,account),true);
   assert.equal(await auth.authorize(sb.token,account),false);
   assert.equal((await auth.accounts(sa.token,mode)).items[0].scope.accountId,a.accounts[mode]);
   assert.ok(Array.isArray((await auth.capabilities(sa.token,mode,a.accounts[mode])).items));
 }
 await assert.rejects(auth.issue(a.issuer,a.subject,b.tenantId),/forbidden/);
 assert.equal(await auth.withSession(sa.token,sa.session,async()=>"local-authority",a.accounts.PAPER),"local-authority");
 await assert.rejects(auth.withSession(sb.token,sa.session,async()=>assert.fail("foreign work")),/unauthorized/);
 await assert.rejects(auth.withSession(sa.token,sa.session,async()=>assert.fail("foreign grant"),b.accounts.PAPER),/unauthorized/);
 // Existing saved profile permission overlay preserved, not a bot grant.
 await paper.query("insert into ta.workspace_permission_profile(id,permissions,enabled) values('fixture-api-profile',array['picks.read','research.read'],true)");
 await paper.query("insert into ta.workspace_permission_assignment values($1,$2,'fixture-api-profile')",[a.tenantId,a.memberId]);
 const profile=await auth.readPassive(sa.token);assert.ok(profile.permissions.includes("picks.read")&&profile.permissions.includes("research.read"));
 assert.ok(!profile.permissions.includes("research.run"));
 assert.equal((await directory.profileGrants(a.tenantId,a.memberId))[0].permissions.includes("picks.read"),true);
 assert.deepEqual(await directory.profileControl(a.tenantId,a.memberId,"status"),{profiles:[]});
 assert.equal(await directory.selfDisplayName(a.tenantId,a.memberId,"Synthetic API fixture"),"Synthetic API fixture");
 assert.equal(await directory.selfDisplayName(a.tenantId,a.memberId),"Synthetic API fixture");
 await directory.renameWorkspace(a.tenantId,a.memberId,"Synthetic API workspace");
 assert.equal((await auth.tenants(sa.token)).items[0].displayName,"Synthetic API workspace");
 assert.equal((await directory.control(a.tenantId,a.memberId,"status",{})).role,"owner");
 // Existing invitation, mirror and guest session switch with exact roles.
 const invite=pw();await directory.control(a.tenantId,a.memberId,"invite",{role:"analyst",digest:invite});
 const guest=await directory.control(b.tenantId,b.memberId,"join",{digest:invite});
 await directory.activate(guest);
 const memberships=await directory.memberships(b.issuer,b.subject);assert.equal(memberships.length,1);
 const switched=await auth.switchTenant(sb.token,a.tenantId,sb.session.csrfToken);
 assert.equal(await auth.readPassive(sb.token),null);assert.equal(switched.session.tenantId,a.tenantId);
 assert.equal(switched.session.userId,memberships[0].memberId);
 assert.equal(switched.session.sessionRevision,String(BigInt(sb.session.sessionRevision)+1n));
 assert.deepEqual(new Set(switched.session.permissions),new Set(["catalog.read","account.read","stream.read","strategy.read","research.read"]));
 assert.equal(await auth.authorize(switched.token,{tenantId:a.tenantId,mode:"PAPER",accountId:a.accounts.PAPER}),false);
 assert.equal(await auth.authorize(switched.token,{tenantId:a.tenantId,mode:"PAPER",accountId:memberships[0].accounts.PAPER}),true);
 // Request-bound TESTNET API client uses same actual API token authority;
 // test transport only, no local broker/state/service fallback.
 let forwarded=0;
 const origin="https://workspace.invalid";
 const bind=createStagedPrivateTestnetApi({read:async r=>{forwarded++;assert.equal(r.token,sa.token);assert.equal(r.sessionRevision,profile.sessionRevision);
  assert.ok(!Object.hasOwn(r,"tenantId")&&!Object.hasOwn(r,"memberId"));return {ok:true,value:board};}},auth,origin,()=>true);
 const context=(token,session)=>({token,session,origin,csrf:session.csrfToken,fetchSite:"same-origin"});
 assert.deepEqual(await bind(context(sa.token,profile)).board(),board);assert.equal(forwarded,1);
 await assert.rejects(bind(context(switched.token,switched.session)).board(),e=>e.status===403);assert.equal(forwarded,1);
 // Current guest removal and primary profile grant revocation are respected.
 await directory.control(a.tenantId,a.memberId,"remove",{id:memberships[0].memberId});
 assert.equal(await auth.readPassive(switched.token),null);
 await paper.query("delete from ta.workspace_permission_assignment where tenant_id=$1 and member_id=$2",[a.tenantId,a.memberId]);
 const downgraded=await auth.readPassive(sa.token);assert.ok(!downgraded.permissions.includes("picks.read"));
 await assert.rejects(auth.withSession(sa.token,profile,async()=>assert.fail("revoked profile accepted")),/unauthorized/);
 await auth.revoke(sa.token,downgraded.csrfToken);assert.equal(await auth.readPassive(sa.token),null);
 // Exact role live drift must fail before a directory/session action; no
 // fallback to legacy pool even if old role remains in this fixture.
 const identity=stagedApiIdentityRoles.paperIdentity.role;
 for(const [add,remove] of [
   [`grant select on ta.runtime_binding to ${identity}`,`revoke select on ta.runtime_binding from ${identity}`],
   [`grant execute on function ta.onboard_identity(text,text,jsonb,boolean) to ${identity}`,`revoke execute on function ta.onboard_identity(text,text,jsonb,boolean) from ${identity}`],
   [`grant ta_paper_identity to ${identity}`,`revoke ta_paper_identity from ${identity}`],
   [`grant truncate on ta.web_session to ${identity}`,`revoke truncate on ta.web_session from ${identity}`]
 ]){await paper.query(add);try{await assert.rejects(directory.list(),/unavailable/);await assert.rejects(createStagedApiIdentityPorts(env),/unavailable/);}finally{await paper.query(remove);}}
 assert.equal(await ports.verify(),true);
 console.log("PASS disposable PG16 distinct API identity/onboarding roles, actual dual-DB onboarding, session lifecycle and guest/profile permissions, request-bound TESTNET token and ACL drift");
}finally{
 await ports?.close().catch(()=>{});await Promise.allSettled(clients.map(c=>c.end()));await paper?.end().catch(()=>{});await back?.end().catch(()=>{});
 if(started)execute(join(bin,"pg_ctl"),["-D",data,"-m","immediate","-w","stop"]);rmSync(tmp,{recursive:true,force:true});
}
