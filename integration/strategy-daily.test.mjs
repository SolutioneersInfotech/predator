import {fixture} from "../tests/strategy-history.fixture.mjs";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import pg from "pg";
import {admin} from "../db/scripts/admin.mjs";
import {startRuntime} from "../src/runtime/api.ts";
import {runWorker} from "../src/runtime/worker.ts";
import {createSessionAuthority} from "../src/session/authority.ts";
import {strategyDailyStore} from "../src/strategyDaily/store.ts";
import {readStrategyBoard} from "../src/strategyDaily/schedule.ts";
import {evaluateSnapshot,day} from "../src/strategyDaily/model.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";
import {loopbackPort} from "./fixtures/loopback.mjs";

test("daily LAB job fences concurrent workers, cut, retry, restart and actual authenticated runtime",{timeout:90000},async t=>{
 const env={...process.env,TA_STRATEGY_SIMULATION:"1",TA_MARKET_PICKS:"0",TA_SYNTHETIC_PICKS:"0",TA_TESTNET_SECRET_KEY:undefined,B11_OFFLINE_DEMO:"0"};
 delete env.TA_IDENTITY_STORE;delete env.TA_PROFILE;delete env.TA_ISSUER_MODULE;
 const db=await admin("ta_paper"),bdb=await admin("ta_backtest"),a=strategyDailyStore(env),b=strategyDailyStore(env);
 t.after(()=>Promise.all([db.end(),bdb.end(),a.close(),b.close()]));
 assert.equal((await readStrategyBoard(a)).status,"warming");
 const linear=new pg.Client({host:env.B03_HOST,port:Number(env.B03_PORT),database:"ta_paper",user:"ta_paper_linear",password:env.B12_LINEAR_PAPER_PASSWORD});
 const backtest=new pg.Client({host:env.B03_HOST,port:Number(env.B03_PORT),database:"ta_backtest",user:"ta_backtest_linear",password:env.B12_LINEAR_BACKTEST_PASSWORD});
 await linear.connect();await backtest.connect();t.after(()=>Promise.all([linear.end(),backtest.end()]));
 await assert.rejects(linear.query("select * from ta.strategy_lab_daily"),{code:"42501"});
 await assert.rejects(backtest.query("select ta.strategy_lab_daily_job('claim','{}')"),{code:"42501"});
 const [c1,c2]=await Promise.all([a.claim(),b.claim()]);assert.equal([c1,c2].filter(c=>c.lease).length,1);
 const first=c1.lease?c1:c2,cut=first.cut;
 const snapshot=await evaluateSnapshot(cut);
 await assert.rejects(a.commit(first.lease,{...snapshot,cut:new Date(Date.parse(cut)-day).toISOString()}),{code:"22023"});
 await db.query("update ta.strategy_lab_daily set lease_until=clock_timestamp()-interval '1 second',due=clock_timestamp()-interval '1 second'");
 const replacement=await b.claim();assert.notEqual(replacement.lease,first.lease);assert.equal(replacement.cut,cut);
 await assert.rejects(a.commit(first.lease,snapshot),{code:"42501"});
 await b.fail(replacement.lease);assert.equal((await readStrategyBoard(b)).status,"degraded");assert.deepEqual(await a.claim(),{});
 for(let count=3;count<=4;count++){
  await db.query("update ta.strategy_lab_daily set due=clock_timestamp()-interval '1 second'");
  const c=await a.claim();assert.ok(c.lease);await a.fail(c.lease);
 }
 await db.query("update ta.strategy_lab_daily set due=clock_timestamp()-interval '1 second'");
 assert.deepEqual(await a.claim(),{}); // bounded retries for one daily cut
 // Simulate previous day's durable complete result and reset only the disposable
 // pending scheduling fields. The read path must never rename the old cut.
 const prior=await evaluateSnapshot(new Date(Date.parse(cut)-day).toISOString());
 await db.query("update ta.strategy_lab_daily set last_cut=$1::date,last_success=clock_timestamp()-interval '1 day',model_hash=$2,periods=$3::jsonb,pending_cut=null,lease=null,lease_until=null,attempts=0,failed=false,due='-infinity'",[prior.cut.slice(0,10),prior.modelHash,JSON.stringify(prior.periods)]);
 const stale=await readStrategyBoard(a);assert.equal(stale.status,"stale");assert.equal(stale.cut,prior.cut);assert.deepEqual(stale.periods,prior.periods);
 const binding={issuer:"https://"+randomUUID()+".invalid",subject:randomUUID(),tenantId:randomUUID(),memberId:randomUUID(),accounts:{PAPER:randomUUID(),BACKTEST:randomUUID()},permissions:["research.read","research.run"]};
 for(const [mode,conn] of [["PAPER",db],["BACKTEST",bdb]]){
  await conn.query("insert into ta.tenant values($1,'active')",[binding.tenantId]);
  await conn.query("insert into ta.member values($1,$2,$3,$4,'active')",[binding.tenantId,binding.memberId,binding.issuer,binding.subject]);
  await conn.query("insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state) values($1::uuid,$2,$3,'fixture',encode(sha256($1::uuid::text::bytea),'hex'),'netted','USD','ready')",[binding.tenantId,binding.accounts[mode],mode]);
  await conn.query("insert into ta.account_grant values($1,$2,$3)",[binding.tenantId,binding.accounts[mode],binding.memberId]);
  await conn.query("insert into ta.b11_anchor values($1,$2,$3)",[binding.tenantId,binding.accounts[mode],binding.memberId]);
  await conn.query("insert into ta.capability_grant select $1,$2,cap_id from ta.capability_grant where tenant_id='00000000-0000-4000-8000-000000000001' and account_id=$3",[binding.tenantId,binding.accounts[mode],mode==="PAPER"?"b1100000-0000-4000-8000-000000000001":"b1110000-0000-4000-8000-000000000001"]);
 }
 const {dataset,window,bytes}=fixture();
 dataset.tenantId=binding.tenantId;
 env.TA_STRATEGY_HISTORY=JSON.stringify([dataset]);
 env.TA_STRATEGY_HISTORY_DIR=await mkdtemp(join(tmpdir(),"strategy-runtime-"));
 t.after(()=>rm(env.TA_STRATEGY_HISTORY_DIR,{recursive:true}));
 await writeFile(join(env.TA_STRATEGY_HISTORY_DIR,dataset.sha256+".json"),bytes);
 env.TA_BINDINGS=JSON.stringify([binding]);env.PORT=String(await loopbackPort());env.TA_ORIGIN="http://127.0.0.1:"+env.PORT;
 const auth=createSessionAuthority(env),session=await auth.issue(binding.issuer,binding.subject,binding.tenantId);
 t.after(()=>auth.close());
 const issuer={authorizationEndpoint:"https://issuer.invalid/authorize",clientId:"test",exchange:async()=>{throw Error("No external issuer used");}};
 const runtime=await startRuntime(env,issuer);t.after(()=>runtime.close());
 const request=(path="",token=session.token,method="GET",origin=env.TA_ORIGIN)=>fetch(runtime.origin+"/api/v1/strategy-backtests"+path,{method,headers:{Origin:origin,...(token?{Cookie:"__Host-ta_session="+token,"X-CSRF-Token":session.session.csrfToken}:{})}});
 assert.equal((await request("",null)).status,401);assert.equal((await request("?tenantId=foreign")).status,422);
 assert.equal((await request("",session.token,"POST")).status,405);
 assert.equal((await request("",session.token,"GET","https://foreign.invalid")).status,403);
 const read=async()=>{const res=await request();assert.equal(res.status,200);const v=await res.json();assert.ok(futuresValid("StrategyBacktestBoard",v));return v;};
 assert.equal((await read()).cut,prior.cut);
 const counts=async()=>{const r=await db.query("select (select count(*) from ta.journal) as journal,(select count(*) from ta.posting) as posting,(select count(*) from ta_testnet.intent) as intent");return r.rows;};
 const baseline=await counts();
 const history=async csrf=>fetch(runtime.origin+"/api/v1/strategy-backtests/history",{method:"POST",
  headers:{Origin:env.TA_ORIGIN,Cookie:"__Host-ta_session="+session.token,"X-CSRF-Token":csrf,"Content-Type":"application/json"},body:JSON.stringify(window)});
 assert.equal((await request("/history",null)).status,401);
 assert.equal((await history("invalid")).status,403);
 assert.equal((await (await request("/history")).json()).datasets.length,1);
 const replay=async()=>{const r=await history(session.session.csrfToken);assert.equal(r.status,200);return r.json()};
 assert.equal((await replay()).status,"pending");
 const controller=new AbortController();const worker=runWorker(env,controller.signal);
 try{
  let result;
  for(let i=0;i<120;i++){result=await read();if(result.status==="ready")break;await new Promise(r=>setTimeout(r,150));}
  assert.equal(result?.status,"ready");assert.equal(result.cut,cut);assert.deepEqual(result.periods,snapshot.periods);
  for(let i=0;i<60&&(await replay()).status==="pending";i++)await new Promise(r=>setTimeout(r,150));
  assert.equal((await replay()).status,"ready");
  assert.deepEqual(await counts(),baseline);
 }finally{controller.abort();await worker;}
 const published=await read();assert.deepEqual(await a.claim(),{});
 const controller2=new AbortController();const worker2=runWorker(env,controller2.signal);
 try{await new Promise(r=>setTimeout(r,750));assert.deepEqual(await read(),published);}
 finally{controller2.abort();await worker2;}
 await auth.revoke(session.token,session.session.csrfToken);
 assert.equal((await request()).status,401);
});
