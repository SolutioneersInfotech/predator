import {AsyncLocalStorage} from 'node:async_hooks';
import {correlationId} from '../contracts/diagnostics.js';

const stages = ['issuer_unavailable','login_cookie_missing','pending_missing','pending_expired',
 'state_mismatch','authorization_response_invalid','token_transport','token_rejected',
 'token_response_invalid','jwks_transport','jwks_rejected','id_token_signature',
 'id_token_claims','identity_resolution','identity_enrollment','session_creation','session_created'] as const;
type Stage = typeof stages[number];
const exchangeErrors=['invalid_grant','invalid_client','invalid_request','unauthorized_client','invalid_scope','server_error','temporarily_unavailable'];
type Trace = {reason:Stage; upstreamStatus?:number; upstreamError?:string};
const context=new AsyncLocalStorage<Trace>();
export function loginStage(reason:Stage){
 const trace=context.getStore();
 if(!trace)return;
 trace.reason=reason;
 if(['token_transport','jwks_transport','identity_resolution','session_creation'].includes(reason))
  delete trace.upstreamStatus;
}
// The browser may distinguish a verified identity's workspace setup failure
// from an expired/unbound sign-in attempt, without exposing any diagnostic data.
export function identityEnrollmentFailed(){return context.getStore()?.reason==='identity_enrollment';}
export function upstreamStatus(status:number){
 const trace=context.getStore();
 if(trace && Number.isInteger(status)&&status>=100&&status<=599)trace.upstreamStatus=status;
}
export function classifyExchange(error:unknown){
 const trace=context.getStore();
 if(!trace)return;
 // Inspect only known SDK discriminants. Never serialize the exception or its cause.
 for(let i=0;i<3 && error instanceof Error;i++){
  const e=error as Error & {code?:string;error?:string};
  if(trace.reason==='token_rejected' && typeof e.error==='string' &&
   exchangeErrors.includes(e.error))
   trace.upstreamError=e.error;
  if(e.name==='TimeoutError'||e.code==='OAUTH_TIMEOUT')trace.upstreamError='timeout';
  if(trace.reason==='token_response_invalid'||trace.reason==='id_token_signature'){
   if(e.code==='OAUTH_JWT_CLAIM_COMPARISON_FAILED'||e.code==='OAUTH_JWT_TIMESTAMP_CHECK_FAILED')trace.reason='id_token_claims';
   if(e.code==='OAUTH_KEY_SELECTION_FAILED'||e.message==='JWT signature verification failed')trace.reason='id_token_signature';
  }
  error=e.cause;
 }
}
function emitCallback(id:string|undefined,trace:Trace){
 const {reason,upstreamStatus:status,upstreamError:error}=trace;
 if(!stages.includes(reason))return;
 // Build a fresh record from validated primitives only.
 const record={event:'oidc_callback',correlationId:correlationId(id),reason,
  upstreamStatus:typeof status==='number'&&Number.isInteger(status)&&status>=100&&status<=599?status:undefined,
  upstreamError:error==='timeout'||(typeof error==='string'&&exchangeErrors.includes(error))?error:undefined};
 console.error(JSON.stringify(record));
}
export function traceCallback<T>(id:string|undefined,run:()=>Promise<T>){
 const trace:Trace={reason:'issuer_unavailable'};
 return context.run(trace,async()=>{
  try{return await run();}
  finally{emitCallback(id,trace);}
 });
}
