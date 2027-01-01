// Offline only: a self-owned ephemeral PG16 cluster, no external endpoint,
// credentials, role names, migrations or activation input accepted.
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {mkdtempSync,realpathSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {createServer} from "node:net";
import {Client,Pool} from "pg";
import {verifier} from "../../db/scripts/admin.mjs";
import {createDedicatedSpotAdmission} from "../../src/testnet/spotAdmission.ts";
const caller="ta_paper_spot_admission",owner=caller+"_definer";
const bin=realpathSync(process.argv[2]??"");
assert.equal(process.argv.length,3);
const root=realpathSync(new URL("../../",import.meta.url));
const tmp=realpathSync(mkdtempSync(join(tmpdir(),"b29-spot-admission-")));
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
const env={B03_HOST:"127.0.0.1",B03_PORT:String(port),TA_SPOT_ADMISSION_PASSWORD:password};
let db,gate,client,started=false;
const body="select coalesce((select attempt_sha is null from ta_testnet.release_admission where singleton),false)";
const define=sql=>`create or replace function ta_testnet.spot_admission_open() returns boolean language sql stable security definer set search_path=pg_catalog,pg_temp as $body$${sql}$body$`;
const fail=()=>assert.rejects(createDedicatedSpotAdmission(env),/Dedicated spot admission unavailable/);
const deny=(sql)=>assert.rejects(client.query(sql),{code:"42501"});
try{
 writeFileSync(join(tmp,"pw"),adminPassword+"\n",{mode:0o600});
 execute(join(bin,"initdb"),["-D",data,"--auth=scram-sha-256","--username=postgres","--pwfile="+join(tmp,"pw"),"--no-locale"]);
 execute(join(bin,"pg_ctl"),["-D",data,"-l",join(tmp,"server.log"),"-o",`-h 127.0.0.1 -p ${port} -c unix_socket_directories='' -c shared_buffers=16MB -c max_connections=24`,"-w","start"]);started=true;
 const adminEnv={...shellEnv,B03_HOST:"127.0.0.1",B03_PORT:String(port),B03_ADMIN_USER:"postgres",B03_ADMIN_PASSWORD:adminPassword,TA_BOOTSTRAP:"fresh-dedicated-pg16"};
 const check=new Client({...config,database:"postgres"});await check.connect();
 try{assert.equal((await check.query("show data_directory")).rows[0].data_directory,data);}finally{await check.end();}
 execute(process.execPath,["--input-type=module","-e",'import {bootstrap} from "./deploy/gcp/bootstrap.mjs"; await bootstrap(process.argv[1]);',join(tmp,"roles")],adminEnv);
 db=new Client(config);await db.connect();
 assert.equal((await db.query("show data_directory")).rows[0].data_directory,data);
 await fail();
 // Fixture-only provisioning; intentionally NO production migration.
 await db.query(`create role ${caller} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(password)}';
 create role ${owner} nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
 grant connect on database ta_paper to ${caller};
 grant usage on schema ta_testnet to ${caller},${owner};
 alter default privileges for role ${owner} revoke execute on functions from public;
 grant select(singleton,attempt_sha) on ta_testnet.release_admission to ${owner};`);
 await fail();
 await db.query(define(body));
 await db.query(`revoke all on function ta_testnet.spot_admission_open() from public;
 grant create on schema ta_testnet to ${owner};
 alter function ta_testnet.spot_admission_open() owner to ${owner};
 revoke create on schema ta_testnet from ${owner};
 grant execute on function ta_testnet.spot_admission_open() to ${caller}`);
 gate=await createDedicatedSpotAdmission(env);
 client=new Client({...config,user:caller,password});await client.connect();
 assert.equal(await gate.open(),true);
 assert.deepEqual((await client.query("select ta_testnet.spot_admission_open() as open")).rows,[{open:true}]);
 for(const sql of ["select * from ta_testnet.release_admission","update ta_testnet.release_admission set attempt_sha=null","select * from ta_testnet.request_budget","select ta_testnet.admit_request('poll',0)","select * from ta_testnet.broker_account","select * from ta.web_session","select ta_testnet.release_entry_allowed()","set role "+owner,"set role ta_paper_operator"])await deny(sql);
 const foreign=new Client({...config,user:caller,password,database:"ta_backtest"});try{await assert.rejects(foreign.connect(),{code:"42501"});}finally{await foreign.end().catch(()=>{});}
 // Deliberately wrong DB via injected test pool, not real adapter endpoint.
 await assert.rejects(createDedicatedSpotAdmission(env,o=>new Pool({...o,database:"ta_backtest"})),/unavailable/);
 const before=(await db.query("select * from ta_testnet.request_budget")).rows;
 await db.query("update ta_testnet.release_admission set attempt_sha=repeat('a',40),requested_at=clock_timestamp()");
 assert.equal(await gate.open(),false);
 await db.query("delete from ta_testnet.release_admission");assert.equal(await gate.open(),false);
 await db.query("insert into ta_testnet.release_admission(singleton) values(true)");assert.equal(await gate.open(),true);
 assert.deepEqual((await db.query("select * from ta_testnet.request_budget")).rows,before);
 for(const [mutate,restore] of [
  ["revoke execute on function ta_testnet.spot_admission_open() from "+caller,"grant execute on function ta_testnet.spot_admission_open() to "+caller],
  ["grant execute on function ta_testnet.spot_admission_open() to public","revoke execute on function ta_testnet.spot_admission_open() from public"],
  ["alter function ta_testnet.spot_admission_open() security invoker","alter function ta_testnet.spot_admission_open() security definer"],
  [define("select true"),define(body)],
  ["grant select(singleton) on ta_testnet.release_admission to "+caller,"revoke select(singleton) on ta_testnet.release_admission from "+caller],
  ["grant select(requested_at) on ta_testnet.release_admission to "+owner,"revoke select(requested_at) on ta_testnet.release_admission from "+owner],
  ["revoke select(attempt_sha) on ta_testnet.release_admission from "+owner,"grant select(attempt_sha) on ta_testnet.release_admission to "+owner],
  ["grant select(singleton) on ta_testnet.release_admission to "+owner+" with grant option","revoke grant option for select(singleton) on ta_testnet.release_admission from "+owner],
  ["grant usage on schema ta to "+caller,"revoke usage on schema ta from "+caller],
  ["grant ta_paper_operator to "+caller,"revoke ta_paper_operator from "+caller],
  ["grant connect on database ta_paper to "+owner,"revoke connect on database ta_paper from "+owner]
 ]){
  await db.query(mutate);
  try{assert.equal(await gate.open(),false,mutate.split(" ").slice(0,2).join(" "));await fail();}
  finally{await db.query(restore);}
  assert.equal(await gate.open(),true);
 }
 await gate.close();assert.equal(await gate.open(),false);
 console.log("PASS disposable PG16: exact fixed gate read, missing/hold/open, ACL drift/revocation, no quota mutation, foreign databases denied");
}finally{
 await gate?.close().catch(()=>{});await client?.end().catch(()=>{});await db?.end().catch(()=>{});
 if(started)execute(join(bin,"pg_ctl"),["-D",data,"-m","immediate","-w","stop"]);
 rmSync(tmp,{recursive:true,force:true});
}
