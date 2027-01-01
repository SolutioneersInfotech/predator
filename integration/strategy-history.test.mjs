import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import express from "express";
import {fixture} from "../tests/strategy-history.fixture.mjs";
import {historyScheduler,historyStore} from "../src/strategyDaily/history-store.ts";
import {strategyDailyRouter} from "../src/strategyDaily/router.ts";
import {researchPool} from "../src/strategyDaily/store.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";
import {admin} from "../db/scripts/admin.mjs";
import {historyProvenance,historyTenantKey,namespace,replay} from "../src/strategyDaily/history.ts";

test("licensed account, worker, cache reuse, stale lease, restricted grants and tenant isolation",async t=>{
 const {bytes,dataset:d,window:w}=fixture();
 const dir=await mkdtemp(join(tmpdir(),"history-"));
 const env={...process.env,TA_STRATEGY_HISTORY_DIR:dir,TA_STRATEGY_HISTORY:JSON.stringify([d])};
 await writeFile(join(dir,d.sha256+".json"),bytes);
 const pool=researchPool(env),store=historyStore(env),worker=historyScheduler(env,new AbortController().signal);
 const app=express(),api=strategyDailyRouter(env,{withSession:(_t,_s,work)=>work()});
 const session={tenantId:d.tenantId,permissions:["catalog.read","research.read","research.run"]};
 app.use(express.json(),(_req,res,next)=>{res.locals.session=session;next()},api.router);
 const server=app.listen(0,"127.0.0.1");await once(server,"listening");
 t.after(async()=>{server.close();await Promise.all([store.close(),worker.close(),pool.end(),api.close(),rm(dir,{recursive:true})]);});
 const url="http://127.0.0.1:"+server.address().port+"/history";
 const post=()=>fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(w)});
 await assert.rejects(pool.query("select * from ta.strategy_history"),{code:"42501"});
 assert.equal((await (await fetch(url)).json()).datasets.length,1);
 session.permissions=["catalog.read","research.read"];assert.equal((await post()).status,403);
 assert.equal((await (await fetch(url)).json()).datasets.length,1);
 session.permissions.push("research.run");
 assert.equal((await (await post()).json()).status,"pending");
 await worker.poll();
 const result=await (await post()).json();
 assert.equal(result.status,"ready");assert(futuresValid("HistoryResponse",result));
 assert.deepEqual(await store.request(d,w),result);
 assert.deepEqual(result.report.provenance,historyProvenance(d));
 assert.equal((await store.request({...d,feeBps:d.feeBps+1},w)).status,"pending");
 const [a,b]=await Promise.all([store.claim(d),store.claim(d)]);
 assert.notEqual(a?.lease,b?.lease);
 assert.equal(await store.commit(d,a.lease,result.report),false);
 const otherWindow={id:d.id,sha256:d.sha256,start:a.start,end:a.end};
 const otherReport=replay(d,otherWindow,bytes,Date.now());
 const mismatch={...otherReport,provenance:{...otherReport.provenance,feeBps:d.feeBps+1}};
 assert.equal(await store.commit(d,a.lease,mismatch),false);
 const raw=await pool.query("SELECT ta.strategy_history_job($1,$2,$3) AS value",["commit",namespace(d),JSON.stringify({lease:a.lease,report:mismatch,tenantHash:historyTenantKey(d)})]);
 assert.equal(raw.rows[0].value,false);
 assert.equal(await store.commit(d,a.lease,otherReport),true);
 assert.deepEqual((await store.request(d,otherWindow)).report,otherReport);
 session.tenantId="other";
 assert.equal((await post()).status,403);
 assert.deepEqual(await (await fetch(url)).json(),{datasets:[]});
 session.permissions=["catalog.read"];assert.equal((await fetch(url)).status,403);
});


test("retained history quota is shared by a tenant across archive scopes without starving another tenant",async t=>{
 const {dataset:d,window:w}=fixture(),other=fixture().dataset;
 const env={...process.env},db=await admin("ta_paper"),store=historyStore(env);
 const keys=[historyTenantKey(d),historyTenantKey(other)];
 t.after(async()=>{try{await db.query("delete from ta.strategy_history where tenant_hash=any($1::text[])",[keys]);}finally{await Promise.all([db.end(),store.close()]);}});
 // Actual queue write plus preexisting completed rows from earlier days and
 // multiple archive scopes (no public reports or provider calls).
 assert.equal((await store.request(d,w)).status,"pending");
 await db.query(`insert into ta.strategy_history(scope_hash,tenant_hash,starts,ends,created,expires,provenance,result)
  select encode(sha256(convert_to($1||n::text,'UTF8')),'hex'),$1,'2024-02-01','2024-04-01',now()-interval '2 days',now()+interval '1 day','{}'::jsonb,'{}'::jsonb
  from generate_series(1,255) n`,[keys[0]]);
 assert.equal((await store.request({...d,id:"second-archive"},{...w,id:"second-archive"})).status,"busy");
 assert.equal((await store.request(d,w)).status,"pending"); // cache lookup still available atop cap
 assert.equal((await store.request(other,{...w,id:other.id,sha256:other.sha256})).status,"pending");
 const counts=(await db.query("select tenant_hash,count(*)::int as n from ta.strategy_history where tenant_hash=any($1::text[]) group by tenant_hash",[keys])).rows;
 assert.deepEqual(Object.fromEntries(counts.map(r=>[r.tenant_hash,r.n])),{[keys[0]]:256,[keys[1]]:1});
});
