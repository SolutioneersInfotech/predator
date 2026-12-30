import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {isolatedContinuousApi} from './fixtures/continuous-api.mjs';
import {futuresValid} from '../src/derivatives/api/validation.ts';
import {continuousRuntime} from '../src/derivatives/continuous/runtime.ts';
import {admin} from '../db/scripts/admin.mjs';
import {paperProfiles} from '../src/brokers/paper.ts';
test('broker discovery/enrollment preserves grants, legacy schemas, receipts and isolated simulation',{timeout:90000},async t=>{
 const env={...process.env,B132B_OFFLINE_PAPER:'1'},api=await isolatedContinuousApi(env),worker=continuousRuntime(env);
 t.after(()=>Promise.all([api.close(),worker.close()]));
 function client(){let cookie,csrf;return async(path,{body,status=200,key=randomUUID(),headers={}}={})=>{
  const method=body?'POST':'GET';const r=await fetch(api.origin+'/api/v1'+path,{method,headers:{Cookie:cookie??'',
   'X-CSRF-Token':csrf??'',...(body?{Origin:api.origin,'Content-Type':'application/json','Idempotency-Key':key}:{}),...headers},
   ...(body?{body:JSON.stringify(body)}:{})});
  const v=await r.json().catch(()=>null);assert.equal(r.status,status,path+' '+JSON.stringify(v));
  if(path==='/demo/session'&&r.ok){cookie=r.headers.get('set-cookie').split(';')[0];csrf=v.csrfToken;}return v;
 };}
 const db=await admin('ta_paper');t.after(()=>db.end());
 const a=client(),b=client(),anon=client(),path='/continuous?profile=broker-selection-v1';
 await anon(path,{status:401});
 for(const [c,name] of [[a,'first'],[b,'second']])await c('/demo/session',{body:{},headers:{'X-TradeAstra-Demo':name}});
 const board=()=>a(path);let discovery=await board();assert.ok(futuresValid('BrokerBotBoard',discovery));
 assert.equal(discovery.brokers.length,2);assert.equal(discovery.brokers[0].accounts[0].id,api.actors.first.accountId);
 const input={action:'create',instrument:'fixture.btc.paper.1',variant:'TA-001.futures@1',frame:'5m',scenario:'up',capital:'3200.01'};
 const selection={provider:'synthetic-secondary',environment:'PAPER',accountId:api.actors.first.accountId};
 await a(path,{body:{...input,brokerSelection:{...selection,environment:'LIVE'}},status:422});
 await a('/continuous',{body:{...input,brokerSelection:selection},status:422});
 await a(path,{body:{...input,brokerSelection:{...selection,accountId:api.actors.second.accountId}},status:404});
 await a(path,{body:{...input,instrument:'synthetic.wti.1',scenario:'synthetic',brokerSelection:selection},status:422});
 const key=randomUUID(),secondary=await a(path,{body:{...input,brokerSelection:selection},key});
 assert.deepEqual(await a(path,{body:{...input,brokerSelection:selection},key}),secondary);
 await a(path,{body:{...input,brokerSelection:{...selection,provider:'synthetic-primary'}},key,status:409});
 await a(path,{body:{...input,capital:'4000',brokerSelection:selection},key,status:409});
 const previewKey=randomUUID();
 await db.query("insert into ta.futures_api_receipt values($1,$2,$3,'preview',$4,$5,null)",
  [api.actors.first.tenantId,api.actors.first.accountId,previewKey,JSON.stringify({selection:'preview'}),JSON.stringify({previewId:randomUUID()})]);
 // A preview result is not a bot binding; reuse must be a conflict, never a lookup/schema failure.
 await a(path,{body:{...input,brokerSelection:selection},key:previewKey,status:409});
 await a('/continuous',{body:input,key:previewKey,status:409});
 const primary=await a('/continuous',{body:input});
 const ids=[secondary.id,primary.id];
 discovery=await board();assert.equal(discovery.items.find(x=>x.id===secondary.id).brokerSelection.provider,'synthetic-secondary');
 assert.equal(discovery.items.find(x=>x.id===primary.id).brokerSelection.provider,'synthetic-primary');
 for(const [p,s] of [['/continuous','BotBoard'],['/continuous?profile=multimarket-v1','MultiMarketBotBoard']]){
  const old=await a(p);assert.ok(futuresValid(s,old));assert.ok(old.items.every(x=>!('brokerSelection' in x)));
 }
 assert.equal((await b(path)).items.length,0);
 await b(path,{body:{action:'start',id:secondary.id,revision:'1'},status:404});
 await a(path,{body:{action:'start',id:secondary.id,revision:'1'},headers:{'X-CSRF-Token':'invalid'},status:403});
 const scope=api.actors.first;
 for(const id of ids){
  const lifecycleKey=randomUUID();
  await a(path,{body:{action:'start',id,revision:'1'},key:lifecycleKey});
  await a(path,{body:{...input,brokerSelection:selection},key:lifecycleKey,status:409});
  await a(path,{body:{action:'start',id,revision:'1'},status:412});
  assert.equal(await worker.pass(scope,id,12),12);
  await new Promise(r=>setTimeout(r,150));assert.equal(await worker.pass(scope,id,6),6);
  await a(path,{body:{action:'pause',id,revision:'2'}});
  await new Promise(r=>setTimeout(r,150));assert.equal(await worker.pass(scope,id,6),6);
 }
 const gold=await a(path,{body:{...input,instrument:'synthetic.gold.1',scenario:'synthetic',brokerSelection:selection}});
 assert.ok((await board()).items.some(x=>x.id===gold.id&&x.brokerSelection.provider===selection.provider));
 const reports=(await board()).items;
 for(const id of ids){const r=reports.find(x=>x.id===id);assert.equal(r.equity,'3199.14936436');assert.equal(r.lots,0);assert.equal(r.fills.length,4);}
 assert.notEqual(ids[0],ids[1]);
 const stored=await db.query('select provider,instruments from ta.paper_broker_profile order by provider');
 assert.deepEqual(stored.rows,paperProfiles.map(p=>({provider:p.provider,instruments:[...p.instruments]})));
 await db.query('delete from ta.account_grant where tenant_id=$1 and account_id=$2 and user_id=$3',[scope.tenantId,scope.accountId,scope.memberId]);
 await a(path,{status:403});
});
