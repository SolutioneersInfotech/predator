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
if(previous||process.env.TA_029_FIXTURE){
 const prior=await import((previous||process.env.TA_029_FIXTURE)+'/deploy/gcp/bootstrap.mjs');
 await prior.bootstrap(path);
}else await bootstrap(path);
await assert.rejects(bootstrap(path),/not fresh/);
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
  [{product_id:27,size:'1',entry_price:'95000',mark_price:'94900',margin:'1',unrealized_pnl:'-0.1'}]:
  p.endsWith('products')?
  [{id:27,symbol:'BTCUSD',contract_type:'perpetual_futures',state:'live',tick_size:'0.5',contract_value:'0.001',settling_asset:{symbol:'USD'}}]:[];
 return Response.json({success:true,result,meta:{after:null}});
};
const service=createTestnetService(env,store,globalThis.fetch);
try{
 assert.equal((await service.enroll(scope,{apiKey:crypto.randomUUID(),apiSecret:crypto.randomUUID()})).state,'connected');
 reads.length=0;
 if(previous){
  assert.equal(service.maintenanceSnapshot,undefined);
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
 }finally{
  nonflat=false;
  await drainDb.query("update ta_testnet.release_admission set attempt_sha=null,requested_at=null where singleton and attempt_sha=$1",[drainSha]);
  await drainDb.query("update ta_testnet.bot set state='stopped' where id=$1",[drainBot]);
  await drainDb.end();
 }
 await service.disconnect(scope);
}finally{process.chdir(root);globalThis.fetch=deny;service.close?.();await store.close();}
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
console.log('GCP provisioning, migration replay, worker and ingress checks passed');
