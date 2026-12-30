// Run as the restricted worker user. Even an accidental mutation in the
// reconciliation service cannot pass this transport.
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const compiled=path=>import(pathToFileURL(process.cwd()+'/dist/'+path+'.js'));
const {createTestnetPool,createPostgresTestnetStore}=await compiled('testnet/store');
// Use staged pagination even when the active service predates cursor support.
import {drainNotice,protectionMove,fillMicros,createTestnetService as stagedService} from '../../dist/testnet/service.js';
import {createPostgresTestnetStore as stagedStore,TestnetBusyError} from '../../dist/testnet/store.js';
import {retryRefreshLock} from './lock-retry.mjs';
import {localQuota} from '../../dist/testnet/quota.js';
const {configuration,mergeBindings}=await compiled('runtime/config');
const {identityDirectory}=await compiled('runtime/directory');
const {deltaTestnetRest}=await compiled('brokers/deltaRead');
import {evaluateDailyLoss,replayProtectiveLosses} from '../../dist/testnet/dailyLoss.js';
import {verifyBotHistory} from '../../dist/testnet/performance.js';
class Blocked extends Error {}
function check(ok,code){if(!ok)throw new Blocked(code);}
// Carry only independently attributable inventory. Never infer ownership from
// the symbol or net quantity alone, or from an absence of working orders.
export async function verifyExposure(store,account){
 const before=await store.watermark(account);
 const current=await store.getBroker(account);
 check(current?.state==='connected'&&current.venueUserId===account.venueUserId&&current.generation===account.generation&&
   current.lastVerifiedAt===account.lastVerifiedAt&&!current.snapshot?.orders.length,'STATE_CHANGED');
 const snapshot=current.snapshot;
 const asOf=Date.parse(snapshot.lastVerifiedAt);
 const fresh=()=>check(Date.now()>=asOf&&Date.now()-asOf<15000&&snapshot.state==='connected'&&snapshot.instruments.length>0,'FRESH_READS_REQUIRED');
 fresh();
 const bots=await store.listBots(account);
 const positions=snapshot.positions.filter(p=>!/^0(?:\.0+)?$/.test(p.size));
 const valid=ok=>check(ok,'EXPOSURE_UNVERIFIED');
 const day=new Date(asOf).toISOString().slice(0,10);
 const owners=[];
 valid(new Set(snapshot.positions.map(p=>p.productId)).size===snapshot.positions.length);
 valid(bots.length<=100 && positions.length<=bots.length);
 // A configuration can remain stopped and unarchived on a product. It is
 // not the owner of an open position if its complete journal proves zero
 // inventory. Never ignore a competing or ambiguous inventory attribution.
 valid(positions.every(p=>bots.filter(b=>b.instrumentId===p.productId&&b.state==='running').length===1));
 for(const bot of bots){
  const rows=positions.filter(p=>p.productId===bot.instrumentId);
  if(!rows.length){
   if(bot.state==='running')valid(await store.netConfirmedLots(bot.id)===0);
   continue;
  }
  const pos=rows[0];
  if(bot.state!=='running'){
   try{
    valid(rows.length===1&&!bot.stopPending&&!await store.hasDisposition(bot.id)&&!await store.isQuarantined(bot.id)
      &&await store.netConfirmedLots(bot.id)===0);
    const journal=await store.dailyLossJournal(bot);
    // Net zero from an incomplete journal is not sufficient. Use the
    // existing terminal-order/fill/basis proof, without assigning the
    // current venue position to this inactive configuration.
    evaluateDailyLoss({journal,product:bot.instrumentId,venueUserId:account.venueUserId,
      terms:snapshot.sync.riskProducts[bot.instrumentId],currentSize:0,mark:null,entryPrice:null,
      maxLoss:bot.maxDailyLoss,now:asOf,micros:fillMicros});
   }catch{throw new Blocked('EXPOSURE_UNVERIFIED');}
   continue;
  }
  valid(rows.length===1 && !bot.stopPending && (!bot.lastError||bot.lastError===drainNotice) &&
   await store.mayDispatch(account,bot.id,account.generation) &&
   bot.symbol===pos.symbol && Number(bot.stopLossPct)>0 && Number(bot.takeProfitPct)>0 &&
   !await store.hasDisposition(bot.id) && !await store.isQuarantined(bot.id));
  const size=Number(pos.size);
  valid(Number.isSafeInteger(size)&&size!==0&&Math.abs(size)<=Number(bot.maxPositionSize)&&
   await store.netConfirmedLots(bot.id)===size&&snapshot.sync?.riskVenueUserId===account.venueUserId);
  const journal=await store.dailyLossJournal(bot);
  try{
   valid(journal.intents.every(i=>!i.venueOrderId||i.submitting?.riskBasis?.generation===account.generation));
   valid(verifyBotHistory(journal,bot.instrumentId,snapshot.fills,fillMicros,asOf));
   const input={journal,product:bot.instrumentId,venueUserId:account.venueUserId,
    terms:snapshot.sync.riskProducts[bot.instrumentId],currentSize:size,mark:pos.markPrice,
    entryPrice:pos.entryPrice,maxLoss:bot.maxDailyLoss,now:asOf,micros:fillMicros};
   const replay=replayProtectiveLosses(input);
   valid(!replay.unavailable&&!replay.breached&&!evaluateDailyLoss(input).breached&&await store.handoverRiskClear(bot,day));
   const move=protectionMove(Number(pos.entryPrice),Number(pos.markPrice),size);
   valid(move > -Number(bot.stopLossPct) && move < Number(bot.takeProfitPct));
   owners.push(bot);
  }catch{throw new Blocked('EXPOSURE_UNVERIFIED');}
 }
 return async()=>{
  check(before===await store.watermark(account),'STATE_CHANGED');
  fresh();
  if(owners.length)check(new Date(Date.now()).toISOString().slice(0,10)===day,'STATE_CHANGED');
  for(const bot of owners)check(await store.handoverRiskClear(bot,day),'STATE_CHANGED');
  // Risk-day changes aren't included in the projection watermark; a second
  // watermark check also detects other committed changes during this proof.
  check(before===await store.watermark(account),'STATE_CHANGED');
  fresh();
 };
}
export async function maintenance(env,ownerScope=null,drainSha=null,handover=false){
check(!handover||!!drainSha&&!ownerScope,'PROFILE_INVALID');
let rawOpen=0;
const observed=new Set();
const config=configuration(env);
if(env.TA_PROFILE!=='gcp-loopback'||env.TA_TESTNET_ARMED!=='1')throw new Blocked('PROFILE_INVALID');
const directory=identityDirectory(env);
const pool=createTestnetPool(env);
const activeStore=createPostgresTestnetStore(pool);
const quota=typeof activeStore.admitRequest==="function";
// 027 enumerated connected rows only, hiding enrolled accounts with a failed
// snapshot. Staged enumeration includes recoverable errors on the same schema.
const store=stagedStore(pool);
// Only the serialized, GET-only 027 upgrade lacks a durable request budget.
// Check schema parity below before any network access. Never fall back on 028.
if(!quota)store.admitRequest=localQuota(Date.now);
let blocked=null;
const service=stagedService({...env,TA_TESTNET_ARMED:'0'},store,async(input,init)=>{
 const url=new URL(input);
 if(init?.method!=='GET'||url.origin!==deltaTestnetRest||url.username||url.password)throw Error('Read denied');
 const response=await fetch(url,{...init,redirect:'error'});
 if(['/v2/orders','/v2/positions/margined'].includes(url.pathname)){
  const data=await response.clone().json();
  if(handover&&url.pathname!=='/v2/orders'&&Array.isArray(data.result))
   rawOpen=data.result.filter(row=>!/^0(?:\.0+)?$/.test(String(row?.size))).length;
  if(!response.ok||data.success!==true||!Array.isArray(data.result)||(url.pathname!=='/v2/orders'&&data.meta?.after)||
    data.result.some(row=>url.pathname==='/v2/orders'||handover&&
     (!/^[1-9]\d*$/.test(String(row?.product_id))||! /^-?[1-9]\d{0,14}$|^0(?:\.0+)?$/.test(String(row?.size)))||
     !handover&&!/^0(?:\.0+)?$/.test(String(row?.size))))
   {
    blocked='FLATNESS_UNVERIFIED';
    // During a drain the existing worker may still protect attributed open
    // inventory. Pass a valid nonflat provider response through unchanged so
    // its snapshot is not poisoned as a transport error just for being nonflat.
    return response;
   }
  if(!data.meta?.after)observed.add(url.pathname);
 }
 return response;
});
async function allowed(scope){
 const active=mergeBindings(config.bindings,await directory.list(undefined,undefined,scope.tenantId,scope.memberId));
 return active.some(b=>b.tenantId===scope.tenantId&&b.memberId===scope.memberId&&
   ['bot.manage','audit.read'].every(p=>b.permissions.includes(p)));
}
try{
 const installed=(await pool.query("select to_regclass('ta_testnet.request_budget') is not null as present")).rows[0].present;
 check(installed===quota,'QUOTA_SCHEMA_MISMATCH');
 // Running bots may be carried across the release only under the matching,
 // persisted administrator admission fence. No otherwise-unsafe condition
 // is relaxed: pending stops, unverified exposure and unknown intents still block.
 check(!drainSha||!ownerScope&&/^[a-f0-9]{40}$/.test(drainSha),'PROFILE_INVALID');
 const assertDrain=async()=>{
  if(drainSha)check((await pool.query("select attempt_sha from ta_testnet.release_admission where singleton")).rows[0]?.attempt_sha===drainSha,'STATE_CHANGED');
 };
 await assertDrain();
 const unsafe=async()=>{
  await assertDrain();
  return (await pool.query(`select exists(select from ta_testnet.bot where stop_pending or ($1 and state='running'))
   or exists(select from ta_testnet.broker_account where state<>'disconnected' and
   (state<>'connected' or verified_venue_id is null)) as blocked`,[!drainSha])).rows[0].blocked;
 };
 check(!(await pool.query('select from ta_testnet.bot where stop_pending limit 1')).rowCount,'PENDING_STOP');
 if(!ownerScope&&!drainSha)check(!(await pool.query("select from ta_testnet.bot where state='running' limit 1")).rowCount,'RUNNING_BOTS');
 const outstanding=async(deferred=[])=>{
  const resolved=(await pool.query("select to_regclass('ta_testnet.valid_owner_resolution') as installed")).rows[0].installed;
  return (await pool.query("select from ta_testnet.intent where state not in ('observed_filled','observed_canceled','observed_rejected','not_dispatched')"+
   (resolved?' and client_id not in (select client_id from ta_testnet.valid_owner_resolution)':'')+
   " and not (client_id=any($1::text[]) and state='unknown' and venue_order_id is null"+
   " and not exists(select from ta_testnet.fill f where f.client_id=ta_testnet.intent.client_id)) limit 1",[deferred])).rowCount;
 };
 // After the admission fence is written, a pre-fence order can still fill.
 // Refuse before reading positions/orders if its disposition is unresolved:
 // mixed snapshots concurrent with a fill must never establish flatness.
 if(drainSha)check(!await outstanding(),'UNRESOLVED_INTENT');
 let proof=null;
 const scopes=await store.listAllConnectedScopes();
 for(const scope of scopes){
  const key=createHash('sha256').update([scope.tenantId,scope.memberId,scope.venueUserId,scope.generation].join(':')).digest('hex');
  if(ownerScope&&key!==ownerScope)continue;
  check(await allowed(scope),'AUTHORITY_DENIED');
  check(await service.verifyMaintenanceIdentity(scope,scope.generation,scope.venueUserId),'IDENTITY_UNVERIFIED');
  observed.clear();
  let snapshot;
  try{
   snapshot=await retryRefreshLock(()=>service.maintenanceSnapshot(scope),error=>error instanceof TestnetBusyError);
  }catch(error){
   if(error instanceof TestnetBusyError)throw new Blocked('FRESH_READS_REQUIRED');
   throw error;
  }
  check(!blocked,blocked);
  check(observed.size===2,'FRESH_READS_REQUIRED');
  check(snapshot.state==='connected'&&!snapshot.orders.length&&
    (handover?rawOpen===snapshot.positions.filter(p=>!/^0(?:\.0+)?$/.test(p.size)).length:
     !snapshot.positions.some(p=>!/^0(?:\.0+)?$/.test(p.size))),'SNAPSHOT_UNSAFE');
  const current=await store.getBroker(scope);
  check(current?.state==='connected'&&current.generation===scope.generation&&current.venueUserId===scope.venueUserId&&
    await allowed(scope),'AUTHORITY_CHANGED');
  proof=snapshot.lastVerifiedAt;
 }
 if(ownerScope){
  check(proof,'OWNER_SCOPE_MISSING');
  return proof;
 }
 check(!await unsafe(),'UNSAFE_ACCOUNT');
 // Before 034 only, the staged GET-only reconciler can prove a historical
 // placement rejection but cannot persist its new state on the old schema.
 // A drain can be deferred while a running worker resolves its own intents.
 // Do not invoke startup reconciliation on those active bots, which could
 // pause them. The unchanged outstanding-intent check below must pass before
 // any service is stopped, and again after the held/start phases.
 const deferred=drainSha?[]:await service.reconcileOnStartup(allowed);
 check(!await unsafe(),'STATE_CHANGED');
 check(!await outstanding(deferred),'UNRESOLVED_INTENT');
 if(drainSha){
  // Recheck the exact scoped account set and any newer snapshots before
  // allowing shutdown, even though the admission fence blocks mutations.
  const current=await store.listAllConnectedScopes();
  const key=s=>[s.tenantId,s.memberId,s.venueUserId,s.generation].join(':');
  check(JSON.stringify(current.map(key).sort())===JSON.stringify(scopes.map(key).sort()),'STATE_CHANGED');
  const proofs=[];
  for(const account of current){
   check(account.snapshot?.state==='connected'&&!account.snapshot.orders.length&&
     (handover||!account.snapshot.positions.some(p=>!/^0(?:\.0+)?$/.test(p.size))),'SNAPSHOT_UNSAFE');
   if(handover)proofs.push(await verifyExposure(store,account));
   check(await allowed(account),'AUTHORITY_CHANGED');
  }
  for(const confirm of proofs)await confirm();
 }
 if(handover)check(!await outstanding()&&!await unsafe(),'STATE_CHANGED');
 await assertDrain();
}finally{
 service.close?.();
 await Promise.all([store.close(),directory.close()]);
}

}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
  check(process.env.B03_PORT==='5432','DATABASE_PROFILE');
  const argument=process.argv[2];
  const handover=argument?.startsWith('--handover=');
  const drain=handover?argument.slice(11):argument?.startsWith('--drain=')?argument.slice(8):null;
  const owner=drain===null?argument:null;
  check(!argument||drain!==null&&/^[a-f0-9]{40}$/.test(drain)||owner&&/^[a-f0-9]{64}$/.test(owner),'INVALID_SCOPE');
  const proof=await maintenance(process.env,owner,drain,handover);
  if(owner)process.stdout.write(proof+'\n');
 }catch(error){
  process.stdout.write('MAINTENANCE_'+(error instanceof Blocked?error.message:'CHECK_FAILED')+'\n');
  process.exitCode=1;
 }
}
