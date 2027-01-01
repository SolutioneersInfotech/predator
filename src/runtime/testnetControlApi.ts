import {legacyErrorDetail,type ErrorCapability} from "./testnetControlError.js";
// Staged API-side request adapter only. No route registration, local service,
// store, credential vault, provider or retry fallback.
import {randomUUID,timingSafeEqual} from "node:crypto";
import {basename} from "node:path";
import {validateContract} from "../contracts/validation.js";
import {futuresValid} from "../derivatives/api/validation.js";
import type {Session,createSessionAuthority} from "../session/authority.js";
import type {TestnetBotCommand} from "../testnet/service.js";
import type {RetirementInput} from "../testnet/retirement.js";
import {readProtocol,encodeControlRead,type ReadRequest} from "./testnetControlReadV2.js";
import {commandProtocol,encodeCommand,type CommandRequest} from "./testnetControlCommand.js";
import {admissionProtocol,encodeAdmission,type AdmissionRequest} from "./testnetControlAdmission.js";
import {retirementProtocol,encodeRetirement,type RetirementRequest} from "./testnetControlRetirement.js";
import {refreshProtocol,encodeRefresh,type RefreshRequest} from "./testnetControlRefresh.js";
import {revealProtocol,encodeReveal,type RevealRequest} from "./testnetControlReveal.js";
import {enrollProtocol,encodeEnroll,type EnrollRequest} from "./testnetControlEnroll.js";
import {disconnectProtocol,encodeDisconnect,type DisconnectRequest} from "./testnetControlDisconnect.js";
import {createPrivateReadClient,createPrivateCommandClient,createPrivateAdmissionClient,createPrivateRetirementClient,
  createPrivateRefreshClient,createPrivateRevealClient,createPrivateEnrollClient,createPrivateDisconnectClient} from "./testnetControlUds.js";

type Clients={
  read:ReturnType<typeof createPrivateReadClient>;command:ReturnType<typeof createPrivateCommandClient>;
  admission:ReturnType<typeof createPrivateAdmissionClient>;retirement:ReturnType<typeof createPrivateRetirementClient>;
  refresh:ReturnType<typeof createPrivateRefreshClient>;reveal:ReturnType<typeof createPrivateRevealClient>;
  enroll:ReturnType<typeof createPrivateEnrollClient>;disconnect:ReturnType<typeof createPrivateDisconnectClient>;
};
type Peer=Parameters<typeof createPrivateReadClient>[0];
export type PrivateTestnetPeers=Record<keyof Clients,Peer>;
export function createPrivateTestnetClients(peers:PrivateTestnetPeers):Clients{
  // The legacy transport's read constructor is permissive about basename.
  // This staged adapter binds every capability to one exact named endpoint.
  if(!Object.entries({read:"control",command:"command",admission:"admission",retirement:"retirement",
    refresh:"refresh",reveal:"reveal",enroll:"enroll",disconnect:"disconnect"}).every(([key,name])=>
      basename(peers[key as keyof Clients].path)===name+".sock"))throw unavailable();
  return {read:createPrivateReadClient(peers.read),command:createPrivateCommandClient(peers.command),
    admission:createPrivateAdmissionClient(peers.admission),retirement:createPrivateRetirementClient(peers.retirement),
    refresh:createPrivateRefreshClient(peers.refresh),reveal:createPrivateRevealClient(peers.reveal),
    enroll:createPrivateEnrollClient(peers.enroll),disconnect:createPrivateDisconnectClient(peers.disconnect)};
}
type Authority=Pick<ReturnType<typeof createSessionAuthority>,"readPassive">;
type Context={token:unknown;session:unknown;origin:unknown;csrf:unknown;fetchSite:unknown};
type FetchSite=ReadRequest["fetchSite"];
type Envelope=Pick<ReadRequest,"token"|"sessionRevision"|"origin"|"csrf"|"fetchSite"|"requestId"|"sentAt">;
type MutationEnvelope=Omit<Envelope,"origin"|"csrf">&{origin:string;csrf:string};
type ReadOperation=ReadRequest["operation"];
type ReadInput<T=ReadRequest>=T extends ReadRequest?Omit<T,keyof Envelope|"protocol">:never;
// Only pure operation DTO capture; never a generic dispatch API. Reject
// reserved envelope keys, symbols, accessors and non-primitive arguments
// before any asynchronous identity lookup. Build a fresh operation object
// rather than copying a caller object into an authorization envelope.
export function capturePrivateReadInput(input:ReadInput):Readonly<ReadInput>{
  if(!input||typeof input!=="object"||Array.isArray(input)||
     (Object.getPrototypeOf(input)!==Object.prototype&&Object.getPrototypeOf(input)!==null))throw invalid();
  const descriptors=Object.getOwnPropertyDescriptors(input),keys=Reflect.ownKeys(descriptors);
  const operation=descriptors.operation?.value;
  const exact=(expected:string[])=>keys.length===expected.length&&expected.every(k=>Object.hasOwn(descriptors,k)&&Object.hasOwn(descriptors[k],"value"));
  let result:ReadInput;
  switch(operation){
    case "board":case "sync-health":case "execution":case "watermark":case "bot-count":case "account-proof":
      if(!exact(["operation"]))throw invalid();
      result={operation};break;
    case "performance":
      if(!exact(["operation","accountPnlEvidence"])||typeof descriptors.accountPnlEvidence.value!=="boolean")throw invalid();
      result={operation,accountPnlEvidence:descriptors.accountPnlEvidence.value};break;
    case "broker":
      if(!exact(["operation","positionPnlEvidence"])||typeof descriptors.positionPnlEvidence.value!=="boolean")throw invalid();
      result={operation,positionPnlEvidence:descriptors.positionPnlEvidence.value};break;
    case "lifecycle":
      if(!exact(["operation","filter"])||!["active","archived","all"].includes(descriptors.filter.value))throw invalid();
      result={operation,filter:descriptors.filter.value};break;
    case "resume-preview":
      if(!exact(["operation","id"])||typeof descriptors.id.value!=="string"||!validateContract("Id",descriptors.id.value))throw invalid();
      result={operation,id:descriptors.id.value};break;
    case "watch-watermark":
      if(!exact(["operation","paperAccountId"])||typeof descriptors.paperAccountId.value!=="string"||!validateContract("Id",descriptors.paperAccountId.value))throw invalid();
      result={operation,paperAccountId:descriptors.paperAccountId.value};break;
    default:throw invalid();
  }
  return Object.freeze(result);
}
type Result<R>={ok:true;value:R}|{ok:false;code:string;legacyError?:string};

// Future HTTP wiring must use these fields rather than treating every 503 as
// retryable; in particular, a lost mutation response is never auto-retried.
export class PrivateTestnetApiError extends Error{
  constructor(readonly status:number,readonly code:string,message:string,readonly retryable=false){super(message);}
}
const unavailable=()=>new PrivateTestnetApiError(503,"testnet_unavailable","TESTNET service unavailable.");
const forbidden=()=>new PrivateTestnetApiError(403,"forbidden","Session authorization expired or missing.");
const invalid=()=>new PrivateTestnetApiError(422,"invalid_schema","Invalid TESTNET request.");
const unknown=()=>new PrivateTestnetApiError(503,"testnet_command_outcome_unknown","TESTNET outcome unknown. Verify current status before any deliberate new request.");
const conflictCodes=new Set([
  "testnet_resume_refresh_required","testnet_resume_preview_required","testnet_resume_preview_changed","testnet_reconciliation_required",
  "account_changed","revision_or_state","evidence_changed","refresh_required","outstanding_orders","account_not_flat",
  "history_conflict","ambiguous_close","invalid_history","intervening_fills","incomplete_close_history","manual_order_unverified",
  "administrative_grant_required","preview_expired_or_changed","explicit_confirmation_required","archived","emergency_pending","not_stopped",
  "account_busy","invalid_disposition","pending_execution","quarantined","manual_close","incomplete_inventory","inventory_mismatch","flat"
]);
function failure(code:string,mutation:boolean):PrivateTestnetApiError{
  if(code==="outcome_unknown")return unknown();
  if(code==="forbidden")return forbidden();
  if(code==="invalid_request")return invalid();
  if(code==="busy")return new PrivateTestnetApiError(409,"testnet_busy","TESTNET request already in progress.",!mutation);
  if(code==="idempotency_conflict")return new PrivateTestnetApiError(409,code,"Command key already used for a different request.");
  if(code==="not_found")return new PrivateTestnetApiError(404,"testnet_request_rejected","TESTNET resource unavailable.");
  if(conflictCodes.has(code))return new PrivateTestnetApiError(409,code,"TESTNET request did not satisfy current safety requirements.");
  if(code==="retirement_rejected"||code==="command_rejected")return new PrivateTestnetApiError(409,"testnet_request_rejected","TESTNET request rejected.");
  if(code==="expired"||code==="unavailable")return new PrivateTestnetApiError(503,"testnet_unavailable","TESTNET service unavailable.",!mutation);
  return mutation?unknown():unavailable();
}
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const allowedFetch=(v:unknown):v is FetchSite=>[null,"same-origin","same-site","cross-site","none"].includes(v as FetchSite);
const proof=(expected:string,actual:string)=>{const a=Buffer.from(expected),b=Buffer.from(actual);return a.length>0&&a.length===b.length&&timingSafeEqual(a,b);};
const sameSession=(a:Session,b:Session)=>a.tenantId===b.tenantId&&a.userId===b.userId&&a.sessionRevision===b.sessionRevision;
const hasPermissions=(s:Session,watch=false)=>["account.read","bot.manage","audit.read",...(watch?["stream.read"]:[])].every(p=>s.permissions.includes(p));
const currentSession=(s:unknown,now:number):s is Session=>validateContract("Session",s)&&Date.parse((s as Session).expiresAt)>now;
type InputCheck<T>=(value:T)=>Buffer;
export function createStagedPrivateTestnetApi(clients:Clients,auth:Authority,origin:string,enabled:()=>boolean=()=>false,now=Date.now){
  const available=()=>{try{return enabled()===true;}catch{return false;}};
  return function forRequest(context:Context){
    // Context is provided only by existing authorized middleware, not body,
    // query or caller scope. Capture immutable values before async checks.
    const token=context.token,expected=structuredClone(context.session),site=context.fetchSite,requestOrigin=context.origin,csrf=context.csrf;
    const authorization=async(mutation:boolean,needsProof=mutation,watch=false)=>{
      if(!available())throw unavailable();
      const stamp=now();
      if(typeof token!=="string"||!tokenPattern.test(token)||!currentSession(expected,stamp)||!hasPermissions(expected,watch)||
         !allowedFetch(site)||site==="cross-site"||!(requestOrigin===null||requestOrigin===origin)||
         mutation&&(!origin.startsWith("https://")||requestOrigin!==origin)||
         !(csrf===null||typeof csrf==="string"&&tokenPattern.test(csrf))||
         needsProof&&csrf===null||typeof csrf==="string"&&!proof(expected.csrfToken,csrf))throw forbidden();
      let session:Session|null;
      try{session=await auth.readPassive(token);}catch{throw unavailable();}
      if(!currentSession(session,now())||!sameSession(expected,session)||!hasPermissions(session,watch)||
         !proof(expected.csrfToken,session.csrfToken)||typeof csrf==="string"&&!proof(session.csrfToken,csrf))throw forbidden();
      if(!available())throw unavailable();
      return {token,sessionRevision:session.sessionRevision,origin:requestOrigin,csrf,fetchSite:site,requestId:randomUUID(),sentAt:now()} as Envelope;
    };
    const invoke=async<T extends {protocol:string},R>(mutation:boolean,construct:(e:Envelope)=>T,check:InputCheck<T>,call:(r:T)=>Promise<Result<R>>,needsProof=mutation,watch=false,write=mutation):Promise<R>=>{
      const e=await authorization(mutation,needsProof,watch),request=construct(e);
      // Encode only to enforce the fixed request schema before a client call;
      // actual transport revalidates and performs its one bounded frame send.
      try{check(request);}catch{throw invalid();}
      let reply:Result<R>;
      try{reply=await call(request);}catch(error){
        // Actual transport distinguishes failure before sending and unknown.
        if(error instanceof Error&&error.message==="testnet_control_unavailable")throw unavailable();
        throw write?unknown():unavailable();
      }
      if(reply.ok===false){
        // Older compatible peers may return only a coarse code: named
        // rejection reasons still reveal scoped state (flatness, orders,
        // reconciliation, receipt conflicts, not-found). Fence all such
        // replies before disclosure, not just the optional legacy detail.
        // Truly generic unavailable/unknown carry no scoped facts.
        if(reply.legacyError!==undefined||!["unavailable","outcome_unknown"].includes(reply.code)){
          try{await authorization(mutation,needsProof,watch);}catch(error){throw write?unknown():error;}
        }
        if(reply.legacyError!==undefined){
          const caps:Record<string,ErrorCapability>={[readProtocol]:"read",[commandProtocol]:"command",[admissionProtocol]:"admission",
            [retirementProtocol]:"retirement",[refreshProtocol]:"refresh",[revealProtocol]:"reveal",[enrollProtocol]:"enroll",[disconnectProtocol]:"disconnect"};
          const detail=legacyErrorDetail(caps[request.protocol],reply.code,reply.legacyError);
          if(!detail)throw write?unknown():unavailable();
          throw new PrivateTestnetApiError(detail.status,detail.code,detail.message,detail.retryable);
        }
        throw failure(reply.code,write);
      }
      // Do not disclose even a valid kernel reply to a revoked/switched
      // caller. No API identity transaction was held during IPC.
      try{await authorization(mutation,needsProof,watch);}catch(error){throw write?unknown():error;}
      return reply.value;
    };
    const read=<O extends ReadOperation>(input:ReadInput&{operation:O})=>{
      const payload=capturePrivateReadInput(input);
      return invoke(false,e=>({...payload,...e,protocol:readProtocol}) as ReadRequest&{operation:O},encodeControlRead,
        r=>clients.read(r),payload.operation==="resume-preview",payload.operation==="watch-watermark");
    };
    const mutation=<T extends {protocol:string},R>(construct:(e:MutationEnvelope)=>T,check:InputCheck<T>,call:(r:T)=>Promise<Result<R>>)=>
      invoke(true,e=>construct(e as MutationEnvelope),check,call);
    return {
      board:()=>read({operation:"board"}),
      monitoring:()=>read({operation:"sync-health"}),
      execution:()=>read({operation:"execution"}),
      performance:(accountPnlEvidence:boolean)=>read({operation:"performance",accountPnlEvidence}),
      broker:(positionPnlEvidence:boolean)=>read({operation:"broker",positionPnlEvidence}),
      lifecycle:(filter:"active"|"archived"|"all")=>read({operation:"lifecycle",filter}),
      resumePreview:(id:string)=>read({operation:"resume-preview",id}),
      watermark:()=>read({operation:"watermark"}),
      watchWatermark:(paperAccountId:string)=>read({operation:"watch-watermark",paperAccountId}),
      botCount:()=>read({operation:"bot-count"}),
      accountProof:()=>read({operation:"account-proof"}),
      refresh:(positionPnlEvidence:boolean)=>mutation(e=>({...e,protocol:refreshProtocol,operation:"broker-refresh",input:{},positionPnlEvidence}) as RefreshRequest,encodeRefresh,clients.refresh),
      reveal:()=>invoke(true,e=>({...e,protocol:revealProtocol,operation:"broker-reveal",input:{}}) as RevealRequest,encodeReveal,clients.reveal,true,false,false),
      enroll:(input:EnrollRequest["input"])=>{
        const payload=structuredClone(input);
        return mutation(e=>({...e,protocol:enrollProtocol,operation:"broker-enroll",input:payload}) as EnrollRequest,encodeEnroll,clients.enroll);
      },
      disconnect:()=>mutation(e=>({...e,protocol:disconnectProtocol,operation:"broker-disconnect",input:{}}) as DisconnectRequest,encodeDisconnect,clients.disconnect),
      retirement:(action:RetirementRequest["action"],input:RetirementInput,idempotencyKey:string)=>{
        const payload=structuredClone(input);
        return mutation(e=>({...e,protocol:retirementProtocol,operation:"retirement",action,input:payload,idempotencyKey}) as RetirementRequest,encodeRetirement,clients.retirement);
      },
      command:(command:TestnetBotCommand,idempotencyKey:string)=>{
        const payload=structuredClone(command);
        if(!futuresValid("TestnetBotCommand",payload))throw invalid();
        return payload.action==="create"||payload.action==="start"?
          mutation(e=>({...e,protocol:admissionProtocol,operation:"bot-admission",command:payload,idempotencyKey}) as AdmissionRequest,encodeAdmission,clients.admission):
          mutation(e=>({...e,protocol:commandProtocol,operation:"bot-lifecycle",command:payload,idempotencyKey}) as CommandRequest,encodeCommand,clients.command);
      }
    };
  };
}
