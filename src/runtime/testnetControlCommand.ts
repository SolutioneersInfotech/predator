import {legacyErrorField,validLegacyErrorFields} from "./testnetControlError.js";
// Staged DB-only lifecycle command protocol. No production caller/listener,
// provider, retirement, credential, owner or release-admission capabilities.
import {createHash,timingSafeEqual} from "node:crypto";
import type {Session,createSessionAuthority} from "../session/authority.js";
import {validateContract} from "../contracts/validation.js";
import {futuresValid} from "../derivatives/api/validation.js";
import {TestnetError,type TestnetBotCommand,type TestnetControlService} from "../testnet/service.js";
import {TestnetBusyError,TestnetCommandConflict} from "../testnet/store.js";
import {readMaxRequest,readMaxReply,readMaxAge} from "./testnetControlReadV2.js";

export const commandProtocol="testnet-control-command.1" as const;
type Authority=Pick<ReturnType<typeof createSessionAuthority>,"readPassive"|"withSession">;
type Service=Pick<TestnetControlService,"command">;
type LocalCommand=
  | {action:"pause"|"stop";id:string;revision:string}
  | Extract<TestnetBotCommand,{action:"resume"}>
  | Extract<TestnetBotCommand,{action:"emergency_stop"}>;
export type CommandRequest={protocol:typeof commandProtocol;operation:"bot-lifecycle";requestId:string;sentAt:number;
  token:string;sessionRevision:string;origin:string;csrf:string;fetchSite:"same-origin"|"same-site"|"cross-site"|"none"|null;
  idempotencyKey:string;command:LocalCommand};
type Result=Awaited<ReturnType<Service["command"]>>;
const failureCodes=["invalid_request","forbidden","expired","busy","idempotency_conflict","not_found","command_rejected",
  "testnet_resume_refresh_required","testnet_resume_preview_required","testnet_resume_preview_changed","testnet_reconciliation_required","outcome_unknown","unavailable"] as const;
type Failure=typeof failureCodes[number];
export type CommandReply={ok:true;value:Result}|{ok:false;code:Failure;legacyError?:string};
const keys=["protocol","operation","requestId","sentAt","token","sessionRevision","origin","csrf","fetchSite","idempotencyKey","command"];
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const text=(v:unknown):v is string=>typeof v==="string";
const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,ks:string[])=>Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const id=(v:unknown):v is string=>text(v)&&validateContract("Id",v);
const safeTime=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0;
const fresh=(sent:number,now:number)=>safeTime(now)&&sent<=now&&now-sent<readMaxAge;
function parse(wire:Uint8Array,limit:number):unknown{
  if(!(wire instanceof Uint8Array)||wire.length<2||wire.length>limit)throw Error("invalid command frame");
  const str=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(wire),v:unknown=JSON.parse(str);
  if(JSON.stringify(v)!==str)throw Error("invalid command frame");
  return v;
}
function encode(v:unknown,limit:number){
  const wire=Buffer.from(JSON.stringify(v),"utf8");
  if(wire.length>limit)throw Error("invalid command frame");
  return wire;
}
function valid(v:unknown):v is CommandRequest{
  if(!record(v)||!exact(v,keys)||v.protocol!==commandProtocol||v.operation!=="bot-lifecycle"||
    !id(v.requestId)||!id(v.idempotencyKey)||!safeTime(v.sentAt)||!text(v.token)||!tokenPattern.test(v.token)||
    !validateContract("Seq",v.sessionRevision)||!text(v.origin)||v.origin.length>512||!text(v.csrf)||!tokenPattern.test(v.csrf)||
    ![null,"same-origin","same-site","cross-site","none"].includes(v.fetchSite as string|null)||
    !record(v.command)||!futuresValid("TestnetBotCommand",v.command))return false;
  return ["pause","stop","resume","emergency_stop"].includes(v.command.action as string);
}
export function encodeCommand(input:CommandRequest){
  if(!valid(input))throw Error("invalid command request");
  return encode(input,readMaxRequest);
}
function authorized(r:CommandRequest,s:Session,origin:string,now:number){
  if(!validateContract("Session",s)||s.sessionRevision!==r.sessionRevision||Date.parse(s.expiresAt)<=now||
    !Number.isFinite(Date.parse(s.expiresAt))||s.permissions.length>128||
    !["account.read","bot.manage","audit.read"].every(p=>s.permissions.includes(p))||
    !origin.startsWith("https://")||r.origin!==origin||r.fetchSite==="cross-site")return false;
  const expected=Buffer.from(s.csrfToken),actual=Buffer.from(r.csrf);
  return expected.length===actual.length&&expected.length>0&&timingSafeEqual(expected,actual);
}
function validResult(r:CommandRequest,v:unknown){
  if(!futuresValid("TestnetBotReply",v)||!record(v))return false;
  // UUIDs are already schema-validated; PostgreSQL serializes the same
  // identity in lowercase. Compare canonical identity only, not the input
  // itself (the existing receipt fingerprint keeps its exact spelling).
  return r.command.id?id(r.command.id)&&record(v.bot)&&id(v.bot.id)&&
    v.bot.id.toLowerCase()===r.command.id.toLowerCase():v.bot===null;
}
function errorReply(key:string|null,code:Failure,error?:unknown){return encode({protocol:commandProtocol,operation:"bot-lifecycle",requestId:key,ok:false,code,...legacyErrorField("command",code,error)},readMaxReply);}
function failure(error:unknown,started:boolean):Failure{
  if(error instanceof TestnetCommandConflict)return "idempotency_conflict";
  if(error instanceof TestnetBusyError)return "busy";
  if(error instanceof TestnetError){
    if(error.status===404)return "not_found";
    if(error.status===403)return "forbidden";
    if(error.status===409&&["testnet_resume_refresh_required","testnet_resume_preview_required","testnet_resume_preview_changed","testnet_reconciliation_required"].includes(error.code))return error.code as Failure;
    if(error.status===409||error.status===422)return "command_rejected";
  }
  if(!started&&error instanceof Error&&error.message==="unauthorized")return "forbidden";
  return started?"outcome_unknown":"unavailable";
}
export function decodeCommandReply(wire:Uint8Array,expected:CommandRequest,now=Date.now):CommandReply{
  if(!valid(expected)||!fresh(expected.sentAt,now()))throw Error("testnet_command_outcome_unknown");
  let v:unknown;
  try{v=parse(wire,readMaxReply);}catch{throw Error("testnet_command_outcome_unknown");}
  if(!record(v)||v.protocol!==commandProtocol||v.operation!==expected.operation||v.requestId!==expected.requestId)throw Error("testnet_command_outcome_unknown");
  if(v.ok===false&&validLegacyErrorFields("command",v,["protocol","operation","requestId","ok","code"])&&failureCodes.includes(v.code as Failure))return {ok:false,code:v.code as Failure,...(typeof v.legacyError==="string"?{legacyError:v.legacyError}:{})};
  if(v.ok!==true||!exact(v,["protocol","operation","requestId","ok","value"])||!validResult(expected,v.value))throw Error("testnet_command_outcome_unknown");
  return {ok:true,value:v.value as Result};
}
export function createCommandDispatcher(service:Service,auth:Authority,origin:string,now=Date.now){
  let inFlight=0;
  return async(wire:Uint8Array):Promise<Buffer>=>{
    let r:CommandRequest;
    try{const v=parse(wire,readMaxRequest);if(!valid(v))return errorReply(null,"invalid_request");r=v;}
    catch{return errorReply(null,"invalid_request");}
    const key=r.requestId;
    if(!fresh(r.sentAt,now()))return errorReply(key,"expired");
    if(r.origin!==origin||!origin.startsWith("https://")||r.fetchSite==="cross-site")return errorReply(key,"forbidden");
    if(inFlight>=2)return errorReply(key,"busy");
    inFlight++;
    let started=false,completed=false;
    try{
      const s=await auth.readPassive(r.token);
      if(!s||!authorized(r,s,origin,now()))return errorReply(key,"forbidden");
      const result=await auth.withSession(r.token,s,async()=>{
        if(!fresh(r.sentAt,now())||Date.parse(s.expiresAt)<=now())return {expired:true} as const;
        const scope={tenantId:s.tenantId,memberId:s.userId};
        const identity=r.command.action==="resume"?{sessionRevision:s.sessionRevision,sessionKey:createHash("sha256").update(r.token).digest("hex")}:undefined;
        started=true;
        const value=await service.command(scope,r.command,r.idempotencyKey,identity);completed=true;return {value};
      });
      if("expired" in result)return errorReply(key,"expired");
      if(!fresh(r.sentAt,now())||Date.parse(s.expiresAt)<=now()||!validResult(r,result.value))return errorReply(key,"outcome_unknown");
      return encode({protocol:commandProtocol,operation:r.operation,requestId:key,ok:true,value:result.value},readMaxReply);
    }catch(error){return completed?errorReply(key,"outcome_unknown"):errorReply(key,failure(error,started),error);}
    finally{inFlight--;}
  };
}
