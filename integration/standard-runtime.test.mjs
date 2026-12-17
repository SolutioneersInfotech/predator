import {test} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {admin} from '../db/scripts/admin.mjs';import {startRuntime} from '../src/runtime/api.ts';
import {createSessionAuthority} from '../src/session/authority.ts';import {runWorker} from '../src/runtime/worker.ts';
const first={tenantId:'00000000-0000-4000-8000-000000000001',memberId:'00000000-0000-4000-8000-000000000002'};
test('standard runtime serves nonfixture scoped APIs, worker lifecycle and restart; rejects demo sign-in',{timeout:90000},async t=>{
 const previous=[];t.after(async()=>{for(const p of previous){const db=await admin(p.database);try{await db.query("update ta.member set issuer=$1,subject=$2 where tenant_id=$3 and user_id=$4",[p.issuer,p.subject,first.tenantId,first.memberId]);}finally{await db.end();}}});
 const binding={issuer:'normal-test',subject:'normal-subject',...first,accounts:{PAPER:'b1100000-0000-4000-8000-000000000001',BACKTEST:'b1110000-0000-4000-8000-000000000001'},permissions:['bot.manage','research.read','research.run','strategy.read','operation.read','audit.read','picks.read','notifications.manageOwn']};
 // Change identities in this disposable fixture database only; no normal runtime provisioning/migration writes identities.
 for(const mode of ['paper','backtest']){const db=await admin('ta_'+mode);try{const prior=await db.query('select issuer,subject from ta.member where tenant_id=$1 and user_id=$2',[first.tenantId,first.memberId]);previous.push({database:'ta_'+mode,...prior.rows[0]});await db.query('update ta.member set issuer=$1,subject=$2 where tenant_id=$3 and user_id=$4',[binding.issuer,binding.subject,binding.tenantId,binding.memberId]);}finally{await db.end();}}
 const env={...process.env,B11_OFFLINE_DEMO:'0',PORT:'35648',TA_ORIGIN:'http://127.0.0.1:35648',TA_BINDINGS:JSON.stringify([binding])};
 const authority=createSessionAuthority(env);const session=await authority.issue(binding.issuer,binding.subject,binding.tenantId);
 const fixture=await authority.issue('fixture','second','00000000-0000-4000-8000-000000000005');
 const issuer={authorizationEndpoint:'https://issuer.invalid/authorize',clientId:'test',exchange:async()=>{throw Error('No external issuer used');}};
 let runtime=await startRuntime(env,issuer),controller;let worker;
 const call=async(path,{body,token=session.token,csrf=session.session.csrfToken}={})=>{
 const r=await fetch(runtime.origin+'/api/v1'+path,{method:body?'POST':'GET',headers:{Cookie:'__Host-ta_session='+token,Origin:runtime.origin,'X-CSRF-Token':csrf,'Content-Type':'application/json','Idempotency-Key':randomUUID()},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,value:await r.json().catch(()=>null)};};
 try{
  assert.equal((await call('/continuous?profile=broker-selection-v1',{token:''})).status,401);
  assert.equal((await call('/continuous',{token:fixture.token,csrf:fixture.session.csrfToken})).status,401);
  assert.equal((await call('/demo/session',{body:{}})).status,404);
  const catalogue=await call('/continuous?profile=broker-selection-v1');assert.equal(catalogue.status,200);assert.equal(catalogue.value.brokers.length,2);
  assert.equal((await call('/futures/PAPER/catalogue')).status,200);
  assert.equal((await call('/futures/BACKTEST/catalogue')).status,200);
  assert.equal((await call('/demo/profile')).status,200);
  assert.equal((await call('/expert-picks')).status,200);
  const created=await call('/continuous?profile=broker-selection-v1',{body:{action:'create',instrument:'fixture.btc.paper.1',variant:'TA-001.futures@1',frame:'5m',scenario:'up',capital:'3200.01'}});assert.equal(created.status,200);
  const id=created.value.id;
  assert.equal((await call('/continuous?profile=broker-selection-v1',{body:{action:'create',instrument:'fixture.btc.paper.1',variant:'TA-001.futures@1',frame:'5m',scenario:'up',capital:'3200.01',brokerSelection:{provider:'synthetic-primary',environment:'PAPER',accountId:binding.accounts.BACKTEST}}})).status,404);
  assert.equal((await call('/continuous',{body:{action:'start',id,revision:'1'},csrf:'wrong'})).status,403);
  assert.equal((await call('/continuous',{body:{action:'start',id,revision:'1'}})).status,200);
  controller=new AbortController();worker=runWorker(env,controller.signal);
  let found;for(let i=0;i<100;i++){const board=await call('/continuous');found=board.value?.items?.find(x=>x.id===id);if(found?.cursor>=18)break;await new Promise(r=>setTimeout(r,150));}assert.ok(found?.cursor>=18);
  controller.abort();await worker;found=(await call('/continuous')).value.items.find(x=>x.id===id);
  assert.equal((await call('/continuous',{body:{action:'pause',id,revision:'2'}})).status,200);
  await runtime.close();runtime=await startRuntime(env,issuer);
  const restored=(await call('/continuous')).value.items.find(x=>x.id===id);assert.equal(restored.state,'paused');assert.equal(restored.cursor,found.cursor);
  controller=new AbortController();worker=runWorker(env,controller.signal);
  let flat;for(let i=0;i<100;i++){flat=(await call('/continuous')).value.items.find(x=>x.id===id);if(flat.cursor>=24)break;await new Promise(r=>setTimeout(r,150));}assert.equal(flat.lots,0);assert.equal(flat.fills.length,4);controller.abort();await worker;
  await assert.rejects(startRuntime({...env,B04_PAPER_PASSWORD:'invalid'},issuer));
 }finally{controller?.abort();await worker?.catch(()=>{});await runtime.close();await authority.close();}
});
