import {performanceResponse} from "../testnet/performanceResponse.js";
// Staged standalone HTTP router. No registration in production runtime.
// Uses the existing authorized middleware's token/session; never instantiates
// a local TESTNET service, store, signing key, or fallback provider path.
import express from "express";
import {timingSafeEqual} from "node:crypto";
import {validateContract} from "../contracts/validation.js";
import {futuresValid} from "../derivatives/api/validation.js";
import type {Session} from "../session/authority.js";
import {createStagedPrivateTestnetApi,PrivateTestnetApiError} from "./testnetControlApi.js";
type Clients=Parameters<typeof createStagedPrivateTestnetApi>[0];
type Authority=Parameters<typeof createStagedPrivateTestnetApi>[1];
const error=(status:number,code:string,message:string,retryable=status===503)=>new PrivateTestnetApiError(status,code,message,retryable);
const rejected=(message:string)=>error(422,"testnet_request_rejected",message);
const invalid=(message:string)=>error(422,"invalid_schema",message,false);
export function createStagedTestnetHttpRouter(clients:Clients,auth:Authority,origin:string,enabled:()=>boolean=()=>false){
  const router=express.Router(),bind=createStagedPrivateTestnetApi(clients,auth,origin,enabled);
  const sendError=(res:express.Response,e:unknown)=>{
    const safe=e instanceof PrivateTestnetApiError?e:error(503,"testnet_unavailable","TESTNET service unavailable.");
    return res.status(safe.status).json({code:safe.code,status:safe.status,message:safe.message,retryable:safe.retryable,
      correlationId:res.get("X-Correlation-Id"),issues:[]});
  };
  const sendChecked=(res:express.Response,schema:string,value:unknown)=>{
    if(!futuresValid(schema,value))return sendError(res,error(503,"testnet_contract_mismatch","TESTNET response failed contract validation."));
    return res.json(value);
  };
  const context=(req:express.Request,res:express.Response)=>bind({token:res.locals.token,session:res.locals.session,
    origin:req.get("Origin")??null,csrf:req.get("X-CSRF-Token")??null,fetchSite:req.get("Sec-Fetch-Site")??null});
  const positionProof=(req:express.Request)=>{
    const keys=Object.keys(req.query);
    if(!keys.length)return false;
    if(keys.length!==1||req.query.positionPnlEvidence!=="v1")throw rejected("Invalid position P&L evidence request.");
    return true;
  };
  router.use((req,res,next)=>{
    // The runtime's existing extension middleware sets no-store. Retain it
    // even in standalone staged tests and fail closed if auth locals absent.
    res.set("Cache-Control","no-store");
    const session=res.locals.session as Session;
    if(!validateContract("Session",session))return sendError(res,error(403,"forbidden","Session authorization expired or missing.",false));
    if(req.method!=="GET"){
      const provided=Buffer.from(req.get("X-CSRF-Token")??""),expected=Buffer.from(session.csrfToken);
      if(provided.length!==expected.length||!timingSafeEqual(provided,expected))
        return sendError(res,error(403,"forbidden","Invalid CSRF token.",false));
    }
    if(!["bot.manage","audit.read","account.read"].every(p=>session.permissions.includes(p)))
      return sendError(res,error(403,"forbidden","Missing required TESTNET permissions.",false));
    next();
  });
  router.get("/sync-health",async(req,res)=>{
    try{return res.json(await context(req,res).monitoring());}catch(e){return sendError(res,e);}
  });
  router.get("/execution",async(req,res)=>{
    try{return res.json(await context(req,res).execution());}catch(e){return sendError(res,e);}
  });
  router.get("/performance",async(req,res)=>{
    res.set("Cache-Control","private, no-store");
    const keys=Object.keys(req.query);
    try{
      if(keys.length&&(keys.length!==1||req.query.accountPnlEvidence!=="v1"))throw rejected("Invalid performance request.");
      return sendChecked(res,"TestnetPerformance",performanceResponse(await context(req,res).performance(keys.length===1),req.get("Accept")));
    }catch(e){return sendError(res,e);}
  });
  router.get("/broker",async(req,res)=>{
    res.set("Cache-Control","private, no-store");
    try{return sendChecked(res,"TestnetBrokerStatus",await context(req,res).broker(positionProof(req)));}catch(e){return sendError(res,e);}
  });
  router.post("/broker/reveal-key",async(req,res)=>{
    res.set({"Cache-Control":"private, no-store","CDN-Cache-Control":"no-store","Pragma":"no-cache"});
    try{
      if(!origin.startsWith("https://")||req.get("Origin")!==origin)throw error(403,"testnet_request_rejected","Secure workspace origin required.",false);
      if(!res.locals.token)throw error(403,"testnet_request_rejected","Session verification required.",false);
      if(!req.is("application/json")||!futuresValid("Empty",req.body)||Object.keys(req.query).length)throw rejected("Invalid key request.");
      const value=await context(req,res).reveal();
      if(!futuresValid("TestnetKeyIdentifier",value))throw error(503,"testnet_request_rejected","TESTNET key unavailable.");
      // Match existing identifier-only response: no ETag/conditional replay.
      return res.type("application/json").end(JSON.stringify(value));
    }catch(e){return sendError(res,e);}
  });
  router.post("/broker/enroll",async(req,res)=>{
    res.set("Cache-Control","private, no-store");
    try{
      if(!req.is("application/json")||!futuresValid("TestnetEnrollRequest",req.body))throw invalid("Invalid TESTNET broker enrollment request.");
      if(!res.locals.token)throw error(403,"testnet_request_rejected","Session verification required.",false);
      return sendChecked(res,"TestnetBrokerStatus",await context(req,res).enroll(req.body));
    }catch(e){return sendError(res,e);}
  });
  router.post("/broker/refresh",async(req,res)=>{
    res.set("Cache-Control","private, no-store");
    try{
      if(!req.is("application/json")||!futuresValid("Empty",req.body))throw invalid("Invalid refresh request.");
      return sendChecked(res,"TestnetBrokerStatus",await context(req,res).refresh(positionProof(req)));
    }catch(e){return sendError(res,e);}
  });
  router.post("/broker/disconnect",async(req,res)=>{
    res.set("Cache-Control","private, no-store");
    try{
      if(!req.is("application/json")||!futuresValid("Empty",req.body))throw invalid("Invalid disconnect request.");
      if(!res.locals.token)throw error(403,"testnet_request_rejected","Session authority required.",false);
      return sendChecked(res,"TestnetBrokerStatus",await context(req,res).disconnect());
    }catch(e){return sendError(res,e);}
  });
  router.get("/bots/lifecycle",async(req,res)=>{
    const filter=req.query.filter??"active";
    try{
      if(filter!=="active"&&filter!=="archived"&&filter!=="all")throw rejected("Invalid lifecycle filter.");
      return sendChecked(res,"TestnetLifecycle",await context(req,res).lifecycle(filter));
    }catch(e){return sendError(res,e);}
  });
  for(const [path,action,schema] of [["archive","archive","Archive"],["delete","delete","Delete"],
    ["reconciliation/discover","discover","Discovery"],["reconciliation/preview","preview","Preview"],["reconciliation/confirm","confirm","Confirm"]] as const){
    router.post("/bots/"+path,async(req,res)=>{
      const key=req.get("Idempotency-Key");
      try{
        if(!req.is("application/json")||!validateContract("Id",key)||!futuresValid("Testnet"+schema+"Request",req.body))
          throw rejected("Invalid retirement request or missing idempotency key.");
        const result=await context(req,res).retirement(action,req.body,key!);
        return sendChecked(res,action==="discover"?"TestnetDiscovery":action==="preview"?"TestnetReconciliationPreview":"TestnetRetirementReceipt",result);
      }catch(e){return sendError(res,e);}
    });
  }
  router.get("/bots/resume-preview",async(req,res)=>{
    res.set("Cache-Control","private, no-store");
    try{
      const provided=Buffer.from(req.get("X-CSRF-Token")??""),expected=Buffer.from((res.locals.session as Session).csrfToken);
      if(!provided.length||provided.length!==expected.length||!timingSafeEqual(provided,expected))
        throw error(403,"testnet_request_rejected","Invalid CSRF token.",false);
      if(Object.keys(req.query).length!==1||typeof req.query.id!=="string"||!validateContract("Id",req.query.id))throw rejected("Invalid bot reconciliation request.");
      return sendChecked(res,"TestnetResumePreview",await context(req,res).resumePreview(req.query.id));
    }catch(e){return sendError(res,e);}
  });
  router.get("/bots",async(req,res)=>{
    try{return sendChecked(res,"TestnetBotBoard",await context(req,res).board());}catch(e){return sendError(res,e);}
  });
  router.post("/bots",async(req,res)=>{
    const key=req.get("Idempotency-Key");
    try{
      if(!validateContract("Id",key)||!req.is("application/json")||!futuresValid("TestnetBotCommand",req.body))throw invalid("Invalid TESTNET bot command.");
      return sendChecked(res,"TestnetBotReply",await context(req,res).command(req.body,key!));
    }catch(e){return sendError(res,e);}
  });
  return router;
}
