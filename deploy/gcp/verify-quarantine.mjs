// Only called by the disposable GCP rehearsal with mocked GET transport.
import {createTestnetService} from '../../dist/testnet/service.js';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {admin} from '../../db/scripts/admin.mjs';
import {readFileSync} from 'node:fs';
import {createTestnetPool,createPostgresTestnetStore} from '../../dist/testnet/store.js';

export async function verifyQuarantine(env,scope,probe,upgrade){
 const db=await admin('ta_paper'),pool=createTestnetPool(env);
 const store=createPostgresTestnetStore(pool,env);
 const {tenantId,memberId}=scope;
 const bot=randomUUID(),client=randomUUID().replaceAll('-','');
 const hash=createHash('sha256').update([tenantId,memberId,'834110','1'].join(':')).digest('hex');
 const migration=readFileSync(new URL('../../db/derivative-migrations/029-owner-quarantine.sql',import.meta.url),'utf8');
 try{
  await db.query(migration);
  await db.query(`insert into ta_testnet.bot(id,tenant_id,member_id,revision,state,instrument_id,symbol,strategy_id,
   frame,position_size,max_position_size,max_daily_loss,stop_loss_pct,take_profit_pct,leverage)
   values($1,$2,$3,1,'running','27','DOGEUSD','TA-001.futures@1','5m','1','2','100','2','4','1')`,[bot,tenantId,memberId]);
  await db.query(`insert into ta_testnet.intent(client_id,bot_id,tenant_id,member_id,instrument_id,terms,reservation,state,venue_order_id)
   values($1,$2,$3,$4,'27','{}','1','unknown','44')`,[client,bot,tenantId,memberId]);
  await db.query(`insert into ta_testnet.event(client_id,kind,facts) values
    ($1,'observed','{"rawState":"closed","venueId":"44"}'),($1,'unknown','{"status":400}')`,[client]);
  const facts=async()=> (await db.query('select to_jsonb(i) as intent,(select jsonb_agg(e order by sequence) from ta_testnet.event e where e.client_id=i.client_id) as events from ta_testnet.intent i where client_id=$1',[client])).rows;
  const before=await facts();
  await assert.rejects(probe.maintenance(env),/RUNNING_BOTS/);
  await assert.rejects(probe.maintenance(env,'0'.repeat(64)),/OWNER_SCOPE_MISSING/);
  const transport=globalThis.fetch;
  try{
   globalThis.fetch=(url,init)=>url.pathname.endsWith('trading_preferences')?Response.json({success:true,result:{user_id:111}}):transport(url,init);
   await assert.rejects(probe.maintenance(env,hash),/IDENTITY_UNVERIFIED/);
   globalThis.fetch=(url,init)=>url.pathname.endsWith('/margined')?Response.json({success:true,result:[{size:1}]}):transport(url,init);
   await assert.rejects(probe.maintenance(env,hash),/FLATNESS_UNVERIFIED/);
  }finally{globalThis.fetch=transport;}
  await db.query("update ta_testnet.broker_account set snapshot=jsonb_set(snapshot,'{sync,retryAt}','0') where tenant_id=$1",[tenantId]);
  // Allow the real shared one-second request window to drain after negative probes.
  await new Promise(resolve=>setTimeout(resolve,1100));
  const timestamp=await probe.maintenance(env,hash);
  const sql='select ta_testnet.owner_quarantine($1,$2,$3,1000,repeat(\'a\',40),$4)';
  const args=[client,hash,1,timestamp];
  await assert.rejects(pool.query(sql,args),/permission denied/);
  await assert.rejects(db.query(sql,[client,hash,1,new Date(0)]));
  await assert.rejects(db.query(sql,[client,hash,0,timestamp]),/inventory changed/);
  assert.equal((await store.getBot(scope,bot)).state,'running');
  await db.query(sql,args);
  await assert.rejects(db.query(sql,args));
  await probe.maintenance(env);
  await upgrade();
  assert.equal((await store.getBot(scope,bot)).state,'stopped');
  assert.equal((await store.listActivity(bot,10)).length,2);
  assert.equal(await store.isQuarantined(bot),true);
  await assert.rejects(store.netConfirmedLots(bot),/quarantined/);
  await assert.rejects(pool.query("update ta_testnet.bot set state='running' where id=$1",[bot]),/quarantined/);
  const other=randomUUID();
  await db.query(`insert into ta_testnet.bot(id,tenant_id,member_id,revision,state,instrument_id,symbol,strategy_id,
   frame,position_size,max_position_size,max_daily_loss,stop_loss_pct,take_profit_pct,leverage)
   select $1,tenant_id,member_id,1,'stopped','28','ETHUSD',strategy_id,frame,position_size,max_position_size,
   max_daily_loss,stop_loss_pct,take_profit_pct,leverage from ta_testnet.bot where id=$2`,[other,bot]);
  await assert.rejects(pool.query("update ta_testnet.intent set bot_id=$1,state='observed_filled' where client_id=$2",[other,client]),/quarantined/);
  assert.deepEqual(await facts(),before);
  assert.equal((await db.query('select from ta_testnet.fill where client_id=$1',[client])).rowCount,0);
  assert.equal((await pool.query('select from ta_testnet.valid_owner_resolution')).rowCount,1);
  const permitted=async(...params)=>(await db.query('select ta_testnet.owner_resume_allowed($1,$2,$3,$4) as ok',params)).rows[0].ok;
  const sha='a'.repeat(40);
  assert.equal(await permitted(1000,tenantId,memberId,sha),true);
  assert.equal(await permitted(1001,tenantId,memberId,sha),false);
  assert.equal(await permitted(1000,randomUUID(),memberId,sha),false);
  assert.equal(await permitted(1000,tenantId,randomUUID(),sha),false);
  assert.equal(await permitted(1000,tenantId,memberId,'b'.repeat(40)),false);
  await db.query('begin');
  try{
   await db.query("insert into ta_testnet.event(client_id,kind) values($1,'unknown')",[client]);
   assert.equal((await db.query('select from ta_testnet.valid_owner_resolution')).rowCount,0);
  }finally{await db.query('rollback');}
  // Migration 033 intentionally permits the verified owner's archival of
  // an already-established quarantine without a new retirement_admin grant.
  // Quarantine creation, attribution changes and recreation remain forbidden.
  const service=createTestnetService(env,store,globalThis.fetch);
  try{
   await new Promise(resolve=>setTimeout(resolve,1100));
   const b=await store.getBot(scope,bot);
   const archive=()=>service.retirement.apply(scope,'archive',{id:bot,revision:String(b.revision),generation:'1',
     confirmation:'archive'},randomUUID(),work=>work());
   assert.equal((await db.query('select from ta_testnet.retirement_admin where tenant_id=$1 and member_id=$2',[tenantId,memberId])).rowCount,0);
   await archive();
   assert.equal((await db.query('select from ta_testnet.retirement_admin where tenant_id=$1 and member_id=$2',[tenantId,memberId])).rowCount,0);
   assert.equal(await store.getBot(scope,bot),null);
   assert.equal((await service.retirement.list(scope,'archived')).items[0].quarantined,true);
   assert.equal(await store.instrumentBlocked(scope,'27','DOGEUSD'),true);
   await assert.rejects(store.insertBot({...b,id:randomUUID()}),/quarantined instrument/);
   assert.equal((await pool.query('select from ta_testnet.valid_owner_resolution')).rowCount,1);
   assert.deepEqual(await facts(),before);
  }finally{service.close();}
 }finally{await store.close();await db.end();}
}
