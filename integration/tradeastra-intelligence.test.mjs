import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {randomUUID,randomBytes} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {intelligenceStore} from "../src/picks/intelligence/store.ts";
import {computeIntelligence,readIntelligence} from "../src/picks/intelligence/scheduler.ts";
import {mockProduct,mockProof} from "../tests/fixtures/intelligence-linear.mjs";
import {bars as fixture} from "../tests/fixtures/market-window.mjs";

test("real-source operator grant is empty by default, lease fenced and inaccessible to BACKTEST",{timeout:150000},async t=>{
 const env={...process.env,TA_INTELLIGENCE_PICKS:"1"};
 const db=await admin("ta_paper"),a=intelligenceStore(env),b=intelligenceStore(env);
 const linear=new pg.Client({host:env.B03_HOST,port:Number(env.B03_PORT),database:"ta_paper",user:"ta_paper_linear",password:env.B12_LINEAR_PAPER_PASSWORD});
 const backtest=new pg.Client({host:env.B03_HOST,port:Number(env.B03_PORT),database:"ta_backtest",user:"ta_backtest_linear",password:env.B12_LINEAR_BACKTEST_PASSWORD});
 await linear.connect();await backtest.connect();t.after(()=>Promise.all([db.end(),a.close(),b.close(),linear.end(),backtest.end()]));
 const initial=await readIntelligence(env,a);
 assert.equal(initial.reason,"licensed_source_required");assert.deepEqual(initial.items,[]);
 assert.deepEqual(await a.claim(),{});
 await assert.rejects(linear.query("select * from ta.intelligence_scan"),{code:"42501"});
 await assert.rejects(backtest.query("select ta.intelligence_job('read','{}')"),{code:"42501"});
 const id=randomUUID(),id2=randomUUID(),id3=randomUUID(),hash=()=>randomBytes(32).toString("hex");
 const terms={provider:"delta-india",environment:"india-testnet",instrumentKey:hash(),revision:hash(),resolution:"5m",strategyUse:true,
  derivedDisplay:true,permanentRetention:true,allAuthenticated:true,metadataUse:true,linearPayoff:true,reference:"disposable fixture, never a real right",costEvidence:"mock fee evidence",
  minPrice:"1",maxPrice:"100000",researchEquityUSD:"1000000",feeCeilingPerLot:"0.0001",maxLots:5};
 const productFor=terms=>({...mockProduct(fixture(1)[0].product),instrumentKey:terms.instrumentKey,revision:terms.revision});
 const bind=terms=>({...terms,linearTermsHash:mockProof(productFor(terms)).evidence});
 Object.assign(terms,bind(terms));
 await db.query("insert into ta.intelligence_scan(id,terms,valid_from,valid_until) values($1,$2,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes')",[id,JSON.stringify(terms)]);
 t.after(async()=>{const cleanup=await admin("ta_paper");try{await cleanup.query("delete from ta.intelligence_outcome where scan_id=ANY($1::uuid[])",[[id,id2,id3]]);await cleanup.query("delete from ta.intelligence_scan where id=ANY($1::uuid[])",[[id,id2,id3]]);}finally{await cleanup.end();}});
 assert.deepEqual(await a.claim(),{});assert.equal((await readIntelligence(env,a)).reason,"licensed_source_required");
 await assert.rejects(linear.query("update ta.intelligence_scan set enabled=true where id=$1",[id]),{code:"42501"});
 await db.query("update ta.intelligence_scan set enabled=true where id=$1",[id]);
 assert.equal((await readIntelligence({},a)).reason,"scanner_disabled");
 // Near a candle boundary the scheduler deliberately defers. Wait only for
 // the next completed, grace-qualified cut, never manipulate server clocks.
 let claims;
 for(let i=0;i<90;i++){
  // Start with room for all three isolated fixture runs, avoiding a
  // nondeterministic near-boundary retry on a slow CI runner.
  const phase=Date.now()%300000;
  if(phase>=2000&&phase<225000){
   claims=await Promise.all([a.claim(),b.claim()]);
   if(claims.some(c=>c.lease))break;
  }
  await new Promise(r=>setTimeout(r,1000));
 }
 const c=claims?.find(c=>c.lease);assert.ok(c);assert.equal(claims.filter(x=>x.lease).length,1);
 assert.equal(c.id,id);assert.equal(await a.valid(c),true);
 const receipt={id,lease:c.lease};
 const snapshot={cut:c.cut,health:"ready",item:null,outcome:null,state:{policy:"tradeastra-consensus.1",cut:c.cut,buy:{sample:0,success:0,missing:0},sell:{sample:0,success:0,missing:0},pending:null}};
 await assert.rejects(a.commit(receipt,{...snapshot,cut:c.cut-300000}),{code:"22023"});
 await db.query("update ta.intelligence_scan set lease_until=clock_timestamp()-interval '1 second' where id=$1",[id]);
 assert.equal(await a.valid(receipt),false);
 const replacement=await b.claim();
 assert.ok(replacement.lease);assert.notEqual(replacement.lease,c.lease);assert.equal(replacement.cut,c.cut);
 await assert.rejects(a.commit(receipt,snapshot),{code:"42501"});
 const calculate=async claimed=>{
  const now=Date.now(),step=300000,cut=claimed.cut;
  const product=productFor(claimed.terms);
  const bars=fixture(1).map((b,i)=>({...b,product,resolution:"5m",opensAt:cut-(192-i)*step,
   closesAt:cut-(191-i)*step,availableAt:now,receivedAt:now}));
  return computeIntelligence(claimed,bars,now,new AbortController().signal,mockProof(product));
 };
 const actual=await calculate(replacement);
 assert.ok(actual.item);assert.ok(actual.state.pending);assert.equal(actual.item.confidence.confidencePct,null);
 const replacementReceipt={id,lease:replacement.lease};
 await assert.rejects(b.commit(replacementReceipt,{...actual,state:{...actual.state,pending:null}}),{code:"22023"});
 for(const patch of [{direction:actual.item.direction==="BUY"?"SELL":"BUY"},{costPerUnit:"999"},{costPerUnit:Number(actual.item.costPerUnit)},{extra:true}]){
  await assert.rejects(b.commit(replacementReceipt,{...actual,state:{...actual.state,pending:{...actual.state.pending,...patch}}}),{code:"22023"});
 }
 await assert.rejects(b.commit(replacementReceipt,{...actual,item:{...actual.item,confidence:{...actual.item.confidence,samples:30,successes:30}}}),{code:"22023"});
 assert.equal(await b.commit(replacementReceipt,actual),true);
 const ready=await readIntelligence(env,a);assert.equal(ready.status,"ready");assert.equal(ready.sourceCount,1);assert.equal(ready.healthyCount,1);
 assert.equal(ready.asOf,c.cut);assert.equal(ready.items.length,1);assert.equal(ready.items[0].id,actual.item.id);
 assert.ok(ready.items[0].publishedAt>=actual.item.publishedAt);assert.deepEqual(await a.claim(),{});
 // Simulate a previously admitted prediction in an isolated fixture, then
 // exercise the real commit path for its mature observation/receipt.
 const newTerms=bind({...terms,instrumentKey:hash(),revision:hash()});
 const priorCut=c.cut-300000,priorState={policy:"tradeastra-consensus.1",cut:priorCut,
  buy:{sample:0,success:0,missing:0},sell:{sample:0,success:0,missing:0},pending:{direction:"BUY",
    entryOpenAt:c.cut-5*300000,exitCut:c.cut,costPerUnit:actual.item.costPerUnit,manifest:hash()}};
 await db.query("insert into ta.intelligence_scan(id,terms,valid_from,valid_until,enabled,cut,last_success,state) values($1,$2,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes',true,$3,clock_timestamp(),$4)",[id2,JSON.stringify(newTerms),priorCut,JSON.stringify(priorState)]);
 const m=await a.claim();assert.equal(m.id,id2);
 const outcome=await calculate(m);assert.ok(outcome.outcome);assert.equal(outcome.outcome.direction,"BUY");
 const mReceipt={id:id2,lease:m.lease};
 await assert.rejects(a.commit(mReceipt,{...outcome,outcome:{...outcome.outcome,kind:"missing"}}),{code:"22023"});
 await assert.rejects(a.commit(mReceipt,{...outcome,outcome:{...outcome.outcome,entry:"0"}}),{code:"22023"});
 await assert.rejects(a.commit(mReceipt,{...outcome,outcome:{...outcome.outcome,exit:"100001"}}),{code:"22023"});
 assert.equal(await a.commit(mReceipt,outcome),true);
 const saved=(await db.query("select manifest,kind,entry_price,exit_price,observation_hash from ta.intelligence_outcome where scan_id=$1",[id2])).rows;
 assert.equal(saved.length,1);assert.equal(saved[0].manifest,priorState.pending.manifest);assert.equal(saved[0].kind,outcome.outcome.kind);
 await assert.rejects(linear.query("select * from ta.intelligence_outcome"),{code:"42501"});
 // Non-mature, frozen pending evidence may not be discarded or replaced
 // (even by another well-formed future prediction) without a receipt.
 const waiting={...priorState,pending:{...priorState.pending,entryOpenAt:c.cut+300000,exitCut:c.cut+6*300000}};
 const another=bind({...newTerms,instrumentKey:hash(),revision:hash()});
 await db.query("insert into ta.intelligence_scan(id,terms,valid_from,valid_until,enabled,cut,last_success,state) values($1,$2,clock_timestamp()-interval '1 minute',clock_timestamp()+interval '10 minutes',true,$3,clock_timestamp(),$4)",[id3,JSON.stringify(another),priorCut,JSON.stringify(waiting)]);
 const w=await b.claim();assert.equal(w.id,id3);
 const wr={id:id3,lease:w.lease},waitingSnapshot={cut:w.cut,health:"ready",item:null,outcome:null,state:{...waiting,cut:w.cut}};
 await assert.rejects(b.commit(wr,{...waitingSnapshot,state:{...waitingSnapshot.state,pending:null}}),{code:"22023"});
 await assert.rejects(b.commit(wr,{...waitingSnapshot,state:{...waitingSnapshot.state,pending:{...waiting.pending,manifest:hash()}}}),{code:"22023"});
 assert.equal(await b.commit(wr,waitingSnapshot),true);

 await assert.rejects(db.query("update ta.intelligence_scan set terms=terms||'{\"reference\":\"changed\"}'::jsonb where id=$1",[id]),{code:"42501"});
 await db.query("update ta.intelligence_scan set revoked=true where id=ANY($1::uuid[]) AND NOT revoked",[[id,id2,id3]]);
 assert.deepEqual(await readIntelligence(env,a),initial);assert.deepEqual(await a.claim(),{});
});
