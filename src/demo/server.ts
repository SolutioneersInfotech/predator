import {picksRouter} from "../picks/router.js";
import {Pool} from "pg";
import {operations} from "./operations.js";
import {botRouter} from "../derivatives/api/bots.js";
import express from "express";
import {createServer} from "node:http";
import {realpath,access} from "node:fs/promises";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {createSessionAuthority} from "../session/authority.js";
import {createStreamFoundation} from "../session/streams.js";
import {sessionRouter} from "../session/router.js";
import {cookieOptions} from "../session/login.js";
import {futuresRouter} from "../derivatives/api/router.js";
import {fixtureBrokerRouter} from "../brokers/router.js";
import {demoRouter,permissions} from "./router.js";

const fixtures={first:"00000000-0000-4000-8000-000000000001",second:"00000000-0000-4000-8000-000000000005"} as const;

export async function startDemo(env:NodeJS.ProcessEnv) {
    const port=Number(env.B11_PORT);
    if(env.B11_OFFLINE_DEMO!=="1"||!Number.isInteger(port)||port<1024||port>65535)
        throw Error("Enable the offline demo and configure a loopback port");
    const dist=env.B11_UI_DIST?await realpath(env.B11_UI_DIST):null;
    if(dist) await access(join(dist,"index.html"));
    const host="127.0.0.1:"+port,origin="http://"+host;
    const auth=createSessionAuthority(env,false,permissions);
    const streams=createStreamFoundation({origin,readSession:auth.readPassive,authorize:auth.authorize});
    const demo=await demoRouter(env,auth);
    const futures=Object.hasOwn(env,"B12_FUTURES_API")&&env.B12_FUTURES_API==="1"?futuresRouter(env,auth):null;
    const brokers=Object.hasOwn(env,"B13_BROKER_FIXTURE")&&env.B13_BROKER_FIXTURE==="1"?fixtureBrokerRouter(auth):null;
    const extension=express.Router();
    const bots=Object.hasOwn(env,"B132B_OFFLINE_PAPER")&&env.B132B_OFFLINE_PAPER==="1"?botRouter(env,auth):null;
    const picks=Object.hasOwn(env,"F01_PICKS")&&env.F01_PICKS==="1"?picksRouter({...env,TA_TESTNET_SECRET_KEY:undefined},auth):null;
    if(picks)extension.use("/notifications",picks.notifications.router);
    if(picks)extension.use("/expert-picks",picks.router);
    if(bots)extension.use("/continuous",bots.router);
    if(brokers) extension.use("/integrations",brokers.router);
    if(futures) extension.use("/futures",futures.router);
    extension.use(demo.router);
    const app=express();
    const ops=operations(env,"api");
    const readiness=["PAPER","BACKTEST"].map(mode=>{
        const pool=new Pool({host:env.B03_HOST,port:Number(env.B03_PORT),database:"ta_"+mode.toLowerCase(),
            user:"ta_"+mode.toLowerCase()+"_identity",password:env["B04_"+mode+"_PASSWORD"],max:1,connectionTimeoutMillis:2000,query_timeout:2000});
        pool.on("error",()=>{});return pool;
    });
    let unwatch=()=>{};
    app.disable("x-powered-by");
    app.use((req,res,next)=>{
        if(req.headers.host!==host||req.socket.remoteAddress!=="127.0.0.1"||
            req.headers.forwarded||req.headers["x-forwarded-host"]||req.headers["x-forwarded-for"])
            return res.sendStatus(403);
        res.set({"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"});
        next();
    });
    app.get("/_demo/health",(_req,res)=>res.json({status:"ready",mode:"offline"}));
    app.get("/_demo/ready",async(_req,res)=>{
        try{await Promise.all(readiness.map(pool=>pool.query("SELECT 1")));const worker=await ops.health();
            res.status(worker.status==="ready"?200:503).json({api:"ready",worker:worker.status});
        }catch{res.status(503).json({api:"unavailable"});}
    });
    app.post("/api/v1/demo/session",async(req,res)=>{
        const fixture=req.get("X-TradeAstra-Demo");
        if(req.get("Origin")!==origin||req.get("Sec-Fetch-Site")==="cross-site"||
            (fixture!=="first"&&fixture!=="second")) return res.sendStatus(403);
        try {
            const result=await auth.issue("fixture",fixture,fixtures[fixture]);
            res.cookie("__Host-ta_session",result.token,cookieOptions).json(result.session);
        } catch {res.sendStatus(503);}
    });
    app.use("/api/v1",sessionRouter(origin,auth,streams,undefined,extension));
    if(dist) {
        app.use("/assets",express.static(join(dist,"assets"),{index:false,fallthrough:false,redirect:false}),
            (_error:unknown,_request:express.Request,res:express.Response,_next:express.NextFunction)=>res.sendStatus(404));
        app.get(["/","/alpha-lab","/Automation-page","/portfolio","/risk","/profit","/flight-recorder","/analysis","/strategies","/expert-picks","/integrations"],
            (_req,res)=>{
                res.set("Content-Security-Policy","default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "+
                    "img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
                res.sendFile(join(dist,"index.html"));
            });
    }
    const server=createServer(app);
    server.requestTimeout=60_000;
    server.headersTimeout=10_000;
    server.maxConnections=32;
    let closed:Promise<void>|undefined;
    const close=()=>closed??=(async()=>{
        unwatch();
        await Promise.all(readiness.map(pool=>pool.end()));
        await new Promise<void>(resolve=>server.close(()=>resolve()));
        brokers?.close();
        await Promise.all([demo.close(),picks?.close(),auth.close(),bots?.close(),futures?.close()]);
    })();
    try {
        await new Promise<void>((resolve,reject)=>{
            server.once("error",reject);
            server.listen(port,"127.0.0.1",()=>{server.off("error",reject);resolve();});
        });
        await ops.pulse("ready");
        unwatch=ops.watch(close);
        return {origin,close};
    } catch(error) {await close();throw error;}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
    startDemo(process.env).then(({close})=>{
        console.log("Synthetic TradeAstra demo listening on loopback");
        for(const signal of ["SIGINT","SIGTERM"]) process.once(signal,()=>{void close();});
    }).catch(()=>{console.error("Offline demo startup failed");process.exitCode=1;});
}
