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
import {createStagedPaperResearchPorts,stagedPaperResearchRoles} from "../../src/runtime/stagedPaperResearchPorts.ts";
import {openStagedHistoryWorkerPort,stagedHistoryWorkerRole} from "../../src/runtime/stagedHistoryWorkerPort.ts";
import {historyScheduler} from "../../src/strategyDaily/history-store.ts";
import {hash} from "../../src/strategyDaily/history.ts";
import {futuresValid} from "../../src/derivatives/api/validation.ts";
import {workerResearchProfile} from "./b29-worker-research-profile.mjs";
const bin=realpathSync(process.argv[2]??"");assert.equal(process.argv.length,3);
const root=realpathSync(new URL("../../",import.meta.url)),tmp=realpathSync(mkdtempSync(join(tmpdir(),"b29-worker-research-"))),data=join(tmp,"data");
const password=randomBytes(32).toString("hex"),shellEnv={PATH:process.env.PATH??"/usr/bin:/bin",HOME:tmp,LANG:"C",
 ...(process.env.LD_LIBRARY_PATH?{LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH}:{})};
function execute(program,args,env=shellEnv){const r=spawnSync(program,args,{cwd:root,env,stdio:"ignore",timeout:120000});if(r.status!==0)throw Error("Disposable fixture subprocess failed: "+program.split("/").pop());}
const port=await new Promise((done,reject)=>{const s=createServer();s.once("error",reject);s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>done(p));});});
const config={host:"127.0.0.1",port,user:"postgres",password,ssl:false};
const {profile,expected,flags}=workerResearchProfile(port),roles=stagedPaperResearchRoles(flags);
let db,ports,history,historyWorker,started=false;const clients=[];
const denied=(c,q)=>assert.rejects(c.query(q),{code:"42501"});
try{
 writeFileSync(join(tmp,"pw"),password+"\n",{mode:0o600});
 execute(join(bin,"initdb"),["-D",data,"--auth=scram-sha-256","--username=postgres","--pwfile="+join(tmp,"pw"),"--no-locale"]);
 execute(join(bin,"pg_ctl"),["-D",data,"-l",join(tmp,"server.log"),"-o",`-h 127.0.0.1 -p ${port} -c unix_socket_directories='' -c shared_buffers=16MB -c max_connections=32`,"-w","start"]);started=true;
 const check=new Client({...config,database:"postgres"});await check.connect();try{assert.equal((await check.query("show data_directory")).rows[0].data_directory,data);}finally{await check.end();}
 execute(process.execPath,["--input-type=module","-e",'import {bootstrap} from "./deploy/gcp/bootstrap.mjs"; await bootstrap(process.argv[1]);',join(tmp,"roles")],{...shellEnv,B03_HOST:"127.0.0.1",B03_PORT:String(port),B03_ADMIN_USER:"postgres",B03_ADMIN_PASSWORD:password,TA_BOOTSTRAP:"fresh-dedicated-pg16"});
 db=new Client({...config,database:"ta_paper"});await db.connect();assert.equal((await db.query("show data_directory")).rows[0].data_directory,data);
 await assert.rejects(createStagedPaperResearchPorts(profile,expected),/unavailable/);
 for(const s of Object.values(roles)){
  await db.query(`create role ${s.role} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(profile.env[s.key])}';
   grant connect on database ta_paper to ${s.role};grant usage on schema ta to ${s.role};grant execute on function ${s.functions.join(",")} to ${s.role}`);
  for(const t of s.tables)await db.query(`grant select on ta.${t} to ${s.role}`);
  const raw=new Client({...config,database:"ta_paper",user:s.role,password:profile.env[s.key]});await raw.connect();clients.push(raw);
  for(const q of ["select * from ta.web_session","select * from ta.member","select * from ta.account","select * from ta.runtime_binding","select * from ta_testnet.broker_account","select * from ta_testnet.request_budget","select ta.continuous_control('claim',null,null,'{}')","select ta.market_scan_settings('list','{}')","set role ta_paper_operator","set role ta_paper_linear","set role ta_paper_identity"])await denied(raw,q);
  const foreign=new Client({...config,database:"ta_backtest",user:s.role,password:profile.env[s.key]});
  try{await assert.rejects(foreign.connect(),{code:"42501"});}finally{await foreign.end().catch(()=>{});}
 }
 ports=await createStagedPaperResearchPorts(profile,expected);assert.equal(ports.status,"research_ports_only");assert.equal(await ports.verifyResearchPorts(),true);
 await db.query(readFileSync(join(root,"integration/seed.sql"),"utf8"));
 const scope={tenantId:randomUUID(),memberId:randomUUID(),accountId:randomUUID()},subject=randomUUID();
 await db.query("insert into ta.tenant values($1,'active')",[scope.tenantId]);
 await db.query("insert into ta.member values($1,$2,'https://fixture.invalid',$3,'active')",[scope.tenantId,scope.memberId,subject]);
 await db.query("insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state) values($1,$2,'PAPER','fixture',$3,'netted','USD','ready')",[scope.tenantId,scope.accountId,randomBytes(32).toString("hex")]);
 await db.query("insert into ta.account_grant values($1,$2,$3)",[scope.tenantId,scope.accountId,scope.memberId]);await db.query("insert into ta.b11_anchor values($1,$2,$3)",[scope.tenantId,scope.accountId,scope.memberId]);
 await db.query("insert into ta.runtime_binding(issuer,subject,tenant_id,member_id,paper_id,backtest_id,permissions,state) values('https://fixture.invalid',$1,$2,$3,$4,$5,array['bot.manage','audit.read','picks.read'],'ready')",[subject,scope.tenantId,scope.memberId,scope.accountId,randomUUID()]);
 const list=await ports.directory.list(undefined,undefined,scope.tenantId,scope.memberId);assert.equal(list.length,1);assert.equal(list[0].accounts.PAPER,scope.accountId);assert.deepEqual(await ports.directory.profileGrants(scope.tenantId,scope.memberId),[]);
 await ports.notices.projectNotices(scope,["paper","picks"]);assert.equal((await db.query("select count(*)::int n from ta.notice_setting where tenant_id=$1 and account_id=$2 and member_id=$3",[scope.tenantId,scope.accountId,scope.memberId])).rows[0].n,1);
 assert.deepEqual(await ports.market.marketPicks(scope,"claim"),{});
 const lab=await ports.lab.labReplay(scope,"read");assert.equal(lab.cut,0);// Initial claim creates the row after its statement's stamp; the next
 // ordinary bounded pass can acquire the newly due row, without bypassing lease.
 let claim=await ports.lab.labReplay(scope,"claim");
 if(!claim.lease){assert.deepEqual(claim,{});claim=await ports.lab.labReplay(scope,"claim");}
 assert.ok(claim.lease);await ports.lab.labReplay(scope,"fail",{lease:claim.lease});
 assert.deepEqual(await ports.intelligence.claim(),{});assert.deepEqual(await ports.spot.claim(),{});assert.deepEqual(await ports.spotEvaluation.claim(),{});
 assert.equal((await ports.spot.status()).sourceCount,0);
 const strategy=await ports.strategy.claim();assert.ok(strategy.lease);assert.equal(await ports.strategy.fail(strategy.lease),true);
 // Scope removal denies subsequent scoped producer even when worker LOGIN
 // inventory is still exact. No external data/source onboarding.
 await db.query("delete from ta.account_grant where tenant_id=$1 and account_id=$2 and user_id=$3",[scope.tenantId,scope.accountId,scope.memberId]);
 await assert.rejects(ports.notices.projectNotices(scope,["paper"]),{code:"42501"});
 for(const [role,grant,revoke,operation] of [
  [roles.identity.role,"grant select on ta.member to ","revoke select on ta.member from ",()=>ports.directory.list()],
  [roles.linear.role,"grant execute on function ta.continuous_control(text,uuid,uuid,jsonb) to ","revoke execute on function ta.continuous_control(text,uuid,uuid,jsonb) from ",()=>ports.strategy.read()]
 ]){await db.query(grant+role);try{await assert.rejects(operation(),/unavailable/);await assert.rejects(ports.verifyResearchPorts(),/unavailable/);}finally{await db.query(revoke+role);}}
 assert.equal(await ports.verifyResearchPorts(),true);
 // A separate disposable history LOGIN has exactly the one existing 051
 // queue definer; no table, general linear/operator or TESTNET access.
 const hr=stagedHistoryWorkerRole,historyPassword=randomBytes(32).toString("hex"),historyEnv={B03_HOST:"127.0.0.1",B03_PORT:String(port),[hr.key]:historyPassword};
 await assert.rejects(openStagedHistoryWorkerPort(historyEnv),/unavailable/);
 await db.query(`create role ${hr.role} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(historyPassword)}';
  grant connect on database ta_paper to ${hr.role};grant usage on schema ta to ${hr.role};grant execute on function ${hr.functions.join(",")} to ${hr.role}`);
 const rawHistory=new Client({...config,database:"ta_paper",user:hr.role,password:historyPassword});await rawHistory.connect();clients.push(rawHistory);
 for(const q of ["select * from ta.strategy_history","select * from ta.web_session","select * from ta_testnet.broker_account","select ta.strategy_lab_daily_job('claim','{}')","select ta.continuous_control('claim',null,null,'{}')","set role ta_paper_linear"])await denied(rawHistory,q);
 const historyForeign=new Client({...config,database:"ta_backtest",user:hr.role,password:historyPassword});
 try{await assert.rejects(historyForeign.connect(),{code:"42501"});}finally{await historyForeign.end().catch(()=>{});}
 history=await openStagedHistoryWorkerPort(historyEnv);assert.equal(await history.verify(),true);
 const first="2024-01-01",end="2024-04-01";
 const rows=Array.from({length:91},(_,i)=>{const price=1000+(i%12)*7;return [Date.parse(first)/1000+i*86400,String(price),String(price+4),String(price-4),String(price+2)];});
 const bytes=Buffer.from(JSON.stringify(rows)),sha256=hash(bytes);
 const dataset={id:"fixture",tenantId:scope.tenantId,provider:"fixture",instrument:"TEST",frame:"1d",quote:"USD",tick:"0.01",sha256,
  research:true,retain:true,display:true,feeBps:5,slippageBps:3,first,end,expiresAt:new Date(Date.now()+86400000).toISOString()};
 const window={id:dataset.id,sha256,start:"2024-02-01",end};
 const archiveEnv={TA_STRATEGY_HISTORY:JSON.stringify([dataset]),TA_STRATEGY_HISTORY_DIR:tmp};
 writeFileSync(join(tmp,dataset.sha256+".json"),bytes,{mode:0o600});
 const stop=new AbortController();
 historyWorker=historyScheduler(archiveEnv,stop.signal,()=>history);
 assert.equal((await history.request(dataset,window)).status,"pending");
 const pass=historyWorker.poll();assert.equal(historyWorker.poll(),pass);await pass;
 const replay=await history.request(dataset,window);
 assert.equal(replay.status,"ready");assert.ok(futuresValid("HistoryResponse",replay));
 assert.ok(replay.report.results.length>0);
 await db.query("grant select on ta.environment to "+hr.role);
 try{await assert.rejects(history.request(dataset,window),/unavailable/);}
 finally{await db.query("revoke select on ta.environment from "+hr.role);}
 assert.equal(await history.verify(),true);stop.abort();await historyWorker.close();await history.close();
 console.log("PASS disposable PG16 staged worker directory, notices, fenced research claims, isolated history replay and ACL, no broad lifecycle/API/TESTNET privileges or fallback");
}finally{
 await historyWorker?.close().catch(()=>{});await history?.close().catch(()=>{});await ports?.close().catch(()=>{});await Promise.allSettled(clients.map(c=>c.end()));await db?.end().catch(()=>{});
 if(started)execute(join(bin,"pg_ctl"),["-D",data,"-m","immediate","-w","stop"]);rmSync(tmp,{recursive:true,force:true});
}
