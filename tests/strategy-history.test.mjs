import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {replay,hash,available,namespace,validWindow,datasets,historyProvenance,sameHistoryProvenance,canonicalHistory} from "../src/strategyDaily/history.ts";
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
