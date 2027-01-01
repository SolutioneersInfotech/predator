import type {createTestnetRetirementAttester} from "../testnet/narrowIdentityPorts.js";
import type {RetirementWitness} from "../testnet/store.js";
import {legacyErrorField,validLegacyErrorFields} from "./testnetControlError.js";
// Staged retirement protocol only; existing authorized GET-only prepare and
// durable retirement fence retained. No provider write or runtime wiring.
import {timingSafeEqual} from "node:crypto";
import type {Session,createSessionAuthority} from "../session/authority.js";
import {validateContract} from "../contracts/validation.js";
import {futuresValid} from "../derivatives/api/validation.js";
import {TestnetError,type TestnetControlService} from "../testnet/service.js";
import {RetirementError,type RetirementInput,type Fence} from "../testnet/retirement.js";
import {TestnetBusyError,TestnetCommandConflict} from "../testnet/store.js";
import {readMaxRequest,readMaxReply,readMaxAge} from "./testnetControlReadV2.js";

export const retirementProtocol="testnet-control-retirement.1" as const;
export const retirementMaxAge=60_000;
type Authority=Pick<ReturnType<typeof createSessionAuthority>,"readPassive"|"withSession">;
type Service={retirement:Pick<TestnetControlService["retirement"],"apply">};
const schemas={
  archive:["TestnetArchiveRequest","TestnetRetirementReceipt"],
  delete:["TestnetDeleteRequest","TestnetRetirementReceipt"],
  discover:["TestnetDiscoveryRequest","TestnetDiscovery"],
  preview:["TestnetPreviewRequest","TestnetReconciliationPreview"],
  confirm:["TestnetConfirmRequest","TestnetRetirementReceipt"]
} as const;
type Action=keyof typeof schemas;
export type RetirementRequest={protocol:typeof retirementProtocol;operation:"retirement";action:Action;requestId:string;sentAt:number;
  token:string;sessionRevision:string;origin:string;csrf:string;fetchSite:"same-origin"|"same-site"|"cross-site"|"none"|null;
  idempotencyKey:string;input:RetirementInput};
type Result=Awaited<ReturnType<Service["retirement"]["apply"]>>;
const reasons=["account_changed","revision_or_state","evidence_changed","refresh_required","outstanding_orders","account_not_flat",
  "history_conflict","ambiguous_close","invalid_history","intervening_fills","incomplete_close_history","manual_order_unverified",
  "administrative_grant_required","preview_expired_or_changed","explicit_confirmation_required","archived","emergency_pending","not_stopped",
  "account_busy","invalid_disposition","pending_execution","quarantined","manual_close","incomplete_inventory","inventory_mismatch","flat"] as const;
const failures=["invalid_request","forbidden","expired","busy","unavailable","idempotency_conflict","not_found","retirement_rejected","outcome_unknown",...reasons] as const;
type Failure=typeof failures[number];
export type RetirementReply={ok:true;value:Result}|{ok:false;code:Failure;legacyError?:string};
const keys=["protocol","operation","action","requestId","sentAt","token","sessionRevision","origin","csrf","fetchSite","idempotencyKey","input"];
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const text=(v:unknown):v is string=>typeof v==="string";
const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,ks:string[])=>Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const id=(v:unknown):v is string=>text(v)&&validateContract("Id",v);
const safeTime=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0;
const fresh=(sent:number,now:number,bound:number)=>safeTime(now)&&sent<=now&&now-sent<bound;
function parse(wire:Uint8Array,limit:number):unknown{
  if(!(wire instanceof Uint8Array)||wire.length<2||wire.length>limit)throw Error("invalid retirement frame");
  const str=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(wire),v:unknown=JSON.parse(str);
  if(JSON.stringify(v)!==str)throw Error("invalid retirement frame");
  return v;
}
function encode(v:unknown,limit:number){
  const wire=Buffer.from(JSON.stringify(v),"utf8");
  if(wire.length>limit)throw Error("invalid retirement frame");
  return wire;
}
function valid(v:unknown):v is RetirementRequest{
  return record(v)&&exact(v,keys)&&v.protocol===retirementProtocol&&v.operation==="retirement"&&text(v.action)&&Object.hasOwn(schemas,v.action)&&
    id(v.requestId)&&id(v.idempotencyKey)&&safeTime(v.sentAt)&&text(v.token)&&tokenPattern.test(v.token)&&
    validateContract("Seq",v.sessionRevision)&&text(v.origin)&&v.origin.length<=512&&text(v.csrf)&&tokenPattern.test(v.csrf)&&
    [null,"same-origin","same-site","cross-site","none"].includes(v.fetchSite as string|null)&&
    futuresValid(schemas[v.action as Action][0],v.input);
}
export function encodeRetirement(r:RetirementRequest){
  if(!valid(r))throw Error("invalid retirement request");
  return encode(r,readMaxRequest);
}
function authorized(r:RetirementRequest,s:Session,origin:string,now:number){
  if(!validateContract("Session",s)||s.sessionRevision!==r.sessionRevision||Date.parse(s.expiresAt)<=now||
    !Number.isFinite(Date.parse(s.expiresAt))||s.permissions.length>128||
    !["account.read","bot.manage","audit.read"].every(p=>s.permissions.includes(p))||
    !origin.startsWith("https://")||r.origin!==origin||r.fetchSite==="cross-site")return false;
  const expected=Buffer.from(s.csrfToken),actual=Buffer.from(r.csrf);
  return expected.length===actual.length&&expected.length>0&&timingSafeEqual(expected,actual);
}
function validResult(r:RetirementRequest,v:unknown){
  if(!futuresValid(schemas[r.action][1],v)||!record(v)||!id(v.id)||!id(r.input.id)||v.id.toLowerCase()!==r.input.id.toLowerCase())return false;
  switch(r.action){
    case "archive":case "delete":return v.disposition===r.action;
    case "confirm":return v.disposition===r.input.disposition&&v.disposition===r.input.confirmation;
    case "preview":return v.disposition===(r.input.orderId?"manual_close":"quarantine");
    case "discover":{
      const proofKeys=["token","expiresAt","disposition","confirmedLots"];
      // Existing successful discovery returns a full manual-close preview
      // only for one exact unique candidate, never a partial proof.
      const unique=Array.isArray(v.candidates)&&v.candidates.length===1&&v.truncated===false;
      return unique?proofKeys.every(k=>Object.hasOwn(v,k))&&v.disposition==="manual_close":
        proofKeys.every(k=>!Object.hasOwn(v,k));
    }
  }
}
function errorReply(key:string|null,action:Action|null,code:Failure,error?:unknown){
  return encode({protocol:retirementProtocol,operation:"retirement",action,requestId:key,ok:false,code,...legacyErrorField("retirement",code,error)},readMaxReply);
}
class Expired extends Error{}
function failure(error:unknown,started:boolean):Failure{
  if(error instanceof Expired)return started?"outcome_unknown":"expired";
  if(error instanceof TestnetCommandConflict)return "idempotency_conflict";
  if(error instanceof TestnetBusyError)return "busy";
  if(error instanceof RetirementError){
    if(error.status===404)return "not_found";
    if(error.status===409&&reasons.includes(error.code as typeof reasons[number]))return error.code as Failure;
    if(error.status===409||error.status===422)return "retirement_rejected";
  }
  if(error instanceof TestnetError){
    if(error.status===403)return "forbidden";
    if(error.status===409||error.status===422)return "retirement_rejected";
  }
  if(!started&&error instanceof Error&&error.message==="unauthorized")return "forbidden";
  return started?"outcome_unknown":"unavailable";
}
export function decodeRetirementReply(wire:Uint8Array,r:RetirementRequest,now=Date.now):RetirementReply{
  if(!valid(r)||!fresh(r.sentAt,now(),retirementMaxAge))throw Error("testnet_command_outcome_unknown");
  let v:unknown;
  try{v=parse(wire,readMaxReply);}catch{throw Error("testnet_command_outcome_unknown");}
  if(!record(v)||v.protocol!==retirementProtocol||v.operation!==r.operation||v.action!==r.action||v.requestId!==r.requestId)throw Error("testnet_command_outcome_unknown");
  if(v.ok===false&&validLegacyErrorFields("retirement",v,["protocol","operation","action","requestId","ok","code"])&&failures.includes(v.code as Failure))return {ok:false,code:v.code as Failure,...(typeof v.legacyError==="string"?{legacyError:v.legacyError}:{})};
  if(v.ok!==true||!exact(v,["protocol","operation","action","requestId","ok","value"])||!validResult(r,v.value))throw Error("testnet_command_outcome_unknown");
  return {ok:true,value:v.value as Result};
}
type Attester=Pick<Awaited<ReturnType<typeof createTestnetRetirementAttester>>,"withWitness">;
export function createRetirementDispatcher(service:Service,auth:Authority,origin:string,now=Date.now,attester?:Attester){
  let inFlight=0;
  return async(wire:Uint8Array,signal?:AbortSignal):Promise<Buffer>=>{
    let r:RetirementRequest;
    try{const v=parse(wire,readMaxRequest);if(!valid(v))return errorReply(null,null,"invalid_request");r=v;}
    catch{return errorReply(null,null,"invalid_request");}
    const key=r.requestId,reply=(code:Failure,error?:unknown)=>errorReply(key,r.action,code,error);
    const within=(bound:number)=>!signal?.aborted&&fresh(r.sentAt,now(),bound);
    if(!within(readMaxAge))return reply("expired");
    if(r.origin!==origin||!origin.startsWith("https://")||r.fetchSite==="cross-site")return reply("forbidden");
    if(inFlight>=1)return reply("busy");
    inFlight++;
    let started=false,completed=false;
    try{
      const s=await auth.readPassive(r.token);
      if(!s||!authorized(r,s,origin,now()))return reply("forbidden");
      // Recheck current authorization before authorized GET preparation,
      // then release the local session transaction before any preparation.
      await auth.withSession(r.token,s,async()=>{
        if(!within(readMaxAge)||Date.parse(s.expiresAt)<=now())throw new Expired();
      });
      if(!within(readMaxAge)||Date.parse(s.expiresAt)<=now())return reply("expired");
      const scope={tenantId:s.tenantId,memberId:s.userId};
      let activeWitness:RetirementWitness|undefined,entered=false;
      const run=async<T>(work:()=>Promise<T>)=>{
        // Recheck after GET preparation or optimistic replay lookup.
        // Once commit work begins, do not abort/undo SQL on disconnect.
        if(!within(retirementMaxAge)||Date.parse(s.expiresAt)<=now())throw new Expired();
        started=true;
        const result=await work();completed=true;return result;
      };
      const fence:Fence=work=>{
        if(!attester)return auth.withSession(r.token,s,()=>run(work));
        if(entered)throw Error("Dedicated retirement witness already entered");
        entered=true;
        // Attester owns the final current-session transaction; do NOT nest a
        // second withSession or hold it across the existing GET preparation.
        return attester.withWitness(auth,r.token,s,async witness=>{
          activeWitness=witness;
          try{return await run(work);}finally{activeWitness=undefined;}
        });
      };
      const boundWitness:RetirementWitness|undefined=attester?async(tx,proof)=>{
        const pscope=proof.scope as typeof scope|undefined;
        if(!activeWitness||!pscope||pscope.tenantId!==scope.tenantId||pscope.memberId!==scope.memberId||
          proof.id!==r.input.id.toLowerCase()||proof.request!==r.idempotencyKey.toLowerCase()||proof.revision!==r.input.revision||
          proof.generation!==r.input.generation||proof.confirmation!==r.input.confirmation||
          !["archive","delete","confirm"].includes(r.action))throw Error("Dedicated retirement witness denied");
        await activeWitness(tx,proof);
      }:undefined;
      const result=boundWitness?await service.retirement.apply(scope,r.action,r.input,r.idempotencyKey,fence,boundWitness):
        await service.retirement.apply(scope,r.action,r.input,r.idempotencyKey,fence);
      if(!started)return reply("outcome_unknown");
      if(!within(retirementMaxAge)||Date.parse(s.expiresAt)<=now()||!validResult(r,result))return reply("outcome_unknown");
      return encode({protocol:retirementProtocol,operation:r.operation,action:r.action,requestId:key,ok:true,value:result},readMaxReply);
    }catch(error){
      if(completed)return reply("outcome_unknown");
      if(!within(retirementMaxAge))return reply(started?"outcome_unknown":"expired");
      return reply(failure(error,started),error);
    }finally{inFlight--;}
  };
}
