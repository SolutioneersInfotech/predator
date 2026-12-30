// C2a: bounded, unwired private read protocol. No listener or broker/engine
// capability. Peer authentication and process/role isolation are future work.
import {createHash,timingSafeEqual} from "node:crypto";
import type {Session,createSessionAuthority} from "../session/authority.js";
import {validateContract} from "../contracts/validation.js";
import {futuresValid} from "../derivatives/api/validation.js";
import type {TestnetControlService} from "../testnet/service.js";

const protocol="testnet-control-read.1" as const;
const maxRequest=16*1024,maxReply=1024*1024,maxAge=15_000,maxInFlight=4;
type Authority=Pick<ReturnType<typeof createSessionAuthority>,"readPassive"|"withSession">;
type Service=Pick<TestnetControlService,"board"|"performance"|"resumePreview">&{
  retirement:Pick<TestnetControlService["retirement"],"list">;
};
type Read =
  | {operation:"board"|"performance"}
  | {operation:"lifecycle";filter:"active"|"archived"|"all"}
  | {operation:"resume-preview";id:string};
type Operation=Read["operation"];
type Request=Read&{
  protocol:typeof protocol;requestId:string;sentAt:number;
  token:string;sessionRevision:string;origin:string|null;csrf:string|null;
  fetchSite:"same-origin"|"same-site"|"cross-site"|"none"|null;
};
type Results={
  board:Awaited<ReturnType<Service["board"]>>;
  performance:Awaited<ReturnType<Service["performance"]>>;
  lifecycle:Awaited<ReturnType<Service["retirement"]["list"]>>;
  "resume-preview":Awaited<ReturnType<Service["resumePreview"]>>;
};
const schemas:Record<Operation,string>={
  board:"TestnetBotBoard",performance:"TestnetPerformance",lifecycle:"TestnetLifecycle","resume-preview":"TestnetResumePreview"
};
type Failure="invalid_request"|"forbidden"|"expired"|"busy"|"unavailable";
type Reply<O extends Operation>={ok:true;value:Results[O]}|{ok:false;code:Failure};
const base=["protocol","requestId","sentAt","token","sessionRevision","origin","csrf","fetchSite","operation"];
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const text=(value:unknown):value is string=>typeof value==="string";
const record=(value:unknown):value is Record<string,unknown>=>value!==null&&typeof value==="object"&&!Array.isArray(value);
const exact=(value:Record<string,unknown>,keys:string[])=>Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const id=(value:unknown):value is string=>text(value)&&validateContract("Id",value);
const safeTime=(value:unknown):value is number=>Number.isSafeInteger(value)&&Number(value)>=0;
const fresh=(sentAt:number,now:number)=>safeTime(now)&&sentAt<=now&&now-sentAt<=maxAge;
function parse(frame:Uint8Array,limit:number):unknown{
  if(!(frame instanceof Uint8Array)||frame.byteLength<2||frame.byteLength>limit)throw Error("invalid frame");
  const str=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(frame),value:unknown=JSON.parse(str);
  // Internal protocol uses exactly JSON.stringify UTF-8, so duplicate keys,
  // alternate escape spellings, whitespace and ambiguous number forms fail.
  if(JSON.stringify(value)!==str)throw Error("invalid frame");
  return value;
}
function encode(value:unknown,limit:number):Buffer{
  const frame=Buffer.from(JSON.stringify(value),"utf8");
  if(frame.length>limit)throw Error("frame too large");
  return frame;
}
function request(value:unknown):value is Request{
  if(!record(value)||value.protocol!==protocol||!id(value.requestId)||!safeTime(value.sentAt)||
      !text(value.token)||!tokenPattern.test(value.token)||!validateContract("Seq",value.sessionRevision)||
      !(value.origin===null||text(value.origin)&&value.origin.length<=512)||
      !(value.csrf===null||text(value.csrf)&&tokenPattern.test(value.csrf))||
      ![null,"same-origin","same-site","cross-site","none"].includes(value.fetchSite as string|null))return false;
  switch(value.operation){
    case "board":case "performance":return exact(value,base);
    case "lifecycle":return exact(value,[...base,"filter"])&&["active","archived","all"].includes(value.filter as string);
    case "resume-preview":return exact(value,[...base,"id"])&&id(value.id);
    default:return false;
  }
}
export function encodeControlRead(input:Request):Buffer{
  if(!request(input))throw Error("invalid request");
  return encode(input,maxRequest);
}
function authorized(input:Request,session:Session,origin:string,now:number){
  if(!validateContract("Session",session)||session.sessionRevision!==input.sessionRevision||
      !Number.isFinite(Date.parse(session.expiresAt))||Date.parse(session.expiresAt)<=now||
      session.permissions.length>128||
      !["bot.manage","audit.read","account.read"].every(p=>session.permissions.includes(p))||
      input.fetchSite==="cross-site"||input.origin!==null&&input.origin!==origin)return false;
  // Existing GET routes allow absent CSRF; resume-preview explicitly requires
  // it. Never accept an invalid supplied proof for any operation.
  if(input.csrf===null)return input.operation!=="resume-preview";
  const expected=Buffer.from(session.csrfToken),provided=Buffer.from(input.csrf);
  return expected.length>0&&expected.length===provided.length&&timingSafeEqual(expected,provided);
}
function validReply(input:Request,value:unknown){
  return futuresValid(schemas[input.operation],value)&&
    (input.operation!=="resume-preview"||record(value)&&value.id===input.id);
}
function failure(requestId:string|null,code:Failure){
  return encode({protocol,requestId,ok:false,code},maxReply);
}
export function decodeControlRead<O extends Operation>(frame:Uint8Array,expected:Request&{operation:O},now:()=>number=Date.now):Reply<O>{
  if(!request(expected)||!fresh(expected.sentAt,now()))throw Error("expired request");
  const value=parse(frame,maxReply);
  if(!record(value)||value.protocol!==protocol||value.requestId!==expected.requestId)throw Error("unmatched response");
  if(value.ok===false&&exact(value,["protocol","requestId","ok","code"])&&
      ["invalid_request","forbidden","expired","busy","unavailable"].includes(value.code as string))
    return {ok:false,code:value.code as Failure};
  if(value.ok!==true||!exact(value,["protocol","requestId","ok","operation","value"])||
      value.operation!==expected.operation||!validReply(expected,value.value))
    throw Error("invalid response");
  return {ok:true,value:value.value as Results[O]};
}
export function createControlReadDispatcher(service:Service,auth:Authority,origin:string,now:()=>number=Date.now){
  let inFlight=0;
  return async(frame:Uint8Array):Promise<Buffer>=>{
    let input:Request;
    try{const value=parse(frame,maxRequest);if(!request(value))return failure(null,"invalid_request");input=value;}
    catch{return failure(null,"invalid_request");}
    const key=input.requestId;
    if(!fresh(input.sentAt,now()))return failure(key,"expired");
    if(inFlight>=maxInFlight)return failure(key,"busy");
    inFlight++;
    try{
      if(input.fetchSite==="cross-site"||input.origin!==null&&input.origin!==origin)return failure(key,"forbidden");
      const session=await auth.readPassive(input.token);
      if(!session||!authorized(input,session,origin,now()))return failure(key,"forbidden");
      // The kernel-side authority owns this transaction. Never carry an API
      // transaction or tenant/member claim across IPC. withSession rechecks
      // membership, revision and current grants before invoking local work.
      const data=await auth.withSession(input.token,session,async()=>{
        if(!fresh(input.sentAt,now()))return {expired:true} as const;
        const scope={tenantId:session.tenantId,memberId:session.userId};
        switch(input.operation){
          case "board":return {value:await service.board(scope)};
          case "performance":return {value:await service.performance(scope)};
          case "lifecycle":return {value:await service.retirement.list(scope,input.filter)};
          case "resume-preview":return {value:await service.resumePreview(scope,input.id,{
            sessionRevision:session.sessionRevision,sessionKey:createHash("sha256").update(input.token).digest("hex")
          })};
        }
      });
      if("expired" in data||!fresh(input.sentAt,now())||Date.parse(session.expiresAt)<=now())return failure(key,"expired");
      if(!validReply(input,data.value))return failure(key,"unavailable");
      return encode({protocol,requestId:key,ok:true,operation:input.operation,value:data.value},maxReply);
    }catch(error){
      // Never forward provider, database, validation or identity error text.
      return failure(key,error instanceof Error&&error.message==="unauthorized"?"forbidden":"unavailable");
    }finally{inFlight--;}
  };
}
