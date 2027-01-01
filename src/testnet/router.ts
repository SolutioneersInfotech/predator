import {performanceResponse} from "./performanceResponse.js";
import {RetirementError} from "./retirement.js";
import { timingSafeEqual,createHash } from "node:crypto";
import express from "express";
import type { Session } from "../session/authority.js";
import { validateContract } from "../contracts/validation.js";
import { futuresValid } from "../derivatives/api/validation.js";
import { TestnetBusyError, TestnetCommandConflict } from "./store.js";
import { TestnetError, type TestnetControlService, type TestnetBotCommand } from "./service.js";

export function testnetRouter(service: TestnetControlService,auth?:Pick<ReturnType<typeof import("../session/authority.js").createSessionAuthority>,"withSession">,origin?:string) {
  const router = express.Router();

  router.use((req, res, next) => {
    const session = res.locals.session as Session;
    const reject = (status: number, code: string, message: string) =>
      res.status(status).json({
        code,
        status,
        message,
        retryable: status === 503,
        correlationId: res.get("X-Correlation-Id"),
        issues: [],
      });

    if (req.method !== "GET") {
      const proof = Buffer.from(req.get("X-CSRF-Token") ?? "");
      const expected = Buffer.from(session.csrfToken);
      if (proof.length !== expected.length || !timingSafeEqual(proof, expected)) {
        return reject(403, "forbidden", "Invalid CSRF token.");
      }
    }

    if (!["bot.manage", "audit.read", "account.read"].every((p) => session.permissions.includes(p))) {
      return reject(403, "forbidden", "Missing required TESTNET permissions.");
    }
    next();
  });

  function sendChecked(res: express.Response, schema: string, payload: unknown) {
    if (!futuresValid(schema, payload)) {
      return res.status(503).json({
        code: "testnet_contract_mismatch",
        status: 503,
        message: "TESTNET response failed contract validation.",
        retryable: true,
        correlationId: res.get("X-Correlation-Id"),
        issues: [],
      });
    }
    return res.json(payload);
  }

  function handleError(res: express.Response, error: unknown) {
    if (error instanceof TestnetCommandConflict) {
      return res.status(409).json({code:"idempotency_conflict",status:409,message:"Command key already used for a different request.",
        retryable:false,correlationId:res.get("X-Correlation-Id"),issues:[]});
    }
    if (error instanceof TestnetBusyError) {
      return res.status(409).json({
        code: "testnet_busy",
        status: 409,
        message: error.message,
        retryable: true,
        correlationId: res.get("X-Correlation-Id"),
        issues: [],
      });
    }
    if(error instanceof Error&&error.message==="unauthorized")error=new TestnetError(403,"Session authorization expired.");
    if (error instanceof TestnetError||error instanceof RetirementError) {
      return res.status(error.status).json({
        code: error.code,
        status: error.status,
        message: error.message,
        retryable: error.status === 503,
        correlationId: res.get("X-Correlation-Id"),
        issues: [],
      });
    }
    return res.status(503).json({
      code: "testnet_unavailable",
      status: 503,
      message: "TESTNET service unavailable.",
      retryable: true,
      correlationId: res.get("X-Correlation-Id"),
      issues: [],
    });
  }

  router.get("/sync-health",async(_req,res)=>{
    const session=res.locals.session as Session;
    res.set("Cache-Control","no-store");
    try{return res.json(await service.monitoring({tenantId:session.tenantId,memberId:session.userId}));}
    catch(error){return handleError(res,error);}
  });

  router.get("/execution", (_req,res) => res.set("Cache-Control","no-store").json({armed:service.executionArmed()}));

  router.get("/performance",async(req,res)=>{
    res.set("Cache-Control","private, no-store");
    const session=res.locals.session as Session;
    const keys=Object.keys(req.query);
    if(keys.length&&(keys.length!==1||req.query.accountPnlEvidence!=="v1"))return handleError(res,new TestnetError(422,"Invalid performance request."));
    try{return sendChecked(res,"TestnetPerformance",performanceResponse(await service.performance({tenantId:session.tenantId,memberId:session.userId},keys.length===1),req.get("Accept")));}
    catch(error){return handleError(res,error);}
  });

  // Old pinned clients validate additionalProperties:false. Versioned opt-in
  // on these two existing operations only; all other responses stay unchanged.
  function positionProofRequested(req:express.Request){
    const keys=Object.keys(req.query);
    if(!keys.length)return false;
    if(keys.length!==1||req.query.positionPnlEvidence!=="v1")throw new TestnetError(422,"Invalid position P&L evidence request.");
    return true;
  }

  router.get("/broker", async (req, res) => {
    res.set("Cache-Control","private, no-store");
    const session = res.locals.session as Session;
    try {
      const status = await service.getStatus({ tenantId: session.tenantId, memberId: session.userId },positionProofRequested(req));
      return sendChecked(res, "TestnetBrokerStatus", status);
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.post("/broker/reveal-key",async(req,res)=>{
    res.set({"Cache-Control":"private, no-store","CDN-Cache-Control":"no-store","Pragma":"no-cache"});
    try {
      if(!origin?.startsWith("https://") || req.get("Origin")!==origin)throw new TestnetError(403,"Secure workspace origin required.");
      if(!auth || !res.locals.token)throw new TestnetError(403,"Session verification required.");
      if(!req.is("application/json") || !futuresValid("Empty",req.body) || Object.keys(req.query).length)
        throw new TestnetError(422,"Invalid key request.");
      const session=res.locals.session as Session;
      const token=res.locals.token;
      await auth.withSession(token,session,async()=>{});
      const result=await service.revealApiKey({
        tenantId:session.tenantId,memberId:session.userId
      },work=>auth.withSession(token,session,work));
      if(!futuresValid("TestnetKeyIdentifier",result))throw new TestnetError(503,"TESTNET key unavailable.");
      // No ETag, conditional response or durable command receipt for this private read.
      return res.type("application/json").end(JSON.stringify(result));
    }catch(error){return handleError(res,error);}
  });

  router.post("/broker/enroll", async (req, res) => {
    res.set("Cache-Control","private, no-store");
    const session = res.locals.session as Session;
    if (!req.is("application/json") || !futuresValid("TestnetEnrollRequest", req.body)) {
      return res.status(422).json({
        code: "invalid_schema",
        status: 422,
        message: "Invalid TESTNET broker enrollment request.",
        retryable: false,
        correlationId: res.get("X-Correlation-Id"),
        issues: [],
      });
    }
    try {
      if(!auth||!res.locals.token)throw new TestnetError(403,"Session verification required.");
      const token=res.locals.token;
      await auth.withSession(token,session,async()=>{});
      const status = await service.enroll(
        { tenantId: session.tenantId, memberId: session.userId },
        req.body as { apiKey: string; apiSecret: string; accountId?: string },
        work=>auth.withSession(token,session,work),
      );
      return sendChecked(res, "TestnetBrokerStatus", status);
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.post("/broker/refresh", async (req, res) => {
    res.set("Cache-Control","private, no-store");
    const session = res.locals.session as Session;
    if (!req.is("application/json") || !futuresValid("Empty", req.body)) {
      return res.status(422).json({
        code: "invalid_schema",
        status: 422,
        message: "Invalid refresh request.",
        retryable: false,
        correlationId: res.get("X-Correlation-Id"),
        issues: [],
      });
    }
    try {
      const status = await service.refresh({ tenantId: session.tenantId, memberId: session.userId },positionProofRequested(req));
      return sendChecked(res, "TestnetBrokerStatus", status);
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.post("/broker/disconnect", async (req, res) => {
    res.set("Cache-Control","private, no-store");
    const session = res.locals.session as Session;
    if (!req.is("application/json") || !futuresValid("Empty", req.body)) {
      return res.status(422).json({
        code: "invalid_schema",
        status: 422,
        message: "Invalid disconnect request.",
        retryable: false,
        correlationId: res.get("X-Correlation-Id"),
        issues: [],
      });
    }
    try {
      const token=res.locals.token;
      if(!auth||typeof token!=="string"||!token)throw new TestnetError(403,"Session authority required.");
      // Do not retain the authority transaction over the ordinary GETs.
      await auth.withSession(token,session,async()=>{});
      const status = await service.disconnect({ tenantId: session.tenantId, memberId: session.userId },
        work=>auth.withSession(token,session,work));
      return sendChecked(res, "TestnetBrokerStatus", status);
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.get("/bots/lifecycle",async(req,res)=>{
    const session=res.locals.session as Session;
    const filter=req.query.filter??"active";
    try{
      if(filter!=="active"&&filter!=="archived"&&filter!=="all")throw new TestnetError(422,"Invalid lifecycle filter.");
      return sendChecked(res,"TestnetLifecycle",await service.retirement.list({tenantId:session.tenantId,memberId:session.userId},filter));
    }catch(error){return handleError(res,error);}
  });
  for(const [path,action,schema] of [
    ["archive","archive","Archive"],["delete","delete","Delete"],
    ["reconciliation/discover","discover","Discovery"],
    ["reconciliation/preview","preview","Preview"],["reconciliation/confirm","confirm","Confirm"]
  ] as const){
    router.post("/bots/"+path,async(req,res)=>{
      const session=res.locals.session as Session;
      const key=req.get("Idempotency-Key");
      try{
        if(!auth)throw new TestnetError(403,"Session authority required.");
        if(!req.is("application/json")||!validateContract("Id",key)||!futuresValid("Testnet"+schema+"Request",req.body))
          throw new TestnetError(422,"Invalid retirement request or missing idempotency key.");
        const result=await service.retirement.apply({tenantId:session.tenantId,memberId:session.userId},action,req.body,key!,
          work=>auth.withSession(res.locals.token,session,work));
        return sendChecked(res,action==="discover"?"TestnetDiscovery":action==="preview"?"TestnetReconciliationPreview":"TestnetRetirementReceipt",result);
      }catch(error){return handleError(res,error);}
    });
  }

  const resumeIdentity=(session:Session,token:unknown)=>{
    if(typeof token!=="string"||!token)throw new TestnetError(403,"Session authority required.");
    return {sessionRevision:session.sessionRevision,sessionKey:createHash("sha256").update(token).digest("hex")};
  };
  router.get("/bots/resume-preview",async(req,res)=>{
    const session=res.locals.session as Session,token=res.locals.token;
    res.set("Cache-Control","private, no-store");
    try{
      if(!auth)throw new TestnetError(403,"Session authority required.");
      const proof=Buffer.from(req.get("X-CSRF-Token")??""),expected=Buffer.from(session.csrfToken);
      if(!proof.length||proof.length!==expected.length||!timingSafeEqual(proof,expected))throw new TestnetError(403,"Invalid CSRF token.");
      if(Object.keys(req.query).length!==1||typeof req.query.id!=="string"||!validateContract("Id",req.query.id))
        throw new TestnetError(422,"Invalid bot reconciliation request.");
      const id=req.query.id,identity=resumeIdentity(session,token);
      return sendChecked(res,"TestnetResumePreview",await auth.withSession(token,session,()=>service.resumePreview({tenantId:session.tenantId,memberId:session.userId},id,identity)));
    }catch(error){return handleError(res,error);}
  });

  router.get("/bots", async (_req, res) => {
    const session = res.locals.session as Session;
    try {
      const board = await service.board({ tenantId: session.tenantId, memberId: session.userId });
      return sendChecked(res, "TestnetBotBoard", board);
    } catch (error) {
      return handleError(res, error);
    }
  });

  router.post("/bots", async (req, res) => {
    const session = res.locals.session as Session;
    const idempotency = req.get("Idempotency-Key");
    if (!validateContract("Id", idempotency) || !req.is("application/json") || !futuresValid("TestnetBotCommand", req.body)) {
      return res.status(422).json({
        code: "invalid_schema",
        status: 422,
        message: "Invalid TESTNET bot command.",
        retryable: false,
        correlationId: res.get("X-Correlation-Id"),
        issues: [],
      });
    }
    try {
      const scope={tenantId:session.tenantId,memberId:session.userId},command=req.body as TestnetBotCommand;
      let reply;
      if(command.action==="create"||command.action==="start"){
        if(!auth)throw new TestnetError(403,"Session authority required.");
        const token=res.locals.token,identity=resumeIdentity(session,token);
        // Existing GET preparation runs outside the authority transaction.
        // Recheck current identity/grants *before* preparation, then again
        // for the exact receipt replay/conflict or the local commit.
        await auth.withSession(token,session,async()=>{});
        reply=await service.command(scope,command,idempotency!,identity,work=>auth.withSession(token,session,work));
      }else if(command.action==="resume"){
        if(!auth)throw new TestnetError(403,"Session authority required.");
        const token=res.locals.token,identity=resumeIdentity(session,token);
        reply=await auth.withSession(token,session,()=>service.command(scope,command,idempotency!,identity));
      }else reply=await service.command(scope,command,idempotency!);
      return sendChecked(res, "TestnetBotReply", reply);
    } catch (error) {
      return handleError(res, error);
    }
  });

  return router;
}
