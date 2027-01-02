import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openWatch} from '../src/session/delivery.ts';
import {createStreamFoundation} from '../src/session/streams.ts';
const scope={tenantId:randomUUID(),accountId:randomUUID(),mode:'PAPER'};
const member=randomUUID(),request={type:'watch.v1',requestId:randomUUID(),scope,topic:'testnet.changed'};
const session={tenantId:scope.tenantId,userId:member,sessionRevision:'1',expiresAt:new Date(Date.now()+60000).toISOString(),csrfToken:'fixture',permissions:['stream.read','account.read','bot.manage','audit.read']};
const proof={token:'fixture-only-token',session,origin:'https://fixture.invalid',fetchSite:'same-origin'};
test('scoped watch requires actual bound proof, never falls back, and emits only digest',async()=>{
 let fallback=0,scoped=0,digest='a'.repeat(64);
 const w=await openWatch(request,{watermark:async()=>{fallback++;return 'b'.repeat(64);},scopedWatermark:async(s,p)=>{assert.deepEqual(s,scope);assert.deepEqual(p,proof);scoped++;return digest;}},member);
 await assert.rejects(w.next(),/permission_denied/);
 await assert.rejects(w.next([], {...proof,session:{...session,tenantId:randomUUID()}}),/permission_denied/);
 await assert.rejects(w.next([], {...proof,session:{...session,userId:randomUUID()}}),/permission_denied/);
 const first=await w.next(session.permissions,proof);assert.equal(first.sequence,1);assert.equal(first.data,digest);assert.ok(!JSON.stringify(first).includes(proof.token));
 assert.equal(await w.next(session.permissions,proof),undefined);
 digest='malformed';await assert.rejects(w.next(session.permissions,proof),/invalid_projection/);
 digest='b'.repeat(64);assert.equal((await w.next(session.permissions,proof)).sequence,2);assert.equal(fallback,0);assert.equal(scoped,4);
});
test('unsupported scoped topics and unbounded client limits fail closed',async()=>{
 await assert.rejects(openWatch(request,{},member),/unsupported_combination/);
 await assert.rejects(openWatch({...request,topic:'market.tickers',symbols:['BTCUSD']},{},member),/unsupported_combination/);
 const options={origin:'https://fixture.invalid',readSession:async()=>session,authorize:async()=>true};
 for(const maxClients of [0,129,1.5,NaN])assert.throws(()=>createStreamFoundation({...options,maxClients}),/Invalid stream client limit/);
 const valid=createStreamFoundation({...options,maxClients:4});valid.close();
});
