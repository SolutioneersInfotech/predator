// Run as the restricted worker user. Even an accidental mutation in the
// reconciliation service cannot pass this transport.
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const compiled=path=>import(pathToFileURL(process.cwd()+'/dist/'+path+'.js'));
const {createTestnetPool,createPostgresTestnetStore}=await compiled('testnet/store');
// Use staged pagination even when the active service predates cursor support.
import {createTestnetService as stagedService} from '../../dist/testnet/service.js';
import {createPostgresTestnetStore as stagedStore,TestnetBusyError} from '../../dist/testnet/store.js';
import {retryRefreshLock} from './lock-retry.mjs';
import {localQuota} from '../../dist/testnet/quota.js';
const {configuration,mergeBindings}=await compiled('runtime/config');
const {identityDirectory}=await compiled('runtime/directory');
const {deltaTestnetRest}=await compiled('brokers/deltaRead');
class Blocked extends Error {}
function check(ok,code){if(!ok)throw new Blocked(code);}
export async function maintenance(env,ownerScope=null,drainSha=null){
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
  if(!response.ok||data.success!==true||!Array.isArray(data.result)||(url.pathname!=='/v2/orders'&&data.meta?.after)||
    data.result.some(row=>url.pathname==='/v2/orders'||!/^0(?:\.0+)?$/.test(String(row?.size))))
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
 // is relaxed: pending stops, nonflat exposure and unknown intents still block.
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
  check(snapshot.state==='connected'&&!snapshot.orders.length&&!snapshot.positions.some(p=>!/^0(?:\.0+)?$/.test(p.size)),'SNAPSHOT_UNSAFE');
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
  for(const account of current){
   check(account.snapshot?.state==='connected'&&!account.snapshot.orders.length&&
     !account.snapshot.positions.some(p=>!/^0(?:\.0+)?$/.test(p.size)),'SNAPSHOT_UNSAFE');
   check(await allowed(account),'AUTHORITY_CHANGED');
  }
 }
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
  const drain=argument?.startsWith('--drain=')?argument.slice(8):null;
  const owner=drain===null?argument:null;
  check(!argument||drain!==null&&/^[a-f0-9]{40}$/.test(drain)||owner&&/^[a-f0-9]{64}$/.test(owner),'INVALID_SCOPE');
  const proof=await maintenance(process.env,owner,drain);
  if(owner)process.stdout.write(proof+'\n');
 }catch(error){
  process.stdout.write('MAINTENANCE_'+(error instanceof Blocked?error.message:'CHECK_FAILED')+'\n');
  process.exitCode=1;
 }
}
