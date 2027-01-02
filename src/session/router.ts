import {traceCallback,loginStage,identityEnrollmentFailed} from "./loginDiagnostics.js";
import express from "express";
import type {Request,Response,NextFunction} from "express";
import {timingSafeEqual} from "node:crypto";
import {correlationId} from "../contracts/diagnostics.js";
import {validateContract} from "../contracts/validation.js";
import {cookie,cookieOptions,loginFlow,type VerifiedIssuer} from "./login.js";
import type {createSessionAuthority} from "./authority.js";
import type {createStreamFoundation} from "./streams.js";

const sessionCookie="__Host-ta_session";
const problems:Record<string,number>={unauthorized:401,forbidden:403,invalid_login:400,invalid_schema:422,
    unsupported_query:422,resource_not_found:404,unavailable:503};
function problem(res:Response,status:number,code:string) {
    if(status===503||status===429) res.set("Retry-After","1");
    res.status(status).json({code,status,message:"Request could not be completed",retryable:status===503,correlationId:res.get("X-Correlation-Id")??correlationId(),issues:[]});
}
function browserLoginFailure(req:Request,res:Response,status:number):boolean {
    // Preserve the JSON Problem contract for API callers and require an explicit
    // HTML navigation preference. Never reflect the callback query or provider errors.
    if(req.path!=="/auth/callback" || !req.get("Accept")?.toLowerCase().includes("text/html") || req.accepts(["json","html"])!=="html") return false;
    const id=correlationId(res.get("X-Correlation-Id"));
    // Fixed copy only, selected by trusted verification-stage context.
    const enrollment=res.locals.identityEnrollmentFailed===true;
    const title=enrollment?"Workspace setup unavailable":"Let's try signing in again";
    const message=enrollment?"We verified your sign-in, but could not finish setting up your TradeAstra workspace. Contact your administrator with the reference below, then try signing in again.":
        "Your sign-in could not be completed. The sign-in attempt may have expired or the browser session changed. Start a fresh sign-in; your account and data are unchanged.";
    res.set({"Content-Security-Policy":"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        "X-Correlation-Id":id}).vary("Accept").status(status).type("html").send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · TradeAstra</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f8fafc;color:#0f172a;font:16px system-ui,sans-serif;padding:20px;box-sizing:border-box}main{max-width:26rem;padding:28px;border-radius:14px;background:white;box-shadow:0 8px 25px #0f172a14}h1{font-size:1.5rem}p{line-height:1.5}a{display:block;background:#059669;color:white;text-align:center;padding:12px;border-radius:8px;text-decoration:none;font-weight:600}small{display:block;margin-top:18px;overflow-wrap:anywhere;color:#475569}</style></head>
<body><main><p>TradeAstra</p><h1>${title}</h1><p>${message}</p>
<a href="/api/v1/auth/login?prompt=login">Sign in again</a><small>Reference: ${id}</small></main></body></html>`);
    return true;
}
function checked(res:Response,name:string,value:unknown) {
    if(!validateContract(name,value)) throw Error("unavailable");
    res.json(value);
}
export function sessionRouter(origin:string,auth:ReturnType<typeof createSessionAuthority>,
    streams:ReturnType<typeof createStreamFoundation>, issuer?:VerifiedIssuer, extension?:ReturnType<typeof express.Router>,operational:()=>boolean=()=>true) {
    const router=express.Router(), login=loginFlow(origin,issuer,operational);
    router.use((req,res,next)=>{
        res.set("X-Correlation-Id",correlationId(req.get("X-Correlation-Id")));
        res.set({"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"});
        if(req.path!=="/auth/callback" && (req.headers.origin && req.headers.origin!==origin ||
            req.headers["sec-fetch-site"]==="cross-site" || req.method!=="GET" && req.headers.origin!==origin))
            return problem(res,403,"forbidden");
        next();
    });
    router.use(express.json({limit:"16kb"}));
    router.get("/auth/login",(req,res)=>login.begin(res,req.query.prompt==="login"));
    router.get("/auth/callback",(req,res)=>traceCallback(res.get("X-Correlation-Id"),async()=>{
        try {
            await login.finish(req,res,async(identity,current)=>{
                loginStage("session_creation");
                const result=await auth.issue(identity.issuer,identity.subject,identity.tenantId);
                if(!current()){
                    // The exact browser attempt was canceled by sign-out during issuance.
                    // Never publish this token; retire only the newly issued session.
                    await auth.revoke(result.token,result.session.csrfToken);
                    streams.revoke(result.token);
                    throw Error(operational()?"invalid_login":"unavailable");
                }
                res.cookie(sessionCookie,result.token,cookieOptions).redirect(303,"/");
                loginStage("session_created");
            });
        } catch (error) {
            // Capture only a boolean while inside the callback's private
            // async diagnostic context; never copy raw issuer/DB errors.
            res.locals.identityEnrollmentFailed=identityEnrollmentFailed();
            throw error;
        }
    }));
    router.use(async(req,res,next)=>{
        const token=cookie(req,sessionCookie);
        const session=token && await auth.read(token);
        if(!session) return problem(res,401,"unauthorized");
        if(req.method!=="GET"){
            const header=Buffer.from(req.get("X-CSRF-Token")??""), expected=Buffer.from(session.csrfToken);
            if(!header.length || header.length!==expected.length || !timingSafeEqual(header,expected))
                return problem(res,403,"forbidden");
        }
        res.locals.token=token; res.locals.session=session; next();
    });
    if(extension) router.use(extension);
    router.use((req,res,next)=>{
        if(req.method!=="GET"){
            const schema=req.path==="/session/tenant"?"TenantChoice":req.path==="/snapshots"?"SnapshotRequest":"NoInput";
            if(!req.is("application/json") || !validateContract(schema,req.body)) return problem(res,422,"invalid_schema");
        }
        next();
    });
    router.get("/session",(_req,res)=>{res.set("ETag",'"'+res.locals.session.sessionRevision+'"');checked(res,"Session",res.locals.session);});
    router.post(["/session/tenant","/session/renew"],async(req,res)=>{
        const token=res.locals.token;
        const result=await auth.switchTenant(token,req.path==="/session/renew"?res.locals.session.tenantId:req.body.tenantId,res.locals.session.csrfToken);
        streams.revoke(token);
        res.cookie(sessionCookie,result.token,cookieOptions);
        checked(res,"Session",result.session);
    });
    router.post("/session/revoke",async(req,res)=>{
        // Current session, same-origin and CSRF checks already succeeded.
        // Cancel this browser attempt before the asynchronous revocation.
        login.cancel(req,res);
        await auth.revoke(res.locals.token,res.locals.session.csrfToken);
        streams.revoke(res.locals.token);
        res.clearCookie("__Host-ta_invite",cookieOptions).clearCookie(sessionCookie,cookieOptions).sendStatus(204);
    });
    router.get("/tenants",async(req,res)=>{
        if(Object.keys(req.query).length) throw Error("unsupported_query");
        checked(res,"TenantPage",await auth.tenants(res.locals.token));
    });
    router.get("/modes/:mode/:collection",async(req,res)=>{
        const {mode,collection}=req.params, token=res.locals.token;
        if(mode!=="PAPER" && mode!=="BACKTEST") throw Error("forbidden");
        if(collection==="accounts"){
            if(!res.locals.session.permissions.includes("account.read")) throw Error("forbidden");
            if(Object.keys(req.query).length) throw Error("unsupported_query");
            return checked(res,"AccountPage",await auth.accounts(token,mode));
        }
        if(collection!=="capabilities") throw Error("resource_not_found");
        if(!res.locals.session.permissions.includes("catalog.read")) throw Error("forbidden");
        if(Object.keys(req.query).some(k=>!["accountId","instrumentId","providerId"].includes(k))) throw Error("unsupported_query");
        const {accountId,instrumentId,providerId}=req.query;
        if(accountId!==undefined && !validateContract("Id",accountId)) throw Error("invalid_schema");
        if(typeof accountId==="string" && !await auth.authorize(token,{tenantId:res.locals.session.tenantId,mode,accountId})) throw Error("resource_not_found");
        if(instrumentId!==undefined && !validateContract("Id",instrumentId) ||
           providerId!==undefined && !validateContract("Token",providerId)) throw Error("invalid_schema");
        const page=await auth.capabilities(token,mode,typeof accountId==="string"?accountId:undefined);
        checked(res,"CapabilityPage",{...page,items:page.items.filter(x=>(!instrumentId||x.instrumentId===instrumentId)&&(!providerId||x.providerId===providerId))});
    });
    router.post("/ws-tickets",async(_req,res)=>checked(res,"WsTicket",await streams.issueTicket(res.locals.token)));
    router.post("/snapshots",async(req,res)=>checked(res,"Snapshot",await streams.createSnapshot(res.locals.token,req.body)));
    router.get("/snapshots/:snapshotId",async(req,res)=>{
        if(!validateContract("Id",req.params.snapshotId)||Object.keys(req.query).some(k=>k!=="cursor")||
            req.query.cursor!==undefined && typeof req.query.cursor!=="string") throw Error("invalid_schema");
        checked(res,"SnapshotPage",await streams.getSnapshotPage(res.locals.token,req.params.snapshotId,req.query.cursor as string|undefined));
    });
    router.use((_req,res)=>problem(res,404,"resource_not_found"));
    router.use((err:unknown,req:Request,res:Response,_next:NextFunction)=>{
        const key=err instanceof Error?err.message:"";
        const status=err instanceof SyntaxError?400:Object.hasOwn(problems,key)?problems[key]:
            (err && typeof err==="object" && "status" in err && [400,401,403,404,409,410,412,413,422,428,429,503].includes(Number(err.status)))?Number(err.status):503;
        if((key==="invalid_login"||status===503)&&browserLoginFailure(req,res,status))return;
        problem(res,status,Object.hasOwn(problems,key)?key:status===503?"unavailable":"request_rejected");
    });
    return router;
}
