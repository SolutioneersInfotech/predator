import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {createPostgresTestnetStore,createTestnetPool} from "../src/testnet/store.ts";
import {createTestnetService} from "../src/testnet/service.ts";
import {collectScopedOrderEvidence} from "../src/testnet/orderEvidenceCollector.ts";
import {collectProtectionCoverage} from "../src/testnet/protectionCoverage.ts";

test("staged protection coverage refuses unresolved, stale and competing claims without venue writes",async t=>{
 const env={...process.env,TA_TESTNET_ARMED:"0",TA_TESTNET_SECRET_KEY:randomUUID()};
 const store=createPostgresTestnetStore(createTestnetPool(env)),db=await admin("ta_paper");
 const resetBudget=()=>db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
 const scope={tenantId:randomUUID(),memberId:randomUUID()},venue=String(100000000+Math.floor(Math.random()*800000000));
 const clientId=randomUUID().replaceAll("-",""),botId=randomUUID(),fillId=randomUUID();
 const product={id:"84",symbol:"BTCUSD",contract_type:"perpetual_futures",state:"live",tick_size:"0.5",contract_value:"0.001",
  notional_type:"vanilla",settling_asset:{symbol:"USD"},quoting_asset:{symbol:"USD"},underlying_asset:{symbol:"BTC"},contract_unit_currency:"BTC"};
 let now=Date.now(),working=false,fail=false,order,fill,extraFill,position=[];
 const calls=[];
 // Fixture wrapper limits startup traversal to this independent test account.
 const scopedStore={...store,listAllConnectedScopes:async()=> (await store.listAllConnectedScopes()).filter(s=>s.tenantId===scope.tenantId&&s.memberId===scope.memberId)};
 const transport=async(url,options)=>{
  assert.equal(options.method,"GET");const p=new URL(url).pathname;calls.push(p);
  if(p.endsWith("/balances"))return Response.json({success:true,result:[{user_id:venue,asset_symbol:"USD",balance:"50",available_balance:"50"}]});
  if(p.endsWith("trading_preferences"))return Response.json({success:true,result:{user_id:venue}});
  if(p.endsWith("/products"))return Response.json({success:true,result:[product],meta:{after:null}});
  if(p.endsWith("/positions/margined"))return Response.json({success:true,result:position});
  if(p.endsWith("/orders"))return fail?Response.json({success:false},{status:503}):Response.json({success:true,result:working?[order]:[],meta:{after:null}});
  if(p.includes("/orders/client_order_id/")){assert.equal(p.split("/").at(-1),clientId);return Response.json({success:true,result:order});}
  if(p.endsWith("/fills"))return Response.json({success:true,result:fill?[fill,...(extraFill?[extraFill]:[])]:[],meta:{after:null}});
  assert.fail("unexpected request "+p);
 };
 const service=createTestnetService(env,scopedStore,transport,()=>now);
 t.after(async()=>{service.close();await store.close();await db.end();});
 await resetBudget();
 const authorize=async s=>s.tenantId===scope.tenantId&&s.memberId===scope.memberId;
 const enrolled=await service.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
 assert.equal(enrolled.state,"connected");
 assert.equal((await collectScopedOrderEvidence(store,scope,authorize,()=>now)).kind,"unverified");
 const bot={...scope,id:botId,revision:1,state:"running",instrumentId:"84",symbol:"BTCUSD",strategyId:"trend",frame:"5m",
  positionSize:"2",maxPositionSize:"2",maxDailyLoss:"1",stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null};
 await store.insertBot(bot);
 // Existing DB unique active-product ownership fence remains intact.
 await assert.rejects(store.insertBot({...bot,id:randomUUID()}),{code:"23505"});
 const {generation}=await store.getBroker(scope);
 await store.beginIntent({...scope,botId,clientId,instrumentId:"84",terms:{action:"open",product:"84",side:"buy",size:2,limit:null,
  riskBasis:{currency:"USD",multiplier:"0.001",venueUserId:venue,generation,admittedAt:now,flatGenesis:true}},reservation:"0"});
 const inspect=()=>collectProtectionCoverage(store,scope,botId,authorize,()=>now);
 // A durable submit without ACK cannot prove absence of a working order.
 const beforeUnknown=await store.watermark(scope),unknownCalls=calls.length;
 assert.equal((await inspect()).kind,"unverified");
 assert.equal(await store.watermark(scope),beforeUnknown);assert.equal(calls.length,unknownCalls);
 now+=3000;working=true;
 position=[{product_id:"84",product_symbol:"BTCUSD",user_id:venue,size:"1",entry_price:"95000",mark_price:"93000"}];
 order={id:"1234",client_order_id:clientId,product_id:"84",size:"2",unfilled_size:"1",side:"buy",reduce_only:false,state:"open",order_type:"market_order",user_id:venue,created_at:new Date(now).toISOString(),ip:"not-for-capture"};
 fill={id:fillId,order_id:"1234",product_id:"84",size:"1",price:"95000",side:"buy",created_at:new Date(now).toISOString(),user_id:venue,fill_type:"normal",
  product:{...product},settling_asset_symbol:"USD",meta_data:{ip:"not-for-capture",total_commission_in_settling_asset:"0"}};
 // Current running bot has fresh nonzero position whose mark breaches SL.
 assert.equal((await service.refresh(scope)).state,"connected");
 now+=1000;calls.length=0;
 await service.tickAll(authorize);
 assert.deepEqual(calls,["/v2/orders/client_order_id/"+clientId,"/v2/fills"]);
 const journal=await store.dailyLossJournal(bot);
 assert.equal(journal.intents[0].state,"observed_working");
 assert.ok(journal.intents[0].observed.orderEvidence);
 assert.equal(JSON.stringify(journal.intents[0].observed.orderEvidence).includes("not-for-capture"),false);
 // Old open list cannot corroborate a newly captured lookup.
 assert.equal((await collectScopedOrderEvidence(store,scope,authorize,()=>now)).kind,"unverified");
 now+=3000;calls.length=0;
 const visible=await service.refresh(scope);
 assert.equal(visible.state,"connected");assert.equal(Object.hasOwn(visible,"sync"),false);
 assert.deepEqual(calls.sort(),["/v2/fills","/v2/orders","/v2/positions/margined","/v2/wallet/balances"]);
 const account=await store.orderEvidenceAccount(scope);
 assert.ok(account.snapshot.sync.orderEvidence);
 assert.equal(Object.hasOwn(account,"encryptedCredentials"),false);
 assert.equal(JSON.stringify(account.snapshot.sync.orderEvidence).includes("not-for-capture"),false);
 const before=await store.watermark(scope),count=calls.length;
 const proof=await collectScopedOrderEvidence(store,scope,authorize,()=>now);
 assert.equal(proof.kind,"classified",JSON.stringify(proof));assert.equal(proof.orders[0].kind,"attributed_working");
 const coverage=await inspect();
 assert.deepEqual(coverage,{kind:"observed",observedAt:account.lastVerifiedAt,threshold:"stop_loss",confirmedLots:"1",
   unresolved:1,workingEntryRemaining:"1",workingCloseRemaining:"0",path:"reconciliation_blocks_mark_path",coverage:"not_proven"});
 // Actual running tick returned before mark processing; there is no
 // protective signal or order submission, and the entry still works.
 assert.equal((await store.getBot(scope,botId)).state,"running");
 assert.equal((await store.getBot(scope,botId)).lastSignal,null);
 assert.equal((await store.listUnresolvedIntents(botId)).length,1);
 assert.equal((await store.dailyLossJournal(bot)).fills.length,1);
 assert.equal(await store.watermark(scope),before);assert.equal(calls.length,count);
 assert.equal((await collectProtectionCoverage(store,scope,botId,async()=>false,()=>now)).kind,"unverified");
 assert.equal((await collectProtectionCoverage(store,{...scope,memberId:randomUUID()},botId,authorize,()=>now)).kind,"unverified");
 // A matching signed lot count is not enough if the position basis
 // contradicts the exact flat-genesis partial receipt.
 position=[{...position[0],entry_price:"94000"}];now+=3000;await service.refresh(scope);
 assert.deepEqual(await inspect(),{kind:"unverified",reason:"ambiguous"});
 position=[{...position[0],entry_price:"95000"}];

 assert.equal((await collectScopedOrderEvidence(store,scope,async()=>false,()=>now)).kind,"unverified");
 assert.equal((await collectScopedOrderEvidence(store,{...scope,memberId:randomUUID()},authorize,()=>now)).kind,"unverified");
 // An unowned raw working order must not be accepted by the collector.
 const ownOrder=order;
 order={...order,id:"1235",client_order_id:randomUUID().replaceAll("-","")};
 now+=3000;await service.refresh(scope);
 assert.equal((await inspect()).kind,"unverified");
 order=ownOrder;
 await service.reconcileOnStartup(authorize);
 assert.equal((await store.getBot(scope,botId)).state,"paused");
 now+=3000;await service.refresh(scope);
 assert.equal((await collectScopedOrderEvidence(store,scope,authorize,()=>now)).kind,"classified");
 const late={...fill,id:randomUUID(),size:"1",created_at:new Date(now).toISOString()};
 await store.recordFill(late.id,clientId,botId,late); // synthetic abrupt partial-write crash
 assert.equal((await collectScopedOrderEvidence(store,scope,authorize,()=>now)).kind,"unverified");
 assert.equal((await inspect()).kind,"unverified");
 now+=16000;assert.equal((await collectScopedOrderEvidence(store,scope,authorize,()=>now)).kind,"unverified");
 assert.equal((await inspect()).kind,"unverified");
 // Terminal state arrives after the partial-write crash. An ordinary
 // mock GET reconciles the second receipt; no second submission is made.
 await resetBudget();
 extraFill=late;order={...order,state:"filled",unfilled_size:"0"};
 position=[{...position[0],size:"2",mark_price:"97000"}];
 await service.reconcileOnStartup(authorize);now+=3000;
 working=false; // keep complete fill history while removing the open order
 assert.equal((await service.refresh(scope)).state,"connected");
 assert.equal((await store.listUnresolvedIntents(botId)).length,0);
 assert.equal((await store.dailyLossJournal(bot)).fills.length,2);
 assert.equal((await store.dailyLossJournal(bot)).intents.length,1); // late fill did not cause duplicate intent
 // The ordinary snapshot now must agree with all previously seen fills.
 const settled=await inspect();
 assert.equal(settled.kind,"observed",JSON.stringify(settled));
 assert.equal(settled.threshold,"take_profit");assert.equal(settled.confirmedLots,"2");
 assert.equal(settled.path,"not_running");assert.equal(settled.coverage,"not_proven");
 await store.insertBot({...bot,id:randomUUID(),state:"stopped"});
 assert.deepEqual(await inspect(),{kind:"unverified",reason:"ambiguous"});
 now+=3000;await resetBudget();
 fail=true;assert.equal((await service.refresh(scope)).state,"error");
 assert.equal((await inspect()).kind,"unverified");
});
