import {Redis,type RedisOptions} from 'ioredis';
import {createHash} from 'node:crypto';
import type {TestnetScope} from './service.js';

// Only opaque invalidation markers cross this port. Consumers always reload PostgreSQL.
export function syncHints(env: NodeJS.ProcessEnv, connect=(options:RedisOptions)=>new Redis(options)){
 const url=env.TA_REDIS_URL;
 const metrics={commands:0,errors:0,dropped:0};
 let writer:Redis|undefined,reader:Redis|undefined,pending=0;
 function open(){
  const u=new URL(url!);
  const secure=u.protocol==='rediss:';
  if((!secure && !(u.protocol==='redis:'&&u.hostname==='127.0.0.1'))||u.search||u.hash||u.pathname.length>1)throw Error();
  const client=connect({host:u.hostname,port:Number(u.port||6379),username:decodeURIComponent(u.username)||undefined,
   password:decodeURIComponent(u.password)||undefined,tls:secure?{rejectUnauthorized:true}:undefined,
   connectTimeout:1500,commandTimeout:750,enableOfflineQueue:false,maxRetriesPerRequest:0,
   enableReadyCheck:false,autoResendUnfulfilledCommands:false,
   retryStrategy:(n:number)=>Math.min(30000,250*2**Math.min(n,7))+Math.floor(Math.random()*250)});
  client.on('error',()=>metrics.errors++);
  return client;
 }
 if(url)try{writer=open();}catch{metrics.errors++;}
 function key(s:TestnetScope){
  return 'ta:testnet:sync:'+createHash('sha256').update(JSON.stringify([s.tenantId,s.memberId])).digest('hex');
 }
 async function run<T>(fn:(db:Redis)=>Promise<T>){
  if(!writer||writer.status!=='ready'||pending>=16){metrics.dropped++;return;}
  pending++;metrics.commands++;
  try{return await fn(writer);}catch{metrics.errors++;return;}finally{pending--;}
 }
 return {metrics,
  async invalidate(s:TestnetScope){
   await run(db=>db.del(key(s)));
   await run(db=>db.publish(key(s),'reload'));
  },
  async mark(s:TestnetScope){
   await run(db=>db.set(key(s),'reload','EX',15));
   await run(db=>db.publish(key(s),'reload'));
  },
  async read(s:TestnetScope){return await run(db=>db.get(key(s)))==='reload';},
  watch(s:TestnetScope,reload:()=>void){
   if(!writer||reader)return;
   const sub=reader=open();
   sub.on('message',(channel,value)=>{if(channel===key(s)&&value==='reload')reload();});
   sub.once('ready',()=>{metrics.commands++;void sub.subscribe(key(s)).catch(()=>metrics.errors++);});
   return ()=>{sub.disconnect();reader=undefined;};
  },
  close(){writer?.disconnect();reader?.disconnect();}
 };
}
