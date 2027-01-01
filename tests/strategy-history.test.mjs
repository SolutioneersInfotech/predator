import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {replay,hash,available,namespace,historyTenantKey,archiveRows,utc,validWindow,datasets,historyProvenance,sameHistoryProvenance,canonicalHistory} from "../src/strategyDaily/history.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";
import {fixture} from "./strategy-history.fixture.mjs";
test("market replay validates archive coverage, warmup, finality and licensing",()=>{
 const {rows,dataset:d,window:w,bytes}=fixture();
 for(const flag of ["display","retain","research"])assert.equal(available({...d,[flag]:false},Date.now()),false);
 assert(!available(d,Date.parse(d.expiresAt)));assert(!available(d,Date.parse(d.end)-1));
 assert(!validWindow(d,{...w,start:d.first}));assert(!validWindow(d,{...w,sha256:"0".repeat(64)}));
 assert.throws(()=>datasets({TA_STRATEGY_HISTORY:JSON.stringify([d,d])}));
 assert.notEqual(namespace(d),namespace({...d,tenantId:"other"}));
 assert.throws(()=>replay(d,w,Buffer.concat([bytes,Buffer.from(" ")]),Date.now()));
 for(const change of [r=>r.pop(),r=>r[40][0]++,r=>r[40][1]="1.001",r=>r[40][2]="1"]){
  const copy=structuredClone(rows);change(copy);
  const b=Buffer.from(JSON.stringify(copy)),sha256=hash(b);
  assert.throws(()=>replay({...d,sha256},{...w,sha256},b,Date.now()));
 }
});
test("all seven comparisons, realized round trips, net benchmark and chronological holdout",()=>{
 const {dataset:d,window:w,bytes,rows}=fixture();
 const a=replay(d,w,bytes,Date.now());
 assert.ok(futuresValid("HistoryReport",a));assert.equal(a.bars,60);
 const provenance=historyProvenance(d);assert.deepEqual(a.provenance,provenance);
 assert.equal(provenance.artifactKind,"typescript-source");assert.equal(provenance.files.length,9);
 for(const file of provenance.files)assert.equal(file.sha256,hash(readFileSync(new URL("../src/"+file.path,import.meta.url))));
 assert.equal(provenance.codeHash,hash(canonicalHistory(provenance.files)));
 assert.equal(provenance.simulatorHash,hash(canonicalHistory(provenance.files.slice(0,6))));
 assert.equal(provenance.tick,d.tick);assert.equal(provenance.frame,d.frame);assert.equal(provenance.archive.sha256,d.sha256);
 assert.ok(!Object.hasOwn(provenance,"tenantId"));assert.ok(!Object.hasOwn(provenance,"raw"));
 assert.notEqual(namespace(d),namespace({...d,feeBps:d.feeBps+1}));
 assert.notEqual(namespace(d),namespace({...d,tick:"0.02"}));
 assert.notEqual(namespace(d),namespace({...d,frame:"4h"}));
 assert.equal(sameHistoryProvenance(d,{...provenance,codeHash:"0".repeat(64)}),false);
 assert.equal(futuresValid("HistoryReport",{...a,provenance:{...provenance,tenantId:d.tenantId}}),false);
 assert.equal(a.results.length,7);assert.equal(new Set(a.results.map(x=>x.strategyId)).size,7);
 for(const {metrics:m} of a.results){
  assert.equal(m.curve.at(-1).netPct,m.netPct);assert.equal(m.regimes.reduce((s,x)=>s+x.bars,0),60);
  assert.notEqual(m.holdout,null);
 }
 const free=replay({...d,feeBps:0,slippageBps:0},w,bytes,Date.now());
 assert(+free.benchmark>+a.benchmark);
 assert(+free.results[0].metrics.netPct>+a.results[0].metrics.netPct);
 rows.at(-1)[4]=rows.at(-1)[2];
 const revised=Buffer.from(JSON.stringify(rows)),sha256=hash(revised);
 const after=replay({...d,sha256},{...w,sha256},revised,Date.now());
 for(const [i,r] of a.results.entries())assert.deepEqual(r.metrics.curve.slice(0,-1),after.results[i].metrics.curve.slice(0,-1));
});


test("history catalogue remains readable but replay POST requires research.run before accessing storage",async t=>{
 const {default:express}=await import("express");
 const {default:pg}=await import("pg");
 const {strategyDailyRouter}=await import("../src/strategyDaily/router.ts");
 const {dataset,window}=fixture();
 let permissions=["catalog.read","research.read"],tenantId=dataset.tenantId,checks=0,queries=0;
 t.mock.method(pg.Pool.prototype,"query",async(sql,params)=>{
  queries++;assert.match(sql,/strategy_history_job/);assert.equal(params[0],"request");
  const body=JSON.parse(params[2]);assert.equal(body.id,window.id);assert.equal(body.sha256,window.sha256);assert.equal(body.tenantHash,historyTenantKey(dataset));
  return {rows:[{value:{status:"pending"}}]};
 });
 const auth={withSession:async(token,session,work)=>{checks++;assert.equal(token,"fixture");assert.equal(session.tenantId,tenantId);return work();}};
 const {router,close}=strategyDailyRouter({TA_STRATEGY_HISTORY:JSON.stringify([dataset]),B03_HOST:"127.0.0.1",B03_PORT:"1",B12_LINEAR_PAPER_PASSWORD:"fixture"},auth);
 const app=express();app.use(express.json());app.use((req,res,next)=>{res.locals.session={tenantId,permissions};res.locals.token="fixture";res.set("X-Correlation-Id","00000000-0000-4000-8000-000000000001");next();});app.use(router);
 const server=await new Promise(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));});
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));await close();});
 const request=(method,body=window)=>fetch(`http://127.0.0.1:${server.address().port}/history`,{method,...(method==="POST"?{headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{})});
 const catalogue=await request("GET");assert.equal(catalogue.status,200);assert.equal((await catalogue.json()).datasets[0].id,dataset.id);
 assert.equal((await request("POST")).status,403);assert.deepEqual([checks,queries],[1,0]);
 // Even malformed unauthorised work cannot reach the queue or distinguish datasets.
 assert.equal((await request("POST",{})).status,403);assert.deepEqual([checks,queries],[1,0]);
 permissions=["catalog.read","research.run"];assert.equal((await request("GET")).status,403);assert.equal((await request("POST")).status,403);assert.deepEqual([checks,queries],[1,0]);
 permissions=["catalog.read","research.read","research.run"];
 tenantId="00000000-0000-4000-8000-000000000002";assert.equal((await request("POST")).status,403);assert.deepEqual([checks,queries],[1,0]);
 tenantId=dataset.tenantId;const run=await request("POST");assert.equal(run.status,200);assert.deepEqual(await run.json(),{status:"pending"});assert.deepEqual([checks,queries],[2,1]);
});


test("insolvent fresh-capital holdout does not erase a solvent full-window replay",async()=>{
 const {simulate,warmupBars}=await import("../src/strategyDaily/model.ts");
 const {dataset:d,window:w,rows}=fixture(),strategyId="TA-001.futures@1";
 const revised=rows.map((r,i)=>{const p=Math.max(20,Math.round(1000*0.975**(i<87?i:86)*(i<87?1:6)));return [r[0],String(p),String(p+1),String(p-1),String(p)];});
 const bytes=Buffer.from(JSON.stringify(revised)),sha256=hash(bytes),dataset={...d,sha256},window={...w,sha256};
 const prices=archiveRows(dataset,bytes,Date.now()).slice((utc(w.start)-utc(d.first))/86400000-warmupBars);
 const trace={step:86400,tick:d.tick,costBps:d.feeBps+d.slippageBps,equity:[],trades:[]};
 const full=simulate(prices,strategyId,trace),split=Math.floor((prices.length-warmupBars)*.75);
 assert.equal(full.netPct,"2.8");
 assert.throws(()=>simulate(prices.slice(split),strategyId,{...trace,equity:[],trades:[]}),/Screen cannot model insolvency/);
 const report=replay(dataset,window,bytes,Date.now()),m=report.results.find(x=>x.strategyId===strategyId).metrics;
 assert(futuresValid("HistoryReport",report));assert.ok(m,"preserve valid full-window metrics");
 assert.equal(m.netPct,full.netPct);assert.equal(m.drawdownPct,full.drawdownPct);assert.equal(m.trades,trace.trades.length);assert.equal(m.curve.at(-1).netPct,full.netPct);assert.equal(m.holdout,null);
});
