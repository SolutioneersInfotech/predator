import WebSocket from "ws";
import {createServer} from "node:net";
import {listenOnLoopback,loopbackPort} from "./fixtures/loopback.mjs";
import {once} from "node:events";
import {test} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {admin} from '../db/scripts/admin.mjs';import {startRuntime} from '../src/runtime/api.ts';
import {createSessionAuthority} from '../src/session/authority.ts';import {runWorker} from '../src/runtime/worker.ts';
function listen(env,issuer){
 return listenOnLoopback(env.PORT,port=>{
  env.PORT=port;
  env.TA_ORIGIN='http://127.0.0.1:'+port;
  return startRuntime(env,issuer);
 });
}
const first={tenantId:randomUUID(),memberId:randomUUID()};
test('standard runtime serves nonfixture scoped APIs, worker lifecycle and restart; rejects demo sign-in',{timeout:90000},async t=>{
 const binding={issuer:'normal-test',subject:'normal-subject',...first,accounts:{PAPER:randomUUID(),BACKTEST:randomUUID()},permissions:['bot.manage','research.read','research.run','strategy.read','operation.read','audit.read','picks.read','notifications.manageOwn']};
 // Test-owned non-fixture identities and anchors; never mutate shared reviewer fixtures.
 for(const mode of ['paper','backtest']){const db=await admin('ta_'+mode);try{
 await db.query("insert into ta.tenant values($1,'active')",[binding.tenantId]);
 await db.query("insert into ta.member values($1,$2,$3,$4,'active')",[binding.tenantId,binding.memberId,binding.issuer,binding.subject]);
 const account=binding.accounts[mode.toUpperCase()];
 await db.query("insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state) values($1::uuid,$2,$3,'fixture',encode(sha256($1::uuid::text::bytea),'hex'),'netted','USD','ready')",[binding.tenantId,account,mode.toUpperCase()]);
 await db.query('insert into ta.account_grant values($1,$2,$3)',[binding.tenantId,account,binding.memberId]);
 await db.query('insert into ta.b11_anchor values($1,$2,$3)',[binding.tenantId,account,binding.memberId]);
 await db.query("insert into ta.capability_grant select $1,$2,cap_id from ta.capability_grant where tenant_id='00000000-0000-4000-8000-000000000001' and account_id=$3",[binding.tenantId,account,mode==='paper'?'b1100000-0000-4000-8000-000000000001':'b1110000-0000-4000-8000-000000000001']);
 }finally{await db.end();}}
 const port=await loopbackPort();
 const env={...process.env,B11_OFFLINE_DEMO:'0',PORT:port,TA_ORIGIN:'http://127.0.0.1:'+port,TA_BINDINGS:JSON.stringify([binding])};
 const authority=createSessionAuthority(env);
 t.after(()=>authority.close());
 const session=await authority.issue(binding.issuer,binding.subject,binding.tenantId);
 const fixture=await authority.issue('fixture','second','00000000-0000-4000-8000-000000000005');
 const issuer={authorizationEndpoint:'https://issuer.invalid/authorize',clientId:'test',exchange:async()=>{throw Error('No external issuer used');}};
 let runtime=await listen(env,issuer),controller,worker,socket;
 const call=async(path,{body,token=session.token,csrf=session.session.csrfToken}={})=>{
 const r=await fetch(runtime.origin+'/api/v1'+path,{method:body?'POST':'GET',headers:{Cookie:'__Host-ta_session='+token,Origin:runtime.origin,'X-CSRF-Token':csrf,'Content-Type':'application/json','Idempotency-Key':randomUUID()},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,value:await r.json().catch(()=>null)};};
 try{
  assert.equal((await call('/continuous?profile=broker-selection-v1',{token:''})).status,401);
  assert.equal((await call('/continuous',{token:fixture.token,csrf:fixture.session.csrfToken})).status,401);
  assert.equal((await call('/demo/session',{body:{}})).status,404);
  assert.equal((await call('/broker-connections',{token:''})).status,401);
  const directory=await call('/broker-connections');assert.equal(directory.status,200);
  assert.ok(directory.value.items.every(item=>!item.execution&&item.connection==='unavailable'));
  assert.equal((await call('/broker-connections/upstox/connect',{body:{environment:'upstox-read'}})).status,403);
  if(env.TA_TESTNET_SECRET_KEY){
   const broker=await call('/testnet/broker');
   assert.equal(broker.status,200);
   assert.equal(broker.value.state,'disconnected');
  }

  const catalogue=await call('/continuous?profile=broker-selection-v1');assert.equal(catalogue.status,200);assert.equal(catalogue.value.brokers.length,2);
  assert.equal((await call('/futures/PAPER/catalogue')).status,200);
  assert.equal((await call('/futures/BACKTEST/catalogue')).status,200);
  assert.equal((await call('/demo/profile')).status,200);
  assert.equal((await call('/expert-picks')).status,200);
  const created=await call('/continuous?profile=broker-selection-v1',{body:{action:'create',instrument:'fixture.btc.paper.1',variant:'TA-001.futures@1',frame:'5m',scenario:'up',capital:'3200.01'}});assert.equal(created.status,200);
  const id=created.value.id;
  const ask=(overrides={},extra={})=>call('/copilot/ask',{body:{mode:"paper",accountId:binding.accounts.PAPER,provider:"synthetic-primary",question:"Show my bots",...overrides},...extra});
  const scoped=await ask();
  assert.equal(scoped.status,200);
  assert.equal(scoped.value.source,"paper");
  assert.equal(scoped.value.rows.length,1);
  assert.equal((await ask({accountId:randomUUID()})).status,403);
  assert.equal((await ask({provider:"synthetic-secondary"})).value.rows.length,0);
  assert.equal((await ask({},{csrf:"invalid"})).status,403);
  const denied=await ask({question:"Buy BTCUSD"});
  assert.equal(denied.value.topic,"blocked");
  assert.equal(denied.value.rows.length,0);
  assert.equal((await ask({question:"Show my portfolio"})).value.rows.length,1);
  const ticket=await call('/ws-tickets',{body:{}});
  assert.equal(ticket.status,200);
  socket=new WebSocket(runtime.origin.replace('http:', 'ws:')+'/ws/v1','tradeastra.v1',{
   origin:runtime.origin,headers:{Cookie:'__Host-ta_session='+session.token}
  });
  const receive=async()=>JSON.parse(String((await once(socket,'message',{signal:AbortSignal.timeout(10000)}))[0]));
  await once(socket,'open');
  socket.send(JSON.stringify({type:'authenticate',ticket:ticket.value.ticket}));
  assert.equal((await receive()).type,'authenticated');
  socket.send(JSON.stringify({type:'watch.v1',requestId:randomUUID(),topic:'paper.account',
   scope:{tenantId:binding.tenantId,mode:'PAPER',accountId:binding.accounts.PAPER}}));
  const initial=await receive();
  assert.equal(initial.type,'snapshot.v1');
  assert.deepEqual(initial.data,(await call('/continuous?profile=broker-selection-v1')).value.items);
  assert.equal((await call('/continuous?profile=broker-selection-v1',{body:{action:'create',instrument:'fixture.btc.paper.1',variant:'TA-001.futures@1',frame:'5m',scenario:'up',capital:'3200.01',brokerSelection:{provider:'synthetic-primary',environment:'PAPER',accountId:binding.accounts.BACKTEST}}})).status,404);
  assert.equal((await call('/continuous',{body:{action:'start',id,revision:'1'},csrf:'wrong'})).status,403);
  assert.equal((await call('/continuous',{body:{action:'start',id,revision:'1'}})).status,200);
  const started=await receive();
  assert.equal(started.type,'update.v1');
  assert.equal(started.sequence,2);
  assert.equal(started.data.find(bot=>bot.id===id).state,'running');
  socket.close();
  controller=new AbortController();worker=runWorker(env,controller.signal);
  let found;for(let i=0;i<100;i++){const board=await call('/continuous');found=board.value?.items?.find(x=>x.id===id);if(found?.cursor>=18)break;await new Promise(r=>setTimeout(r,150));}assert.ok(found?.cursor>=18);
  controller.abort();await worker;found=(await call('/continuous')).value.items.find(x=>x.id===id);
  assert.equal((await call('/continuous',{body:{action:'pause',id,revision:'2'}})).status,200);
  await runtime.close();runtime=await listen(env,issuer);
  const restored=(await call('/continuous')).value.items.find(x=>x.id===id);assert.equal(restored.state,'paused');assert.equal(restored.cursor,found.cursor);
  controller=new AbortController();worker=runWorker(env,controller.signal);
  let flat;for(let i=0;i<100;i++){flat=(await call('/continuous')).value.items.find(x=>x.id===id);if(flat.cursor>=24)break;await new Promise(r=>setTimeout(r,150));}assert.equal(flat.lots,0);assert.equal(flat.fills.length,4);controller.abort();await worker;
  await assert.rejects(startRuntime({...env,B04_PAPER_PASSWORD:'invalid'},issuer));
  // Redis-mode intelligence and assistant admission each open a TCP connection.
  // Use an isolated local sink (no external Redis, provider, data or credentials)
  // and require normal runtime shutdown to disconnect it.
  await runtime.close();
  const sockets=new Set();
  const redis=createServer(s=>{sockets.add(s);s.on('close',()=>sockets.delete(s));s.on('error',()=>{});s.resume();});
  redis.listen(0,'127.0.0.1');
  await once(redis,'listening');
  try{
   const connecting=AbortSignal.timeout(5000);
   runtime=await listen({...env,CACHE_PROVIDER:'redis',REDIS_URL:'redis://127.0.0.1:'+redis.address().port},issuer);
   while(sockets.size<2)await once(redis,"connection",{signal:connecting});
   // Redis clients close independently. A single socket closing cannot establish
   // that every client has disconnected, even after the runtime stops listening.
   await runtime.close();
   const signal=AbortSignal.timeout(5000);
   await Promise.all([...sockets].map(client=>once(client,'close',{signal})));
   assert.equal(sockets.size,0);
  }finally{for(const s of sockets)s.destroy();await new Promise(r=>redis.close(r));}
 }finally{controller?.abort();socket?.terminate();await worker?.catch(()=>{});await runtime.close();}
});
