import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { admin } from "../db/scripts/admin.mjs";
import { createPostgresTestnetStore, createTestnetPool, TestnetBusyError, TestnetCommandConflict, TestnetDeploymentDrainError } from "../src/testnet/store.ts";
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
  const {retryRefreshLock}=await import("../deploy/gcp/lock-retry.mjs");
  let release,locked;
  const lockReady=new Promise(resolve=>{locked=resolve;});
  const hold=new Promise(resolve=>{release=resolve;});
  const leader=store.withLock(scope,"refresh",async()=>{locked();await hold;});
  await lockReady;
  let attempts=0,retries=0;
  try{
    const proof=await retryRefreshLock(()=>{attempts++;return rival.withLock(scope,"refresh",async()=>"fresh");},
      error=>error instanceof TestnetBusyError,async()=>{retries++;release();await leader;});
    assert.equal(proof,"fresh");
    assert.equal(attempts,2);
    assert.equal(retries,1);
  }finally{release();await leader;}

  const bot = {...scope,id:randomUUID(),revision:1,state:"stopped",instrumentId:"17",symbol:"BTCUSD",
    strategyId:"trend",frame:"5m",positionSize:"1",maxPositionSize:"1",maxDailyLoss:"1",
    stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null};
  await store.insertBot(bot);
  assert.equal(await rival.getBot({...scope,tenantId:randomUUID()},bot.id),null);
  assert.equal(await rival.getBot({...scope,memberId:randomUUID()},bot.id),null);
  assert.equal((await rival.getBot(scope,bot.id)).id,bot.id);
  assert.equal(await rival.beginDailyRiskEvaluation(bot,"2026-12-30"),"pending");
  // A different pool sees an interrupted evaluation and durably halts;
  // a stale completion cannot clear that day.
  assert.equal(await store.beginDailyRiskEvaluation(bot,"2026-12-30"),"halted");
  assert.equal(await rival.completeDailyRiskEvaluation(bot,"2026-12-30",false),false);
  assert.equal(await rival.beginDailyRiskEvaluation(bot,"2026-12-31"),"pending");
  assert.equal(await rival.completeDailyRiskEvaluation(bot,"2026-12-31",false),true);
  assert.equal(await store.beginDailyRiskEvaluation(bot,"2026-12-31"),"pending");
  assert.equal(await store.completeDailyRiskEvaluation(bot,"2026-12-31",true),true);
  assert.equal(await rival.beginDailyRiskEvaluation({...bot,tenantId:randomUUID()},"2026-12-30"),null);
  assert.equal(await rival.beginDailyRiskEvaluation({...bot,memberId:randomUUID()},"2026-12-30"),null);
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

test("release admission is administrator-fenced and serializes with durable entry journaling",async t=>{
  const adminDb=await admin("ta_paper"),workerPool=createTestnetPool(process.env),store=createPostgresTestnetStore(workerPool);
  t.after(()=>Promise.all([store.close(),adminDb.end()]));
  const scope={tenantId:randomUUID(),memberId:randomUUID()};
  const bot={...scope,id:randomUUID(),revision:1,state:"running",instrumentId:"17",symbol:"BTCUSD",
    strategyId:"trend",frame:"5m",positionSize:"1",maxPositionSize:"1",maxDailyLoss:"1",
    stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null};
  await store.insertBot(bot);
  const intent=action=>({...scope,botId:bot.id,clientId:randomUUID().replaceAll("-",""),instrumentId:"17",
    terms:{action,product:"17",side:action==="open"?"buy":"sell",size:1,limit:null},reservation:"1"});
  const target="a".repeat(40);
  assert.equal(await store.entryAdmissionOpen(),true);
  await assert.rejects(workerPool.query("update ta_testnet.release_admission set attempt_sha=$1,requested_at=now() where singleton",[target]),{code:"42501"});
  try{
    await adminDb.query("begin");
    await adminDb.query("update ta_testnet.release_admission set attempt_sha=$1,requested_at=now() where singleton",[target]);
    // The security-definer check takes a row share lock in the same
    // transaction as the journal insert. It cannot admit after this update.
    const rejected=assert.rejects(store.beginIntent(intent("open")),TestnetDeploymentDrainError);
    await adminDb.query("commit");
    await rejected;
    assert.equal(await store.entryAdmissionOpen(),false);
    const newStrategy={...bot,id:randomUUID(),state:"stopped",strategyId:"grid.futures@1"};
    await assert.rejects(store.insertBot(newStrategy),TestnetDeploymentDrainError);
    assert.equal(await store.getBot(scope,newStrategy.id),null);
    assert.equal(await store.upsertBroker({...scope,encryptedCredentials:Buffer.from("fixture"),accountHint:"fixture",
      venueUserId:"7123419",generation:"0",state:"connected",lastVerifiedAt:null,lastError:null,snapshot:null},"0"),false);
    await assert.rejects(store.withLock(scope,"disconnect",()=>store.deleteBrokerVerified(scope,
      {venueUserId:"7123419",generation:"1",lastVerifiedAt:new Date().toISOString(),readStartedAt:Date.now(),snapshot:{}},
      ()=>assert.fail("held gate must not evaluate journal")),"7123419"),TestnetDeploymentDrainError);
    assert.deepEqual(await store.listUnresolvedIntents(bot.id),[]);
    const scheduledExit=intent("close");
    scheduledExit.terms.candleClose=1800000000;
    await assert.rejects(store.beginIntent(scheduledExit),TestnetDeploymentDrainError);
    await store.beginIntent(intent("close"));
    assert.equal((await store.listUnresolvedIntents(bot.id))[0].terms.action,"close");
  }finally{
    await adminDb.query("rollback").catch(()=>{});
    await adminDb.query("update ta_testnet.release_admission set attempt_sha=null,requested_at=null where singleton and attempt_sha=$1",[target]);
  }
  assert.equal(await store.entryAdmissionOpen(),true);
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
  const initial=await store.getBroker(scope),observedAt=new Date().toISOString();
  // This store-level fixture tests the generation CAS, not provider I/O.
  // The dedicated disconnect HTTP fixture exercises genuine snapshot proof.
  const snapshot={state:"connected",positions:[],orders:[],lastVerifiedAt:observedAt};
  assert.equal(await store.refreshBroker({...initial,lastVerifiedAt:observedAt,snapshot}),true);
  const first=await store.getBroker(scope);
  assert.equal(await rival.withLock(scope,"disconnect",()=>rival.deleteBrokerVerified(scope,{
    venueUserId:first.venueUserId,generation:first.generation,lastVerifiedAt:observedAt,readStartedAt:Date.parse(observedAt),snapshot},
    async ids=>{assert.deepEqual(ids,[]);return true;}),first.venueUserId),true);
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
 const {createTestnetService,createTestnetControlService,createTestnetExecutionService}=await import('../src/testnet/service.ts');
 const stores=[0,1].map(()=>createPostgresTestnetStore(createTestnetPool(process.env)));
 t.after(()=>Promise.all(stores.map(s=>s.close())));
 const scope={tenantId:randomUUID(),memberId:randomUUID()};
 const env={TA_TESTNET_SECRET_KEY:randomUUID(),TA_TESTNET_ARMED:"1"};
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
  return Response.json({success:true,result,meta:{after:null}});
 };
 const make=i=>createTestnetExecutionService(env,stores[i],transport,()=>now);
 const worker=make(0),api=createTestnetControlService(env,stores[1],transport,()=>now);
 assert.throws(()=>createTestnetService({...env,TA_TESTNET_QUOTA_MODE:"local"},stores[0],transport),/Unsupported TESTNET/);
 const allowed=async s=>s.memberId===scope.memberId;
 assert.equal((await api.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()})).state,'connected');
 calls.length=0;
 now+=16000;
 assert.equal((await api.getStatus(scope)).state,'error');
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
 const create={action:"create",instrumentId:"27",strategyId:"TA-001.futures@1",frame:"5m",positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"};
 const key=randomUUID();
 const created=await api.command(scope,create,key);
 const running=await api.command(scope,{action:"start",id:created.bot.id,revision:created.bot.revision});
 let paused=await api.command(scope,{action:"pause",id:created.bot.id,revision:running.bot.revision});
 assert.equal(paused.bot.state,"paused");
 const identity={sessionRevision:"1",sessionKey:"a".repeat(64)};
 const beforeResume=calls.length,preview=await api.resumePreview(scope,created.bot.id,identity);
 assert.equal(preview.eligibility,"flat");
 assert.equal(preview.action,"resume");
 const resume={action:"resume",id:created.bot.id,revision:preview.revision,reconciliationProof:preview.proof},resumeKey=randomUUID();
 const resumed=await api.command(scope,resume,resumeKey,identity);
 assert.equal(resumed.bot.state,"running");
 assert.deepEqual(await api.command(scope,resume,resumeKey,identity),resumed);
 await assert.rejects(api.command(scope,resume,resumeKey,{...identity,sessionRevision:"2"}),TestnetCommandConflict);
 await assert.rejects(api.command(scope,resume,resumeKey,{...identity,sessionKey:"b".repeat(64)}),TestnetCommandConflict);
 assert.equal((await stores[1].getBot(scope,created.bot.id)).revision,Number(resumed.bot.revision));
 assert.equal(calls.length,beforeResume);
 paused=await api.command(scope,{action:"pause",id:created.bot.id,revision:resumed.bot.revision});
 fail=true;
 for(const [index,action] of ["create","start"].entries()){
  now+=70000;
  const command=action==="create"?create:{action,id:created.bot.id,revision:created.bot.revision};
  await assert.rejects(api.command(scope,command,randomUUID()),/Fresh TESTNET/);
  const health=await api.monitoring(scope);
  assert.equal(health.failures,index+1);
  assert.ok(health.retryAt>now);
  assert.equal(health.fresh,false);
  assert.equal(JSON.stringify(health).includes(scope.memberId),false);
 }
 const count=calls.length;
 // Confirmation consumes existing evidence; stale Resume must not initiate
 // another provider refresh, and cannot alter the paused bot.
 await assert.rejects(api.command(scope,{action:"resume",id:created.bot.id,revision:paused.bot.revision},randomUUID()),/Refresh TESTNET/);
 assert.equal(calls.length,count);
 assert.equal((await stores[1].getBot(scope,created.bot.id)).state,"paused");
 assert.deepEqual(await api.command(scope,create,key),created);
 assert.equal(calls.length,count);
 await assert.rejects(api.disconnect(scope,work=>work()),error=>error.status===409);
 assert.equal(calls.length,count); // backoff cannot be relabeled flat evidence
 assert.equal((await stores[1].getBot(scope,created.bot.id)).state,"paused");
 assert.notEqual((await stores[1].getBroker(scope)).state,"disconnected");
});

test("shared request quota reserves emergency capacity and honors shared cooldown",async t=>{
 const stores=[0,1].map(()=>createPostgresTestnetStore(createTestnetPool(process.env)));
 t.after(()=>Promise.all(stores.map(s=>s.close())));
 const db=await admin("ta_paper");
 t.after(()=>db.end());
 await db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
 const burst=async(kind,n)=>(await Promise.all(Array.from({length:n},(_,i)=>stores[i%2].admitRequest(kind,0)))).filter(Boolean).length;
 assert.equal(await burst('poll',40),32);
 assert.equal(await burst('entry',6),4);
 assert.equal(await burst('reconcile',10),8);
 assert.equal(await burst('emergency',6),4);
 // Simulate provider throttling after the rolling window drains. Redis is unreachable.
 await db.query("update ta_testnet.request_budget set admissions='{}'");
 const {createTestnetService}=await import('../src/testnet/service.ts');
 let calls=0;
 const svc=createTestnetService({TA_TESTNET_SECRET_KEY:randomUUID(),TA_REDIS_URL:'redis://127.0.0.1:1'},stores[0],async()=>{
   calls++;
   return Response.json({success:false},{status:429,headers:{'Retry-After':'60'}});
 });
 t.after(()=>svc.close());
 await svc.enroll({tenantId:randomUUID(),memberId:randomUUID()},{apiKey:randomUUID(),apiSecret:randomUUID()});
 assert.equal(calls,1);
 assert.equal((await stores[1].requestMetrics()).cooling,true);
 assert.equal(await stores[1].admitRequest('emergency',0),false);
});

test("TESTNET retirement isolates history, confirms manual closure and rejects ambiguous attribution",async t=>{
 const {createTestnetService}=await import('../src/testnet/service.ts');
 const {futuresValid}=await import('../src/derivatives/api/validation.ts');
 const db=await admin("ta_paper"),pool=createTestnetPool(process.env),store=createPostgresTestnetStore(pool,process.env);
 const scope={tenantId:randomUUID(),memberId:randomUUID()};
 const env={TA_TESTNET_SECRET_KEY:randomUUID()};
 const venue=881991;
 const fills=[0,2].map(n=>({id:"r4-entry-"+n,order_id:4411,product_id:91,side:"buy",size:1,price:"101",created_at:1700000000000000+n}));
 const exit={id:'r4-exit',order_id:4412,product_id:91,side:'sell',size:2,price:'99',created_at:1700000000000003};
 let mixed=false,open=false,requests=0;
 const transport=async(url,init)=>{
  assert.equal(init.method,'GET');requests++;
  const p=url.pathname;
  const result=p.endsWith('balances')?[{user_id:venue,asset_symbol:'USD',balance:'1'}]:
   p.endsWith('trading_preferences')?{user_id:venue}:p.endsWith('products')?
   [{id:91,symbol:'BTCUSD',contract_type:'perpetual_futures',state:'live',tick_size:'0.5',contract_value:'0.001',settling_asset:{symbol:'USD'}}]:
   p.endsWith('/orders/4412')?{id:4412,product_id:91,reduce_only:true,state:'closed',side:'sell',size:2,unfilled_size:0}:
   p.endsWith('fills')?[...fills,exit,...(mixed?[{...exit,id:'unrelated',order_id:9921,created_at:1700000000000001}]:[])]:
   p.endsWith('margined')&&open?[{product_id:91,size:1}]:[];
  return Response.json({success:true,result,meta:{after:null}});
 };
 const service=createTestnetService(env,store,transport);
 t.after(async()=>{service.close();await store.close();await db.end();});
 // Isolate the previous throttle test's deliberately persisted provider cooldown.
 await db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
 assert.equal((await service.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()})).state,'connected');
 const make=async()=> (await service.command(scope,{action:'create',instrumentId:'91',strategyId:'TA-001.futures@1',frame:'5m',
  positionSize:'1',maxPositionSize:'2',maxDailyLoss:'10',stopLossPct:'1',takeProfitPct:'2'})).bot;
 const bot=await make(),unused=await make(),unused2=await make();
 const base={id:bot.id,revision:'1',generation:'1'};
 const fence=work=>work();
 const call=(action,payload,key=randomUUID())=>service.retirement.apply(scope,action,payload,key,fence);
 const wait=()=>new Promise(resolve=>setTimeout(resolve,1100));
 const client=randomUUID().replaceAll('-','');
 await db.query(`insert into ta_testnet.intent(client_id,bot_id,tenant_id,member_id,instrument_id,terms,reservation,state,venue_order_id)
   values($1,$2,$3,$4,'91','{"product":"91","size":2,"side":"buy","action":"open"}','2','observed_filled','4411')`,[client,bot.id,scope.tenantId,scope.memberId]);
 for(const f of fills)await store.recordFill(f.id,client,bot.id,f);
 const input={...base,orderId:'4412'};
 await assert.rejects(service.retirement.apply({...scope,memberId:randomUUID()},'preview',input,randomUUID(),fence),/unavailable/);
 await assert.rejects(call('preview',{...input,generation:'2'}),/account changed/);
 await assert.rejects(call('delete',{...base,confirmation:'delete'}),/inventory mismatch/);
 await assert.rejects(store.retire(scope,bot.id,'1','1','manual_close',{}),/invalid retirement evidence/);
 await assert.rejects(call('archive',{...base,confirmation:'archive'}),/inventory mismatch/);
 mixed=true;
 await assert.rejects(call('preview',input),/intervening fills/);
 mixed=false;
 await wait();
 const preview=await call('preview',input);
 assert.ok(futuresValid('TestnetReconciliationPreview',preview));
 const confirm={...input,confirmation:'manual_close',disposition:'manual_close',token:preview.token,expiresAt:preview.expiresAt};
 await assert.rejects(call('confirm',{...confirm,token:'a'.repeat(64)}),/expired or changed/);
 const key=randomUUID(),reply=await call('confirm',confirm,key);
 assert.ok(futuresValid('TestnetRetirementReceipt',reply));
 const count=requests;
 assert.deepEqual(await call('confirm',confirm,key),reply);
 assert.equal(requests,count);
 await assert.rejects(call('archive',{...base,confirmation:'archive'},key),TestnetCommandConflict);
 assert.equal((await store.botEvidence(await store.getBot(scope,bot.id))).fills.length,2);
 await assert.rejects(service.command(scope,{action:'start',id:bot.id,revision:'1'}),/Restart prohibited/);
 await wait();
 await call('archive',{...base,confirmation:'archive'});
 const archived=await service.retirement.list(scope,'archived');
 assert.ok(futuresValid('TestnetLifecycle',archived));
 assert.equal(archived.items[0].disposition,'manual_close');
 assert.equal((await service.board(scope)).items.some(b=>b.id===bot.id),false);
 await assert.rejects(pool.query("update ta_testnet.bot set state='running' where id=$1",[bot.id]),/retired bot/);
 open=true;
 await assert.rejects(call('delete',{...base,id:unused.id,confirmation:'delete'}),/flat TESTNET/);
 open=false;
 await call('delete',{...base,id:unused.id,confirmation:'delete'});
 assert.equal(await store.getBot(scope,unused.id),null);
 assert.equal((await store.listActivity(unused.id,10)).at(-1).event,'owner_delete');
 await wait();
 const race=await Promise.allSettled(['archive','delete'].map(action=>call(action,{...base,id:unused2.id,confirmation:action})));
 assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
 assert.equal((await db.query("select from ta_testnet.retirement where bot_id=$1",[unused2.id])).rowCount,1);
 await wait();
 assert.equal((await db.query("select has_table_privilege('ta_paper_operator','ta.retirement_attestation','INSERT') ok")).rows[0].ok,false);
 const disputed=await make(),other=randomUUID().replaceAll('-','');
 await db.query(`insert into ta_testnet.intent(client_id,bot_id,tenant_id,member_id,instrument_id,terms,reservation,state,venue_order_id)
   values($1,$2,$3,$4,'91','{"product":"91","size":1,"side":"buy","action":"open"}','1','observed_filled','7788')`,[other,disputed.id,scope.tenantId,scope.memberId]);
 await store.recordFill('ambiguous',other,disputed.id,{...fills[0],id:'ambiguous',order_id:7788});
 const quarantine={...base,id:disputed.id};
 await assert.rejects(call('preview',quarantine),/inventory mismatch/);
 await db.query('insert into ta_testnet.retirement_admin values ($1,$2)',[scope.tenantId,scope.memberId]);
 const q=await call('preview',quarantine);
 assert.equal(q.disposition,'quarantine');
 await call('confirm',{...quarantine,token:q.token,expiresAt:q.expiresAt,disposition:q.disposition,confirmation:q.disposition});
 await db.query('delete from ta_testnet.retirement_admin where tenant_id=$1 and member_id=$2',[scope.tenantId,scope.memberId]);
 await wait();
 await call('archive',{...quarantine,confirmation:'archive'});
 assert.equal((await service.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()})).state,'connected');
 assert.equal(await store.instrumentBlocked(scope,'91','BTCUSD'),true);
 await assert.rejects(make(),/quarantined/);
});

test("emergency retirement requires durable reconciliation and never restores execution",async t=>{
 const {createTestnetService}=await import('../src/testnet/service.ts');
 const db=await admin("ta_paper"),pool=createTestnetPool(process.env),store=createPostgresTestnetStore(pool,process.env);
 const scope={tenantId:randomUUID(),memberId:randomUUID()};
 const venue=parseInt(randomUUID().slice(0,8),16);
 const entry={id:randomUUID(),order_id:874411,product_id:91,side:'sell',size:20,price:'101',created_at:1700000000000000};
 const exit={...entry,id:randomUUID(),order_id:874412,side:'buy',created_at:1700000000000003};
 let offset=0,externalClient;
 const transport=async(url,init)=>{
  assert.equal(init.method,'GET');
  const p=url.pathname;
  const result=p.endsWith('balances')?[{user_id:venue,asset_symbol:'USD',balance:'1'}]:
   p.endsWith('trading_preferences')?{user_id:venue}:p.endsWith('products')?
   ['BTCUSD','NVDAXUSD'].map((symbol,i)=>({id:i?91:84,symbol,contract_type:'perpetual_futures',state:'live',tick_size:'0.5',contract_value:'0.001',settling_asset:{symbol:'USD'}})):
   p.endsWith('/client_order_id/'+externalClient)?{id:874411,client_order_id:externalClient,product_id:91,side:'sell',state:'closed',reduce_only:false,size:20,unfilled_size:0}:
   p.endsWith('/orders/874412')?{id:874412,product_id:91,reduce_only:true,state:'closed',side:'buy',size:20,unfilled_size:0}:
   p.endsWith('fills')?[entry,exit]:[];
  return Response.json({success:true,result,meta:{after:null}});
 };
 const service=createTestnetService({TA_TESTNET_SECRET_KEY:randomUUID()},store,transport,()=>Date.now()+offset);
 t.after(async()=>{service.close();await store.close();await db.end();});
 await db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
 assert.equal((await service.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()})).state,'connected');
 const call=(action,payload)=>service.retirement.apply(scope,action,payload,randomUUID(),work=>work());
 const row=async id=>(await service.retirement.list(scope,'all')).items.find(r=>r.id===id);
 const note="Bot orders reconciled. No residual account position observed for this instrument.";
 for(const instrumentId of ['84','91']){
  const {bot:{id}}=await service.command(scope,{action:'create',instrumentId,strategyId:'TA-001.futures@1',frame:'5m',
    positionSize:'1',maxPositionSize:'20',maxDailyLoss:'10',stopLossPct:'1',takeProfitPct:'2'});
  if(instrumentId==='91'){
   const client=randomUUID().replaceAll('-','');
   await db.query(`insert into ta_testnet.intent(client_id,bot_id,tenant_id,member_id,instrument_id,terms,reservation,state,venue_order_id)
    values($1,$2,$3,$4,'91','{"product":"91","size":20,"side":"sell","action":"open"}','20','unknown','874411')`,[client,id,scope.tenantId,scope.memberId]);
   externalClient=client;
   const other={...scope,memberId:randomUUID()};
   assert.deepEqual(await store.recoveryBots(other),[]);
   assert.deepEqual(await store.recoveryBots(scope),[id]);
   const prior=await store.watermark(scope);
   const isolated=await store.watermark(other);
   offset=11000;
   await service.tickAll(async s=>s.tenantId===scope.tenantId&&s.memberId===scope.memberId);
   assert.deepEqual(await store.listUnresolvedIntents(id),[]);
   assert.notEqual(await store.watermark(scope),prior);
   assert.equal(await store.watermark(other),isolated);
   assert.equal(await store.netConfirmedLots(id),-20);
   offset=0;
   await new Promise(resolve=>setTimeout(resolve,1100));
   await service.refresh(scope);
   await new Promise(resolve=>setTimeout(resolve,1100));
  }
  await store.requestStop(scope,id);
  const bot=await store.getBot(scope,id),base={id,revision:String(bot.revision),generation:'1'};
  const archive=()=>call('archive',{...base,confirmation:'archive'});
  assert.deepEqual((await row(id)).actions,[]);
  await store.finishStop(bot,note,false);
  assert.equal((await row(id)).reason,'emergency_pending');
  await assert.rejects(archive(),/revision or state/);
  await store.appendActivity(id,scope,'emergency_reconciled',note);
  offset=16000;
  assert.deepEqual((await row(id)).actions,[]);
  offset=0;
  for(const action of ['start','resume','pause','stop'])
   await assert.rejects(service.command(scope,{action,id,revision:base.revision}),/cannot be restarted/);
  await assert.rejects(pool.query("update ta_testnet.bot set state='running' where id=$1",[id]),/emergency stop is terminal/);
  if(instrumentId==='91'){
   assert.equal((await row(id)).confirmedLots,'-20');
   assert.deepEqual((await row(id)).actions,['preview']);
   await assert.rejects(archive(),/inventory mismatch/);
   const input={...base,orderId:'874412'};
   const discovered=await call('discover',base);
   assert.deepEqual(discovered.candidates,['874412']);
   assert.deepEqual(await store.recoveryBots(scope),[]);
   assert.match(await store.watermark(scope),/^[a-f0-9]{64}$/);
   const preview=discovered;
   assert.equal(preview.disposition,'manual_close');
   await call('confirm',{...input,confirmation:'manual_close',disposition:'manual_close',token:preview.token,expiresAt:preview.expiresAt});
  }
  assert.deepEqual((await row(id)).actions,['archive']);
  await archive();
  assert.equal((await row(id)).lifecycle,'archived');
  assert.equal((await db.query('select state from ta_testnet.bot where id=$1',[id])).rows[0].state,'emergency_stopped');
  await new Promise(resolve=>setTimeout(resolve,1100));
 }
});

test("recovery skips two older quarantined bots before limiting after credential rotation",async t=>{
  const db=await admin("ta_paper"),store=createPostgresTestnetStore(createTestnetPool(process.env));
  t.after(()=>Promise.all([db.end(),store.close()]));
  const scope={tenantId:randomUUID(),memberId:randomUUID()};
  const stamp=new Date().toISOString();
  const broker={...scope,encryptedCredentials:Buffer.from("synthetic"),accountHint:"fixture",
    venueUserId:String(parseInt(randomUUID().slice(0,10),16)+1),state:"connected",lastVerifiedAt:stamp,lastError:null,
    snapshot:{state:"connected",lastVerifiedAt:stamp,instruments:[{id:"17"}],orders:[],positions:[]}};
  assert.ok(await store.upsertBroker(broker,"0"));
  const ids=[randomUUID(),randomUUID(),randomUUID()];
  for(const [index,id] of ids.entries()){
    const instrumentId=String(17+index),clientId=randomUUID().replaceAll("-","");
    await store.insertBot({...scope,id,revision:1,state:"stopped",instrumentId,symbol:["BTCUSD","ETHUSD","XRPUSD"][index],
      strategyId:"trend",frame:"5m",positionSize:"1",maxPositionSize:"1",maxDailyLoss:"1",
      stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null});
    await store.beginIntent({...scope,botId:id,clientId,instrumentId,reservation:"1",
      terms:{action:"open",product:instrumentId,side:"buy",size:1,limit:null}});
    await store.recordEvent(clientId,"unknown","unknown");
    if(index===2)continue;
    await db.query(`insert into ta_testnet.owner_resolution
      (client_id,bot_id,tenant_id,member_id,instrument_id,venue,generation,intent_digest,last_event,verified_at,operator_uid,release_sha)
      select i.client_id,i.bot_id,i.tenant_id,i.member_id,i.instrument_id,$2,1,
        sha256(convert_to((to_jsonb(i)-'created_at'-'updated_at')::text,'UTF8')),
        (select max(sequence) from ta_testnet.event where client_id=i.client_id),clock_timestamp(),1,repeat('a',40)
      from ta_testnet.intent i where client_id=$1`,[clientId,broker.venueUserId]);
  }
  assert.deepEqual(await store.recoveryBots(scope),[ids[2]]);
  const {retirement}=await import("../src/testnet/retirement.ts");
  const lifecycle=retirement(store,Date.now,Buffer.from(randomUUID()),s=>s?.lastVerifiedAt===stamp,
    async()=>({fills:[],order:null}),()=>null);
  const blocked=async(reason,generation)=>{
    const row=(await lifecycle.list(scope,"active")).items.find(item=>item.id===ids[0]);
    assert.equal(row.reason,reason);
    assert.deepEqual(row.actions,[]);
    await assert.rejects(lifecycle.apply(scope,"archive",{id:ids[0],revision:"1",generation,confirmation:"archive"},
      randomUUID(),work=>work()),{code:reason});
  };
  await blocked("pending_execution","1");
  assert.ok(await store.upsertBroker({...broker,encryptedCredentials:Buffer.from("rotated")},"1"));
  await blocked("invalid_disposition","2");
  for(const id of ids.slice(0,2))assert.ok(await store.isQuarantined(id));
  assert.deepEqual(await store.recoveryBots(scope),[ids[2]]);
  assert.deepEqual(await store.recoveryBots({...scope,memberId:randomUUID()}),[]);
});

test("DOGEUSD owner archives a valid 029 quarantine with 15 historical fills, without lifting its fences",async t=>{
 const {createTestnetService}=await import('../src/testnet/service.ts');
 const db=await admin("ta_paper"),pool=createTestnetPool(process.env),store=createPostgresTestnetStore(pool,process.env);
 const scope={tenantId:randomUUID(),memberId:randomUUID()},venue=parseInt(randomUUID().slice(0,8),16)+1;
 let orders=[],offset=0,requests=0;
 const service=createTestnetService({TA_TESTNET_SECRET_KEY:randomUUID()},store,async(url,init)=>{
  assert.equal(init.method,"GET");requests++;
  const p=url.pathname;
  const result=p.endsWith("balances")?[{user_id:venue,asset_symbol:"USD",balance:"1"}]:
   p.endsWith("trading_preferences")?{user_id:venue}:p.endsWith("products")?
   [{id:92,symbol:"DOGEUSD",contract_type:"perpetual_futures",state:"live",tick_size:"0.001",contract_value:"1",settling_asset:{symbol:"USD"}}]:
   p.endsWith("orders")?orders:[];
  return Response.json({success:true,result,meta:{after:null}});
 },()=>Date.now()+offset);
 t.after(async()=>{service.close();await store.close();await db.end();});
 await db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
 assert.equal((await service.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()})).state,"connected");
 const bot=(await service.command(scope,{action:"create",instrumentId:"92",strategyId:"TA-001.futures@1",frame:"5m",
  positionSize:"1",maxPositionSize:"15",maxDailyLoss:"10",stopLossPct:"1",takeProfitPct:"2"})).bot;
 const id=bot.id,client=randomUUID().replaceAll("-",""),unknown=randomUUID().replaceAll("-","");
 const intent=async(c,state,order)=>db.query(`insert into ta_testnet.intent(client_id,bot_id,tenant_id,member_id,instrument_id,terms,reservation,state,venue_order_id)
   values($1,$2,$3,$4,'92','{"product":"92","size":15,"side":"buy","action":"open"}','15',$5,$6)`,
   [c,id,scope.tenantId,scope.memberId,state,order]);
 await intent(client,"observed_filled","9081");
 for(let n=0;n<15;n++){
  const fill=randomUUID();
  await store.recordFill(fill,client,id,{id:fill,product_id:92,order_id:9081,side:"buy",size:1,price:"0.1"});
 }
 await intent(unknown,"unknown","9082");
 await db.query(`insert into ta_testnet.event(client_id,kind,facts) values
   ($1,'observed','{"rawState":"closed","venueId":"9082"}'),($1,'unknown','{"status":400}')`,[unknown]);
 // Seed an approved maintenance record directly to isolate the account from other suites' unresolved intents.
 await db.query(`insert into ta_testnet.owner_resolution
   (client_id,bot_id,tenant_id,member_id,instrument_id,venue,generation,intent_digest,last_event,verified_at,operator_uid,release_sha)
   select i.client_id,i.bot_id,i.tenant_id,i.member_id,i.instrument_id,$2,1,
    sha256(convert_to((to_jsonb(i)-'created_at'-'updated_at')::text,'UTF8')),
    (select max(sequence) from ta_testnet.event where client_id=i.client_id),clock_timestamp(),1,repeat('a',40)
   from ta_testnet.intent i where client_id=$1`,[unknown,String(venue)]);
 const row=async()=> (await service.retirement.list(scope,"all")).items.find(b=>b.id===id);
 const payload={id,revision:"1",generation:"1",confirmation:"archive"};
 const archive=(key=randomUUID(),actor=scope)=>service.retirement.apply(actor,"archive",payload,key,fn=>fn());
 const stored=await store.getBot(scope,id);
 const before=await store.botEvidence(stored);
 assert.equal(before.fills.length,15);
 const initial=await row();
 assert.equal(initial.lifecycle,"quarantined");
 assert.equal(initial.confirmedLots,null);
 assert.deepEqual(initial.actions,["archive"],initial.reason);
 assert.equal((await store.retirementFacts(scope,id)).admin,false);
 await assert.rejects(archive(randomUUID(),{...scope,tenantId:randomUUID()}),/unavailable/);
 await assert.rejects(archive(randomUUID(),{...scope,memberId:randomUUID()}),/unavailable/);
 offset=16000;
 assert.equal((await row()).reason,"refresh_required");
 assert.deepEqual((await row()).actions,[]);
 offset=0;
 orders=[{id:9000,product_id:84,side:"sell",size:1,state:"open"}];
 await assert.rejects(archive(),{code:"outstanding_orders"});
 assert.equal((await row()).reason,"outstanding_orders");
 orders=[];
 await new Promise(resolve=>setTimeout(resolve,1100));
 const key=randomUUID(),receipt=await archive(key),count=requests;
 assert.deepEqual(await archive(key),receipt);
 assert.equal(requests,count);
 assert.equal((await row()).lifecycle,"archived");
 assert.equal((await row()).quarantined,true);
 assert.equal((await service.retirement.list(scope,"active")).items.length,0);
 assert.deepEqual(await store.botEvidence(stored),before);
 assert.equal((await db.query("select from ta_testnet.valid_owner_resolution where client_id=$1",[unknown])).rowCount,1);
 assert.equal((await db.query("select from ta_testnet.activity where bot_id=$1 and event='owner_archive'",[id])).rowCount,1);
 assert.equal(await store.instrumentBlocked(scope,"92","DOGEUSD"),true);
 await assert.rejects(pool.query("update ta_testnet.bot set state='running' where id=$1",[id]),/quarantined|retired/);
});

test("BTCUSD legacy margin rejection recovery retains the first short, rejects ambiguous evidence and never resubmits",async t=>{
 const {createTestnetService}=await import('../src/testnet/service.ts');
 const db=await admin("ta_paper"),store=createPostgresTestnetStore(createTestnetPool(process.env),process.env);
 const scope={tenantId:randomUUID(),memberId:randomUUID()},venue=parseInt(randomUUID().slice(0,8),16)+1;
 let lookupCode="invalid_api_key",writes=0;
 const service=createTestnetService({TA_TESTNET_SECRET_KEY:randomUUID()},store,async(url,init)=>{
  if(init.method!=="GET"){writes++;throw Error("unexpected write");}
  const p=url.pathname;
  if(p.includes("/client_order_id/"))return Response.json({success:false,error:{code:lookupCode}},{status:400});
  const result=p.endsWith("balances")?[{user_id:venue,asset_symbol:"USD",balance:"87"}]:
   p.endsWith("trading_preferences")?{user_id:venue}:p.endsWith("products")?
   [{id:84,symbol:"BTCUSD",contract_type:"perpetual_futures",state:"live",tick_size:"0.5",contract_value:"0.001",settling_asset:{symbol:"USD"}}]:
   p.endsWith("margined")?[{product_id:84,size:-10}]:[];
  return Response.json({success:true,result,meta:{after:null}});
 });
 t.after(async()=>{service.close();await store.close();await db.end();});
 await db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
 assert.equal((await service.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()})).state,"connected");
 const bot=(await service.command(scope,{action:"create",instrumentId:"84",strategyId:"TA-002.futures@1",frame:"5m",
  positionSize:"10",maxPositionSize:"100",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"4"})).bot;
 const id=bot.id;
 const stored=await store.getBot(scope,id);
 const intent=async(extra={})=>{
   const clientId=randomUUID().replaceAll("-","");
   await store.beginIntent({...scope,clientId,botId:id,instrumentId:"84",reservation:"10",
    terms:{product:"84",side:"sell",size:10,action:"open",limit:null,...extra}});
   return clientId;
 };
 const first=await intent(),fid=randomUUID();
 await store.recordFill(fid,first,id,{id:fid,order_id:501,product_id:84,side:"sell",size:10,price:"48052.5"});
 await store.recordEvent(first,"observed","observed_filled",{},'501');
 const second=await intent(),denial={status:400,code:"insufficient_margin"};
 await store.recordEvent(second,"unknown","unknown",denial);
 await store.recordEvent(second,"unknown","unknown",{status:400});
 await store.updateBot({...stored,state:"running",lastError:"Order submission uncertain/rejected (insufficient_margin); reconciliation required."});
 const life=async()=> (await service.retirement.list(scope,"all")).items.find(b=>b.id===id);
 assert.equal((await life()).confirmedLots,null);
 assert.equal(await store.legacyMarginRejection({...stored,tenantId:randomUUID()},second),null);
 const allowed=s=>s.tenantId===scope.tenantId&&s.memberId===scope.memberId;
 // Limit simulated restarts to the enrolled fixture account.
 const list=store.listAllConnectedScopes;
 store.listAllConnectedScopes=async()=> (await list.call(store)).filter(allowed);
 await service.reconcileOnStartup(allowed);
 assert.equal((await store.listUnresolvedIntents(id)).length,1);
 lookupCode="order_not_found";
 await service.reconcileOnStartup(allowed);
 await service.reconcileOnStartup(allowed);
 assert.equal((await store.listUnresolvedIntents(id)).length,0);
 assert.equal((await life()).confirmedLots,"-10");
 assert.equal((await store.botEvidence(stored)).fills.length,1);
 assert.equal((await store.listActivity(id)).filter(a=>a.event==="margin_rejection_verified").length,1);
 assert.equal((await store.getBot(scope,id)).state,"paused");
 assert.match((await store.getBot(scope,id)).lastError,/Entry rejected/);
 assert.equal(writes,0);
 const close=Math.ceil(Date.now()/1000)+300;
 const third=await intent({candleClose:close});
 await store.recordMarginRejection(stored,third,false);
 assert.equal(await store.entryRecorded(stored,close),true);
 assert.equal(await store.entryRecorded(stored,close+300),false);
 assert.equal((await life()).confirmedLots,"-10");
 assert.deepEqual(await store.recoveryBots(scope),[]);
 const uncertain=await intent();
 await store.recordEvent(uncertain,"unknown","unknown",{reason:"transport_error"});
 await store.recordEvent(uncertain,"unknown","unknown",{status:400});
 assert.equal(await store.legacyMarginRejection(stored,uncertain),null);
 const contrary=await intent();
 await store.recordEvent(contrary,"unknown","unknown",denial);
 await store.recordEvent(contrary,"observed","observed_working",{},"503");
 await store.recordEvent(contrary,"unknown","unknown",{status:400});
 assert.equal(await store.legacyMarginRejection(stored,contrary),null);
});

test("confirmed daily-loss journal preserves scoped immutable receipts and atomically fences UTC entry admission",async t=>{
  const store=createPostgresTestnetStore(createTestnetPool(process.env));
  const rival=createPostgresTestnetStore(createTestnetPool(process.env));
  t.after(()=>Promise.all([store.close(),rival.close()]));
  const scope={tenantId:randomUUID(),memberId:randomUUID()};
  const venueUserId="9812345";
  assert.equal(await store.upsertBroker({...scope,encryptedCredentials:Buffer.from("synthetic"),accountHint:"fixture",
    venueUserId,generation:"0",state:"connected",lastVerifiedAt:null,lastError:null,snapshot:null},"0"),true);
  const account=await store.getBroker(scope);
  const bot={...scope,id:randomUUID(),revision:1,state:"running",instrumentId:"17",symbol:"BTCUSD",
    strategyId:"trend",frame:"5m",positionSize:"1",maxPositionSize:"1",maxDailyLoss:"1",
    stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null};
  await store.insertBot(bot);
  const today=new Date().toISOString().slice(0,10);
  const yesterday=new Date(Date.now()-86400000).toISOString().slice(0,10);
  const make=(action="open")=>({...scope,botId:bot.id,clientId:randomUUID().replaceAll("-",""),instrumentId:"17",
    terms:{action,product:"17",side:action==="open"?"buy":"sell",size:1,limit:null,riskBasis:{
      venueUserId,generation:account.generation,admittedAt:Date.now(),currency:"USD",multiplier:"0.5",flatGenesis:action==="open"}},
    reservation:"1"});
  const first=make();
  await store.withLock(scope,"17",async()=>{
    await assert.rejects(store.beginExecutionIntent(first,account.generation,today),TestnetBusyError);
    assert.equal(await store.beginDailyRiskEvaluation(bot,yesterday),"pending");
    assert.equal(await store.completeDailyRiskEvaluation(bot,yesterday,false),true);
    await assert.rejects(store.beginExecutionIntent(first,account.generation,yesterday),TestnetBusyError);
    assert.equal(await store.beginDailyRiskEvaluation(bot,today),"pending");
    assert.equal(await store.completeDailyRiskEvaluation(bot,today,false),true);
    await assert.rejects(store.beginExecutionIntent({...first,terms:{...first.terms,riskBasis:{...first.terms.riskBasis,venueUserId:"999"}}},account.generation,today),TestnetBusyError);
    await store.beginExecutionIntent(first,account.generation,today);
    const product={id:"17",contract_type:"perpetual_futures",notional_type:"vanilla",contract_value:"0.5",
      quoting_asset:{symbol:"USD"},settling_asset:{symbol:"USD"},underlying_asset:{symbol:"BTC"},contract_unit_currency:"BTC"};
    const fill={id:randomUUID(),order_id:"123",product_id:"17",side:"buy",size:"1",price:"100",
      created_at:String(Date.now()*1000),product,settling_asset_symbol:"USD",meta_data:{total_commission_in_settling_asset:"0.01"}};
    await store.recordFill(fill.id,first.clientId,bot.id,fill);
    await store.recordFill(fill.id,first.clientId,bot.id,fill);
    await store.recordEvent(first.clientId,"observed","observed_filled",{venueId:"123",rawState:"closed",remaining:0,riskVenueUserId:venueUserId},"123");
    const journal=await rival.dailyLossJournal(bot);
    assert.equal(journal.intents.length,1);
    assert.deepEqual(journal.intents[0].submitting.riskBasis,first.terms.riskBasis);
    assert.deepEqual(journal.fills,[{venueId:fill.id,clientId:first.clientId,facts:fill}]);
    assert.deepEqual(await rival.dailyLossJournal({...bot,id:randomUUID()}),{intents:[],fills:[]});
    // A wrong tenant must never read the correct bot's evidence.
    await assert.rejects(rival.dailyLossJournal({...bot,tenantId:randomUUID()}),/daily_loss_evidence_unavailable/);
    const {evaluateDailyLoss,replayProtectiveLosses}=await import("../src/testnet/dailyLoss.ts");
    const result=evaluateDailyLoss({journal,product:"17",venueUserId,terms:{currency:"USD",multiplier:"0.5"},
      currentSize:1,entryPrice:"100",mark:"98",maxLoss:"1",now:Date.now(),micros:Number});
    assert.equal(result.breached,true);
    assert.equal(await store.beginDailyRiskEvaluation(bot,today),"pending");
    assert.equal(await store.completeDailyRiskEvaluation(bot,today,true),true);
    await assert.rejects(store.beginExecutionIntent(make(),account.generation,today),TestnetBusyError);
    const candleExit=make("close");
    candleExit.terms.candleClose=Math.floor(Date.now()/1000);
    await assert.rejects(store.beginExecutionIntent(candleExit,account.generation,today),TestnetBusyError);
    // Same verified authority permits protective reduction despite the entry halt.
    const close=make("close");
    close.terms.riskBasis.protectiveObservation={observedAt:close.terms.riskBasis.admittedAt,
      positionSize:"1",entryPrice:"100",mark:"98",maxLoss:"1"};
    await store.beginExecutionIntent(close,account.generation);
    assert.equal(await rival.entryRecorded(bot,candleExit.terms.candleClose-1,true),true);
    assert.equal(await rival.entryRecorded({...bot,memberId:randomUUID()},candleExit.terms.candleClose-1,true),false);
    const favorable={...fill,id:randomUUID(),order_id:"124",side:"sell",price:"101",created_at:String(Date.now()*1000)};
    await store.recordFill(favorable.id,close.clientId,bot.id,favorable);
    await store.recordEvent(close.clientId,"observed","observed_filled",{venueId:"124",rawState:"closed",remaining:0,riskVenueUserId:venueUserId},"124");
    // Independent pool sees the durable observation even after favorable
    // terminal reconciliation; the ordinary current loss is below cap.
    const restartedJournal=await rival.dailyLossJournal(bot);
    assert.deepEqual(restartedJournal.intents[1].submitting.riskBasis.protectiveObservation,
      close.terms.riskBasis.protectiveObservation);
    const input={journal:restartedJournal,product:"17",venueUserId,terms:{currency:"USD",multiplier:"0.5"},
      currentSize:0,entryPrice:null,mark:null,maxLoss:"1",now:Date.now(),micros:Number};
    assert.equal(evaluateDailyLoss(input).breached,false);
    assert.deepEqual(replayProtectiveLosses(input),{breached:true,unavailable:false});
  },venueUserId);
});

test("local not-dispatched receipt is scoped, atomic, terminal and preserves the candle cursor",async t=>{
 const store=createPostgresTestnetStore(createTestnetPool(process.env));
 const rival=createPostgresTestnetStore(createTestnetPool(process.env));
 t.after(()=>Promise.all([store.close(),rival.close()]));
 const scope={tenantId:randomUUID(),memberId:randomUUID()};
 const bot={...scope,id:randomUUID(),revision:1,state:"stopped",instrumentId:"17",symbol:"BTCUSD",
   strategyId:"grid.futures@1",frame:"5m",positionSize:"1",maxPositionSize:"3",maxDailyLoss:"100",
   stopLossPct:"5",takeProfitPct:"5",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null};
 await store.insertBot(bot);
 const candleClose=1800000000;
 const candidate=action=>({...scope,botId:bot.id,instrumentId:"17",clientId:randomUUID().replaceAll("-",""),
   terms:{action,product:"17",side:action==="open"?"buy":"sell",size:1,limit:null,candleClose},reservation:"1"});
 for(const action of ["open","close"]){
  const i=candidate(action);
  await store.beginIntent(i);
  await assert.rejects(store.recordNotDispatched(bot,i.clientId,"expired_before_dispatch"),TestnetBusyError);
  await store.withLock(scope,"17",async()=>{
   await assert.rejects(store.recordNotDispatched({...bot,memberId:randomUUID()},i.clientId,"expired_before_dispatch"),TestnetBusyError);
   await store.recordNotDispatched(bot,i.clientId,"expired_before_dispatch");
   await assert.rejects(store.recordNotDispatched(bot,i.clientId,"expired_before_dispatch"),TestnetBusyError);
  });
  assert.equal((await rival.listUnresolvedIntents(bot.id)).length,0);
  const journal=await rival.dailyLossJournal(bot),record=journal.intents.find(x=>x.clientId===i.clientId);
  assert.equal(record.state,"not_dispatched");assert.equal(record.venueOrderId,null);
  assert.deepEqual(record.observed,{localOutcome:"not_dispatched",reason:"expired_before_dispatch"});
  assert.deepEqual(journal.fills,[]);
  assert.equal(await rival.entryRecorded(bot,candleClose,true),true);
  assert.equal(await rival.entryRecorded(bot,candleClose+300,true),false);
  assert.deepEqual(await rival.recoveryBots(scope),[]);
  await assert.rejects(rival.recordEvent(i.clientId,"unknown","unknown",{reason:"transport_error"}),TestnetBusyError);
  await assert.rejects(rival.recordFill(randomUUID(),i.clientId,bot.id,{size:"1"}),/local non-dispatch has no fills/);
 }
 const ambiguous=candidate("open");await store.beginIntent(ambiguous);
 await store.recordEvent(ambiguous.clientId,"unknown","unknown",{reason:"transport_error"});
 await store.withLock(scope,"17",async()=>assert.rejects(store.recordNotDispatched(bot,ambiguous.clientId,"expired_before_dispatch"),TestnetBusyError));
 assert.equal((await rival.listUnresolvedIntents(bot.id))[0].state,"unknown");
});

test("explicit lifecycle admission atomically rejects stale broker evidence and closed release gate",async t=>{
  const adminDb=await admin("ta_paper"),store=createPostgresTestnetStore(createTestnetPool(process.env));
  t.after(()=>Promise.all([store.close(),adminDb.end()]));
  const scope={tenantId:randomUUID(),memberId:randomUUID()};
  const observedAt="2026-12-30T12:00:00.000Z",venueUserId="7179913",target="e".repeat(40);
  const broker={...scope,encryptedCredentials:Buffer.from("fixture"),accountHint:"fixture",venueUserId,generation:"0",
    state:"connected",lastVerifiedAt:observedAt,lastError:null,snapshot:null};
  assert.equal(await store.upsertBroker(broker,"0"),true);
  const original=await store.getBroker(scope);
  const bot={...scope,id:randomUUID(),revision:1,state:"stopped",instrumentId:"17",symbol:"BTCUSD",
    strategyId:"trend",frame:"5m",positionSize:"1",maxPositionSize:"1",maxDailyLoss:"1",
    stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null};
  await store.insertBot(bot);
  const next={...bot,state:"running",revision:2};
  const proof={generation:original.generation,venueUserId,observedAt};
  assert.equal(await store.updateBot(next,1,{...proof,generation:"999"}),false);
  assert.equal(await store.updateBot(next,1,{...proof,observedAt:"2026-12-30T11:59:00.000Z"}),false);
  assert.equal(await store.updateBot(next,1,{...proof,venueUserId:"7179914"}),false);
  assert.equal(await store.updateBot({...next,tenantId:randomUUID()},1,proof),false);
  try{
    await adminDb.query("begin");
    await adminDb.query("update ta_testnet.release_admission set attempt_sha=$1,requested_at=now() where singleton",[target]);
    const pending=store.updateBot(next,1,proof);
    await adminDb.query("commit");
    assert.equal(await pending,false);
    assert.equal((await store.getBot(scope,bot.id)).state,"stopped");
  }finally{
    await adminDb.query("rollback").catch(()=>{});
    await adminDb.query("update ta_testnet.release_admission set attempt_sha=null,requested_at=null where singleton and attempt_sha=$1",[target]);
  }
  assert.equal(await store.updateBot(next,1,proof),true);
  assert.equal(await store.updateBot(next,1,proof),false);
  assert.equal((await store.getBot(scope,bot.id)).state,"running");
});
