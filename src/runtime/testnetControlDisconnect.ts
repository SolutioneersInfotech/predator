import {legacyErrorField,validLegacyErrorFields,knownLegacyError} from "./testnetControlError.js";
// Staged opt-in broker disconnect only. No runtime wiring, caching or command receipt.
import {timingSafeEqual} from "node:crypto";
import type {Session,createSessionAuthority} from "../session/authority.js";
import {validateContract} from "../contracts/validation.js";
import {futuresValid} from "../derivatives/api/validation.js";
import {TestnetError,type TestnetControlService,type BrokerDisconnectFence} from "../testnet/service.js";
import {TestnetBusyError} from "../testnet/store.js";
import {readMaxRequest,readMaxReply,readMaxAge} from "./testnetControlReadV2.js";

export const disconnectProtocol="testnet-control-disconnect.1" as const;
export const disconnectMaxAge=30_000;
type Authority=Pick<ReturnType<typeof createSessionAuthority>,"readPassive"|"withSession">;
type Service=Pick<TestnetControlService,"disconnect">;
export type DisconnectRequest={protocol:typeof disconnectProtocol;operation:"broker-disconnect";requestId:string;sentAt:number;
  token:string;sessionRevision:string;origin:string;csrf:string;fetchSite:"same-origin"|"same-site"|"cross-site"|"none"|null;
  input:Record<string,never>};
type Result=Awaited<ReturnType<Service["disconnect"]>>;
const failures=["invalid_request","forbidden","expired","busy","unavailable","outcome_unknown","legacy_rejected"] as const;
type Failure=typeof failures[number];
export type DisconnectReply={ok:true;value:Result}|{ok:false;code:Failure;legacyError?:string};
const keys=["protocol","operation","requestId","sentAt","token","sessionRevision","origin","csrf","fetchSite","input"];
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const text=(v:unknown):v is string=>typeof v==="string";
const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,ks:string[])=>Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const safeTime=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0;
const fresh=(sent:number,now:number,bound:number)=>safeTime(now)&&sent<=now&&now-sent<bound;
function parse(wire:Uint8Array,limit:number):unknown{
  if(!(wire instanceof Uint8Array)||wire.length<2||wire.length>limit)throw Error("invalid disconnect frame");
  const str=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(wire),v:unknown=JSON.parse(str);
  if(JSON.stringify(v)!==str)throw Error("invalid disconnect frame");
  return v;
}
function encode(v:unknown,limit:number){
  const wire=Buffer.from(JSON.stringify(v),"utf8");
  if(wire.length>limit)throw Error("invalid disconnect frame");
  return wire;
}
function valid(v:unknown):v is DisconnectRequest{
  return record(v)&&exact(v,keys)&&v.protocol===disconnectProtocol&&v.operation==="broker-disconnect"&&
    text(v.requestId)&&validateContract("Id",v.requestId)&&safeTime(v.sentAt)&&text(v.token)&&tokenPattern.test(v.token)&&
    validateContract("Seq",v.sessionRevision)&&text(v.origin)&&v.origin.length<=512&&text(v.csrf)&&tokenPattern.test(v.csrf)&&
    [null,"same-origin","same-site","cross-site","none"].includes(v.fetchSite as string|null)&&
    record(v.input)&&exact(v.input,[])&&futuresValid("Empty",v.input)&&
    ![v.token,v.csrf].some(secret=>String(v.requestId).includes(String(secret)));
}
export function encodeDisconnect(r:DisconnectRequest){
  if(!valid(r))throw Error("invalid disconnect request");
  return encode(r,readMaxRequest);
}
function authorized(r:DisconnectRequest,s:Session,origin:string,now:number){
  if(!validateContract("Session",s)||s.sessionRevision!==r.sessionRevision||Date.parse(s.expiresAt)<=now||
    !Number.isFinite(Date.parse(s.expiresAt))||s.permissions.length>128||
    !["account.read","bot.manage","audit.read"].every(p=>s.permissions.includes(p))||
    !origin.startsWith("https://")||r.origin!==origin||r.fetchSite==="cross-site")return false;
  const expected=Buffer.from(s.csrfToken),actual=Buffer.from(r.csrf);
  return expected.length===actual.length&&expected.length>0&&timingSafeEqual(expected,actual);
}
// Success is the canonical empty disconnected status, not a snapshot,
// arbitrary service metadata, or a claim based solely on cached evidence.
function validResult(v:unknown){
  return futuresValid("TestnetBrokerStatus",v)&&record(v)&&v.state==="disconnected"&&v.enrolled===false&&
    v.accountHint===null&&v.lastVerifiedAt===null&&v.lastError===null&&
    [v.balances,v.positions,v.orders,v.fills,v.instruments].every(x=>Array.isArray(x)&&x.length===0)&&
    record(v.pnl)&&v.pnl.unrealized===null&&v.pnl.realized===null&&v.pnl.currency===null;
}
function errorReply(key:string|null,code:Failure,error?:unknown){
  return encode({protocol:disconnectProtocol,operation:"broker-disconnect",requestId:key,ok:false,code,...legacyErrorField("disconnect",code,error)},readMaxReply);
}
class Expired extends Error{}
export function decodeDisconnectReply(wire:Uint8Array,r:DisconnectRequest,now=Date.now):DisconnectReply{
  if(!valid(r)||!fresh(r.sentAt,now(),disconnectMaxAge))throw Error("testnet_command_outcome_unknown");
  let v:unknown;
  try{v=parse(wire,readMaxReply);}catch{throw Error("testnet_command_outcome_unknown");}
  if(!record(v)||v.protocol!==disconnectProtocol||v.operation!==r.operation||v.requestId!==r.requestId)throw Error("testnet_command_outcome_unknown");
  if(v.ok===false&&validLegacyErrorFields("disconnect",v,["protocol","operation","requestId","ok","code"])&&failures.includes(v.code as Failure))return {ok:false,code:v.code as Failure,...(typeof v.legacyError==="string"?{legacyError:v.legacyError}:{})};
  if(v.ok!==true||!exact(v,["protocol","operation","requestId","ok","value"])||!validResult(v.value))throw Error("testnet_command_outcome_unknown");
  return {ok:true,value:v.value as Result};
}
export function createDisconnectDispatcher(service:Service,auth:Authority,origin:string,enabled:()=>boolean=()=>false,now=Date.now){
  let inFlight=false;
  const available=()=>{try{return enabled()===true;}catch{return false;}};
  return async(wire:Uint8Array,signal?:AbortSignal):Promise<Buffer>=>{
    let r:DisconnectRequest;
    try{const v=parse(wire,readMaxRequest);if(!valid(v))return errorReply(null,"invalid_request");r=v;}
    catch{return errorReply(null,"invalid_request");}
    const reply=(code:Failure,error?:unknown)=>errorReply(r.requestId,code,error),within=(bound:number)=>!signal?.aborted&&fresh(r.sentAt,now(),bound);
    if(!within(readMaxAge))return reply("expired");
    if(!available())return reply("unavailable");
    if(r.origin!==origin||!origin.startsWith("https://")||r.fetchSite==="cross-site")return reply("forbidden");
    if(inFlight)return reply("busy");
    inFlight=true;
    let started=false,fenced=false,fencedValue:string|undefined;
    try{
      const s=await auth.readPassive(r.token);
      if(!s||!authorized(r,s,origin,now()))return reply("forbidden");
      const assertCurrent=()=>{
        if(!within(disconnectMaxAge)||Date.parse(s.expiresAt)<=now())throw new Expired();
        if(!available())throw new TestnetError(503,"unavailable");
      };
      await auth.withSession(r.token,s,async()=>{
        assertCurrent();
        if(!within(readMaxAge))throw new Expired();
      });
      if(!within(readMaxAge)||Date.parse(s.expiresAt)<=now())return reply("expired");
      if(!available())return reply("unavailable");
      const fence:BrokerDisconnectFence=work=>auth.withSession(r.token,s,async()=>{
        assertCurrent();
        if(fenced)throw new TestnetError(503,"unavailable");
        fenced=true;
        const result=await work(); // service canonical fresh flat/ledger/CAS guard
        assertCurrent();
        if(!validResult(result))throw new TestnetError(503,"unavailable");
        fencedValue=JSON.stringify(result);
        return result;
      });
      started=true;
      // Existing disconnect performs GET-only fresh flat and journal safety
      // checks before its final authority/store lock. Never duplicate it.
      const result=await service.disconnect({tenantId:s.tenantId,memberId:s.userId},fence);
      assertCurrent();
      if(fencedValue===undefined||!validResult(result)||JSON.stringify(result)!==fencedValue)return reply("outcome_unknown");
      // Current authority again before disclosure; the mutation may already
      // have committed even if this check (or socket delivery) later fails.
      const response=await auth.withSession(r.token,s,async()=>{
        assertCurrent();
        if(!validResult(result)||JSON.stringify(result)!==fencedValue)return reply("outcome_unknown");
        return encode({protocol:disconnectProtocol,operation:r.operation,requestId:r.requestId,ok:true,value:result},readMaxReply);
      });
      assertCurrent();
      return response;
    }catch(error){
      if(started){
        // Only a known typed service rejection before any successful fenced
        // result can refine the error; transport/commit/revocation loss stays
        // outcome unknown, never a false rejection.
        if(fencedValue===undefined&&within(disconnectMaxAge)&&knownLegacyError("disconnect",error)&&error instanceof TestnetError&&error.status===409)
          return reply("legacy_rejected",error);
        return reply("outcome_unknown");
      }
      if(error instanceof Expired||!within(readMaxAge))return reply("expired");
      if(error instanceof Error&&error.message==="unauthorized")return reply("forbidden");
      if(error instanceof TestnetBusyError)return reply("busy");
      return reply("unavailable");
    }finally{inFlight=false;}
  };
}
