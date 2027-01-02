// Exact source-plan qualification against a new self-owned no-network PG16
// cluster. No production credentials, services, users, data, or provider.
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {existsSync,readFileSync,writeFileSync,mkdtempSync,realpathSync,readdirSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {spawnSync} from "node:child_process";
import {createServer} from "node:net";
import {Client} from "pg";
import {verifier} from "../../db/scripts/admin.mjs";
import {buildStagedSplitRolePlan} from "../../src/runtime/stagedSplitRolePlan.ts";
import {workerResearchFixtureBundle} from "./b29-worker-research-profile.mjs";
import {attestSplitConfiguration,validateSplitPaperProfile} from "../../src/runtime/splitConfigAttestation.ts";
import {projectDedicatedProcessEnvironment} from "../../src/runtime/dedicatedTestnetProcess.ts";
import {createDedicatedTestnetKernelPool,validateDedicatedTestnetKernelPool} from "../../src/testnet/dedicatedKernelStorage.ts";
import {createTestnetScopeAuthority,createTestnetRetirementAttester} from "../../src/testnet/narrowIdentityPorts.ts";
import {createKernelSessionAuthority} from "../../src/runtime/stagedKernelSessionAuthority.ts";
import {createStagedApiIdentityPorts} from "../../src/runtime/stagedApiIdentity.ts";
import {createStagedApiDataPorts} from "../../src/runtime/stagedApiDataPorts.ts";
import {createStagedCombinedPaperPorts} from "../../src/runtime/stagedPaperResearchPorts.ts";
import {createDedicatedSpotAdmission} from "../../src/testnet/spotAdmission.ts";
assert.equal(process.env.B29_PG_ROLE_DISPOSABLE,"1");assert.ok(existsSync("/.dockerenv"));assert.notEqual(process.getuid(),0);
assert.deepEqual(readdirSync("/sys/class/net"),["lo"]);assert.equal(process.argv.length,3);
const bin=realpathSync(process.argv[2]);assert.equal(bin,"/usr/lib/postgresql/16/bin");
const root=realpathSync(new URL("../../",import.meta.url)),tmp=realpathSync(mkdtempSync(join(tmpdir(),"b29-additive-role-"))),data=join(tmp,"data");
const pw=()=>randomBytes(32).toString("hex"),password=pw(),baseEnv={PATH:process.env.PATH,HOME:tmp,LANG:"C"};
const execute=(program,args,env=baseEnv)=>{const r=spawnSync(program,args,{cwd:root,env,stdio:"ignore",timeout:120000});assert.equal(r.status,0,"owned fixture subprocess failed");};
const port=await new Promise((resolve,reject)=>{const s=createServer();s.once("error",reject);s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>resolve(p));});});
const config={host:"127.0.0.1",port,user:"postgres",password,ssl:false};
const clients={};const opened=[];let started=false;
const tx=async(db,statements)=>{await db.query("begin");try{for(const sql of statements)await db.query(sql);await db.query("commit");}catch(e){await db.query("rollback");throw e;}};
// Compare existing roles and ACLs without emitting any password/verifier or
// catalog evidence. New role grants are excluded; old privileges, owner and
// policy definitions must remain byte-for-byte unchanged.
async function snapshot(db,oldRoles){
 const a=(await db.query("select oid,rolname,rolsuper,rolinherit,rolcreaterole,rolcreatedb,rolcanlogin,rolreplication,rolbypassrls,rolpassword from pg_authid where rolname=any($1) order by rolname",[oldRoles])).rows;
 const b=(await db.query(`with o as (
 select 'schema' k,n.oid,n.nspowner owner,coalesce(n.nspacl,acldefault('n',n.nspowner)) acl from pg_namespace n where n.nspname in ('ta','ta_testnet')
 union all select 'relation',c.oid,c.relowner,coalesce(c.relacl,acldefault(case when c.relkind='S' then 's'::"char" else 'r'::"char" end,c.relowner)) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('ta','ta_testnet') and c.relkind in ('r','v','m','p','f','S')
 union all select 'function',p.oid,p.proowner,coalesce(p.proacl,acldefault('f',p.proowner)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('ta','ta_testnet')
 union all select 'database',d.oid,d.datdba,coalesce(d.datacl,acldefault('d',d.datdba)) from pg_database d where d.datname=current_database())
 select o.k,o.oid::text,o.owner::text,x.grantor::text,x.grantee::text,x.privilege_type,x.is_grantable from o cross join lateral aclexplode(o.acl) x
 where x.grantee=0 or x.grantee in(select oid from pg_roles where rolname=any($1))
 order by 1,2,3,4,5,6,7`,[oldRoles])).rows;
 const c=(await db.query(`select a.attrelid::text,a.attnum,x.grantor::text,x.grantee::text,x.privilege_type,x.is_grantable from pg_attribute a
 join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace cross join lateral aclexplode(a.attacl) x
 where n.nspname in ('ta','ta_testnet') and (x.grantee=0 or x.grantee in(select oid from pg_roles where rolname=any($1))) order by 1,2,3,4,5,6`,[oldRoles])).rows;
 const d=(await db.query(`select p.polrelid::text,p.polname,p.polcmd,p.polpermissive,p.polroles::text,pg_get_expr(p.polqual,p.polrelid) qual,pg_get_expr(p.polwithcheck,p.polrelid) withcheck
 from pg_policy p join pg_class c on c.oid=p.polrelid join pg_namespace n on n.oid=c.relnamespace
 where n.nspname in ('ta','ta_testnet') and (0=any(p.polroles) or exists(select from pg_roles r where r.rolname=any($1) and r.oid=any(p.polroles))) order by 1,2`,[oldRoles])).rows;
 return [a,b,c,d];
}
try{
 writeFileSync(join(tmp,"pw"),password+"\n",{mode:0o600});
 execute(join(bin,"initdb"),["-D",data,"--auth=scram-sha-256","--username=postgres","--pwfile="+join(tmp,"pw"),"--no-locale"]);
 execute(join(bin,"pg_ctl"),["-D",data,"-l",join(tmp,"server.log"),"-o",`-h 127.0.0.1 -p ${port} -c unix_socket_directories='' -c shared_buffers=16MB -c max_connections=48`,"-w","start"]);started=true;
 execute(process.execPath,["--input-type=module","-e",'import {bootstrap} from "./deploy/gcp/bootstrap.mjs"; await bootstrap(process.argv[1]);',join(tmp,"roles")],{...baseEnv,B03_HOST:"127.0.0.1",B03_PORT:String(port),B03_ADMIN_USER:"postgres",B03_ADMIN_PASSWORD:password,TA_BOOTSTRAP:"fresh-dedicated-pg16"});
 for(const database of ["ta_paper","ta_backtest"]){const db=new Client({...config,database});await db.connect();clients[database]=db;assert.equal((await db.query("show data_directory")).rows[0].data_directory,data);assert.equal((await db.query("select name from b03_admin.migrations order by version desc limit 1")).rows[0].name,"051-strategy-history.sql");}
 const paper=clients.ta_paper;
 const profiles=workerResearchFixtureBundle(port,true);
 for(const lane of ["api","paper"]){profiles[lane].env.TA_MARKET_PICKS="0";profiles[lane].env.TA_INTELLIGENCE_PICKS="0";}
 delete profiles.paper.env.TA_DELTA_POLL_PASSWORD;
 const expected=attestSplitConfiguration(profiles);
 const plan=buildStagedSplitRolePlan(validateSplitPaperProfile(profiles.paper,expected).flags);
 const oldRoles=(await paper.query("select rolname from pg_roles order by rolname")).rows.map(x=>x.rolname);
 const before=await Promise.all(Object.values(clients).map(db=>snapshot(db,oldRoles)));
 assert.equal((await paper.query("select count(*)::int n from pg_roles where rolname=any($1)",[plan.roles])).rows[0].n,0);
 for(const o of plan.newObjects){const db=clients[o.database];if(o.kind==="function")assert.equal((await db.query("select to_regprocedure($1) is null absent",[o.name])).rows[0].absent,true);else{const [schema,table,name]=o.name.split(".");assert.equal((await db.query("select count(*)::int n from pg_policy where polrelid=to_regclass($1) and polname=$2",[schema+"."+table,name])).rows[0].n,0);}}
 await tx(paper,[...plan.clusterCreateNoLogin,...plan.db.ta_paper]);
 await tx(clients.ta_backtest,plan.db.ta_backtest);
 assert.equal((await paper.query("select count(*)::int n from pg_roles where rolname=any($1) and not rolcanlogin",[plan.roles])).rows[0].n,plan.roles.length);
 for(const slot of plan.credentials){const secret=profiles[slot.lane].env[slot.key];assert.ok(/^[a-f0-9]{64}$/.test(secret));}
 // Only owned candidate fixture roles: after both schema grant phases have
 // completed, enable exact login slots with distinct synthetic verifiers.
 await tx(paper,plan.credentials.map(slot=>"alter role "+slot.role+" login password '"+verifier(profiles[slot.lane].env[slot.key])+"'"));
 const after=await Promise.all(Object.values(clients).map(db=>snapshot(db,oldRoles)));
 assert.ok(JSON.stringify(after)===JSON.stringify(before),"pre-existing role or ACL changed");
 const k=projectDedicatedProcessEnvironment(profiles.kernel.env);
 const kernel=createDedicatedTestnetKernelPool(k.execution);opened.push(()=>kernel.end());await validateDedicatedTestnetKernelPool(kernel);
 const auth=await createTestnetScopeAuthority(k.authority);opened.push(auth.close);
 const session=await createKernelSessionAuthority(k.session);opened.push(session.close);
 const attest=await createTestnetRetirementAttester(k.attestation);opened.push(attest.close);
 const id=await createStagedApiIdentityPorts(profiles.api.env);opened.push(id.close);assert.equal(await id.verify(),true);
 const api=await createStagedApiDataPorts(profiles.api.env);opened.push(api.close);assert.equal(await api.verify(),true);
 const worker=await createStagedCombinedPaperPorts(profiles.paper,expected);opened.push(worker.close);assert.equal(await worker.verifyResearchPorts(),true);
 const spot=await createDedicatedSpotAdmission(profiles.paper.env);opened.push(spot.close);assert.equal(await spot.open(),true);
 assert.equal((await paper.query("select count(*)::int n from pg_roles where rolname=any($1) and rolcanlogin",[plan.roles])).rows[0].n,plan.credentials.length);
 const oldRole="ta_paper_operator",oldPassword=readFileSync(join(tmp,"roles"),"utf8").match(/^B10_OPERATOR_PASSWORD=(\w+)$/m)?.[1];assert.ok(oldPassword);
 const legacy=new Client({...config,database:"ta_paper",user:oldRole,password:oldPassword});await legacy.connect();try{assert.equal((await legacy.query("select mode from ta.environment")).rows[0].mode,"PAPER");}finally{await legacy.end();}
 console.log("PASS exact additive split role plan actual disposable PG16, existing legacy ACL and credential unchanged, all scoped constructors, conditional spot, no provider");
}catch{console.error("Owned additive role qualification failed");process.exitCode=1;}
finally{
 await Promise.allSettled(opened.reverse().map(fn=>Promise.resolve().then(fn)));
 for(const db of Object.values(clients))await db.end().catch(()=>{});
 if(started)await Promise.resolve().then(()=>execute(join(bin,"pg_ctl"),["-D",data,"-m","fast","-w","stop"])).catch(()=>{process.exitCode=1;});
 rmSync(tmp,{recursive:true,force:true});
}
