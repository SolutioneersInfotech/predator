import test from 'node:test';
import assert from 'node:assert/strict';
import edge from '../deploy/gcp/edge.mjs';
test('edge pins upstream and protects the callback redirect and cookies',async t=>{
 const origin='https://tradeastra.solutioneers.in';
 const env={INGRESS_KEY:crypto.randomUUID()};
 const mock=t.mock.method(globalThis,'fetch',async(url,init)=>{
  assert.equal(url.href,'https://ta-origin.solutioneers.in/api/v1/auth/callback?state=opaque');
  assert.equal(init.headers.get('X-TradeAstra-Ingress'),env.INGRESS_KEY);
  assert.equal(init.headers.get('Origin'),origin);
  assert.equal(init.redirect,'manual');
  return new Response(null,{status:303,headers:{Location:'/', 'Set-Cookie':'sample=value; Secure; HttpOnly'}});
 });
 for(const url of [origin+'/health','https://other.invalid/api/v1/session','http://tradeastra.solutioneers.in/api/v1/session'])
  assert.equal((await edge.fetch(new Request(url),env)).status,403);
 assert.equal(mock.mock.callCount(),0);
 const res=await edge.fetch(new Request(origin+'/api/v1/auth/callback?state=opaque',{headers:{Origin:origin,'X-TradeAstra-Ingress':'spoof'}}),env);
 assert.equal(res.status,303);
 assert.match(res.headers.get('set-cookie'),/HttpOnly/);
});
