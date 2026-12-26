import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { admin } from "../db/scripts/admin.mjs";
import { createPostgresTestnetStore, createTestnetPool, TestnetBusyError, TestnetCommandConflict } from "../src/testnet/store.ts";
import { validateTestnetStorage } from "../src/testnet/readiness.ts";

test("TESTNET migration, restricted roles and independent scheduler locks", async t => {
  const env = {...process.env, TA_TESTNET_SECRET_KEY: randomUUID()};
  await validateTestnetStorage(env);
  const db = await admin("ta_paper");
  t.after(() => db.end());
  const {rows} = await db.query("select version from b03_admin.migrations where version between 24 and 27 order by version");
  assert.deepEqual(rows.map(x => x.version), [24,25,26,27]);
  const {rows:[acl]} = await db.query(`select has_schema_privilege('ta_paper_app','ta_testnet','USAGE') as app,
    has_table_privilege('ta_paper_operator','ta_testnet.event','DELETE') as delete_events`);
  assert.deepEqual(acl,{app:false,delete_events:false});
  const store = createPostgresTestnetStore(createTestnetPool(env));
  const rival = createPostgresTestnetStore(createTestnetPool(env));
  t.after(() => Promise.all([store.close(),rival.close()]));
  const scope={tenantId:randomUUID(),memberId:randomUUID()};
  await store.withLock(scope,"17", async () => {
    await assert.rejects(rival.withLock(scope,"17",()=>assert.fail("overlapping lock")), TestnetBusyError);
    await rival.withLock({...scope,tenantId:randomUUID()},"17",async()=>{});
  });
  await assert.rejects(store.withLock(scope,"17",async()=>{throw Error("interrupted");}),/interrupted/);
  await rival.withLock(scope,"17",async()=>{});
  const bot = {...scope,id:randomUUID(),revision:1,state:"stopped",instrumentId:"17",symbol:"BTCUSD",
    strategyId:"trend",frame:"5m",positionSize:"1",maxPositionSize:"1",maxDailyLoss:"1",
    stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null};
  await store.insertBot(bot);
  assert.equal(await rival.getBot({...scope,tenantId:randomUUID()},bot.id),null);
  assert.equal(await rival.getBot({...scope,memberId:randomUUID()},bot.id),null);
  assert.equal((await rival.getBot(scope,bot.id)).id,bot.id);
  const intent={...scope,botId:bot.id,clientId:randomUUID().replaceAll("-",""),instrumentId:"17",
    terms:{action:"open",product:"17",side:"buy",size:1,limit:null},reservation:"1"};
  await store.beginIntent(intent);
  assert.equal((await rival.listUnresolvedIntents(bot.id))[0].clientId,intent.clientId);
  await assert.rejects(rival.beginIntent(intent),{code:"23505"});
  assert.equal((await rival.listUnresolvedIntents(bot.id)).length,1);
  const wrongRole=new Pool({host:env.B03_HOST,port:Number(env.B03_PORT),database:"ta_paper",user:"ta_paper_app",password:env.B03_PAPER_PASSWORD});
  t.after(()=>wrongRole.end());
  await assert.rejects(wrongRole.query("select * from ta_testnet.broker_account"),{code:"42501"});
});

test("canonical account, generation, durable stop, and command receipt fences across pools", async t => {
  const store=createPostgresTestnetStore(createTestnetPool(process.env));
  const rival=createPostgresTestnetStore(createTestnetPool(process.env));
  t.after(()=>Promise.all([store.close(),rival.close()]));
  const scope={tenantId:randomUUID(),memberId:randomUUID()};
  const other={tenantId:randomUUID(),memberId:randomUUID()};
  const broker={...scope,encryptedCredentials:Buffer.from("synthetic"),accountHint:"fixture",
    venueUserId:"7123401",generation:"0",state:"connected",lastVerifiedAt:null,lastError:null,snapshot:null};
  assert.equal(await store.upsertBroker(broker,"0"),true);
  assert.equal(await rival.getBroker(other),null);
  await assert.rejects(rival.upsertBroker({...broker,...other},"0"),{code:"23505"});
  await store.withLock(scope,"17",async()=>{
    await assert.rejects(rival.withLock(other,"18",async()=>{},broker.venueUserId),TestnetBusyError);
    await assert.rejects(rival.withLock(scope,"18",async()=>{}),TestnetBusyError);
  });
  const first=await store.getBroker(scope);
  await rival.deleteBroker(scope);
  assert.equal(await store.refreshBroker(first),false);
  assert.equal((await store.getBroker(scope)).state,"disconnected");
  assert.equal(await store.upsertBroker(broker,first.generation),false);
  const tombstone=await rival.getBroker(scope);
  assert.equal(await rival.upsertBroker(broker,tombstone.generation),true);
  assert.equal(await store.refreshBroker(tombstone),false);
  const active=await store.getBroker(scope);
  const bot={...scope,id:randomUUID(),revision:1,state:"running",instrumentId:"17",symbol:"BTCUSD",
    strategyId:"trend",frame:"5m",positionSize:"1",maxPositionSize:"1",maxDailyLoss:"1",
    stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null};
  await store.insertBot(bot);
  assert.equal(await rival.mayDispatch(scope,bot.id,active.generation),true);
  const key=randomUUID();
  await store.withLock(scope,"17",async()=>{
    assert.equal(await rival.withCommand(scope,key,"stop",async()=>({requested:await rival.requestStop(scope,bot.id)})).then(r=>r.requested),1);
    assert.equal(await store.mayDispatch(scope,bot.id,active.generation),false);
    assert.equal(await store.updateBot(bot),false);
    await assert.rejects(store.beginIntent({...scope,botId:bot.id,clientId:randomUUID().replaceAll("-",""),
      instrumentId:"17",terms:{action:"open",product:"17",side:"buy",size:1,limit:null},reservation:"1"},active.generation),TestnetBusyError);
  });
  assert.equal((await store.getBot(scope,bot.id)).stopPending,true);
  assert.deepEqual(await store.withCommand(scope,key,"stop",()=>assert.fail("replayed mutation")),{requested:1});
  await assert.rejects(rival.withCommand(scope,key,"different",()=>assert.fail("conflicting mutation")),TestnetCommandConflict);
  assert.equal((await store.getBot(scope,bot.id)).revision,2);
  const crashKey=randomUUID();
  await assert.rejects(store.withCommand(scope,crashKey,"crash",async()=>{
    await store.requestStop(scope,bot.id);
    throw Error("injected rollback");
  }),/injected rollback/);
  assert.equal((await rival.getBot(scope,bot.id)).revision,2);
  assert.deepEqual(await rival.withCommand(scope,crashKey,"crash",async()=>({ok:true})),{ok:true});
  const concurrentKey=randomUUID();
  let entered,release;
  const start=new Promise(resolve=>{entered=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  const leader=store.withCommand(scope,concurrentKey,"same",async()=>{entered();await gate;return {committed:true};});
  await start;
  const follower=rival.withCommand(scope,concurrentKey,"same",()=>assert.fail("concurrent mutation"));
  release();
  assert.deepEqual(await Promise.all([leader,follower]),[{committed:true},{committed:true}]);
});

test("idle worker and API share one venue refresh across pools and recover persisted failures",async t=>{
 const {createTestnetService}=await import('../src/testnet/service.ts');
 const stores=[0,1].map(()=>createPostgresTestnetStore(createTestnetPool(process.env)));
 t.after(()=>Promise.all(stores.map(s=>s.close())));
 const scope={tenantId:randomUUID(),memberId:randomUUID()};
 const env={TA_TESTNET_SECRET_KEY:randomUUID()};
 let now=1700000000000, fail=false,barrier,release;
 const calls=[];
 const transport=async(url,options)=>{
  assert.equal(options.method,'GET');
  const path=url.pathname;
  calls.push(path);
  if(path.endsWith('/balances')){
   if(barrier){barrier();await new Promise(r=>release=r);}
   if(fail)throw Error('private');
   return Response.json({success:true,result:[{user_id:421997,asset_symbol:'USD',balance:'1'}]});
  }
  const result=path.endsWith('trading_preferences')?{user_id:421997}:path.endsWith('products')?
    [{id:27,symbol:'BTCUSD',contract_type:'perpetual_futures',state:'live',tick_size:'0.5',contract_value:'0.001',settling_asset:{symbol:'USD'}}]:[];
  return Response.json({success:true,result});
 };
 const make=i=>createTestnetService(env,stores[i],transport,()=>now);
 const worker=make(0),api=make(1);
 const allowed=async s=>s.memberId===scope.memberId;
 assert.equal((await api.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()})).state,'connected');
 calls.length=0;
 now+=16000;
 assert.equal((await worker.getStatus(scope)).state,'error');
 const started=new Promise(r=>barrier=r);
 const tick=worker.tickAll(allowed);
 await started;
 try{await assert.rejects(api.refresh(scope),TestnetBusyError);}finally{barrier=null;release();}
 await tick;
 assert.equal(calls.length,4);
 assert.equal((await api.getStatus(scope)).state,'connected');
 now+=16000;fail=true;
 await worker.tickAll(allowed);
 const stale=await api.getStatus(scope);
 assert.equal(stale.state,'error');
 assert.equal(stale.balances.length,1);
 assert.doesNotMatch(stale.lastError,/private/);
 await make(1).tickAll(allowed);
 assert.equal(calls.length,5);
 fail=false;now+=6000;
 const before=performance.now();
 await make(1).tickAll(allowed);
 assert.equal((await api.getStatus(scope)).state,'connected');
 assert.equal(calls.length,9);
 t.diagnostic(JSON.stringify({recoveryMs:performance.now()-before,requests:calls.length,rss:process.memoryUsage().rss}));
 now+=301000;
 await worker.tickAll(allowed);
 assert.equal(calls.filter(x=>x==='/v2/products').length,1);
 await api.disconnect(scope);
});
