// Run as the restricted worker user. Even an accidental mutation in the
// reconciliation service cannot pass this transport.
import {pathToFileURL} from 'node:url';
const compiled=path=>import(pathToFileURL(process.cwd()+'/dist/'+path+'.js'));
const {createTestnetPool,createPostgresTestnetStore}=await compiled('testnet/store');
// Run the staged force-read implementation with the active release's quota
// store. Only the pre-quota 027 service has an unconditional refresh.
import {createTestnetService as stagedService} from '../../dist/testnet/service.js';
const {createTestnetService:activeService}=await compiled('testnet/service');
const {configuration,mergeBindings}=await compiled('runtime/config');
const {identityDirectory}=await compiled('runtime/directory');
const {deltaTestnetRest}=await compiled('brokers/deltaRead');
export async function maintenance(env){
const observed=new Set();
const config=configuration(env);
if(env.TA_PROFILE!=='gcp-loopback'||env.TA_TESTNET_ARMED!=='1')throw Error('Profile denied');
const directory=identityDirectory(env);
const pool=createTestnetPool(env);
const store=createPostgresTestnetStore(pool);
const quota=typeof store.admitRequest==="function";
const service=(quota?stagedService:activeService)(env,store,async(input,init)=>{
 const url=new URL(input);
 if(init?.method!=='GET'||url.origin!==deltaTestnetRest||url.username||url.password)throw Error('Read denied');
 const response=await fetch(url,{...init,redirect:'error'});
 if(['/v2/orders','/v2/positions/margined'].includes(url.pathname)){
  const data=await response.clone().json();
  if(!response.ok||data.success!==true||!Array.isArray(data.result)||data.meta?.after||
    data.result.some(row=>url.pathname==='/v2/orders'||!/^0(?:\.0+)?$/.test(String(row?.size))))
   throw Error('Cannot establish flat account');
  observed.add(url.pathname);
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
 if(installed!==quota)throw Error('Quota schema mismatch');
 const unsafe=async()=> (await pool.query(`select exists(select from ta_testnet.bot where state='running' or stop_pending)
   or exists(select from ta_testnet.broker_account where state<>'disconnected' and
   (state<>'connected' or verified_venue_id is null)) as blocked`)).rows[0].blocked;
 if(await unsafe())throw Error();
 await service.reconcileOnStartup(allowed);
 for(const scope of await store.listAllConnectedScopes()){
  if(!await allowed(scope))throw Error();
  observed.clear();
  const snapshot=quota
   ? await service.maintenanceSnapshot(scope) : await service.refresh(scope);
  if(observed.size!==2)throw Error('Fresh order and position reads required');
  if(snapshot.state!=='connected'||snapshot.orders.length||snapshot.positions.some(p=>!/^0(?:\.0+)?$/.test(p.size)))throw Error();
 }
 if(await unsafe()||(await pool.query("select from ta_testnet.intent where state not in ('observed_filled','observed_canceled') limit 1")).rowCount)throw Error();
}finally{
 service.close?.();
 await Promise.all([store.close(),directory.close()]);
}

}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.env.B03_PORT!=='5432')throw Error('Unexpected deployment database');
 await maintenance(process.env);
}
