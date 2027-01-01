import {verifyQuarantine} from './verify-quarantine.mjs';
import {spawnSync} from 'node:child_process';
// Disposable cluster only. Run via integration/gcp.sh.
import {bootstrap} from './bootstrap.mjs';
import {admin,migrate,migrations,modes} from '../../db/scripts/admin.mjs';
import {startRuntime} from '../../dist/runtime/api.js';
import {runWorker} from '../../dist/runtime/worker.js';
import {parseEnv} from 'node:util';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {request} from 'node:http';
const path=process.argv[2];
const db=await admin('postgres');
await db.query('create table public.existing(id integer)');
await assert.rejects(bootstrap(path),/not fresh/);
await db.query('drop table public.existing');
await db.end();
const previous=process.env.TA_PRE_CD_FIXTURE;
const prior43=process.env.TA_PRE_CD_SCHEMA_43==='1';
assert.ok(!prior43||previous,"Explicit schema-43 fixture required");
if(previous||process.env.TA_029_FIXTURE){
 const prior=await import((previous||process.env.TA_029_FIXTURE)+'/deploy/gcp/bootstrap.mjs');
 await prior.bootstrap(path);
}else await bootstrap(path);
await assert.rejects(bootstrap(path),/not fresh/);
if(prior43){
 for(const mode of modes){
  const check=await admin('ta_'+mode.toLowerCase());
  try{assert.equal((await check.query('select max(version) v from b03_admin.migrations')).rows[0].v,43);}
  finally{await check.end();}
 }
}
if(process.env.TA_029_FIXTURE){
 const check=await admin('ta_paper');
 assert.equal((await check.query('select max(version) v from b03_admin.migrations')).rows[0].v,29);
 await check.end();
}
for(const mode of modes){

 const conn=await admin('ta_'+mode.toLowerCase());
 await conn.query("insert into ta.provider values ('fixture','1') on conflict do nothing");
 await conn.query("insert into ta.onboarding_policy values($1,true,clock_timestamp()+interval '1 hour',2,'synthetic-paper-v1')",['https://auth.solutioneers.in']);
 await conn.end();
}
const env={...parseEnv(readFileSync('deploy/gcp/runtime.env.example','utf8')),...parseEnv(readFileSync(path,'utf8')),B03_PORT:process.env.B03_PORT,PORT:'35172',TA_OIDC_CLIENT_ID:'test'};
assert(!env.B03_ADMIN_PASSWORD);
env.TA_TESTNET_ARMED='1';env.TA_TESTNET_SECRET_KEY='disposable-qualification-only-'+crypto.randomUUID();
// No enrolled venue accounts exist. Armed startup must not contact an exchange.
globalThis.fetch=async()=>{throw Error('Unexpected exchange transport');};
const {maintenance}=await import('./maintenance.mjs');

await assert.rejects(maintenance({...env,TA_TESTNET_ARMED:'0'}),/PROFILE_INVALID/);
// Exercise the pre-CD cache immediately after enrollment, without sleeps.
const {identityDirectory}=await import('../../dist/runtime/directory.js');
const directory=identityDirectory({...env,...parseEnv(readFileSync(path+'.onboarding','utf8'))});
const {tenantId,memberId}=await directory.enroll(env.TA_OIDC_ISSUER,'maintenance-fixture');
await directory.close();
const scope={tenantId,memberId};
const root=process.cwd();
const {createTestnetPool,createPostgresTestnetStore}=await import((previous||root)+'/dist/testnet/store.js');
const store=createPostgresTestnetStore(createTestnetPool(env));
const {createTestnetService}=await import((previous||root)+'/dist/testnet/service.js');
const deny=globalThis.fetch;
const product={id:'84',symbol:'BTCUSD',contract_type:'perpetual_futures',state:'live',tick_size:'0.5',
 contract_value:'0.001',settling_asset:{symbol:'USD'},quoting_asset:{symbol:'USD'},underlying_asset:{symbol:'BTC'},
 notional_type:'vanilla',contract_unit_currency:'BTC'};
let venueFill;
const reads=[];
let paginate=false,nonflat=false;
globalThis.fetch=async(url,options)=>{
 assert.equal(options.method,'GET');
 const p=new URL(url).pathname;
 reads.push(p);
 if(paginate&&['/v2/orders','/v2/fills'].includes(p)){
  if(!new URL(url).searchParams.has('after'))return Response.json({success:true,result:[],meta:{after:'opaque+/='}});
  assert.equal(new URL(url).searchParams.get('after'),'opaque+/=');
 }
 const result=p.endsWith('balances')?[{user_id:834110,asset_symbol:'USD',balance:'1'}]:
  p.endsWith('trading_preferences')?{user_id:834110}:p.endsWith('/margined')&&nonflat?
  [{product_id:84,size:'1',entry_price:'95000',mark_price:'94900',margin:'1',unrealized_pnl:'-0.1'}]:
  p.endsWith('products')?
  [product]:p.endsWith('/fills')&&venueFill?[venueFill]:[];
 return Response.json({success:true,result,meta:{after:null}});
};
const service=createTestnetService(env,store,globalThis.fetch);
try{
 assert.equal((await service.enroll(scope,{apiKey:crypto.randomUUID(),apiSecret:crypto.randomUUID()})).state,'connected');
 reads.length=0;
 if(previous){
  assert.equal(typeof service.maintenanceSnapshot,prior43?'function':'undefined');
  if(store.admitRequest){
   await service.refresh(scope);
   assert.equal(reads.length,0);
  }else{
   // Reproduce the persisted pre-028 failure before running the staged reader.
   paginate=true;
   assert.equal((await service.refresh(scope)).state,'error');
   assert.equal((await store.getBroker(scope)).state,'error');
   reads.length=0;
  }
  process.chdir(previous);
 }
 paginate=true;
 const probe=await import('./maintenance.mjs?preflight');
 await probe.maintenance(env);
 for(const p of ['/v2/orders','/v2/fills'])assert.equal(reads.filter(r=>r===p).length,2);
 assert.ok(reads.includes('/v2/orders')&&reads.includes('/v2/positions/margined'));
 await verifyQuarantine(env,scope,probe,async()=>{
  process.chdir(root);
  for(const mode of modes)await migrate(mode,await migrations());
 });
 if(prior43){
  const expected=(await migrations()).length;
  assert.equal(expected,44);
  for(const mode of modes){
   const check=await admin('ta_'+mode.toLowerCase());
   try{assert.equal((await check.query('select max(version) v from b03_admin.migrations')).rows[0].v,expected);}
   finally{await check.end();}
  }
 }
 reads.length=0;
 await maintenance(env);
 for(const p of ['/v2/orders','/v2/fills'])assert.equal(reads.filter(r=>r===p).length,2);
 assert.ok(reads.includes('/v2/orders')&&reads.includes('/v2/positions/margined'));
 // Validate the gate-aware maintenance path on a disposable broker fixture.
 // Running-but-flat remains running; a nonflat account is deferred without
 // poisoning an otherwise valid connected snapshot or pausing its bot.
 const drainDb=await admin('ta_paper'),drainBot=crypto.randomUUID(),drainSha='d'.repeat(40);
 const drainClient=crypto.randomUUID().replaceAll('-','');
 const state=async()=>(await drainDb.query("select state from ta_testnet.bot where id=$1",[drainBot])).rows[0]?.state;
 try{
  await drainDb.query(`insert into ta_testnet.bot(id,tenant_id,member_id,revision,state,instrument_id,symbol,strategy_id,
    frame,position_size,max_position_size,max_daily_loss,stop_loss_pct,take_profit_pct,leverage)
    values($1,$2,$3,1,'running','777','TESTUSD','TA-001.futures@1','5m','1','2','100','2','4','1')`,
    [drainBot,scope.tenantId,scope.memberId]);
  await assert.rejects(maintenance(env),/RUNNING_BOTS/);
  await drainDb.query("update ta_testnet.release_admission set attempt_sha=$1,requested_at=now() where singleton",[drainSha]);
  await assert.rejects(maintenance(env,null,'0'.repeat(40)),/STATE_CHANGED/);
  await new Promise(resolve=>setTimeout(resolve,1100));
  await maintenance(env,null,drainSha);
  assert.equal(await state(),'running');
  await drainDb.query(`insert into ta_testnet.intent(client_id,bot_id,tenant_id,member_id,instrument_id,terms,reservation,state)
    values($1,$2,$3,$4,'777','{"action":"open","product":"777","side":"buy","size":1,"limit":null}','1','unknown')`,
    [drainClient,drainBot,scope.tenantId,scope.memberId]);
  await new Promise(resolve=>setTimeout(resolve,1100));reads.length=0;
  await assert.rejects(maintenance(env,null,drainSha),/UNRESOLVED_INTENT/);
  assert.equal(await state(),'running');
  assert.deepEqual(reads,[]); // unresolved pre-fence intent blocks before any provider snapshot
  await drainDb.query("update ta_testnet.intent set state='observed_canceled' where client_id=$1",[drainClient]);
  nonflat=true;
  await new Promise(resolve=>setTimeout(resolve,1100));
  await assert.rejects(maintenance(env,null,drainSha),/FLATNESS_UNVERIFIED/);
  assert.equal(await state(),'running');
  const {rows:[snapshot]}=await drainDb.query("select state,snapshot from ta_testnet.broker_account where tenant_id=$1 and member_id=$2",[scope.tenantId,scope.memberId]);
  assert.equal(snapshot.state,'connected');assert.equal(snapshot.snapshot.positions[0].size,'1');
  const handover=()=>maintenance(env,null,drainSha,true);
  await new Promise(resolve=>setTimeout(resolve,1100));
  await assert.rejects(handover(),/EXPOSURE_UNVERIFIED/);
  const openBot=crypto.randomUUID(),client=crypto.randomUUID().replaceAll('-','');
  const generation=(await store.getBroker(scope)).generation;
  const terms={action:'open',product:'84',side:'buy',size:1,limit:null,riskBasis:{
   currency:'USD',multiplier:'0.001',venueUserId:'834110',generation,admittedAt:Date.now()-2000,flatGenesis:true}};
  venueFill={id:'800',order_id:'801',product_id:'84',side:'buy',size:'1',price:'95000',
    created_at:String((Date.now()-500)*1000),product,settling_asset_symbol:'USD',meta_data:{total_commission_in_settling_asset:'0.01'}};
  await drainDb.query(`insert into ta_testnet.bot(id,tenant_id,member_id,revision,state,instrument_id,symbol,strategy_id,
    frame,position_size,max_position_size,max_daily_loss,stop_loss_pct,take_profit_pct,leverage)
    values($1,$2,$3,1,'running','84','BTCUSD','TA-001.futures@1','5m','1','2','100','2','4','1')`,
    [openBot,scope.tenantId,scope.memberId]);
  await drainDb.query(`insert into ta_testnet.intent(client_id,bot_id,tenant_id,member_id,instrument_id,terms,reservation,state,venue_order_id)
    values($1,$2,$3,$4,'84',$5,'1','observed_filled','801')`,[client,openBot,scope.tenantId,scope.memberId,terms]);
  await drainDb.query(`insert into ta_testnet.event(client_id,kind,facts) values ($1,'submitting',$2),($1,'observed',$3)`,
    [client,terms,{venueId:'801',riskVenueUserId:'834110',remaining:'0',rawState:'closed'}]);
  await drainDb.query(`insert into ta_testnet.fill(venue_id,client_id,bot_id,facts) values('800',$1,$2,$3)`,[client,openBot,venueFill]);
  // An additional stopped, unarchived configuration with no inventory
  // is not the verified running owner, even on the same instrument.
  const inactiveBot=crypto.randomUUID();
  await drainDb.query(`insert into ta_testnet.bot(id,tenant_id,member_id,revision,state,instrument_id,symbol,strategy_id,
    frame,position_size,max_position_size,max_daily_loss,stop_loss_pct,take_profit_pct,leverage)
    values($1,$2,$3,1,'stopped','84','BTCUSD','TA-001.futures@1','5m','1','2','100','2','4','1')`,
    [inactiveBot,scope.tenantId,scope.memberId]);
  await new Promise(resolve=>setTimeout(resolve,1100));
  await handover();
  const staged=await import('../../dist/testnet/service.js');
  const storage=await import('../../dist/testnet/store.js');
  const active=storage.createPostgresTestnetStore(storage.createTestnetPool(env));
  const running=staged.createTestnetService(env,active,globalThis.fetch);
  try{
   await new Promise(resolve=>setTimeout(resolve,2100));
   await running.tickAll(async()=>true);
   assert.equal((await active.getBot(scope,openBot)).lastError,staged.drainNotice);
   const account=await active.getBroker(scope);
   const badSnapshot=changes=>probe.verifyExposure({...active,getBroker:async()=>({
     ...account,snapshot:{...account.snapshot,...changes}})},account);
   await assert.rejects(badSnapshot({positions:[
     {...account.snapshot.positions[0],size:'0'},...account.snapshot.positions]}),/EXPOSURE_UNVERIFIED/);
   await assert.rejects(badSnapshot({lastVerifiedAt:new Date(Date.now()-16000).toISOString()}),/FRESH_READS_REQUIRED/);
   assert.equal(await active.netConfirmedLots(inactiveBot),0);
   // Database enforces at most one running/paused owner, and an ambiguous
   // projection must independently fail closed.
   await assert.rejects(drainDb.query("update ta_testnet.bot set state='running' where id=$1",[inactiveBot]),{code:"23505"});
   await assert.rejects(probe.verifyExposure({...active,listBots:async scope=>
     (await active.listBots(scope)).map(b=>b.id===inactiveBot?{...b,state:"running"}:b)},account),/EXPOSURE_UNVERIFIED/);
   const confirm=await probe.verifyExposure(active,account);
   await confirm();
   const day=new Date(account.snapshot.lastVerifiedAt).toISOString().slice(0,10);
   const riskState=async state=>{
    const result=await drainDb.query("update ta_testnet.daily_risk_day set state=$3 where bot_id=$1 and utc_day=$2::date",[openBot,day,state]);
    assert.equal(result.rowCount,1);
   };
   // Real persisted state changes alone (no bot or journal update) invalidate
   // both a new proof and an already prepared proof.
   await riskState("pending");
   await assert.rejects(probe.verifyExposure(active,account),/EXPOSURE_UNVERIFIED/);
   await assert.rejects(confirm(),/STATE_CHANGED/);
   await riskState("halted");
   await assert.rejects(probe.verifyExposure(active,account),/EXPOSURE_UNVERIFIED/);
   await riskState("clear");
   const restored=await probe.verifyExposure(active,account);
   await restored();
   await drainDb.query("update ta_testnet.bot set state='paused',updated_at=clock_timestamp() where id=$1",[openBot]);
   await assert.rejects(restored(),/STATE_CHANGED/);
   await drainDb.query("update ta_testnet.bot set state='running',updated_at=clock_timestamp() where id=$1",[openBot]);

   // Legacy halt evidence remains denied even if there is no daily-risk row.
   const inactive=await active.getBot(scope,inactiveBot);
   assert.equal(await active.handoverRiskClear(inactive,day),true);
   await active.appendActivity(inactiveBot,scope,"daily_entry_halt",day);
   assert.equal(await active.handoverRiskClear(inactive,day),false);
   // The halt on a stopped flat configuration does not revoke the running
   // owner's proof. The stopped config's *inventory* is the relevant guard.
   await (await probe.verifyExposure(active,account))();

   // An apparently net-zero configuration with a terminal intent but absent
   // fill/receipt proof is unknown, not safely flat. Then a confirmed
   // nonzero journal also blocks. All data below is disposable DB evidence.
   const competitor=crypto.randomUUID().replaceAll('-','');
   await drainDb.query(`insert into ta_testnet.intent(client_id,bot_id,tenant_id,member_id,instrument_id,terms,reservation,state,venue_order_id)
    values($1,$2,$3,$4,'84',$5,'1','observed_filled','802')`,[competitor,inactiveBot,scope.tenantId,scope.memberId,terms]);
   assert.equal(await active.netConfirmedLots(inactiveBot),0);
   await assert.rejects(probe.verifyExposure(active,account),/EXPOSURE_UNVERIFIED/);
   const competingFill={...venueFill,id:'803',order_id:'802'};
   await drainDb.query(`insert into ta_testnet.event(client_id,kind,facts) values ($1,'submitting',$2),($1,'observed',$3)`,
    [competitor,terms,{venueId:'802',riskVenueUserId:'834110',remaining:'0',rawState:'closed'}]);
   await drainDb.query(`insert into ta_testnet.fill(venue_id,client_id,bot_id,facts) values('803',$1,$2,$3)`,[competitor,inactiveBot,competingFill]);
   assert.equal(await active.netConfirmedLots(inactiveBot),1);
   await assert.rejects(probe.verifyExposure(active,account),/EXPOSURE_UNVERIFIED/);
   await drainDb.query("update ta_testnet.bot set state='paused',updated_at=clock_timestamp() where id=$1",[openBot]);
  }finally{await running.close();await active.close();}

  await new Promise(resolve=>setTimeout(resolve,1100));
  await assert.rejects(handover(),/EXPOSURE_UNVERIFIED/);
  await drainDb.query("update ta_testnet.bot set state='stopped' where id=$1",[openBot]);
  venueFill=undefined;
 }finally{
  nonflat=false;
  await drainDb.query("update ta_testnet.release_admission set attempt_sha=null,requested_at=null where singleton and attempt_sha=$1",[drainSha]);
  await drainDb.query("update ta_testnet.bot set state='stopped' where id=$1",[drainBot]);
  await drainDb.end();
 }
 // The rehearsal deliberately created contradictory/nonflat historical
 // journals. The current disconnect must reject even after the synthetic
 // venue becomes flat. Always use the CURRENT compiled service/store, not
 // a pre-029/pre-043 compatibility object that predates this safety fence.
 const currentStorage=await import('../../dist/testnet/store.js');
 const currentService=await import('../../dist/testnet/service.js');
 const {createSessionAuthority}=await import('../../dist/session/authority.js');
 const {mergeBindings,permissionsForIdentity}=await import('../../dist/runtime/config.js');
 const cleanupDb=await admin('ta_paper');
 const cleanupDirectory=identityDirectory(env);
 const cleanupAuthority=createSessionAuthority(env,false,[],{allowFixture:false,permissions:async r=>
   permissionsForIdentity(mergeBindings([],await cleanupDirectory.list(r.issuer,r.subject)),r)});
 const cleanupStore=currentStorage.createPostgresTestnetStore(currentStorage.createTestnetPool(env));
 const cleanupService=currentService.createTestnetControlService(env,cleanupStore,globalThis.fetch);
 const args=[scope.tenantId,scope.memberId];
 const history=async()=> (await cleanupDb.query(`select jsonb_build_object(
   'bots',(select jsonb_agg(to_jsonb(b) order by b.id) from ta_testnet.bot b where (b.tenant_id,b.member_id)=($1,$2)),
   'intents',(select jsonb_agg(to_jsonb(i) order by i.client_id) from ta_testnet.intent i where (i.tenant_id,i.member_id)=($1,$2)),
   'events',(select jsonb_agg(to_jsonb(e) order by e.sequence) from ta_testnet.event e join ta_testnet.intent i using(client_id) where (i.tenant_id,i.member_id)=($1,$2)),
   'fills',(select jsonb_agg(to_jsonb(f) order by f.venue_id) from ta_testnet.fill f join ta_testnet.bot b on b.id=f.bot_id where (b.tenant_id,b.member_id)=($1,$2)),
   'retirement',(select jsonb_agg(to_jsonb(r) order by r.bot_id,r.kind) from ta_testnet.retirement r where (r.tenant_id,r.member_id)=($1,$2))
 ) as history`,args)).rows[0].history;
 try{
  const issued=await cleanupAuthority.issue(env.TA_OIDC_ISSUER,'maintenance-fixture',scope.tenantId);
  assert.equal(issued.session.userId,scope.memberId);
  assert.ok(['bot.manage','audit.read','account.read'].every(p=>issued.session.permissions.includes(p)));
  await cleanupAuthority.withSession(issued.token,issued.session,async()=>{});
  // Reset only the already bootstrapped disposable shared request budget.
  await cleanupDb.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
  const before=await cleanupStore.getBroker(scope),retained=await history();
  assert.equal(before.venueUserId,'834110');
  let finalFenced=false;
  await assert.rejects(cleanupService.disconnect(scope,work=>cleanupAuthority.withSession(issued.token,issued.session,async()=>{
   finalFenced=true;return work();
  })),error=>error.status===409);
  assert.equal(finalFenced,true,"Qualified flat GET must reach the current local journal fence");
  const after=await cleanupStore.getBroker(scope);
  assert.equal(after.state,'connected');
  assert.equal(after.snapshot.positions.length,0);assert.equal(after.snapshot.orders.length,0);
  assert.equal(after.generation,before.generation);
  assert.ok(after.encryptedCredentials.equals(before.encryptedCredentials));
  assert.deepEqual(await history(),retained);
  // Fixture-only administrative cleanup, AFTER safety rejection. This file
  // runs only on an explicitly freshly bootstrapped disposable cluster.
  // Do not call the old disconnect, remove journals/bots, or provide a
  // production override. The next standby rehearsal requires no accounts.
  assert.equal(process.env.TA_BOOTSTRAP,'fresh-dedicated-pg16');
  assert.equal(process.env.B03_HOST,'127.0.0.1');
  const removed=await cleanupDb.query(`update ta_testnet.broker_account a
    set state='disconnected',encrypted_credentials=''::bytea,account_hint='',snapshot=null,
      last_verified_at=null,last_error=null,updated_at=clock_timestamp()
    where (a.tenant_id,a.member_id)=($1,$2) and a.verified_venue_id=$3 and a.generation=$4
      and a.state='connected' and not exists(select from ta_testnet.bot b
        where (b.tenant_id,b.member_id)=(a.tenant_id,a.member_id) and b.state in ('running','paused'))`,
    [...args,after.venueUserId,after.generation]);
  assert.equal(removed.rowCount,1);
  assert.deepEqual(await history(),retained);
  assert.deepEqual(await cleanupStore.listAllConnectedScopes(),[]);
 }finally{
  await cleanupService.close();await cleanupStore.close();await cleanupAuthority.close();await cleanupDirectory.close();await cleanupDb.end();
 }
}finally{process.chdir(root);globalThis.fetch=deny;service.close?.();await store.close();}
// No connected accounts. An actual compiled standby must stay inert until grant.
const {fork}=await import('node:child_process');
const {once}=await import('node:events');
const child=fork('dist/runtime/worker.js',[],{env:{...env,TA_WORKER_HOST:'1'},execArgv:[]});
const signal=AbortSignal.timeout(30000);
try{
 assert.equal((await once(child,'message',{signal}))[0],'prepared');
 let early=false;
 const next=once(child,'message',{signal}).then(value=>{early=true;return value;});
 await new Promise(resolve=>setTimeout(resolve,500));
 assert.equal(early,false);
 child.send('acquire');
 assert.equal((await next)[0],'ready');
 const exit=once(child,'exit',{signal});
 child.kill('SIGTERM');
 assert.deepEqual(await exit,[0,null]);
}finally{if(child.exitCode===null)child.kill('SIGKILL');}
const api=await startRuntime({...env,...parseEnv(readFileSync(path+'.onboarding','utf8'))},{clientId:'test',authorizationEndpoint:env.TA_OIDC_ISSUER+'/authorize'});
const controller=new AbortController();
const worker=runWorker(env,controller.signal);
function get(headers={},path='/health'){
 return new Promise((resolve,reject)=>request({host:'127.0.0.1',port:35172,path,headers:{host:new URL(env.TA_ORIGIN).host,'x-forwarded-proto':'https',...headers}},r=>{r.resume();resolve(r.statusCode)}).on('error',reject).end());
}
try{
 assert.equal(await get(),200);
 for(const headers of [{host:'evil.invalid'},{'x-forwarded-proto':'http'},{'x-forwarded-host':'evil.invalid'}])assert.equal(await get(headers),403);
 assert.equal(await get({origin:'https://evil.invalid'},'/api/v1/session'),403);
 await new Promise(r=>setTimeout(r,700));
}finally{controller.abort();await worker;await api.close();}
const checks=spawnSync(process.execPath,['--import','tsx','--test','integration/testnet-storage.test.mjs'],{stdio:'inherit'});
assert.equal(checks.status,0);
// Disposable stores only. A busy table must abort an online expansion
// without advancing its ledger, then accept one forward-only replay.
const files=await migrations();
const next=String(files.length+1).padStart(3,'0');
files.push({name:next+'-online-add-label.sql',sql:'ALTER TABLE ta.provider ADD COLUMN rehearsal_label text NULL;'});
const blocker=await admin('ta_paper');
process.env.B03_ONLINE_EXPANSION='1';
try{
 await blocker.query('BEGIN');
 await blocker.query('LOCK TABLE ta.provider IN ACCESS SHARE MODE');
 await assert.rejects(migrate('PAPER',files),error=>error.code==='55P03');
 await blocker.query('ROLLBACK');
 for(const mode of modes)await migrate(mode,files);
 await migrate('PAPER',files);
}finally{delete process.env.B03_ONLINE_EXPANSION;await blocker.end();}
console.log('GCP provisioning, migration replay, worker and ingress checks passed');
