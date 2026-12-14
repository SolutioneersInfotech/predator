import {picksRouter} from "../picks/router.js";
import express from "express";
import jwt from "jsonwebtoken";
import {createPublicKey} from "node:crypto";
import {Pool} from "pg";
import {createSessionAuthority} from "../session/authority.js";
import {cookieOptions} from "../session/login.js";
import {sessionRouter} from "../session/router.js";
import {createStreamFoundation} from "../session/streams.js";
import {botRouter} from "../derivatives/api/bots.js";
import {privatePaperConnection} from "./database.js";

function start(){
    const env=process.env,remote=privatePaperConnection(env);
    const origin=env.TA_ORIGIN,issuer=env.TA_ISSUER,audience=env.TA_AUDIENCE,subject=env.TA_REVIEWER_SUB;
    if(!remote||!origin||new URL(origin).origin!==origin||!origin.startsWith("https://")||
        !issuer?.startsWith("https://")||!audience||!subject) throw Error("Staging configuration unavailable");
    const key=createPublicKey(env.TA_ISSUER_PUBLIC_KEY??"");
    if(key.asymmetricKeyType!=="rsa")throw Error("Unsupported issuer signing key");
    const auth=createSessionAuthority(env,false,["bot.manage","audit.read","picks.read","notifications.manageOwn"]);
    const streams=createStreamFoundation({origin,readSession:auth.readPassive,authorize:auth.authorize});
    const bots=botRouter(env,auth), extension=express.Router();
    const picks=picksRouter(env,auth);
    extension.use("/expert-picks",picks.router);
    extension.use("/continuous",bots.router);
    const app=express();
    app.disable("x-powered-by");
    const pool=new Pool({...remote,port:Number(env.B03_PORT),user:"ta_paper_identity",database:"ta_paper",
        password:env.B04_PAPER_PASSWORD,max:1,connectionTimeoutMillis:2000,query_timeout:2000});
    pool.on("error",()=>console.error('{"event":"database_unavailable"}'));
    app.get("/health",async(_req,res)=>{
        try{await pool.query("select 1");res.sendStatus(200);}catch{res.sendStatus(503);}
    });
    let requests=0,window=0;
    app.use((req,res,next)=>{
        res.set("Cache-Control","no-store");
        if(req.headers.host!==new URL(origin).host||req.get("Origin")&&req.get("Origin")!==origin||
            req.get("Sec-Fetch-Site")==="cross-site")return res.sendStatus(403);
        const now=Math.floor(Date.now()/60000);
        if(now!==window){window=now;requests=0;}
        if(++requests>600)return res.sendStatus(429);
        try{
            const claims=jwt.verify(req.get("X-Reviewer-Assertion")??"",key,{algorithms:["RS256"],issuer,audience,subject,maxAge:"5m"});
            if(typeof claims==="string"||!Number.isSafeInteger(claims.exp))throw Error();
        }catch{return res.sendStatus(401);}
        next();
    });
    // The private ingress authenticates exactly one configured identity per reviewer environment.
    app.get("/metrics",(_req,res)=>res.json({minute:window,requests}));
    app.post("/api/v1/staging/session",async(req,res)=>{
        if(req.get("Origin")!==origin||req.get("X-TradeAstra-Staging")!=="1")return res.sendStatus(403);
        const result=await auth.issue("fixture","first","00000000-0000-4000-8000-000000000001");
        res.cookie("__Host-ta_session",result.token,cookieOptions).json(result.session);
    });
    app.use("/api/v1",(req,res,next)=>{
        if(!["/session","/expert-picks","/continuous","/session/revoke"].includes(req.path))return res.sendStatus(404);
        next();
    },sessionRouter(origin,auth,streams,undefined,extension));
    app.use((_err:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.sendStatus(503));
    const server=app.listen(Number(env.PORT??8080),"::");
    server.headersTimeout=10000;server.requestTimeout=30000;server.maxConnections=64;
    const shutdown=()=>{server.close(async()=>{await Promise.all([pool.end(),auth.close(),picks.close(),bots.close()]);});};
    process.once("SIGTERM",shutdown);process.once("SIGINT",shutdown);
}
try{start();}catch{console.error('{"event":"staging_start_rejected"}');process.exitCode=1;}
