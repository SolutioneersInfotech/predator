import {test} from 'node:test';import assert from 'node:assert/strict';import {generateKeyPairSync} from 'node:crypto';import jwt from 'jsonwebtoken';
import {verifiedOidc} from '../src/session/oidc/issuer.ts';
const issuer='https://issuer.example',clientId='synthetic-client',verifier='v'.repeat(43),keys=[0,1].map(()=>generateKeyPairSync('rsa',{modulusLength:2048}));
const binding={issuer,subject:'synthetic-subject',tenantId:'10000000-0000-4000-8000-000000000001'};
const metadata={issuer,authorization_endpoint:issuer+'/auth',token_endpoint:issuer+'/token',jwks_uri:issuer+'/jwks',response_types_supported:['code'],token_endpoint_auth_methods_supported:['none','client_secret_basic'],code_challenge_methods_supported:['S256'],id_token_signing_alg_values_supported:['RS256'],authorization_response_iss_parameter_supported:true};
test('verified OIDC validates signed tokens, PKCE exchange and rotated JWKS; failures remain closed',async t=>{
 let variant={},key=0,badSignature=false,fail=false;let jwksReads=0,expectBasic=false;
 const fetcher=async(url,options)=>{
  if(fail)throw Error('issuer unavailable');
  const path=new URL(url).pathname;
  if(path.includes('well-known'))return Response.json(metadata);
  if(path==='/jwks'){jwksReads++;return Response.json({keys:[{...keys[key].publicKey.export({format:'jwk'}),kid:'key-'+key,alg:'RS256',use:'sig'}]});}
  assert.equal(path,'/token');if(expectBasic){const basic=new Headers(options.headers).get('authorization');assert.ok(basic.startsWith('Basic '));assert.deepEqual(Buffer.from(basic.slice(6),'base64').toString().split(':').map(decodeURIComponent),[clientId,'synthetic-secret']);}const params=new URLSearchParams(String(options.body));assert.equal(params.get('code_verifier'),verifier);assert.equal(params.get('grant_type'),'authorization_code');
  const claims={iss:issuer,sub:binding.subject,aud:clientId,nonce:'synthetic-nonce',iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+60,...variant};
  return Response.json({token_type:'Bearer',access_token:'synthetic-only',id_token:jwt.sign(claims,keys[badSignature?1:key].privateKey,{algorithm:'RS256',keyid:'key-'+key})});
 };
 const config={TA_OIDC_ISSUER:issuer,TA_OIDC_CLIENT_ID:clientId};const adapter=await verifiedOidc(config,[binding],fetcher);
 const input={code:'synthetic-code',verifier,nonce:'synthetic-nonce',redirectUri:'http://127.0.0.1:3000/api/v1/auth/callback',state:'synthetic-state',responseIssuer:issuer};
 assert.deepEqual(await adapter.exchange(input),binding);
 for(const bad of [{iss:'https://wrong.example'},{aud:'wrong'},{nonce:'wrong'},{exp:1},{sub:'unbound'},{iat:Math.floor(Date.now()/1000)+600},{azp:'wrong',aud:[clientId,'other']}]){variant=bad;await assert.rejects(adapter.exchange(input),/invalid_login/);}variant={};
 badSignature=true;await assert.rejects(adapter.exchange(input));badSignature=false;
 await assert.rejects(adapter.exchange({...input,responseIssuer:'https://wrong.example'}));await assert.rejects(adapter.exchange({...input,state:undefined}));await assert.rejects(adapter.exchange({...input,verifier:'short'}));
 const now=Date.now.bind(Date);t.mock.method(Date,'now',()=>now()+61000);
 key=1;assert.deepEqual(await adapter.exchange(input),binding);assert.ok(jwksReads>=2);
 const restarted=await verifiedOidc(config,[binding],fetcher);assert.deepEqual(await restarted.exchange(input),binding);
 expectBasic=true;const confidential=await verifiedOidc({...config,TA_OIDC_CLIENT_SECRET:'synthetic-secret'},[binding],fetcher);assert.deepEqual(await confidential.exchange(input),binding);expectBasic=false;
 fail=true;await assert.rejects(adapter.exchange(input));await assert.rejects(verifiedOidc(config,[binding],fetcher));
 await assert.rejects(verifiedOidc({...config,TA_OIDC_ISSUER:'http://issuer.example'},[binding],fetcher));
 for(const patch of [{jwks_uri:'https://untrusted.example/keys'},{code_challenge_methods_supported:['plain']},{id_token_signing_alg_values_supported:['HS256']},{token_endpoint_auth_methods_supported:['private_key_jwt']}])await assert.rejects(verifiedOidc(config,[binding],async()=>Response.json({...metadata,...patch})));
 await assert.rejects(verifiedOidc(config,[binding],async()=>new Response('x'.repeat(1024*1024+1))));
});

import {traceCallback} from '../src/session/loginDiagnostics.ts';
test('callback diagnostics classify SDK failures without exception or identity data',async t=>{
 const logs=[];
 t.mock.method(console,'error',line=>logs.push(JSON.parse(line)));
 const id=crypto.randomUUID();
 const input={code:'private-code',verifier,nonce:'private-nonce',redirectUri:'https://example.org/cb',state:'private-state',responseIssuer:issuer};
 for(const reason of ['authorization_response_invalid','token_rejected','token_transport','id_token_signature','id_token_claims','identity_resolution']){
  const adapter=await verifiedOidc({TA_OIDC_ISSUER:issuer,TA_OIDC_CLIENT_ID:clientId},[],async url=>{
   if(String(url).includes('well-known'))return Response.json(metadata);
   if(String(url).endsWith('/jwks'))return Response.json({keys:[{...keys[0].publicKey.export({format:'jwk'}),kid:'key',alg:'RS256',use:'sig'}]});
   if(reason==='token_rejected')return Response.json({error:'invalid_grant',error_description:'private'},{status:400});
   if(reason==='token_transport')throw new DOMException('private','TimeoutError');
   const claims={iss:issuer,sub:'private',aud:clientId,nonce:reason==='id_token_claims'?'wrong':input.nonce,exp:Math.floor(Date.now()/1000)+60};
   return Response.json({token_type:'Bearer',access_token:'private',id_token:jwt.sign(claims,keys[Number(reason==='id_token_signature')].privateKey,{algorithm:'RS256',keyid:'key'})});
  });
  await assert.rejects(traceCallback(id,()=>adapter.exchange(reason==='authorization_response_invalid'?{...input,responseIssuer:'https://wrong.example'}:input)),/invalid_login/);
  const log=logs.at(-1);
  assert.equal(log.correlationId,id);
  assert.equal(log.reason,reason);
  if(reason==='token_rejected'){assert.equal(log.upstreamStatus,400);assert.equal(log.upstreamError,'invalid_grant');}
  if(reason==='token_transport')assert.equal(log.upstreamError,'timeout');
 }
 assert.doesNotMatch(JSON.stringify(logs),/private|issuer.example/);
});
