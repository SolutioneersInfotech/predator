import {legacyErrorField,validLegacyErrorFields} from "./testnetControlError.js";
// Staged full read protocol. Unwired from production; no command, credential,
// engine, maintenance, owner or admission operations.
import {createHash,timingSafeEqual} from "node:crypto";
import type {Session,SessionScope,createSessionAuthority} from "../session/authority.js";
import {validateContract} from "../contracts/validation.js";
import {futuresValid} from "../derivatives/api/validation.js";
import {TestnetBusyError} from "../testnet/store.js";
import type {TestnetControlService,TestnetScope} from "../testnet/service.js";

export const readProtocol="testnet-control-read.2" as const;
const protocol=readProtocol;
export const readMaxRequest=16*1024,readMaxReply=1024*1024,readMaxAge=15_000;
const maxRequest=readMaxRequest,maxReply=readMaxReply,maxAge=readMaxAge,maxInFlight=4;
type Authority=Pick<ReturnType<typeof createSessionAuthority>,"readPassive"|"withSession">;
// Optional staged capability. The caller-provided account ID is a watch
// target, never scope authority; the local resolver derives its canonical
// PAPER anchor from verified identity bindings.
export type WatchWatermarkAuthority={
  authorize:(token:string,scope:SessionScope)=>Promise<boolean>;
  canonicalPaperAnchor:(session:Pick<Session,"tenantId"|"userId">,token:string)=>Promise<string|null>;
};
type Service=Pick<TestnetControlService,"board"|"performance"|"resumePreview"|"monitoring"|"executionArmed"|"getStatus">&{
  retirement:Pick<TestnetControlService["retirement"],"list">;
};
type Proof={generation:string;stamp:string}|null;
export type ReadStore={
  watermark:(scope:TestnetScope)=>Promise<string>;
  botCount:(scope:TestnetScope)=>Promise<number>;
  proof:(scope:TestnetScope)=>Promise<Proof>;
};
type Read =
  | {operation:"board"|"sync-health"|"execution"|"watermark"|"bot-count"|"account-proof"}
  | {operation:"watch-watermark";paperAccountId:string}
  | {operation:"performance";accountPnlEvidence:boolean}
  | {operation:"broker";positionPnlEvidence:boolean}
  | {operation:"lifecycle";filter:"active"|"archived"|"all"}
  | {operation:"resume-preview";id:string};
type Operation=Read["operation"];
export type ReadRequest=Read&{
  protocol:typeof protocol;requestId:string;sentAt:number;
  token:string;sessionRevision:string;origin:string|null;csrf:string|null;
  fetchSite:"same-origin"|"same-site"|"cross-site"|"none"|null;
};
type Request=ReadRequest;
type Results={
  board:Awaited<ReturnType<Service["board"]>>;
  performance:Awaited<ReturnType<Service["performance"]>>;
  broker:Awaited<ReturnType<Service["getStatus"]>>;
  "sync-health":Awaited<ReturnType<Service["monitoring"]>>;
  execution:{armed:boolean};
  lifecycle:Awaited<ReturnType<Service["retirement"]["list"]>>;
  "resume-preview":Awaited<ReturnType<Service["resumePreview"]>>;
  watermark:string;
  "watch-watermark":string;
  "bot-count":number;
  "account-proof":Proof;
};
const schemas:Partial<Record<Operation,string>>={
  board:"TestnetBotBoard",performance:"TestnetPerformance",broker:"TestnetBrokerStatus",
  lifecycle:"TestnetLifecycle","resume-preview":"TestnetResumePreview"
};
type Failure="invalid_request"|"forbidden"|"expired"|"busy"|"unavailable";
type Reply<O extends Operation>={ok:true;value:Results[O]}|{ok:false;code:Failure;legacyError?:string};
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
    case "board":case "sync-health":case "execution":case "watermark":case "bot-count":case "account-proof":return exact(value,base);
    case "watch-watermark":return exact(value,[...base,"paperAccountId"])&&id(value.paperAccountId);
    case "performance":return exact(value,[...base,"accountPnlEvidence"])&&typeof value.accountPnlEvidence==="boolean";
    case "broker":return exact(value,[...base,"positionPnlEvidence"])&&typeof value.positionPnlEvidence==="boolean";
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
      input.operation==="watch-watermark"&&!session.permissions.includes("stream.read")||
      input.fetchSite==="cross-site"||input.origin!==null&&input.origin!==origin)return false;
  // Existing GET routes allow absent CSRF; resume-preview explicitly requires
  // it. Never accept an invalid supplied proof for any operation.
  if(input.csrf===null)return input.operation!=="resume-preview";
  const expected=Buffer.from(session.csrfToken),provided=Buffer.from(input.csrf);
  return expected.length>0&&expected.length===provided.length&&timingSafeEqual(expected,provided);
}
function validReply(input:Request,value:unknown){
  const schema=schemas[input.operation];
  if(schema){
    if(!futuresValid(schema,value)||!record(value))return false;
    if(input.operation==="resume-preview"&&value.id!==input.id)return false;
    // Older strict clients explicitly opted out of additive evidence.
    if(input.operation==="broker"&&!input.positionPnlEvidence&&Array.isArray(value.positions)&&
      value.positions.some(p=>record(p)&&Object.hasOwn(p,"unrealizedPnlEvidence")))return false;
    if(input.operation==="performance"&&!input.accountPnlEvidence&&
      (Object.hasOwn(value,"closedPositions")||Object.hasOwn(value,"accountPnlEvidence")||Array.isArray(value.bots)&&value.bots.some(b=>record(b)&&Object.hasOwn(b,"pnlEvidence"))))return false;
    return true;
  }
  const iso=(v:unknown)=>text(v)&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&
    Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
  switch(input.operation){
    case "execution":return record(value)&&exact(value,["armed"])&&typeof value.armed==="boolean";
    case "sync-health":return record(value)&&exact(value,["fresh","state","lastVerifiedAt","failures","retryAt"])&&
      typeof value.fresh==="boolean"&&["disconnected","connected","error","unauthorized"].includes(value.state as string)&&
      (value.lastVerifiedAt===null||iso(value.lastVerifiedAt))&&safeTime(value.failures)&&
      (value.retryAt===null||safeTime(value.retryAt));
    case "watermark":case "watch-watermark":return text(value)&&/^[a-f0-9]{64}$/.test(value);
    case "bot-count":return safeTime(value);
    case "account-proof":return value===null||record(value)&&exact(value,["generation","stamp"])&&
      validateContract("Seq",value.generation)&&text(value.generation)&&/^[1-9][0-9]{0,18}$/.test(value.generation)&&iso(value.stamp);
    default:return false;
  }
}
function failure(requestId:string|null,code:Failure,error?:unknown){
  return encode({protocol,requestId,ok:false,code,...legacyErrorField("read",code,error)},maxReply);
}
export function decodeControlRead<O extends Operation>(frame:Uint8Array,expected:Request&{operation:O},now:()=>number=Date.now):Reply<O>{
  if(!request(expected)||!fresh(expected.sentAt,now()))throw Error("expired request");
  const value=parse(frame,maxReply);
  if(!record(value)||value.protocol!==protocol||value.requestId!==expected.requestId)throw Error("unmatched response");
  if(value.ok===false&&validLegacyErrorFields("read",value,["protocol","requestId","ok","code"])&&
      ["invalid_request","forbidden","expired","busy","unavailable"].includes(value.code as string))
    return {ok:false,code:value.code as Failure,...(typeof value.legacyError==="string"?{legacyError:value.legacyError}:{})};
  if(value.ok!==true||!exact(value,["protocol","requestId","ok","operation","value"])||
      value.operation!==expected.operation||!validReply(expected,value.value))
    throw Error("invalid response");
  return {ok:true,value:value.value as Results[O]};
}
async function watchAllowed(input:Extract<Request,{operation:"watch-watermark"}>,session:Session,watch:WatchWatermarkAuthority){
  const anchor=await watch.canonicalPaperAnchor({tenantId:session.tenantId,userId:session.userId},input.token);
  return anchor===input.paperAccountId&&await watch.authorize(input.token,{
    tenantId:session.tenantId,accountId:input.paperAccountId,mode:"PAPER"
  });
}
export function createControlReadDispatcher(service:Service,store:ReadStore,auth:Authority,origin:string,now:()=>number=Date.now,watch?:WatchWatermarkAuthority){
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
      if(input.operation==="watch-watermark"){
        if(!watch)return failure(key,"unavailable");
        if(!await watchAllowed(input,session,watch))return failure(key,"forbidden");
      }
      // The kernel-side authority owns this transaction. Never carry an API
      // transaction or tenant/member claim across IPC. withSession rechecks
      // membership, revision and current grants before invoking local work.
      const work=async()=>{
        if(!fresh(input.sentAt,now()))return {expired:true} as const;
        const scope={tenantId:session.tenantId,memberId:session.userId};
        switch(input.operation){
          case "board":return {value:await service.board(scope)};
          case "performance":return {value:await service.performance(scope,input.accountPnlEvidence)};
          case "broker":return {value:await service.getStatus(scope,input.positionPnlEvidence)};
          case "sync-health":return {value:await service.monitoring(scope)};
          case "execution":return {value:{armed:service.executionArmed()}};
          case "watermark":case "watch-watermark":return {value:await store.watermark(scope)};
          case "bot-count":return {value:await store.botCount(scope)};
          case "account-proof":return {value:await store.proof(scope)};
          case "lifecycle":return {value:await service.retirement.list(scope,input.filter)};
          case "resume-preview":return {value:await service.resumePreview(scope,input.id,{
            sessionRevision:session.sessionRevision,sessionKey:createHash("sha256").update(input.token).digest("hex")
          })};
        }
      };
      // A watch's actual PAPER grant is checked by the identity transaction;
      // never nest readPassive/authorize (same bounded identity pool) in work.
      const data=input.operation==="watch-watermark"?
        await auth.withSession(input.token,session,work,input.paperAccountId):
        await auth.withSession(input.token,session,work);
      if("expired" in data||!fresh(input.sentAt,now())||Date.parse(session.expiresAt)<=now())return failure(key,"expired");
      if(input.operation==="watch-watermark"){
        // The account-grant query is not a durable grant-row lock. Recheck
        // session/member/revision/rights and canonical anchor after releasing
        // the local identity transaction, before disclosing even this digest.
        const current=await auth.readPassive(input.token);
        if(!current||!authorized(input,current,origin,now())||
           current.tenantId!==session.tenantId||current.userId!==session.userId||
           session.permissions.some(p=>!current.permissions.includes(p))||
           !await watchAllowed(input,current,watch!))return failure(key,"forbidden");
        if(!fresh(input.sentAt,now())||Date.parse(current.expiresAt)<=now()||Date.parse(session.expiresAt)<=now())
          return failure(key,"expired");
      }
      if(!validReply(input,data.value))return failure(key,"unavailable");
      return encode({protocol,requestId:key,ok:true,operation:input.operation,value:data.value},maxReply);
    }catch(error){
      // Never forward provider, database, validation or identity error text.
      return failure(key,error instanceof Error&&error.message==="unauthorized"?"forbidden":error instanceof TestnetBusyError?"busy":"unavailable",error);
    }finally{inFlight--;}
  };
}
