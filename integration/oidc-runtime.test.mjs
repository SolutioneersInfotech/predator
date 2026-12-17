import {request} from 'node:http';
import {test} from 'node:test';import assert from 'node:assert/strict';import {randomUUID,generateKeyPairSync,createHash} from 'node:crypto';import {execFileSync} from 'node:child_process';import jwt from 'jsonwebtoken';
import {verifiedOidc} from '../src/session/oidc/issuer.ts';import {startRuntime} from '../src/runtime/api.ts';
for(const proxied of [false,true])test(`OIDC code/PKCE journey provisions isolated non-fixture anchors, survives restart and revokes sessions (HTTPS proxy=${proxied})`,async()=>{
 const issuer='https://oidc.example',clientId='synthetic-client';const b={issuer,subject:randomUUID(),tenantId:randomUUID(),memberId:randomUUID(),accounts:{PAPER:randomUUID(),BACKTEST:randomUUID()},permissions:['bot.manage','research.read','audit.read']};
 const env={...process.env,B11_OFFLINE_DEMO:'0',PORT:'35649',TA_ORIGIN:proxied?'https://127.0.0.1:3443':'http://127.0.0.1:35649',TA_LOCAL_HTTPS_PROXY:proxied?'1':'0',TA_BINDINGS:JSON.stringify([b]),TA_PROVISION_NONFIXTURE:'1'};
 for(let i=0;i<2;i++)execFileSync(process.execPath,['--import','tsx','db/scripts/provision-runtime.mjs','--apply'],{env,stdio:'pipe'});
 const pair=generateKeyPairSync('rsa',{modulusLength:2048});let authorization,fail=false,invalidNonce=false;
 const metadata={issuer,authorization_endpoint:issuer+'/auth',token_endpoint:issuer+'/token',jwks_uri:issuer+'/jwks',response_types_supported:['code'],code_challenge_methods_supported:['S256'],id_token_signing_alg_values_supported:['RS256'],token_endpoint_auth_methods_supported:['none']};
 const adapter=await verifiedOidc({TA_OIDC_ISSUER:issuer,TA_OIDC_CLIENT_ID:clientId},[b],async(url,options)=>{
  if(fail)throw Error('mock outage');const path=new URL(url).pathname;
  if(path.includes('well-known'))return Response.json(metadata);
  if(path==='/jwks')return Response.json({keys:[{...pair.publicKey.export({format:'jwk'}),kid:'key',use:'sig',alg:'RS256'}]});
  const form=new URLSearchParams(String(options.body));assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'),authorization.searchParams.get('code_challenge'));
  return Response.json({access_token:'synthetic',token_type:'Bearer',id_token:jwt.sign({iss:issuer,sub:b.subject,aud:clientId,nonce:invalidNonce?'wrong':authorization.searchParams.get('nonce')},pair.privateKey,{algorithm:'RS256',keyid:'key',expiresIn:60})});
 });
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
  flow=await begin();const done=await call(flow.callback,{headers:{cookie:flow.cookie}});assert.equal(done.status,303);
  assert.match(done.headers.getSetCookie().find(x=>x.startsWith('__Host-ta_session=')),/; Secure/);
  const cookie=done.headers.getSetCookie().find(x=>x.startsWith('__Host-ta_session=')).split(';')[0];
  assert.equal((await call(flow.callback,{headers:{cookie:flow.cookie}})).status,400);
  assert.equal((await call('/session',{headers:{cookie,Origin:'https://foreign.invalid'}})).status,403);
  const initialSession=await(await call('/session',{headers:{cookie}})).json();
  assert.equal((await call('/continuous?profile=broker-selection-v1',{headers:{cookie,'X-CSRF-Token':initialSession.csrfToken}})).status,200);
  const interrupted=await begin();await runtime.close();runtime=await startRuntime(env,adapter);
  assert.equal((await call(interrupted.callback,{headers:{cookie:interrupted.cookie}})).status,400);
  const session=await(await call('/session',{headers:{cookie}})).json();assert.equal(session.tenantId,b.tenantId);
  assert.equal((await call('/session/revoke',{method:'POST',headers:{cookie,Origin:runtime.origin,'Content-Type':'application/json','X-CSRF-Token':session.csrfToken},body:'{}'})).status,204);
  assert.equal((await call('/session',{headers:{cookie}})).status,401);
 }finally{await runtime.close();}
});
