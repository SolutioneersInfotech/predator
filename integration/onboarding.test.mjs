import {test} from 'node:test';import assert from 'node:assert/strict';import {randomUUID,randomBytes} from 'node:crypto';import {execFileSync} from 'node:child_process';
import {admin} from '../db/scripts/admin.mjs';import {identityDirectory} from '../src/runtime/directory.ts';import {startRuntime} from '../src/runtime/api.ts';import {runWorker} from '../src/runtime/worker.ts';import {mergeBindings,permissionsForIdentity} from '../src/runtime/config.ts';import {continuousRuntime} from '../src/derivatives/continuous/runtime.ts';

test('database onboarding is policy-bound, idempotent, isolated and resumes a partial two-database provision',async()=>{
 const issuer='https://'+randomUUID()+'.invalid',subject=randomUUID();
 const env={...process.env,TA_IDENTITY_STORE:'database',TA_BINDINGS:undefined,PORT:'35647',TA_ORIGIN:'http://127.0.0.1:35647',B11_OFFLINE_DEMO:'0',B15_PAPER_ONBOARDING_PASSWORD:randomBytes(32).toString('hex'),B15_BACKTEST_ONBOARDING_PASSWORD:randomBytes(32).toString('hex')};
 execFileSync(process.execPath,['db/scripts/provision-onboarding.mjs'],{env,stdio:'pipe'});
 const directory=identityDirectory(env),paper=await admin('ta_paper'),backtest=await admin('ta_backtest');
 try{
  await assert.rejects(directory.enroll(issuer,subject));assert.equal((await directory.list()).some(b=>b.issuer===issuer),false);
  await paper.query("insert into ta.onboarding_policy values($1,true,clock_timestamp()+interval '1 hour',2,'synthetic-paper-v1')",[issuer]);
  await assert.rejects(directory.enroll(issuer,subject),/onboarding denied/); // BACKTEST not approved: PAPER remains pending, not session authority.
  assert.equal((await directory.list(issuer,subject)).length,0);
  await paper.query("update ta.onboarding_policy set expires_at=clock_timestamp()-interval '1 second' where issuer=$1",[issuer]);
  await assert.rejects(directory.enroll(issuer,subject),/onboarding denied/);
  await paper.query("update ta.onboarding_policy set enabled=false where issuer=$1",[issuer]);
  await assert.rejects(directory.enroll(issuer,subject),/onboarding denied/);
  await paper.query("update ta.onboarding_policy set enabled=true,expires_at=clock_timestamp()+interval '1 hour' where issuer=$1",[issuer]);
  const pending=(await paper.query('select * from ta.runtime_binding where issuer=$1',[issuer])).rows[0];assert.equal(pending.state,'pending');
  await backtest.query("insert into ta.onboarding_policy values($1,true,clock_timestamp()+interval '1 hour',2,'synthetic-paper-v1')",[issuer]);
  const {Pool:PgPool}=await import('pg');const mirrorPool=new PgPool({host:env.B03_HOST,port:Number(env.B03_PORT),database:'ta_backtest',user:'ta_backtest_onboarding',password:env.B15_BACKTEST_ONBOARDING_PASSWORD});
  try{const foreign=randomUUID();await backtest.query("insert into ta.tenant values($1,'active')",[foreign]);
   await assert.rejects(mirrorPool.query('select ta.onboard_identity($1,$2,$3,false)',[issuer,randomUUID(),{issuer,subject:randomUUID(),state:'pending',permissions:['bot.manage','audit.read'],tenant_id:foreign,member_id:randomUUID(),paper_id:randomUUID(),backtest_id:randomUUID()}]));
   const sub=randomUUID();await assert.rejects(mirrorPool.query('select ta.onboard_identity($1,$2,$3,false)',[issuer,sub,{issuer,subject:sub,state:'pending',permissions:['bot.manage','audit.read'],tenant_id:foreign,member_id:randomUUID(),paper_id:randomUUID(),backtest_id:randomUUID()}]),/foreign tenant denied/);
  }finally{await mirrorPool.end();}
  const [a,b]=await Promise.all([directory.enroll(issuer,subject),directory.enroll(issuer,subject)]);assert.deepEqual(a,b);assert.equal(a.accounts.PAPER,pending.paper_id);
  const other=await directory.enroll(issuer,randomUUID());assert.notEqual(other.tenantId,a.tenantId);assert.notEqual(other.accounts.PAPER,a.accounts.PAPER);
  await assert.rejects(directory.enroll(issuer,randomUUID())); // quota preserved
  const authority=(await import('../src/session/authority.ts')).createSessionAuthority(env,false,[],{allowFixture:false,permissions:async r=>{
   return permissionsForIdentity(mergeBindings([],await directory.list(r.issuer,r.subject)),r);
  }});
  try{const s=await authority.issue(issuer,subject,a.tenantId);assert.ok(s.session.permissions.includes('bot.manage'));assert.equal(s.session.permissions.includes('research.read'),false);assert.equal(await authority.authorize(s.token,{tenantId:other.tenantId,mode:'PAPER',accountId:other.accounts.PAPER}),false);
   await assert.rejects(authority.switchTenant(s.token,other.tenantId,s.session.csrfToken));
   await paper.query("update ta.runtime_binding set permissions=ARRAY['audit.read'] where issuer=$1 and subject=$2",[issuer,subject]);
   let executed=false;await assert.rejects(authority.withSession(s.token,s.session,async()=>{executed=true;}));assert.equal(executed,false);
   await paper.query("update ta.runtime_binding set state='revoked' where issuer=$1 and subject=$2",[issuer,subject]);await assert.rejects(authority.read(s.token));await assert.rejects(directory.enroll(issuer,subject));
  }finally{await authority.close();}
  const legacy={issuer:'https://'+randomUUID()+'.invalid',subject:randomUUID(),tenantId:randomUUID(),memberId:randomUUID(),accounts:{PAPER:randomUUID(),BACKTEST:randomUUID()},permissions:['bot.manage','audit.read']};
  const legacyEnv={...env,TA_BINDINGS:JSON.stringify([legacy]),TA_PROVISION_NONFIXTURE:'1',TA_IMPORT_BINDINGS:'preserve-existing'};
  execFileSync(process.execPath,['--import','tsx','db/scripts/provision-runtime.mjs','--apply'],{env:legacyEnv,stdio:'pipe'});
  const before=(await paper.query('select row_to_json(a) facts from ta.account a where tenant_id=$1',[legacy.tenantId])).rows;
  for(let i=0;i<2;i++)execFileSync(process.execPath,['--import','tsx','db/scripts/import-runtime-bindings.mjs','--apply'],{env:legacyEnv,stdio:'pipe'});
  assert.deepEqual((await directory.list(legacy.issuer,legacy.subject))[0],{...legacy,state:'ready'});
  assert.deepEqual((await paper.query('select row_to_json(a) facts from ta.account a where tenant_id=$1',[legacy.tenantId])).rows,before);
  // A persisted revocation is a tombstone, not an absent mapping. It defeats the
  // overlapping environment binding on session reads and on financial worker cuts.
  const legacyAuthority=(await import('../src/session/authority.ts')).createSessionAuthority(legacyEnv,false,[],{allowFixture:false,permissions:async r=>permissionsForIdentity(mergeBindings([legacy],await directory.list(r.issuer,r.subject)),r)});
  const legacySession=await legacyAuthority.issue(legacy.issuer,legacy.subject,legacy.tenantId);
  const legacyRuntime=continuousRuntime(legacyEnv);
  try{
   const legacyScope={tenantId:legacy.tenantId,memberId:legacy.memberId,accountId:legacy.accounts.PAPER};
   assert.equal((await legacyRuntime.list(legacyScope)).length,0);
   const runningId=randomUUID();
   await legacyRuntime.enroll(legacyScope,runningId,'TA-001.futures@1','5m','3200');
   await legacyRuntime.control(legacyScope,runningId,'start');
   assert.equal(await legacyRuntime.pass(legacyScope,runningId,1),1);

   await paper.query('update ta.member set subject=$3 where tenant_id=$1 and user_id=$2',[legacy.tenantId,legacy.memberId,randomUUID()]);
   await assert.rejects(legacyRuntime.list({tenantId:legacy.tenantId,memberId:legacy.memberId,accountId:legacy.accounts.PAPER}),/runtime mapping revoked/);
   await paper.query('update ta.member set subject=$3 where tenant_id=$1 and user_id=$2',[legacy.tenantId,legacy.memberId,legacy.subject]);
   await paper.query("update ta.runtime_binding set state='revoked' where issuer=$1 and subject=$2",[legacy.issuer,legacy.subject]);
   assert.equal((await directory.list(legacy.issuer,legacy.subject))[0].state,'revoked');
   assert.deepEqual(mergeBindings([legacy],await directory.list(legacy.issuer,legacy.subject)),[]);
   await assert.rejects(legacyAuthority.read(legacySession.token));
   await assert.rejects(directory.enroll(legacy.issuer,legacy.subject));
   await assert.rejects(legacyRuntime.list(legacyScope),/runtime mapping revoked/);
   await assert.rejects(legacyRuntime.pass(legacyScope,runningId,1),/runtime mapping revoked/);
   assert.equal((await legacyRuntime.list({tenantId:other.tenantId,memberId:other.memberId,accountId:other.accounts.PAPER})).length,0);
  }finally{await legacyRuntime.close();await legacyAuthority.close();}
  // Revoked legacy bindings no longer make startup fail for other valid users.
  const overlapApi=await startRuntime(legacyEnv,{clientId:'offline',authorizationEndpoint:issuer+'/auth',exchange:async()=>({issuer,subject,tenantId:a.tenantId})});await overlapApi.close();
  const overlapAbort=new AbortController();setTimeout(()=>overlapAbort.abort(),300);
  await runWorker(legacyEnv,overlapAbort.signal);

  const runtime=await startRuntime(env,{clientId:'offline',authorizationEndpoint:issuer+'/auth',exchange:async()=>({issuer,subject:other.subject,tenantId:other.tenantId})});await runtime.close();
  const abort=new AbortController();const worker=runWorker({...env,B15_PAPER_ONBOARDING_PASSWORD:undefined,B15_BACKTEST_ONBOARDING_PASSWORD:undefined},abort.signal);setTimeout(()=>abort.abort(),500);await worker;
  // Restricted service cannot edit policy, identities, grants, balances or stored bindings directly.
  const {Pool}=await import('pg');const pool=new Pool({host:env.B03_HOST,port:Number(env.B03_PORT),database:'ta_paper',user:'ta_paper_onboarding',password:env.B15_PAPER_ONBOARDING_PASSWORD});
  try{for(const table of ['onboarding_policy','runtime_binding','tenant','member','account','account_grant','posting'])await assert.rejects(pool.query('select * from ta.'+table));}finally{await pool.end();}
 }finally{await directory.close();await paper.end();await backtest.end();}
});
