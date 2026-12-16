import express from "express";
import {createServer} from "node:http";
import {randomUUID} from "node:crypto";
import {admin} from "../../db/scripts/admin.mjs";
import {botRouter} from "../../src/derivatives/api/bots.ts";
import {createSessionAuthority} from "../../src/session/authority.ts";
import {sessionRouter} from "../../src/session/router.ts";
import {createStreamFoundation} from "../../src/session/streams.ts";
import {cookieOptions} from "../../src/session/login.ts";
import {permissions} from "../../src/demo/router.ts";

// Capacity-only composition: real auth/bot routes, isolated tenants and an EMPTY synthetic risk-stream source.
// Measures authenticated idle sockets, NOT financial event fanout. Production demo has no stream producer.
// The legacy offline demo's fixed tenant bindings are deliberately left untouched.
export async function capacityApi(env,count=100) {
    const actors=Object.fromEntries(Array.from({length:count},(_,index)=>["capacity-"+index,{
        tenantId:randomUUID(),memberId:"00000000-0000-4000-8000-00000000000"+2,
        accountId:"b1100000-0000-4000-8000-00000000000"+1,subject:randomUUID()
    }]));
    const db=await admin("ta_paper");
    try {
        await db.query("begin");
        for(const actor of Object.values(actors)) {
            await db.query("insert into ta.tenant values($1,'active')",[actor.tenantId]);
            await db.query("insert into ta.member values($1,$2,'fixture',$3,'active')",[actor.tenantId,actor.memberId,actor.subject]);
            await db.query(`insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state)
                values($1,$2,'PAPER','fixture',encode(sha256(convert_to($1::uuid::text||$2::uuid::text,'UTF8')),'hex'),'netted','USD','ready')`,
                [actor.tenantId,actor.accountId]);
            await db.query("insert into ta.account_grant values($1,$2,$3)",[actor.tenantId,actor.accountId,actor.memberId]);
            await db.query("insert into ta.b11_anchor values($1,$2,$3)",[actor.tenantId,actor.accountId,actor.memberId]);
        }
        await db.query("commit");
    } catch(error) {await db.query("rollback");throw error;}
    finally {await db.end();}
    const auth=createSessionAuthority(env,true,permissions),bots=botRouter(env,auth);
    const app=express(),server=createServer(app);
    await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
    const origin="http://127.0.0.1:"+server.address().port;
    app.disable("x-powered-by");
    app.use((req,res,next)=>{
        if(req.headers.host!==new URL(origin).host||req.socket.remoteAddress!=="127.0.0.1"||
            req.headers.forwarded||req.headers["x-forwarded-host"]||req.headers["x-forwarded-for"])
            return res.sendStatus(403);
        res.set("Cache-Control","no-store");next();
    });
    app.post("/api/v1/demo/session",async(req,res)=>{
        const actor=actors[req.get("X-TradeAstra-Demo")];
        if(!actor||req.get("Origin")!==origin||req.get("Sec-Fetch-Site")==="cross-site")return res.sendStatus(403);
        try{
            const result=await auth.issue("fixture",actor.subject,actor.tenantId);
            res.cookie("__Host-ta_session",result.token,cookieOptions).json(result.session);
        }catch{res.sendStatus(503);}
    });
    const streams=createStreamFoundation({origin,readSession:auth.readPassive,authorize:auth.authorize,source:{snapshot:async scope=>({scope,highWater:"0",asOf:new Date().toISOString(),items:[]}),after:async()=>[]}});
    streams.attach(server);
    const extension=express.Router();extension.use("/continuous",bots.router);
    app.use("/api/v1",sessionRouter(origin,auth,streams,undefined,extension));
    return {origin,actors,async close(){
        streams.close();
        await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
        await Promise.all([auth.close(),bots.close()]);
    }};
}
