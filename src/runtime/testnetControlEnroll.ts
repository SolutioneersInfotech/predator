import {legacyErrorField,validLegacyErrorFields,knownLegacyError} from "./testnetControlError.js";
// Staged opt-in credential enrollment only. No runtime wiring, caching or command receipt.
import {createHash,timingSafeEqual} from "node:crypto";
import type {Session,createSessionAuthority} from "../session/authority.js";
import {validateContract} from "../contracts/validation.js";
import {futuresValid} from "../derivatives/api/validation.js";
import {TestnetError,type TestnetControlService,type BrokerEnrollmentFence} from "../testnet/service.js";
import {TestnetBusyError} from "../testnet/store.js";
import {readMaxRequest,readMaxReply,readMaxAge} from "./testnetControlReadV2.js";

export const enrollProtocol="testnet-control-enroll.1" as const;
export const enrollMaxAge=30_000;
type Authority=Pick<ReturnType<typeof createSessionAuthority>,"readPassive"|"withSession">;
type Service=Pick<TestnetControlService,"enroll">;
export type EnrollRequest={protocol:typeof enrollProtocol;operation:"broker-enroll";requestId:string;sentAt:number;
  token:string;sessionRevision:string;origin:string;csrf:string;fetchSite:"same-origin"|"same-site"|"cross-site"|"none"|null;
  input:{provider:"delta-india";environment:"india-testnet";apiKey:string;apiSecret:string;accountId?:string}};
type Result=Awaited<ReturnType<Service["enroll"]>>;
const failures=["invalid_request","forbidden","expired","busy","unavailable","outcome_unknown","legacy_rejected"] as const;
type Failure=typeof failures[number];
export type EnrollReply={ok:true;value:Result}|{ok:false;code:Failure;legacyError?:string};
const keys=["protocol","operation","requestId","sentAt","token","sessionRevision","origin","csrf","fetchSite","input"];
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const text=(v:unknown):v is string=>typeof v==="string";
const record=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,ks:string[])=>Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const safeTime=(v:unknown)=>Number.isSafeInteger(v)&&Number(v)>=0;
const fresh=(sent:number,now:number,bound:number)=>safeTime(now)&&sent<=now&&now-sent<bound;
function parse(wire:Uint8Array,limit:number):unknown{
  if(!(wire instanceof Uint8Array)||wire.length<2||wire.length>limit)throw Error("invalid enroll frame");
  const str=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(wire),v:unknown=JSON.parse(str);
  if(JSON.stringify(v)!==str)throw Error("invalid enroll frame");
  return v;
}
function encode(v:unknown,limit:number){
  const wire=Buffer.from(JSON.stringify(v),"utf8");
  if(wire.length>limit)throw Error("invalid enroll frame");
  return wire;
}
function valid(v:unknown):v is EnrollRequest{
  return record(v)&&exact(v,keys)&&v.protocol===enrollProtocol&&v.operation==="broker-enroll"&&
    text(v.requestId)&&validateContract("Id",v.requestId)&&safeTime(v.sentAt)&&text(v.token)&&tokenPattern.test(v.token)&&
    validateContract("Seq",v.sessionRevision)&&text(v.origin)&&v.origin.length<=512&&text(v.csrf)&&tokenPattern.test(v.csrf)&&
    [null,"same-origin","same-site","cross-site","none"].includes(v.fetchSite as string|null)&&
    record(v.input)&&exact(v.input,["provider","environment","apiKey","apiSecret",...(Object.hasOwn(v.input,"accountId")?["accountId"]:[])])&&futuresValid("TestnetEnrollRequest",v.input)&&
    ![v.input.apiKey,v.input.apiSecret,v.token,v.csrf].some(secret=>typeof secret==="string"&&String(v.requestId).includes(secret));
}
export function encodeEnroll(r:EnrollRequest){
  if(!valid(r))throw Error("invalid enroll request");
  return encode(r,readMaxRequest);
}
function authorized(r:EnrollRequest,s:Session,origin:string,now:number){
  if(!validateContract("Session",s)||s.sessionRevision!==r.sessionRevision||Date.parse(s.expiresAt)<=now||
    !Number.isFinite(Date.parse(s.expiresAt))||s.permissions.length>128||
    !["account.read","bot.manage","audit.read"].every(p=>s.permissions.includes(p))||
    !origin.startsWith("https://")||r.origin!==origin||r.fetchSite==="cross-site")return false;
  const expected=Buffer.from(s.csrfToken),actual=Buffer.from(r.csrf);
  return expected.length===actual.length&&expected.length>0&&timingSafeEqual(expected,actual);
}
// Existing status is the only allowed reply. Reject full credentials (including
// escaped strings/nested fields), and do not expose optional position proof on
// this legacy request. The service owns the existing masked account hint.
function validResult(r:EnrollRequest,v:unknown){
  const noEcho=(x:unknown):boolean=>typeof x==="string"
    ? ![r.input.apiKey,r.input.apiSecret,r.token,r.csrf].some(secret=>x.includes(secret))
    :Array.isArray(x)?x.every(noEcho):record(x)?Object.entries(x).every(([k,y])=>noEcho(k)&&noEcho(y)):true;
  return futuresValid("TestnetBrokerStatus",v)&&record(v)&&noEcho(v)&&
    (!Array.isArray(v.positions)||!v.positions.some(p=>record(p)&&Object.hasOwn(p,"unrealizedPnlEvidence")));
}
function errorReply(key:string|null,code:Failure,error?:unknown){
  return encode({protocol:enrollProtocol,operation:"broker-enroll",requestId:key,ok:false,code,...legacyErrorField("enroll",code,error)},readMaxReply);
}
class Expired extends Error{}
export function decodeEnrollReply(wire:Uint8Array,r:EnrollRequest,now=Date.now):EnrollReply{
  if(!valid(r)||!fresh(r.sentAt,now(),enrollMaxAge))throw Error("testnet_command_outcome_unknown");
  let v:unknown;
  try{v=parse(wire,readMaxReply);}catch{throw Error("testnet_command_outcome_unknown");}
  if(!record(v)||v.protocol!==enrollProtocol||v.operation!==r.operation||v.requestId!==r.requestId)throw Error("testnet_command_outcome_unknown");
  if(v.ok===false&&validLegacyErrorFields("enroll",v,["protocol","operation","requestId","ok","code"])&&failures.includes(v.code as Failure))return {ok:false,code:v.code as Failure,...(typeof v.legacyError==="string"?{legacyError:v.legacyError}:{})};
  if(v.ok!==true||!exact(v,["protocol","operation","requestId","ok","value"])||!validResult(r,v.value))throw Error("testnet_command_outcome_unknown");
  return {ok:true,value:v.value as Result};
}
export function createEnrollDispatcher(service:Service,auth:Authority,origin:string,enabled:()=>boolean=()=>false,now=Date.now){
  let inFlight=false;
  // Bounded process-local admission fence, not a receipt or exactly-once
  // guarantee across a kernel restart. No raw frame, credential or token.
  const admitted=new Map<string,number>();
  let clockFloor=0;
  const remember=(id:string):"accepted"|"replayed"|"full"=>{
    const stamp=now();
    if(!safeTime(stamp)||stamp<clockFloor)return "full";
    clockFloor=stamp;
    for(const [key,expiry] of admitted)if(expiry<=stamp)admitted.delete(key);
    const key=createHash("sha256").update(id.toLowerCase()).digest("hex");
    if(admitted.has(key))return "replayed";
    if(admitted.size>=256)return "full";
    admitted.set(key,stamp+enrollMaxAge);
    return "accepted";
  };
  const available=()=>{try{return enabled()===true;}catch{return false;}};
  return async(wire:Uint8Array,signal?:AbortSignal):Promise<Buffer>=>{
    let r:EnrollRequest;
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
        if(!within(enrollMaxAge)||Date.parse(s.expiresAt)<=now())throw new Expired();
        if(!available())throw new TestnetError(503,"unavailable");
      };
      await auth.withSession(r.token,s,async()=>{
        assertCurrent();
        if(!within(readMaxAge))throw new Expired();
      });
      if(!within(readMaxAge)||Date.parse(s.expiresAt)<=now())return reply("expired");
      if(!available())return reply("unavailable");
      const fence:BrokerEnrollmentFence=work=>auth.withSession(r.token,s,async()=>{
        assertCurrent();
        if(fenced)throw new TestnetError(503,"unavailable");
        fenced=true;
        const result=await work(); // service canonical venue/generation/watermark/15s guard
        assertCurrent();
        if(!validResult(r,result))throw new TestnetError(503,"unavailable");
        fencedValue=JSON.stringify(result);
        return result;
      });
      const admission=remember(r.requestId);
      if(admission!=="accepted")return reply(admission==="replayed"?"outcome_unknown":"busy");
      started=true;
      // No auth transaction across the GET preparation. No receipt/retry or
      // additional credential storage: enrollment service seals only on CAS.
      const input={apiKey:r.input.apiKey,apiSecret:r.input.apiSecret,...(r.input.accountId===undefined?{}:{accountId:r.input.accountId})};
      const result=await service.enroll({tenantId:s.tenantId,memberId:s.userId},input,fence);
      assertCurrent();
      if(fencedValue===undefined||!validResult(r,result)||JSON.stringify(result)!==fencedValue)return reply("outcome_unknown");
      // Current authority again before disclosure; the mutation may already
      // have committed even if this check (or socket delivery) later fails.
      const response=await auth.withSession(r.token,s,async()=>{
        assertCurrent();
        if(!validResult(r,result)||JSON.stringify(result)!==fencedValue)return reply("outcome_unknown");
        return encode({protocol:enrollProtocol,operation:r.operation,requestId:r.requestId,ok:true,value:result},readMaxReply);
      });
      assertCurrent();
      return response;
    }catch(error){
      if(started){
        // Only a known typed service rejection before any successful fenced
        // result can refine the error; transport/commit/revocation loss stays
        // outcome unknown, never a false rejection.
        if(fencedValue===undefined&&within(enrollMaxAge)&&knownLegacyError("enroll",error)&&error instanceof TestnetError&&error.status===409)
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
