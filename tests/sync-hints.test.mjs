import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {syncHints} from '../src/testnet/hints.ts';
test('optional tenant hints, eviction, notification loss and outage are advisory',async t=>{
 const scope={tenantId:'one',memberId:'same'},other={...scope,tenantId:'two'};
 assert.equal(await syncHints({}).read(scope),false);
 const data=new Map(),clients=[];
 const hints=syncHints({TA_REDIS_URL:'rediss://example.invalid:6380'},options=>{
  assert.equal(options.tls.rejectUnauthorized,true);
  assert.equal(options.enableOfflineQueue,false);
  const db=Object.assign(new EventEmitter(),{status:'ready',disconnect(){},
   async set(k,v,ex,ttl){assert.equal(ex,'EX');assert.equal(ttl,15);data.set(k,v);},
   async get(k){return data.get(k);},async del(k){data.delete(k);},
   async publish(k,v){assert.equal(v,'reload');},async subscribe(k){this.channel=k;}});
  clients.push(db);return db;
 });
 let reloads=0;
 hints.watch(scope,()=>reloads++);
 clients[1].emit('ready');
 await hints.mark(scope);
 assert.equal(reloads,0);
 assert.equal(await hints.read(scope),true);
 assert.equal(await hints.read(other),false);
 clients[1].emit('message',clients[1].channel,'reload');
 assert.equal(reloads,1);
 data.clear();
 assert.equal(await hints.read(scope),false);
 await hints.mark(scope);
 await hints.invalidate(scope);
 assert.equal(data.size,0);
 clients[0].get=async()=>{throw Error();};
 assert.equal(await hints.read(scope),false);
 assert.equal(hints.metrics.errors,1);
 assert.equal(hints.metrics.commands,11);
 clients[0].status='reconnecting';
 await hints.mark(scope);
 assert.equal(hints.metrics.dropped,2);
 clients[0].status='ready';
 await hints.mark(scope);
 assert.equal(data.size,1);
 t.diagnostic(JSON.stringify(hints.metrics));
 hints.close();
});

import {localQuota,retrySeconds} from '../src/testnet/quota.ts';
test('local quota reserves priority and respects Retry-After across reconnects',async()=>{
 let now=1700000000000;
 const admit=localQuota(()=>now);
 for(let i=0;i<32;i++)assert.ok(await admit('poll',0));
 assert.equal(await admit('poll',0),false);
 assert.ok(await admit('reconcile',0));
 assert.ok(await admit('emergency',0));
 assert.equal(retrySeconds(new Date(now+5000).toUTCString(),now),5);
 assert.equal(retrySeconds(null,now),60);
 await admit('poll',retrySeconds('10',now));
 now+=9000;
 assert.equal(await admit('poll',0),false);
 now+=1000;
 assert.ok(await admit('poll',0));
});
