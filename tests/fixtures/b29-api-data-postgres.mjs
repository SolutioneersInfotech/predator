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
import {createStagedApiDataPorts,stagedApiDataRoles,apiDataReadWrappers,apiDataWrapperOwner} from "../../src/runtime/stagedApiDataPorts.ts";
import {futuresRouter} from "../../src/derivatives/api/router.ts";
import {bindSessionAccounts,experiment,draftTerms} from "../../src/demo/profile.ts";
import {syntheticExperiment} from "../../src/backtest/synthetic.ts";
import {createBacktest} from "../../src/backtest/engine.ts";
import {configHash,strategy as paperStrategy,policy as paperPolicy} from "../../src/paper/config.ts";
import {hash} from "../../src/backtest/manifest.ts";
import express from "express";
const bin=realpathSync(process.argv[2]??"");assert.equal(process.argv.length,3);
const root=realpathSync(new URL("../../",import.meta.url)),tmp=realpathSync(mkdtempSync(join(tmpdir(),"b29-api-identity-"))),data=join(tmp,"data");
const pw=()=>randomBytes(32).toString("hex"),adminPassword=pw();
const shellEnv={PATH:process.env.PATH??"/usr/bin:/bin",HOME:tmp,LANG:"C",...(process.env.LD_LIBRARY_PATH?{LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH}:{})};
function execute(program,args,env=shellEnv){const r=spawnSync(program,args,{cwd:root,env,stdio:"ignore",timeout:120000});if(r.status!==0)throw Error("Disposable fixture subprocess failed: "+program.split("/").pop());}
const port=await new Promise((done,reject)=>{const s=createServer();s.once("error",reject);s.listen(0,"127.0.0.1",()=>{const n=s.address().port;s.close(()=>done(n));});});
const config={host:"127.0.0.1",port,user:"postgres",password:adminPassword,ssl:false};
const env={B03_HOST:"127.0.0.1",B03_PORT:String(port),TA_IDENTITY_STORE:"database",...Object.fromEntries([...Object.values(stagedApiIdentityRoles),...Object.values(stagedApiDataRoles)].map(s=>[s.key,pw()]))};
let paper,back,ports,dataPorts,started=false;const clients=[];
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
 // Separate wrapper owner has only the reviewed mixed-job function grants.
 await paper.query(`create role ${apiDataWrapperOwner} nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
 grant usage on schema ta to ${apiDataWrapperOwner};
 grant execute on function ${apiDataReadWrappers.map(w=>w.target).join(",")} to ${apiDataWrapperOwner};
 alter default privileges for role ${apiDataWrapperOwner} revoke execute on functions from public;
 grant create on schema ta to ${apiDataWrapperOwner}`);
 for(const w of apiDataReadWrappers)await paper.query(`create function ta.${w.name}(op text,p jsonb) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $body$${w.body}$body$;
 revoke all on function ${w.signature} from public;alter function ${w.signature} owner to ${apiDataWrapperOwner}`);
 await paper.query(`revoke create on schema ta from ${apiDataWrapperOwner}`);
 for(const s of Object.values(stagedApiDataRoles)){
   const db=s.database==="ta_paper"?paper:back;
   await db.query(`create role ${s.role} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(env[s.key])}';
   grant connect on database ${s.database} to ${s.role};grant usage on schema ta to ${s.role};grant select on ${s.tables.map(t=>"ta."+t).join(",")} to ${s.role};grant execute on function ${s.functions.join(",")} to ${s.role}`);
   for(const t of s.columns)await db.query(`grant select(${t.columns.join(",")}) on ta.${t.table} to ${s.role}`);
   const raw=new Client({...config,database:s.database,user:s.role,password:env[s.key]});await raw.connect();clients.push(raw);
   if(s.tables.includes("fill")){assert.deepEqual((await raw.query("select * from ta.fill")).rows,[]);await denied(raw,"update ta.fill set lots=1");}else await denied(raw,"select * from ta.fill");
   for(const q of ["select * from ta.account","select * from ta.runtime_binding","select * from ta.workspace_broker","select ta.linear_apply('deposit',null,1,'{}')","select ta.continuous_control('claim',null,null,'{}')","select ta.b10_claim(null)","set role ta_paper_operator","set role ta_paper_identity","set role "+apiDataWrapperOwner])await denied(raw,q);
   if(s.database==="ta_paper")for(const q of ["select * from ta.web_session","select * from ta_testnet.broker_account","select ta.market_picks('claim','{}')","select ta.intelligence_job('claim','{}')","select ta.onchain_spot_eval_job('claim','{}')","select ta.strategy_lab_daily_job('claim','{}')","select ta.notice_project('[]')"])await denied(raw,q);
   if(s.role==="ta_paper_api_linear"){
     for(const [fn,op] of [["api_market_picks","claim"],["api_lab_pick_scan","commit"],["api_intelligence_job","claim"],["api_strategy_lab_daily_job","commit"],["api_onchain_spot_eval_job","claim"],["api_expert_picks","publish"]])await denied(raw,`select ta.${fn}('${op}','{}')`);
   }
 }
 const issuer="https://fixture.invalid";
 for(const db of [paper,back]){
   await db.query(readFileSync(join(root,"integration/seed.sql"),"utf8"));
   await db.query("insert into ta.onboarding_policy values($1,true,clock_timestamp()+interval '1 hour',10,'synthetic-paper-v1')",[issuer]);
 }
 ports=await createStagedApiIdentityPorts(env);dataPorts=await createStagedApiDataPorts(env);
 assert.equal(await dataPorts.verify(),true);
 const a=await ports.directory.enroll(issuer,randomUUID()),b=await ports.directory.enroll(issuer,randomUUID());
 await paper.query("insert into ta.workspace_permission_profile(id,permissions,enabled) values('fixture-data-profile',array['picks.read','research.read','research.run','strategy.read','notifications.manageOwn'],true)");
 await paper.query("insert into ta.workspace_permission_assignment values($1,$2,'fixture-data-profile')",[a.tenantId,a.memberId]);
 const issued=await ports.auth.issue(a.issuer,a.subject,a.tenantId);
 const actor=mode=>({tenantId:a.tenantId,memberId:a.memberId,accountId:a.accounts[mode]});
 const p=dataPorts.futures("PAPER"),r=dataPorts.futures("BACKTEST");
 for(const [store,mode] of [[p,"PAPER"],[r,"BACKTEST"]]){
   assert.deepEqual(await store.api(actor(mode),"list",null),[]);
   await assert.rejects(store.api({...actor(mode),tenantId:b.tenantId},"list",null),e=>["42501","P0002"].includes(e.code));
   await assert.rejects(store.apply(actor(mode),randomUUID(),1,{op:"deposit",payload:{amount:"1"}}),{code:"42501"});
   await assert.rejects(store.continuous(actor(mode),"claim",null,null),{code:"42501"});
 }
 assert.deepEqual(await p.dashboard(actor("PAPER"),"snapshot",null),[]);
 assert.ok(Array.isArray(await p.marketSettings(actor("PAPER"),"list")));
 const pick=await p.picks(actor("PAPER"),"list");assert.ok(Array.isArray(pick.items));
 await assert.rejects(p.marketPicks(actor("PAPER"),"claim"),{code:"42501"});
 await assert.rejects(p.labReplay(actor("PAPER"),"claim"),{code:"42501"});
 await assert.rejects(p.picks(actor("PAPER"),"publish",[]),{code:"42501"});
 await assert.rejects(p.projectNotices(actor("PAPER"),[]),{code:"42501"});
 const strategy=dataPorts.strategy(),intelligence=dataPorts.intelligence(),spot=dataPorts.spot();
 assert.ok(await strategy.read());assert.ok(await intelligence.read());assert.ok(await spot.read());
 assert.equal(strategy.claim,undefined);assert.equal(intelligence.commit,undefined);assert.equal(spot.claim,undefined);
 // Exact legacy demo PAPER user preview and read, no forward worker or
 // TESTNET operator. Confirm requires additional valid draft; not needed
 // for this fixture's bounded read/command role proof.
 const demoPaper=dataPorts.demo("PAPER"),demoBack=dataPorts.demo("BACKTEST"),replay=dataPorts.replay();
 const previewId=randomUUID(),draft={name:"synthetic staged preview",...draftTerms},fingerprint=hash(draft);
 const saved=await demoPaper.command(actor("PAPER"),"previewBot",previewId,fingerprint,draft);
 assert.equal(saved.command_id,previewId);assert.deepEqual(await demoPaper.command(actor("PAPER"),"previewBot",previewId,fingerprint,draft),saved);
 const confirmId=randomUUID(),confirm={previewId,draftHash:fingerprint,revision:String(saved.version),configHash,params:paperStrategy.params,policy:paperPolicy};
 assert.equal((await demoPaper.command(actor("PAPER"),"confirmBot",confirmId,hash(confirm),confirm)).resource_id,confirmId);
 await assert.rejects(demoBack.command(actor("BACKTEST"),"previewBot",previewId,fingerprint,draft),{code:"42501"});
 // Actual B11 scoped synthetic replay enrollment through the existing engine
 // fixture and existing replay gate; no provider network or real order.
 const fixture=await syntheticExperiment(),runId=randomUUID(),principal={...actor("BACKTEST"),accountId:runId};
 assert.equal(fixture.events.length,735);
 const engine=await createBacktest(replay,principal,runId,runId,fixture.manifest,fixture.events,demoBack.enrollment(a.accounts.BACKTEST,experiment,hash(experiment)));
 const header=await demoBack.read(principal,"run",runId);assert.equal(header.state,"queued");
 const holder=randomUUID(),epoch=await replay.claim(principal,runId,holder);assert.ok(epoch);
 const advanced=await engine.advance(holder,epoch);assert.equal(advanced.done,false);assert.equal(advanced.cursor,1);
 assert.equal((await demoBack.read(principal,"run",runId)).cursor,1);
 let completed;for(let cursor=1;cursor<=fixture.events.length;cursor++){completed=await engine.advance(holder,epoch);if(completed.done)break;}
 assert.equal(completed?.done,true);assert.equal(completed.result.status,"complete");assert.ok(completed.result.history.length>0);
 assert.equal((await demoBack.read(principal,"run",runId)).cursor,fixture.events.length);
 const replayRaw=clients.find(c=>c.user===stagedApiDataRoles.backtestReplay.role);
 const bind=async scope=>replayRaw.query("select set_config('ta.tenant_id',$1,false),set_config('ta.account_id',$2,false),set_config('ta.member_id',$3,false)",[scope.tenantId,scope.accountId,scope.memberId]);
 await bind(principal);assert.ok((await replayRaw.query("select * from ta.fill")).rows.length>0);
 await bind({...principal,memberId:b.memberId});assert.deepEqual((await replayRaw.query("select * from ta.fill")).rows,[]);
 await bind({...principal,tenantId:b.tenantId});assert.deepEqual((await replayRaw.query("select * from ta.fill")).rows,[]);
 await denied(replayRaw,"select tx_id from ta.posting");
 await denied(replayRaw,"update ta.fill set lots=1");
 await back.query("create policy fixture_drift on ta.fill for select to public using(true)");
 try{await assert.rejects(dataPorts.verify(),/unavailable/);}finally{await back.query("drop policy fixture_drift on ta.fill");}
 // Real route through injected store and dedicated token authority; original
 // runtime does not mount it. Authentication is a synthetic current session.
 const app=express();app.use(async(req,res,next)=>{const s=await ports.auth.readPassive(issued.token);bindSessionAccounts(s,a.accounts);res.locals.session=s;res.locals.token=issued.token;next();});
 const futures=futuresRouter(env,ports.auth,mode=>dataPorts.futures(mode));app.use(futures.router);
 const server=await new Promise(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));});
 try{for(const mode of ["PAPER","BACKTEST"]){const response=await fetch("http://127.0.0.1:"+server.address().port+"/"+mode+"/resources");assert.equal(response.status,200);assert.ok(Array.isArray((await response.json()).items));}}
 finally{await new Promise(resolve=>server.close(resolve));await futures.close();}
 // Live role drift and wrapper tamper refuse before any next call.
 const role=stagedApiDataRoles.paperLinear.role;
 for(const [add,remove] of [
   [`grant execute on function ta.market_picks(text,jsonb) to ${role}`,`revoke execute on function ta.market_picks(text,jsonb) from ${role}`],
   [`grant select on ta.account to ${role}`,`revoke select on ta.account from ${role}`],
   ["alter function ta.api_market_picks(text,jsonb) security invoker","alter function ta.api_market_picks(text,jsonb) security definer"]
 ]){await paper.query(add);try{await assert.rejects(p.api(actor("PAPER"),"list",null),/unavailable/);await assert.rejects(createStagedApiDataPorts(env),/unavailable/);}finally{await paper.query(remove);}}
 assert.equal(await dataPorts.verify(),true);
 await p.close();await p.close();await strategy.close();await intelligence.close();await spot.close();
 console.log("PASS disposable PG16 dedicated API data roles, read-only mixed-job wrappers, actual synthetic linear/PAPER stores and complete 735-event replay, routed resource list, no worker or TESTNET privilege");
}finally{
 await dataPorts?.close().catch(()=>{});await ports?.close().catch(()=>{});await Promise.allSettled(clients.map(c=>c.end()));await paper?.end().catch(()=>{});await back?.end().catch(()=>{});
 if(started)execute(join(bin,"pg_ctl"),["-D",data,"-m","immediate","-w","stop"]);rmSync(tmp,{recursive:true,force:true});
}
