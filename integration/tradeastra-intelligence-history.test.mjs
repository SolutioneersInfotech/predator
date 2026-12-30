import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import {randomUUID,randomBytes} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {intelligenceStore} from "../src/picks/intelligence/store.ts";
import {historyRequest,readHistory} from "../src/picks/intelligence/history.ts";

test("licensed aggregate history is exact UTC, bounded/pinned, revocation-fenced, and never raw",{timeout:25000},async t=>{
 const env={...process.env,TA_INTELLIGENCE_PICKS:"1"},db=await admin("ta_paper"),store=intelligenceStore(env);
 const linear=new pg.Client({host:env.B03_HOST,port:Number(env.B03_PORT),database:"ta_paper",user:"ta_paper_linear",password:env.B12_LINEAR_PAPER_PASSWORD});
 const backtest=new pg.Client({host:env.B03_HOST,port:Number(env.B03_PORT),database:"ta_backtest",user:"ta_backtest_linear",password:env.B12_LINEAR_BACKTEST_PASSWORD});
 await linear.connect();await backtest.connect();const ids=[];
 t.after(async()=>{try{await db.query("delete from ta.intelligence_outcome where scan_id=ANY($1::uuid[])",[ids]);await db.query("delete from ta.intelligence_scan where id=ANY($1::uuid[])",[ids]);}finally{await Promise.all([db.end(),store.close(),linear.end(),backtest.end()]);}});
 const q=(params={period:"7d"})=>historyRequest(params,Date.now());
 const read=params=>readHistory(env,q(params),store);
 const empty=await read();assert.equal(empty.reason,"licensed_source_required");assert.deepEqual(empty.series,[]);
 assert.equal((await readHistory({},q(),store)).reason,"scanner_disabled");
 await assert.rejects(linear.query("select * from ta.intelligence_outcome"),{code:"42501"});
 await assert.rejects(linear.query("select direction,kind from ta.intelligence_outcome"),{code:"42501"});
 await assert.rejects(linear.query("select * from ta.intelligence_scan"),{code:"42501"});
 await assert.rejects(backtest.query("select ta.intelligence_history($1)",[JSON.stringify(q())]),{code:"42501"});
 for(const malformed of [{...q(),page:3},{...q(),tenantId:"x"},{...q(),asOf:Date.now()},{...q(),filter:{provider:"delta-india"}},
  {...q(),period:"90d",page:1,asOf:Date.now()-301000,scopeToken:"a".repeat(64)}])
  await assert.rejects(linear.query("select ta.intelligence_history($1)",[JSON.stringify(malformed)]),{code:"22023"});
 const hash=()=>randomBytes(32).toString("hex"),day=86400000,utc=Math.floor(Date.now()/day)*day,now=Date.now();
 const terms=()=>({provider:"delta-india",environment:"india-testnet",instrumentKey:hash(),revision:hash(),resolution:"5m",strategyUse:true,
  derivedDisplay:true,permanentRetention:true,allAuthenticated:true,metadataUse:true,linearPayoff:true,reference:"isolated test scope, not a real grant",
  costEvidence:"fixture costs",linearTermsHash:hash(),minPrice:"1",maxPrice:"100000",researchEquityUSD:"1000",feeCeilingPerLot:"0.01",maxLots:1});
 const add=async(terms,enabled=true,expired=false)=>{
  const id=randomUUID();ids.push(id);
  await db.query("insert into ta.intelligence_scan(id,terms,valid_from,valid_until,enabled) values($1,$2,to_timestamp($3),to_timestamp($4),$5)",
   [id,JSON.stringify(terms),(now-100*day)/1000,(now+(expired?-day:day))/1000,enabled]);return id;
 };
 const receipt=async(id,cut,direction,kind,observed=cut+1)=>{
  await db.query("insert into ta.intelligence_outcome(scan_id,manifest,direction,entry_open,exit_cut,observed_at,kind,entry_price,exit_price,cost,observation_hash) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
   [id,hash(),direction,cut-1500000,cut,observed,kind,kind==="missing"?null:"12345.678",kind==="missing"?null:"54321.321","17.123",kind==="missing"?null:hash()]);
 };
 const a=terms(),aId=await add(a),b=terms(),bId=await add(b,false),c=terms(),cId=await add(c,true,true);
 await receipt(aId,utc-day,"BUY","success");
 await receipt(aId,utc-day-1,"SELL","failure"); // preceding UTC day
 await receipt(aId,utc-2,"SELL","missing");
 await receipt(aId,utc-35*day,"BUY","failure");
 await receipt(aId,utc-91*day,"BUY","success"); // out of range
 await receipt(bId,utc-day,"SELL","success");await receipt(cId,utc-day,"SELL","success");
 const first=await read({period:"90d"});assert.equal(first.status,"ready");assert.equal(first.sourceCount,1);
 assert.ok(first.scopeToken);assert.equal(first.nextPage,1);assert.equal(first.series[0].instrumentKey,a.instrumentKey);
 assert.equal(first.series[0].days.length,30);assert.equal(first.series[0].days.at(-1).partial,true);
 assert.deepEqual(first.series[0].days.at(-2).buy,{success:1,failure:0,missing:0});
 assert.deepEqual(first.series[0].days.at(-2).sell,{success:0,failure:0,missing:1});
 assert.deepEqual(first.series[0].days.at(-3).sell,{success:0,failure:1,missing:0});
 assert.equal(first.series[0].days[0].buy.success,0);
 assert.doesNotMatch(JSON.stringify(first),/12345\.678|54321\.321|17\.123|entry_price|exit_price|observation_hash|manifest|costEvidence|reference|scan_id/);
 const secondParams={period:"90d",page:"1",scopeToken:first.scopeToken,asOf:String(first.asOf)};
 // A receipt whose exit was earlier but observation occurred after the
 // browser's page-zero cut must not leak into later pinned pages.
 await receipt(aId,utc-35*day,"SELL","success",first.asOf+1);
 assert.equal((await read({...secondParams,asOf:String(first.asOf-1)})).reason,"history_scope_changed");
 const second=await read(secondParams);
 assert.equal(second.nextPage,2);assert.equal(second.asOf,first.asOf);
 assert.equal(second.windowEnd,first.windowStart);
 assert.equal(second.series[0].days.length,30);
 assert.equal(second.series[0].days.reduce((n,d)=>n+d.buy.failure,0),1);
 assert.equal(second.series[0].days.reduce((n,d)=>n+d.sell.success,0),0);
 const third=await read({...secondParams,page:"2"});assert.equal(third.nextPage,null);assert.equal(third.windowEnd,second.windowStart);
 assert.equal(third.series[0].days.reduce((n,d)=>n+d.buy.success,0),0);
 const selector={provider:a.provider,environment:a.environment,instrumentKey:a.instrumentKey,productRevision:a.revision,timeframe:a.resolution};
 assert.equal((await read({period:"7d",...selector})).sourceCount,1);
 assert.equal((await read({...secondParams,...selector})).reason,"history_scope_changed");
 // An observation stamped before the pin but committed afterwards can
 // change the aggregate. Cross-page fingerprint detects it and requires restart.
 await receipt(aId,utc-34*day,"BUY","failure",first.asOf);
 assert.equal((await read(secondParams)).reason,"history_scope_changed");
 assert.equal((await read({period:"7d",...selector,instrumentKey:b.instrumentKey})).reason,"licensed_source_required");
 await db.query("update ta.intelligence_scan set revoked=true where id=$1",[aId]);
 assert.equal((await read(secondParams)).reason,"history_scope_changed");
 // Replacement with the exact tuple is a new scope: never join old receipts.
 const newId=await add(a);const fresh=await read({period:"90d"});
 assert.notEqual(fresh.scopeToken,first.scopeToken);
 assert.equal((await read(secondParams)).reason,"history_scope_changed");
 assert.deepEqual(fresh.series[0].days.at(-2).sell,{success:0,failure:0,missing:0});
 // Inject deliberately impossible dense disposable records to prove fail-closed
 // over-capacity bounds rather than partial results or unbounded allocation.
 await db.query("insert into ta.intelligence_outcome(scan_id,manifest,direction,entry_open,exit_cut,observed_at,kind,cost) select $1,lpad(to_hex(g),64,'0'),'BUY',$2,$3,$4,'missing','0' from generate_series(1,2001) g",
  [newId,utc-day-1500000,utc-day,utc-day+1]);
 assert.equal((await read()).reason,"history_capacity_exceeded");
 await db.query("delete from ta.intelligence_outcome where scan_id=$1",[newId]);
 await db.query("insert into ta.intelligence_outcome(scan_id,manifest,direction,entry_open,exit_cut,observed_at,kind,cost) select $1,lpad(to_hex(g),64,'0'),'BUY',$2,$3,$4,'missing','0' from generate_series(1,2001) g",
  [newId,utc-35*day-1500000,utc-35*day,utc-35*day+1]);
 assert.equal((await read()).status,"ready");
 assert.equal((await read({period:"90d"})).reason,"history_capacity_exceeded");
 await db.query("delete from ta.intelligence_outcome where scan_id=$1",[newId]);
 for(let i=0;i<4;i++)await add(terms());
 assert.equal((await read({period:"7d",...selector})).reason,"capacity_configuration_invalid");
});
