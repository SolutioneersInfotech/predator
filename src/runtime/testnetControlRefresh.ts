import {legacyErrorField,validLegacyErrorFields} from "./testnetControlError.js";
// Staged credential-blind refresh only. No runtime wiring or provider writes.
import {timingSafeEqual} from "node:crypto";
import type {Session,createSessionAuthority} from "../session/authority.js";
import {validateContract} from "../contracts/validation.js";
import {futuresValid} from "../derivatives/api/validation.js";
import type {TestnetControlService} from "../testnet/service.js";
import {readMaxRequest,readMaxReply,readMaxAge} from "./testnetControlReadV2.js";

export const refreshProtocol="testnet-control-refresh.1" as const;
export const refreshMaxAge=30_000;
type Authority=Pick<ReturnType<typeof createSessionAuthority>,"readPassive"|"withSession">;
type Service=Pick<TestnetControlService,"refresh">;
export type RefreshRequest={protocol:typeof refreshProtocol;operation:"broker-refresh";requestId:string;sentAt:number;
  token:string;sessionRevision:string;origin:string;csrf:string;fetchSite:"same-origin"|"same-site"|"cross-site"|"none"|null;
  input:Record<string,never>;positionPnlEvidence:boolean};
type Result=Awaited<ReturnType<Service["refresh"]>>;
const failures=["invalid_request","forbidden","expired","busy","unavailable","outcome_unknown"] as const;
type Failure=typeof failures[number];
export type RefreshReply={ok:true;value:Result}|{ok:false;code:Failure;legacyError?:string};
const keys=["protocol","operation","requestId","sentAt","token","sessionRevision","origin","csrf","fetchSite","input","positionPnlEvidence"];
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const text=(v:unknown):v is string=>typeof v==="string";
const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,ks:string[])=>Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const safeTime=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0;
const fresh=(sent:number,now:number,bound:number)=>safeTime(now)&&sent<=now&&now-sent<bound;
function parse(wire:Uint8Array,limit:number):unknown{
  if(!(wire instanceof Uint8Array)||wire.length<2||wire.length>limit)throw Error("invalid refresh frame");
  const str=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(wire),v:unknown=JSON.parse(str);
  if(JSON.stringify(v)!==str)throw Error("invalid refresh frame");
  return v;
}
function encode(v:unknown,limit:number){
  const wire=Buffer.from(JSON.stringify(v),"utf8");
  if(wire.length>limit)throw Error("invalid refresh frame");
  return wire;
}
function valid(v:unknown):v is RefreshRequest{
  return record(v)&&exact(v,keys)&&v.protocol===refreshProtocol&&v.operation==="broker-refresh"&&
    text(v.requestId)&&validateContract("Id",v.requestId)&&safeTime(v.sentAt)&&text(v.token)&&tokenPattern.test(v.token)&&
    validateContract("Seq",v.sessionRevision)&&text(v.origin)&&v.origin.length<=512&&text(v.csrf)&&tokenPattern.test(v.csrf)&&
    [null,"same-origin","same-site","cross-site","none"].includes(v.fetchSite as string|null)&&
    record(v.input)&&exact(v.input,[])&&futuresValid("Empty",v.input)&&typeof v.positionPnlEvidence==="boolean";
}
export function encodeRefresh(r:RefreshRequest){
  if(!valid(r))throw Error("invalid refresh request");
  return encode(r,readMaxRequest);
}
function authorized(r:RefreshRequest,s:Session,origin:string,now:number){
  if(!validateContract("Session",s)||s.sessionRevision!==r.sessionRevision||Date.parse(s.expiresAt)<=now||
    !Number.isFinite(Date.parse(s.expiresAt))||s.permissions.length>128||
    !["account.read","bot.manage","audit.read"].every(p=>s.permissions.includes(p))||
    !origin.startsWith("https://")||r.origin!==origin||r.fetchSite==="cross-site")return false;
  const expected=Buffer.from(s.csrfToken),actual=Buffer.from(r.csrf);
  return expected.length===actual.length&&expected.length>0&&timingSafeEqual(expected,actual);
}
function validResult(r:RefreshRequest,v:unknown){
  return futuresValid("TestnetBrokerStatus",v)&&record(v)&&
    (r.positionPnlEvidence||!Array.isArray(v.positions)||!v.positions.some(p=>record(p)&&Object.hasOwn(p,"unrealizedPnlEvidence")));
}
function errorReply(key:string|null,code:Failure,error?:unknown){
  return encode({protocol:refreshProtocol,operation:"broker-refresh",requestId:key,ok:false,code,...legacyErrorField("refresh",code,error)},readMaxReply);
}
class Expired extends Error{}
export function decodeRefreshReply(wire:Uint8Array,r:RefreshRequest,now=Date.now):RefreshReply{
  if(!valid(r)||!fresh(r.sentAt,now(),refreshMaxAge))throw Error("testnet_command_outcome_unknown");
  let v:unknown;
  try{v=parse(wire,readMaxReply);}catch{throw Error("testnet_command_outcome_unknown");}
  if(!record(v)||v.protocol!==refreshProtocol||v.operation!==r.operation||v.requestId!==r.requestId)throw Error("testnet_command_outcome_unknown");
  if(v.ok===false&&validLegacyErrorFields("refresh",v,["protocol","operation","requestId","ok","code"])&&failures.includes(v.code as Failure))return {ok:false,code:v.code as Failure,...(typeof v.legacyError==="string"?{legacyError:v.legacyError}:{})};
  if(v.ok!==true||!exact(v,["protocol","operation","requestId","ok","value"])||!validResult(r,v.value))throw Error("testnet_command_outcome_unknown");
  return {ok:true,value:v.value as Result};
}
export function createRefreshDispatcher(service:Service,auth:Authority,origin:string,now=Date.now){
  let inFlight=false;
  return async(wire:Uint8Array,signal?:AbortSignal):Promise<Buffer>=>{
    let r:RefreshRequest;
    try{const v=parse(wire,readMaxRequest);if(!valid(v))return errorReply(null,"invalid_request");r=v;}
    catch{return errorReply(null,"invalid_request");}
    const reply=(code:Failure)=>errorReply(r.requestId,code),within=(bound:number)=>!signal?.aborted&&fresh(r.sentAt,now(),bound);
    if(!within(readMaxAge))return reply("expired");
    if(r.origin!==origin||!origin.startsWith("https://")||r.fetchSite==="cross-site")return reply("forbidden");
    if(inFlight)return reply("busy");
    inFlight=true;
    let started=false;
    try{
      const s=await auth.readPassive(r.token);
      if(!s||!authorized(r,s,origin,now()))return reply("forbidden");
      // Existing refresh holds the venue lock over GETs and snapshot/quota
      // writes. Release session transaction before calling it; no new lock order.
      await auth.withSession(r.token,s,async()=>{
        if(!within(readMaxAge)||Date.parse(s.expiresAt)<=now())throw new Expired();
      });
      if(!within(readMaxAge)||Date.parse(s.expiresAt)<=now())return reply("expired");
      started=true;
      const result=await service.refresh({tenantId:s.tenantId,memberId:s.userId},r.positionPnlEvidence);
      if(!within(refreshMaxAge))return reply("outcome_unknown");
      // No statement that authorized snapshot/quota writes rolled back after
      // revocation. Current authority is required only to disclose the result.
      const response=await auth.withSession(r.token,s,async()=>{
        if(!within(refreshMaxAge)||Date.parse(s.expiresAt)<=now())throw new Expired();
        if(!validResult(r,result))return reply("outcome_unknown");
        return encode({protocol:refreshProtocol,operation:r.operation,requestId:r.requestId,ok:true,value:result},readMaxReply);
      });
      return within(refreshMaxAge)&&Date.parse(s.expiresAt)>now()?response:reply("outcome_unknown");
    }catch(error){
      if(!started&&error instanceof Error&&error.message==="unauthorized")return reply("forbidden");
      return reply(started?"outcome_unknown":error instanceof Expired||!within(readMaxAge)?"expired":"unavailable");
    }finally{inFlight=false;}
  };
}
