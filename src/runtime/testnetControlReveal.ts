import {legacyErrorField,validLegacyErrorFields} from "./testnetControlError.js";
// Staged identifier-only reveal. No runtime wiring, caching or command receipt.
import {timingSafeEqual} from "node:crypto";
import type {Session,createSessionAuthority} from "../session/authority.js";
import {validateContract} from "../contracts/validation.js";
import {futuresValid} from "../derivatives/api/validation.js";
import {TestnetError,type TestnetControlService,type BrokerRevealFence} from "../testnet/service.js";
import {TestnetBusyError} from "../testnet/store.js";
import {readMaxRequest,readMaxReply,readMaxAge} from "./testnetControlReadV2.js";

export const revealProtocol="testnet-control-reveal.1" as const;
export const revealMaxAge=readMaxAge;
type Authority=Pick<ReturnType<typeof createSessionAuthority>,"readPassive"|"withSession">;
type Service=Pick<TestnetControlService,"revealApiKey">;
export type RevealRequest={protocol:typeof revealProtocol;operation:"broker-reveal";requestId:string;sentAt:number;
  token:string;sessionRevision:string;origin:string;csrf:string;fetchSite:"same-origin"|"same-site"|"cross-site"|"none"|null;
  input:Record<string,never>};
type Result=Awaited<ReturnType<Service["revealApiKey"]>>;
const failures=["invalid_request","forbidden","expired","busy","unavailable"] as const;
type Failure=typeof failures[number];
export type RevealReply={ok:true;value:Result}|{ok:false;code:Failure;legacyError?:string};
const keys=["protocol","operation","requestId","sentAt","token","sessionRevision","origin","csrf","fetchSite","input"];
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const text=(v:unknown):v is string=>typeof v==="string";
const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,ks:string[])=>Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const safeTime=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0;
const fresh=(sent:number,now:number,bound:number)=>safeTime(now)&&sent<=now&&now-sent<bound;
function parse(wire:Uint8Array,limit:number):unknown{
  if(!(wire instanceof Uint8Array)||wire.length<2||wire.length>limit)throw Error("invalid reveal frame");
  const str=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(wire),v:unknown=JSON.parse(str);
  if(JSON.stringify(v)!==str)throw Error("invalid reveal frame");
  return v;
}
function encode(v:unknown,limit:number){
  const wire=Buffer.from(JSON.stringify(v),"utf8");
  if(wire.length>limit)throw Error("invalid reveal frame");
  return wire;
}
function valid(v:unknown):v is RevealRequest{
  return record(v)&&exact(v,keys)&&v.protocol===revealProtocol&&v.operation==="broker-reveal"&&
    text(v.requestId)&&validateContract("Id",v.requestId)&&safeTime(v.sentAt)&&text(v.token)&&tokenPattern.test(v.token)&&
    validateContract("Seq",v.sessionRevision)&&text(v.origin)&&v.origin.length<=512&&text(v.csrf)&&tokenPattern.test(v.csrf)&&
    [null,"same-origin","same-site","cross-site","none"].includes(v.fetchSite as string|null)&&
    record(v.input)&&exact(v.input,[])&&futuresValid("Empty",v.input);
}
export function encodeReveal(r:RevealRequest){
  if(!valid(r))throw Error("invalid reveal request");
  return encode(r,readMaxRequest);
}
function authorized(r:RevealRequest,s:Session,origin:string,now:number){
  if(!validateContract("Session",s)||s.sessionRevision!==r.sessionRevision||Date.parse(s.expiresAt)<=now||
    !Number.isFinite(Date.parse(s.expiresAt))||s.permissions.length>128||
    !["account.read","bot.manage","audit.read"].every(p=>s.permissions.includes(p))||
    !origin.startsWith("https://")||r.origin!==origin||r.fetchSite==="cross-site")return false;
  const expected=Buffer.from(s.csrfToken),actual=Buffer.from(r.csrf);
  return expected.length===actual.length&&expected.length>0&&timingSafeEqual(expected,actual);
}
function validResult(v:unknown){
  return futuresValid("TestnetKeyIdentifier",v)&&record(v)&&exact(v,["apiKey"]);
}
function errorReply(key:string|null,code:Failure,error?:unknown){
  return encode({protocol:revealProtocol,operation:"broker-reveal",requestId:key,ok:false,code,...legacyErrorField("reveal",code,error)},readMaxReply);
}
class Expired extends Error{}
export function decodeRevealReply(wire:Uint8Array,r:RevealRequest,now=Date.now):RevealReply{
  if(!valid(r)||!fresh(r.sentAt,now(),revealMaxAge))throw Error("testnet_control_unavailable");
  let v:unknown;
  try{v=parse(wire,readMaxReply);}catch{throw Error("testnet_control_unavailable");}
  if(!record(v)||v.protocol!==revealProtocol||v.operation!==r.operation||v.requestId!==r.requestId)throw Error("testnet_control_unavailable");
  if(v.ok===false&&validLegacyErrorFields("reveal",v,["protocol","operation","requestId","ok","code"])&&failures.includes(v.code as Failure))return {ok:false,code:v.code as Failure,...(typeof v.legacyError==="string"?{legacyError:v.legacyError}:{})};
  if(v.ok!==true||!exact(v,["protocol","operation","requestId","ok","value"])||!validResult(v.value))throw Error("testnet_control_unavailable");
  return {ok:true,value:v.value as Result};
}
export function createRevealDispatcher(service:Service,auth:Authority,origin:string,enabled:()=>boolean=()=>false,now=Date.now){
  let inFlight=false;
  const available=()=>{try{return enabled()===true;}catch{return false;}};
  return async(wire:Uint8Array,signal?:AbortSignal):Promise<Buffer>=>{
    let r:RevealRequest;
    try{const v=parse(wire,readMaxRequest);if(!valid(v))return errorReply(null,"invalid_request");r=v;}
    catch{return errorReply(null,"invalid_request");}
    const reply=(code:Failure,error?:unknown)=>errorReply(r.requestId,code,error),within=()=>!signal?.aborted&&fresh(r.sentAt,now(),revealMaxAge);
    if(!within())return reply("expired");
    if(!available())return reply("unavailable");
    if(r.origin!==origin||!origin.startsWith("https://")||r.fetchSite==="cross-site")return reply("forbidden");
    if(inFlight)return reply("busy");
    inFlight=true;
    let authorizedKey:string|undefined;
    try{
      const s=await auth.readPassive(r.token);
      if(!s||!authorized(r,s,origin,now()))return reply("forbidden");
      await auth.withSession(r.token,s,async()=>{
        if(!within()||Date.parse(s.expiresAt)<=now())throw new Expired();
        if(!available())throw new TestnetError(503,"unavailable");
      });
      if(!within()||Date.parse(s.expiresAt)<=now())return reply("expired");
      if(!available())return reply("unavailable");
      const fence:BrokerRevealFence=work=>auth.withSession(r.token,s,async()=>{
        if(!within()||Date.parse(s.expiresAt)<=now())throw new Expired();
        if(!available()||authorizedKey!==undefined)throw new TestnetError(503,"unavailable");
        const result=await work();
        if(!within()||Date.parse(s.expiresAt)<=now())throw new Expired();
        if(!available()||!validResult(result))throw new TestnetError(503,"unavailable");
        authorizedKey=result.apiKey;
        return result;
      });
      const result=await service.revealApiKey({tenantId:s.tenantId,memberId:s.userId},fence);
      if(!within()||Date.parse(s.expiresAt)<=now())return reply("expired");
      if(authorizedKey===undefined||!available()||!validResult(result)||result.apiKey!==authorizedKey)return reply("unavailable");
      return encode({protocol:revealProtocol,operation:r.operation,requestId:r.requestId,ok:true,value:result},readMaxReply);
    }catch(error){
      if(error instanceof Expired||!within())return reply("expired");
      if(error instanceof Error&&error.message==="unauthorized"||error instanceof TestnetError&&error.status===403)return reply("forbidden",error);
      if(error instanceof TestnetBusyError)return reply("busy",error);
      return reply("unavailable",error);
    }finally{inFlight=false;}
  };
}
