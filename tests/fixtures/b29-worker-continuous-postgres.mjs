// Exact existing SQL and self-owned disposable PG16; no production DDL, broker,
// provider, external data, user credentials or orders.
import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import {mkdtempSync,realpathSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {createServer} from "node:net";
import {Client} from "pg";
import {verifier} from "../../db/scripts/admin.mjs";
import {createStagedPaperContinuousPorts,stagedContinuousWorkerRole} from "../../src/runtime/stagedPaperContinuousPorts.ts";
import {continuousWorkerOwner,continuousWorkerTargets,continuousWorkerWrappers,continuousWorkerSignatures,continuousWorkerDefinerReadySql} from "../../src/runtime/stagedPaperContinuousSql.ts";
import {continuousRuntime,syntheticEvent} from "../../src/derivatives/continuous/runtime.ts";
import {createStagedPaperResearchPorts,createStagedCombinedPaperPorts,stagedPaperResearchRoles} from "../../src/runtime/stagedPaperResearchPorts.ts";
import {createSplitPaperWorkerFixture} from "../../src/runtime/splitPaperWorker.ts";
import {openStagedCombinedPaperWorker} from "../../src/runtime/stagedCombinedPaperWorker.ts";
import {workerResearchProfile} from "./b29-worker-research-profile.mjs";
const bin=realpathSync(process.argv[2]??"");assert.equal(process.argv.length,3);
const root=realpathSync(new URL("../../",import.meta.url)),tmp=realpathSync(mkdtempSync(join(tmpdir(),"b29-worker-continuous-"))),data=join(tmp,"data");
const password=randomBytes(32).toString("hex"),shellEnv={PATH:process.env.PATH??"/usr/bin:/bin",HOME:tmp,LANG:"C",
 ...(process.env.LD_LIBRARY_PATH?{LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH}:{})};
function execute(program,args,env=shellEnv){const r=spawnSync(program,args,{cwd:root,env,stdio:"ignore",timeout:120000});if(r.status!==0)throw Error("Disposable fixture subprocess failed: "+program.split("/").pop());}
const port=await new Promise((done,reject)=>{const s=createServer();s.once("error",reject);s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>done(p));});});
const config={host:"127.0.0.1",port,user:"postgres",password,ssl:false};
const {profile,expected,flags}=workerResearchProfile(port),role=stagedContinuousWorkerRole(flags);
let db,ports,legacy,raw,combined,composed,started=false;
const denied=(fn)=>assert.rejects(fn,{code:"42501"});
try{
 writeFileSync(join(tmp,"pw"),password+"\n",{mode:0o600});
 execute(join(bin,"initdb"),["-D",data,"--auth=scram-sha-256","--username=postgres","--pwfile="+join(tmp,"pw"),"--no-locale"]);
 execute(join(bin,"pg_ctl"),["-D",data,"-l",join(tmp,"server.log"),"-o",`-h 127.0.0.1 -p ${port} -c unix_socket_directories='' -c shared_buffers=16MB -c max_connections=32`,"-w","start"]);started=true;
 const check=new Client({...config,database:"postgres"});await check.connect();try{assert.equal((await check.query("show data_directory")).rows[0].data_directory,data);}finally{await check.end();}
 execute(process.execPath,["--input-type=module","-e",'import {bootstrap} from "./deploy/gcp/bootstrap.mjs"; await bootstrap(process.argv[1]);',join(tmp,"roles")],{...shellEnv,B03_HOST:"127.0.0.1",B03_PORT:String(port),B03_ADMIN_USER:"postgres",B03_ADMIN_PASSWORD:password,TA_BOOTSTRAP:"fresh-dedicated-pg16"});
 db=new Client({...config,database:"ta_paper"});await db.connect();assert.equal((await db.query("show data_directory")).rows[0].data_directory,data);
 await db.query(readFileSync(join(root,"integration/seed.sql"),"utf8"));
 // Existing synthetic fixture is used only to create two approved wallets/jobs.
 // The restricted worker receives none of these legacy test credentials.
 const vault=Object.fromEntries(readFileSync(join(tmp,"roles"),"utf8").trim().split("\n").map(s=>s.split("=")));
 legacy=continuousRuntime({B03_HOST:"127.0.0.1",B03_PORT:String(port),B12_LINEAR_PAPER_PASSWORD:vault.B12_LINEAR_PAPER_PASSWORD});
 async function primary(){
  const scope={tenantId:randomUUID(),memberId:randomUUID(),accountId:randomUUID()},subject=randomUUID();
  await db.query("insert into ta.tenant values($1,'active')",[scope.tenantId]);
  await db.query("insert into ta.member values($1,$2,'https://fixture.invalid',$3,'active')",[scope.tenantId,scope.memberId,subject]);
  await db.query("insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state) values($1,$2,'PAPER','fixture',$3,'netted','USD','ready')",[scope.tenantId,scope.accountId,randomBytes(32).toString("hex")]);
  await db.query("insert into ta.account_grant values($1,$2,$3)",[scope.tenantId,scope.accountId,scope.memberId]);
  await db.query("insert into ta.b11_anchor values($1,$2,$3)",[scope.tenantId,scope.accountId,scope.memberId]);
  await db.query("insert into ta.runtime_binding(issuer,subject,tenant_id,member_id,paper_id,backtest_id,permissions,state) values('https://fixture.invalid',$1,$2,$3,$4,$5,array['bot.manage','audit.read','picks.read'],'ready')",[subject,scope.tenantId,scope.memberId,scope.accountId,randomUUID()]);
  return scope;
 }
 const a=await primary(),b=await primary(),id=randomUUID(),foreignId=randomUUID();
 await legacy.enroll(a,id,"TA-003.futures@1","1m","100000");await legacy.enroll(b,foreignId,"TA-003.futures@1","1m","100000");await legacy.control(a,id,"start");await legacy.control(b,foreignId,"start");
 await legacy.close();legacy=undefined;
 await assert.rejects(createStagedPaperContinuousPorts(profile,expected),/unavailable/);
 await db.query(`create role ${continuousWorkerOwner} nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
 grant usage on schema ta to ${continuousWorkerOwner};grant execute on function ${continuousWorkerTargets.join(",")} to ${continuousWorkerOwner};
 alter default privileges for role ${continuousWorkerOwner} revoke execute on functions from public;grant create on schema ta to ${continuousWorkerOwner}`);
 for(const w of continuousWorkerWrappers)await db.query(`create function ta.${w.name}(${w.arguments}) returns ${w.returns} language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $body$${w.body}$body$;
 revoke all on function ${w.signature} from public;alter function ${w.signature} owner to ${continuousWorkerOwner}`);
 await db.query(`revoke create on schema ta from ${continuousWorkerOwner};create role ${role.role} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(profile.env[role.key])}';
 grant connect on database ta_paper to ${role.role};grant usage on schema ta to ${role.role};grant select on ta.environment to ${role.role};grant execute on function ${role.functions.join(",")} to ${role.role}`);
 raw=new Client({...config,database:"ta_paper",user:role.role,password:profile.env[role.key]});await raw.connect();
 for(const q of ["select * from ta.account","select * from ta.runtime_binding","select * from ta_testnet.broker_account","select ta.continuous_control('claim',null,null,'{}')","select ta.worker_continuous_scope(null)","select ta.paper_broker_read()","select ta.linear_run_start(null,null,0)","select ta.linear_run_action(null,'read',null,'{}')","select ta.linear_run_finish(null,'{}',null,'{}')","set role "+continuousWorkerOwner])await denied(()=>raw.query(q));
 const foreign=new Client({...config,database:"ta_backtest",user:role.role,password:profile.env[role.key]});try{await assert.rejects(foreign.connect(),{code:"42501"});}finally{await foreign.end().catch(()=>{});}
 const child={...a,accountId:id};
 const scoped=async(scope,fn)=>{await raw.query("begin");try{await raw.query("select set_config('ta.tenant_id',$1,true),set_config('ta.account_id',$2,true),set_config('ta.member_id',$3,true)",[scope.tenantId,scope.accountId,scope.memberId]);return await fn();}finally{await raw.query("rollback");}};
 const control=(scope,op,rid,worker,p={})=>scoped(scope,async()=> (await raw.query("select ta.worker_continuous_control($1,$2,$3,$4) v",[op,rid,worker,JSON.stringify(p)])).rows[0].v);
 for(const op of ['start','enroll','pause','stop','resume','metrics','compare'])await denied(()=>control(a,op,id,null));
 await denied(()=>control(a,'list',id,null));await denied(()=>control({...a,accountId:b.accountId},'list',null,null));
 await denied(()=>control({...a,accountId:foreignId},'status',foreignId,null));await denied(()=>control(child,'heartbeat',id,randomUUID(),{epoch:'01'}));
 await denied(()=>scoped(a,()=>raw.query("select ta.worker_continuous_run_start($1,'{}',0)",[randomUUID()])));
 await denied(()=>scoped(child,()=>raw.query("select ta.worker_continuous_broker($1,1)",[randomUUID()])));
 ports=await createStagedPaperContinuousPorts(profile,expected);assert.equal(await ports.verify(),true);assert.equal(ports.status,"continuous_ports_only");assert.equal(ports.runtime.control,undefined);
 assert.equal((await ports.runtime.list(a))[0].id,id);assert.equal((await ports.runtime.list(b))[0].id,foreignId);
 assert.equal((await ports.runtime.status(a,id)).cursor,0);await denied(()=>ports.runtime.status(a,foreignId));
 assert.equal(await ports.runtime.pass(a,id,1),1);assert.equal((await ports.runtime.status(a,id)).cursor,1);
 const worker=randomUUID();await new Promise(resolve=>setTimeout(resolve,150));
 // A real lease is acquired in a COMMIT for subsequent negative checks.
 await raw.query("begin");await raw.query("select set_config('ta.tenant_id',$1,true),set_config('ta.account_id',$2,true),set_config('ta.member_id',$3,true)",[child.tenantId,child.accountId,child.memberId]);
 const lease=(await raw.query("select ta.worker_continuous_control('claim',$1,$2,'{}') v",[id,worker])).rows[0].v;assert.ok(lease?.epoch);await raw.query("commit");
 await denied(()=>scoped(child,()=>raw.query("select ta.worker_continuous_fence($1,$2)",[randomUUID(),lease.epoch])));
 await denied(()=>scoped(child,()=>raw.query("select ta.worker_continuous_fence($1,$2)",[worker,String(BigInt(lease.epoch)+1n)])));
 await scoped(child,async()=>{await raw.query("select ta.worker_continuous_fence($1,$2)",[worker,lease.epoch]);await denied(()=>raw.query("select ta.worker_continuous_run_action($1,'deposit',$2,'{}')",[randomUUID(),randomUUID()]));});
 // Forged transaction-local GUCs do not create a lease or a sealed event.
 await denied(()=>scoped(child,async()=>{await raw.query("select set_config('ta.continuous_worker',$1,true),set_config('ta.continuous_epoch',$2,true)",[randomUUID(),lease.epoch]);return raw.query("select ta.worker_continuous_run_finish($1,'{}',null,'{}')",[randomUUID()]);}));
 // Start and commit without finishing must roll back under the existing
 // deferred sealed-event constraint; no cursor movement or partial evidence.
 await raw.query("begin");await raw.query("select set_config('ta.tenant_id',$1,true),set_config('ta.account_id',$2,true),set_config('ta.member_id',$3,true)",[child.tenantId,child.accountId,child.memberId]);
 await raw.query("select ta.worker_continuous_fence($1,$2)",[worker,lease.epoch]);
 const event=syntheticEvent(lease.manifest,lease.cursor),eventId=randomUUID();
 const startedEvent=(await raw.query("select ta.worker_continuous_run_start($1,$2,$3) v",[eventId,JSON.stringify(event),lease.cursor])).rows[0].v;assert.equal(startedEvent.duplicate,false);
 await assert.rejects(raw.query("commit"));await raw.query("rollback");
 assert.equal((await ports.runtime.status(a,id)).cursor,1);
 await db.query("update ta.continuous_paper set expires=clock_timestamp()-interval '1 second' where tenant_id=$1 and account_id=$2",[a.tenantId,id]);
 await denied(()=>scoped(child,()=>raw.query("select ta.worker_continuous_broker($1,$2)",[worker,lease.epoch])));
 await db.query("update ta.runtime_binding set permissions=array['audit.read'] where tenant_id=$1 and member_id=$2",[a.tenantId,a.memberId]);
 await denied(()=>ports.runtime.list(a));await db.query("update ta.runtime_binding set permissions=array['bot.manage','audit.read','picks.read'] where tenant_id=$1 and member_id=$2",[a.tenantId,a.memberId]);
 await db.query(`grant execute on function ta.continuous_control(text,uuid,uuid,jsonb) to ${role.role}`);
 try{await assert.rejects(ports.verify(),/unavailable/);}finally{await db.query(`revoke execute on function ta.continuous_control(text,uuid,uuid,jsonb) from ${role.role}`);}
 await db.query(`grant execute on function ta.worker_continuous_scope(uuid) to ${role.role}`);
 try{await assert.rejects(ports.verify(),/unavailable/);}finally{await db.query(`revoke execute on function ta.worker_continuous_scope(uuid) from ${role.role}`);}
 await db.query("alter function ta.worker_continuous_scope(uuid) set search_path=ta,pg_catalog");
 try{await assert.rejects(ports.verify(),/unavailable/);}finally{await db.query("alter function ta.worker_continuous_scope(uuid) set search_path=pg_catalog,pg_temp");}
 await db.query(`grant execute on function ta.futures_api(text,uuid,jsonb) to ${continuousWorkerOwner}`);
 try{await assert.rejects(ports.verify(),/unavailable/);}finally{await db.query(`revoke execute on function ta.futures_api(text,uuid,jsonb) from ${continuousWorkerOwner}`);}
 assert.equal(await ports.verify(),true);
 const identity=stagedPaperResearchRoles(flags).identity;
 await db.query(`create role ${identity.role} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(profile.env[identity.key])}';
 grant connect on database ta_paper to ${identity.role};grant usage on schema ta to ${identity.role};grant execute on function ${identity.functions.join(",")} to ${identity.role}`);
 await assert.rejects(createStagedPaperResearchPorts(profile,expected),/unavailable/);
 combined=await createStagedCombinedPaperPorts(profile,expected);assert.equal(combined.status,"combined_ports_only");
 assert.equal(await combined.verifyResearchPorts(),true);
 assert.equal((await combined.directory.list(undefined,undefined,a.tenantId,a.memberId))[0].accounts.PAPER,a.accountId);
 assert.equal((await combined.runtime.status(a,id)).cursor,1);
 assert.deepEqual(await combined.market.marketPicks(a,"claim"),{});
 await db.query("alter function ta.worker_continuous_scope(uuid) set search_path=ta,pg_catalog");
 try{await assert.rejects(combined.market.marketPicks(a,"claim"),/unavailable/);await assert.rejects(combined.runtime.list(a),/unavailable/);}finally{await db.query("alter function ta.worker_continuous_scope(uuid) set search_path=pg_catalog,pg_temp");}
 await combined.close();await combined.close();
 composed=await openStagedCombinedPaperWorker(profile,expected);assert.equal(await composed.verify(),true);
 const stop=AbortSignal.abort();const never=async()=>{throw Error("aborted fixture cannot admit requests")};
 const schedulers=[composed.factories.market(stop,never,never),composed.factories.intelligence(stop,never),composed.factories.spot(stop,never),composed.factories.spotEvaluation(stop),composed.factories.lab(stop,never),composed.factories.strategy(stop)];
 await Promise.all(schedulers.map(s=>s.close()));await composed.runtime.close();await composed.directory.close();await composed.notices.close();
 // Exercise the combined production-shaped ports through the existing worker
 // loop with an explicitly unverified fixture receipt, not a physical host.
 // No provider admission is possible, no live broker credentials exist.
 const quit=new AbortController();
 let gateAttempts=0;
 const workerFixture=createSplitPaperWorkerFixture({profile,expected,shutdown:quit.signal,
  kernelScan:async()=>({firstScan:"pending",owner:"unavailable"}),
  openPorts:()=>openStagedCombinedPaperWorker(profile,expected),
  makePoll:async()=>({admit:async()=>{gateAttempts++;return false},close:async()=>{}}),
  makeSpot:async()=>({open:async()=>{gateAttempts++;return false},close:async()=>{}})});
 const running=workerFixture.start();
 try{
  for(let i=0;i<100&&workerFixture.status.stage!=="waiting_kernel";i++)await new Promise(r=>setTimeout(r,50));
  assert.equal(workerFixture.status.portsReady,true);assert.equal(workerFixture.status.paperScanned,true);
  assert.equal(workerFixture.status.stage,"waiting_kernel");assert.equal(workerFixture.status.kernelFirstScanVerified,false);
  assert.equal(gateAttempts,0);
 }finally{quit.abort();await running;}
 assert.equal(workerFixture.status.stage,"closed");
 console.log("PASS combined exact role, shared verification, scoped producers + worker scheduler composition, abort/close and real worker loop waiting on fixture kernel");
 console.log("PASS disposable PG16 exact worker continuous scope, real fenced synthetic advance, expired/wrong/foreign/direct privilege denial");
}finally{await composed?.runtime.close().catch(()=>{});await combined?.close().catch(()=>{});await ports?.close().catch(()=>{});await legacy?.close().catch(()=>{});await raw?.end().catch(()=>{});await db?.end().catch(()=>{});if(started)execute(join(bin,"pg_ctl"),["-D",data,"-m","immediate","-w","stop"]);rmSync(tmp,{recursive:true,force:true});}
