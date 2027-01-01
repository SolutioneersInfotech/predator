import {legacyErrorField,validLegacyErrorFields} from "./testnetControlError.js";
// Staged create/start admission only. Existing GET-only preparation and
// durable command fence retained. No provider write or runtime wiring.
import {createHash,timingSafeEqual} from "node:crypto";
import type {Session,createSessionAuthority} from "../session/authority.js";
import {validateContract} from "../contracts/validation.js";
import {futuresValid} from "../derivatives/api/validation.js";
import {TestnetError,type TestnetControlService,type TestnetBotCommand,type BotCommandFence} from "../testnet/service.js";
import {TestnetBusyError,TestnetCommandConflict} from "../testnet/store.js";
import {readMaxRequest,readMaxReply,readMaxAge} from "./testnetControlReadV2.js";

export const admissionProtocol="testnet-control-admission.1" as const;
export const admissionMaxAge=60_000;
type Authority=Pick<ReturnType<typeof createSessionAuthority>,"readPassive"|"withSession">;
type Service=Pick<TestnetControlService,"command">;
type LocalCommand=Extract<TestnetBotCommand,{action:"create"}>|{action:"start";id:string;revision:string};
export type AdmissionRequest={protocol:typeof admissionProtocol;operation:"bot-admission";requestId:string;sentAt:number;token:string;sessionRevision:string;origin:string;csrf:string;fetchSite:"same-origin"|"same-site"|"cross-site"|"none"|null;idempotencyKey:string;command:LocalCommand};
type Result=Awaited<ReturnType<Service["command"]>>;
const reasons=["testnet_resume_preview_required","testnet_reconciliation_required"] as const;
const failures=["invalid_request","forbidden","expired","busy","unavailable","idempotency_conflict","not_found","command_rejected","outcome_unknown",...reasons] as const;
type Failure=typeof failures[number];
export type AdmissionReply={ok:true;value:Result}|{ok:false;code:Failure;legacyError?:string};
const keys=["protocol","operation","requestId","sentAt","token","sessionRevision","origin","csrf","fetchSite","idempotencyKey","command"];
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const text=(v:unknown):v is string=>typeof v==="string";
const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,ks:string[])=>Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const id=(v:unknown):v is string=>text(v)&&validateContract("Id",v);
const safeTime=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0;
const fresh=(sent:number,now:number,bound:number)=>safeTime(now)&&sent<=now&&now-sent<bound;
function parse(wire:Uint8Array,limit:number):unknown{
  if(!(wire instanceof Uint8Array)||wire.length<2||wire.length>limit)throw Error("invalid admission frame");
  const str=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(wire),v:unknown=JSON.parse(str);
  if(JSON.stringify(v)!==str)throw Error("invalid admission frame");
  return v;
}
function encode(v:unknown,limit:number){
  const wire=Buffer.from(JSON.stringify(v),"utf8");
  if(wire.length>limit)throw Error("invalid admission frame");
  return wire;
}
function valid(v:unknown):v is AdmissionRequest{
  return record(v)&&exact(v,keys)&&v.protocol===admissionProtocol&&v.operation==="bot-admission"&&
    id(v.requestId)&&id(v.idempotencyKey)&&safeTime(v.sentAt)&&text(v.token)&&tokenPattern.test(v.token)&&
    validateContract("Seq",v.sessionRevision)&&text(v.origin)&&v.origin.length<=512&&text(v.csrf)&&tokenPattern.test(v.csrf)&&
    [null,"same-origin","same-site","cross-site","none"].includes(v.fetchSite as string|null)&&
    record(v.command)&&["create","start"].includes(v.command.action as string)&&futuresValid("TestnetBotCommand",v.command);
}
export function encodeAdmission(r:AdmissionRequest){
  if(!valid(r))throw Error("invalid admission request");
  return encode(r,readMaxRequest);
}
function authorized(r:AdmissionRequest,s:Session,origin:string,now:number){
  if(!validateContract("Session",s)||s.sessionRevision!==r.sessionRevision||Date.parse(s.expiresAt)<=now||
    !Number.isFinite(Date.parse(s.expiresAt))||s.permissions.length>128||
    !["account.read","bot.manage","audit.read"].every(p=>s.permissions.includes(p))||
    !origin.startsWith("https://")||r.origin!==origin||r.fetchSite==="cross-site")return false;
  const expected=Buffer.from(s.csrfToken),actual=Buffer.from(r.csrf);
  return expected.length===actual.length&&expected.length>0&&timingSafeEqual(expected,actual);
}
function validResult(r:AdmissionRequest,v:unknown){
 if(!futuresValid("TestnetBotReply",v)||!record(v)||!record(v.bot)||!id(v.bot.id))return false;
 const bot=v.bot,c=r.command;
 if(c.action==="start")return id(c.id)&&id(bot.id)&&bot.id.toLowerCase()===c.id.toLowerCase()&&bot.state==="running"&&/^\d+$/.test(c.revision)&&bot.revision===String(BigInt(c.revision)+1n);
 return bot.state==="stopped"&&bot.revision==="1"&&(bot.instrumentId===c.instrumentId||bot.symbol===c.instrumentId)&&bot.strategyId===c.strategyId&&bot.frame===c.frame&&bot.positionSize===String(Number(c.positionSize))&&bot.maxPositionSize===String(Number(c.maxPositionSize))&&bot.maxDailyLoss===c.maxDailyLoss&&bot.stopLossPct===c.stopLossPct&&bot.takeProfitPct===c.takeProfitPct&&bot.leverage===(c.leverage??"1");
}
function errorReply(key:string|null,code:Failure,error?:unknown){return encode({protocol:admissionProtocol,operation:"bot-admission",requestId:key,ok:false,code,...legacyErrorField("admission",code,error)},readMaxReply);}
class Expired extends Error{}
function failure(error:unknown,started:boolean):Failure{
  if(error instanceof Expired)return started?"outcome_unknown":"expired";
  if(error instanceof TestnetCommandConflict)return "idempotency_conflict";
  if(error instanceof TestnetBusyError)return "busy";
  if(error instanceof TestnetError){
    if(error.status===403)return "forbidden";
    if(error.status===404)return "not_found";
    if(error.status===409&&reasons.includes(error.code as typeof reasons[number]))return error.code as Failure;
    if(error.status===409||error.status===422)return "command_rejected";
  }
  if(!started&&error instanceof Error&&error.message==="unauthorized")return "forbidden";
  return started?"outcome_unknown":"unavailable";
}
export function decodeAdmissionReply(wire:Uint8Array,r:AdmissionRequest,now=Date.now):AdmissionReply{
  if(!valid(r)||!fresh(r.sentAt,now(),admissionMaxAge))throw Error("testnet_command_outcome_unknown");
  let v:unknown;
  try{v=parse(wire,readMaxReply);}catch{throw Error("testnet_command_outcome_unknown");}
  if(!record(v)||v.protocol!==admissionProtocol||v.operation!==r.operation||v.requestId!==r.requestId)throw Error("testnet_command_outcome_unknown");
  if(v.ok===false&&validLegacyErrorFields("admission",v,["protocol","operation","requestId","ok","code"])&&failures.includes(v.code as Failure))return {ok:false,code:v.code as Failure,...(typeof v.legacyError==="string"?{legacyError:v.legacyError}:{})};
  if(v.ok!==true||!exact(v,["protocol","operation","requestId","ok","value"])||!validResult(r,v.value))throw Error("testnet_command_outcome_unknown");
  return {ok:true,value:v.value as Result};
}
export function createAdmissionDispatcher(service:Service,auth:Authority,origin:string,now=Date.now){
  let inFlight=0;
  return async(wire:Uint8Array,signal?:AbortSignal):Promise<Buffer>=>{
    let r:AdmissionRequest;
    try{const v=parse(wire,readMaxRequest);if(!valid(v))return errorReply(null,"invalid_request");r=v;}
    catch{return errorReply(null,"invalid_request");}
    const key=r.requestId,reply=(code:Failure,error?:unknown)=>errorReply(key,code,error);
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
      const fence:BotCommandFence=work=>auth.withSession(r.token,s,async()=>{
        // Recheck after GET preparation or optimistic replay lookup.
        // Once commit work begins, do not abort/undo SQL on disconnect.
        if(!within(admissionMaxAge)||Date.parse(s.expiresAt)<=now())throw new Expired();
        started=true;
        const result=await work();completed=true;return result;
      });
      const identity={sessionRevision:s.sessionRevision,sessionKey:createHash("sha256").update(r.token).digest("hex")};
      const result=await service.command(scope,r.command,r.idempotencyKey,identity,fence);
      if(!started)return reply("outcome_unknown");
      if(!within(admissionMaxAge)||Date.parse(s.expiresAt)<=now()||!validResult(r,result))return reply("outcome_unknown");
      return encode({protocol:admissionProtocol,operation:r.operation,requestId:key,ok:true,value:result},readMaxReply);
    }catch(error){
      if(completed)return reply("outcome_unknown");
      if(!within(admissionMaxAge))return reply(started?"outcome_unknown":"expired");
      return reply(failure(error,started),error);
    }finally{inFlight--;}
  };
}
