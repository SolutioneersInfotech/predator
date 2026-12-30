import {runWorker} from '../src/runtime/worker.ts';
import {identityDirectory} from '../src/runtime/directory.ts';import {admin} from '../db/scripts/admin.mjs';import {randomBytes} from 'node:crypto';
import {request} from 'node:http';
import {test} from 'node:test';import assert from 'node:assert/strict';import {randomUUID,generateKeyPairSync,createHash} from 'node:crypto';import {execFileSync} from 'node:child_process';import jwt from 'jsonwebtoken';
import {verifiedOidc} from '../src/session/oidc/issuer.ts';import {startRuntime} from '../src/runtime/api.ts';
import {loginStage} from '../src/session/loginDiagnostics.ts';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
for(const proxied of [false,true,'database'])test(`OIDC code/PKCE journey provisions isolated non-fixture anchors, survives restart and revokes sessions (HTTPS proxy=${proxied})`,async()=>{
 const database=proxied==='database';const issuer=database?'https://'+randomUUID()+'.invalid':'https://oidc.example',clientId='synthetic-client';let b={issuer,subject:randomUUID(),tenantId:randomUUID(),memberId:randomUUID(),accounts:{PAPER:randomUUID(),BACKTEST:randomUUID()},permissions:['bot.manage','research.read','audit.read']};
 const env={...process.env,B11_OFFLINE_DEMO:'0',PORT:'35649',TA_ORIGIN:proxied?'https://127.0.0.1:3443':'http://127.0.0.1:35649',TA_LOCAL_HTTPS_PROXY:proxied?'1':'0',TA_BINDINGS:JSON.stringify([b]),TA_PROVISION_NONFIXTURE:'1'};
 const directory=database?identityDirectory(env):undefined;
 if(database){
  delete env.TA_BINDINGS;env.TA_IDENTITY_STORE='database';
  env.B15_PAPER_ONBOARDING_PASSWORD=randomBytes(32).toString('hex');env.B15_BACKTEST_ONBOARDING_PASSWORD=randomBytes(32).toString('hex');
  execFileSync(process.execPath,['db/scripts/provision-onboarding.mjs'],{env,stdio:'pipe'});
  for(const mode of ['paper','backtest']){const db=await admin('ta_'+mode);try{await db.query("insert into ta.onboarding_policy values($1,true,clock_timestamp()+interval '1 hour',1,'synthetic-paper-v1')",[issuer]);}finally{await db.end();}}
 }
 if(!database)for(let i=0;i<2;i++)execFileSync(process.execPath,['--import','tsx','db/scripts/provision-runtime.mjs','--apply'],{env,stdio:'pipe'});
 const pair=generateKeyPairSync('rsa',{modulusLength:2048});let authorization,fail=false,invalidNonce=false,tokenSubject=b.subject;
 const metadata={issuer,authorization_endpoint:issuer+'/auth',token_endpoint:issuer+'/token',jwks_uri:issuer+'/jwks',response_types_supported:['code'],code_challenge_methods_supported:['S256'],id_token_signing_alg_values_supported:['RS256'],token_endpoint_auth_methods_supported:['none']};
 const adapter=await verifiedOidc({TA_OIDC_ISSUER:issuer,TA_OIDC_CLIENT_ID:clientId},[b],async(url,options)=>{
  if(fail)throw Error('mock outage');const path=new URL(url).pathname;
  if(path.includes('well-known'))return Response.json(metadata);
  if(path==='/jwks')return Response.json({keys:[{...pair.publicKey.export({format:'jwk'}),kid:'key',use:'sig',alg:'RS256'}]});
  const form=new URLSearchParams(String(options.body));assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'),authorization.searchParams.get('code_challenge'));
  return Response.json({access_token:'synthetic',token_type:'Bearer',id_token:jwt.sign({iss:issuer,sub:tokenSubject,aud:clientId,nonce:invalidNonce?'wrong':authorization.searchParams.get('nonce')},pair.privateKey,{algorithm:'RS256',keyid:'key',expiresIn:60})});
 },database?(iss,sub)=>{loginStage("identity_enrollment");return directory.enroll(iss,sub);}:undefined);
 let runtime=await startRuntime(env,adapter);
 // node:http preserves the actual ingress Host header; fetch may replace forbidden Host.
 const call=(path,options={})=>new Promise((resolve,reject)=>{
  const req=request({hostname:'127.0.0.1',port:env.PORT,path:'/api/v1'+path,method:options.method??'GET',headers:{Host:new URL(runtime.origin).host,...options.headers}},res=>{
   const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>{const headers=new Headers();for(let i=0;i<res.rawHeaders.length;i+=2)headers.append(res.rawHeaders[i],res.rawHeaders[i+1]);resolve(new Response(res.statusCode===204?null:Buffer.concat(chunks),{status:res.statusCode,headers}));});
  });req.setTimeout(5000,()=>req.destroy(Error('test request timeout')));req.on('error',reject);req.end(options.body);
 });
 const begin=async()=>{const response=await call('/auth/login');assert.equal(response.status,303);assert.equal(new URL(response.headers.get('location')).searchParams.get('redirect_uri'),env.TA_ORIGIN+'/api/v1/auth/callback');authorization=new URL(response.headers.get('location'));return {cookie:response.headers.getSetCookie()[0].split(';')[0],callback:'/auth/callback?code=mock-code&state='+authorization.searchParams.get('state')};};
 try{
  assert.equal((await call('/session',{headers:{Host:'wrong.invalid'}})).status,403);
  assert.equal((await call('/session',{headers:{Forwarded:'host=wrong.invalid'}})).status,403);
  assert.equal((await call('/session',{headers:{'X-Forwarded-Host':new URL(runtime.origin).host}})).status,403);
  let flow=await begin();assert.equal((await call(flow.callback+'&state=wrong',{headers:{cookie:flow.cookie}})).status,400);
  flow=await begin();invalidNonce=true;assert.equal((await call(flow.callback,{headers:{cookie:flow.cookie}})).status,400);invalidNonce=false;
  flow=await begin();fail=true;assert.equal((await call(flow.callback,{headers:{cookie:flow.cookie}})).status,400);fail=false;
  if(database)assert.equal((await directory.list(issuer,b.subject)).length,0);
  flow=await begin();const done=await call(flow.callback,{headers:{cookie:flow.cookie}});assert.equal(done.status,303);
  assert.match(done.headers.getSetCookie().find(x=>x.startsWith('__Host-ta_session=')),/; Secure/);
  const cookie=done.headers.getSetCookie().find(x=>x.startsWith('__Host-ta_session=')).split(';')[0];
  assert.equal((await call(flow.callback,{headers:{cookie:flow.cookie}})).status,400);
  assert.equal((await call('/session',{headers:{cookie,Origin:'https://foreign.invalid'}})).status,403);
  if(database)b=(await directory.list(issuer,b.subject))[0];
  const initialSession=await(await call('/session',{headers:{cookie}})).json();
  assert.equal((await call('/continuous?profile=broker-selection-v1',{headers:{cookie,'X-CSRF-Token':initialSession.csrfToken}})).status,200);
  if(database){
   // Exhaust the explicit issuer cap with the first ready mapping. A second
   // cryptographically verified subject must not get a session or pending rows.
   const inspect=async()=>Promise.all(['paper','backtest'].map(async mode=>{
    const db=await admin('ta_'+mode);
    try{return (await db.query("select p.max_users,(select count(*)::int from ta.runtime_binding where issuer=p.issuer) used,(select count(*)::int from ta.runtime_binding where issuer=p.issuer and state='ready') ready from ta.onboarding_policy p where issuer=$1",[issuer])).rows[0];}
    finally{await db.end();}
   }));
   const before=await inspect();assert.deepEqual(before,[{max_users:1,used:1,ready:1},{max_users:1,used:1,ready:1}]);
   const original=b;tokenSubject=randomUUID();
   const denied=await begin(),failure=await call(denied.callback,{headers:{cookie:denied.cookie,Accept:'text/html'}});
   assert.equal(failure.status,400);assert.match(await failure.text(),/Workspace setup unavailable/);
   assert.ok(!failure.headers.getSetCookie().some(c=>c.startsWith('__Host-ta_session=')));
   assert.deepEqual(await directory.list(issuer,tokenSubject),[]);assert.deepEqual(await inspect(),before);
   // Supported owner/operator manifest flow: validation-only dry run and
   // unapproved apply cannot change the two databases. Approved finite increase
   // permits a fresh OIDC flow without changing existing mappings.
   const dir=mkdtempSync(join(tmpdir(),'ta-onboarding-policy-')),manifest=join(dir,'policy.json');
   try{
    writeFileSync(manifest,JSON.stringify({issuer,enabled:true,maxUsers:2,expiresAt:new Date(Date.now()+3600000).toISOString()}),{mode:0o600});
    const policyEnv={...env,TA_ONBOARDING_POLICY_FILE:manifest,TA_ONBOARDING_APPROVAL:undefined};
    execFileSync(process.execPath,['db/scripts/configure-onboarding.mjs'],{env:policyEnv,stdio:'pipe'});
    assert.deepEqual(await inspect(),before);
    assert.throws(()=>execFileSync(process.execPath,['db/scripts/configure-onboarding.mjs','--apply'],{env:policyEnv,stdio:'pipe'}));
    assert.deepEqual(await inspect(),before);
    execFileSync(process.execPath,['db/scripts/configure-onboarding.mjs','--apply'],{env:{...policyEnv,TA_ONBOARDING_APPROVAL:'synthetic-paper-v1'},stdio:'pipe'});
    assert.deepEqual(await inspect(),[{max_users:2,used:1,ready:1},{max_users:2,used:1,ready:1}]);
   }finally{rmSync(dir,{recursive:true,force:true});}
   const newFlow=await begin(),enrolled=await call(newFlow.callback,{headers:{cookie:newFlow.cookie}});
   assert.equal(enrolled.status,303);const newCookie=enrolled.headers.getSetCookie().find(c=>c.startsWith('__Host-ta_session=')).split(';')[0];
   const newSession=await(await call('/session',{headers:{cookie:newCookie}})).json();
   const [newBinding]=await directory.list(issuer,tokenSubject);
   assert.equal(newSession.tenantId,newBinding.tenantId);assert.notEqual(newBinding.tenantId,original.tenantId);
   assert.notEqual(newBinding.accounts.PAPER,original.accounts.PAPER);assert.notEqual(newBinding.accounts.BACKTEST,original.accounts.BACKTEST);
   assert.deepEqual(newBinding.permissions,['bot.manage','audit.read']);
   assert.deepEqual(await inspect(),[{max_users:2,used:2,ready:2},{max_users:2,used:2,ready:2}]);
   assert.deepEqual((await directory.list(issuer,original.subject))[0],original);
   assert.equal((await(await call('/session',{headers:{cookie}})).json()).tenantId,original.tenantId);
   const third=await begin();tokenSubject=randomUUID();assert.equal((await call(third.callback,{headers:{cookie:third.cookie}})).status,400);
   assert.deepEqual(await inspect(),[{max_users:2,used:2,ready:2},{max_users:2,used:2,ready:2}]);tokenSubject=original.subject;
   const command=async body=>{const r=await call('/continuous?profile=broker-selection-v1',{method:'POST',headers:{cookie,Origin:runtime.origin,'Content-Type':'application/json','X-CSRF-Token':initialSession.csrfToken,'Idempotency-Key':randomUUID()},body:JSON.stringify(body)});assert.equal(r.status,200);return r.json();};
   const bot=await command({action:'create',instrument:'fixture.btc.paper.1',variant:'TA-001.futures@1',frame:'5m',scenario:'up',capital:'3200.01'});
   await command({action:'start',id:bot.id,revision:'1'});
   const controller=new AbortController();const worker=runWorker({...env,B15_PAPER_ONBOARDING_PASSWORD:undefined,B15_BACKTEST_ONBOARDING_PASSWORD:undefined},controller.signal);
   try{let cursor=0;for(let i=0;i<120;i++){const board=await(await call('/continuous?profile=broker-selection-v1',{headers:{cookie,'X-CSRF-Token':initialSession.csrfToken}})).json();cursor=board.items.find(x=>x.id===bot.id)?.cursor??0;if(cursor>=18)break;await new Promise(r=>setTimeout(r,100));}assert.ok(cursor>=18);}finally{controller.abort();await worker;}
   await command({action:'pause',id:bot.id,revision:'2'});
  }
  const interrupted=await begin();await runtime.close();runtime=await startRuntime(env,adapter);
  assert.equal((await call(interrupted.callback,{headers:{cookie:interrupted.cookie}})).status,400);
  const session=await(await call('/session',{headers:{cookie}})).json();assert.equal(session.tenantId,b.tenantId);
  assert.equal((await call('/session/revoke',{method:'POST',headers:{cookie,Origin:runtime.origin,'Content-Type':'application/json','X-CSRF-Token':session.csrfToken},body:'{}'})).status,204);
  assert.equal((await call('/session',{headers:{cookie}})).status,401);
 }finally{await runtime.close();await directory?.close();}
});
