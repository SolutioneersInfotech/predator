import {loginStage,upstreamStatus,classifyExchange} from '../loginDiagnostics.js';
import * as oidc from 'openid-client';
import type {VerifiedIssuer} from '../login.js';
import type {Binding} from '../../runtime/config.js';
export async function verifiedOidc(env:NodeJS.ProcessEnv,bindings:Binding[],fetcher:typeof fetch=fetch,resolveIdentity?:(issuer:string,subject:string)=>Promise<{tenantId:string}>):Promise<VerifiedIssuer>{
 const issuer=new URL(env.TA_OIDC_ISSUER??'https://auth.solutioneers.in'),clientId=env.TA_OIDC_CLIENT_ID;
 if(issuer.protocol!=='https:'||issuer.username||issuer.password||issuer.search||issuer.hash||!clientId)throw Error('OIDC configuration unavailable');
 const origins=new Set([issuer.origin,...JSON.parse(env.TA_OIDC_ALLOWED_ORIGINS??'[]')]);
 const config=await oidc.discovery(issuer,clientId,{id_token_signed_response_alg:'RS256'},env.TA_OIDC_CLIENT_SECRET?oidc.ClientSecretBasic(env.TA_OIDC_CLIENT_SECRET):oidc.None(),{
 timeout:5,[oidc.customFetch]:async(input,init)=>{
  const url=new URL(String(input));if(url.protocol!=='https:'||!origins.has(url.origin)||url.username||url.password)throw Error('OIDC destination denied');
  const token=init.method?.toUpperCase()==='POST';
  loginStage(token?'token_transport':'jwks_transport');
  const r=await fetcher(input,{...init,body:init.body instanceof Uint8Array?new Blob([Uint8Array.from(init.body).buffer]):init.body,redirect:'error',signal:AbortSignal.timeout(5000)});
  upstreamStatus(r.status);
  const reader=r.body?.getReader(),chunks:Uint8Array[]=[];let size=0;
  if(reader)for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>1024*1024){await reader.cancel();throw Error('OIDC response oversized');}chunks.push(value);}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  loginStage(token?(r.ok?'token_response_invalid':'token_rejected'):(r.ok?'id_token_signature':'jwks_rejected'));
  return new Response(bytes.buffer,{status:r.status,headers:r.headers});
 }});
 oidc.enableNonRepudiationChecks(config);
 const metadata=config.serverMetadata();
 if(metadata.issuer!==issuer.href.replace(/\/$/,'')&&metadata.issuer!==issuer.href)throw Error('OIDC issuer mismatch');
 for(const value of [metadata.authorization_endpoint,metadata.token_endpoint,metadata.jwks_uri]){
  const u=new URL(value??'');if(u.protocol!=='https:'||!origins.has(u.origin)||u.username||u.password)throw Error('OIDC metadata denied');
 }
 if(!metadata.token_endpoint_auth_methods_supported?.includes(env.TA_OIDC_CLIENT_SECRET?'client_secret_basic':'none'))throw Error('OIDC client authentication unsupported');
 if(!metadata.code_challenge_methods_supported?.includes('S256')||!metadata.response_types_supported?.includes('code')||!metadata.id_token_signing_alg_values_supported?.includes('RS256'))throw Error('OIDC capabilities unavailable');
 return {clientId,authorizationEndpoint:metadata.authorization_endpoint!,async exchange(input){
  loginStage('authorization_response_invalid');
  try{
   if(!/^[A-Za-z0-9._~-]{43,128}$/.test(input.verifier))throw Error();
   const callback=new URL(input.redirectUri);callback.searchParams.set('code',input.code);
   if(!input.state)throw Error();callback.searchParams.set('state',input.state);
   if(input.responseIssuer)callback.searchParams.set('iss',input.responseIssuer);
   const tokens=await oidc.authorizationCodeGrant(config,callback,{pkceCodeVerifier:input.verifier,expectedNonce:input.nonce,expectedState:input.state,idTokenExpected:true});
   loginStage('id_token_claims');
   const claims=tokens.claims();if(!claims||typeof claims.sub!=='string'||!claims.sub||typeof claims.iat!=='number'||typeof claims.exp!=='number'||claims.iat>Date.now()/1000+30||claims.exp<=Date.now()/1000)throw Error();
   loginStage('identity_resolution');
   if(resolveIdentity){const resolved=await resolveIdentity(claims.iss,claims.sub);return {issuer:claims.iss,subject:claims.sub,tenantId:resolved.tenantId};}
   const matches=bindings.filter(b=>b.issuer===claims.iss&&b.subject===claims.sub);
   if(matches.length!==1)throw Error(); // Never infer a tenant from email or accept a browser-supplied tenant.
   return {issuer:claims.iss,subject:claims.sub,tenantId:matches[0]!.tenantId};
  }catch(error){classifyExchange(error);throw Error('invalid_login');}
 }};
}
