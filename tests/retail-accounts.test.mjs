import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {randomBytes,createHash} from "node:crypto";
import express from "express";
import {sessionRouter} from "../src/session/router.ts";
import {brokerConnections} from "../src/brokers/upstox/router.ts";
import {dailyExpiry} from "../src/brokers/india/retail.ts";
import {workspaceAccess} from "../src/runtime/workspaceAccess.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";

test("Indian credentials stop at the broker reset in IST",()=>{
    const at=Date.parse("2026-02-11T18:31Z");
    assert.equal(dailyExpiry("groww-read",at),Date.parse("2026-02-12T00:30Z"));
    assert.equal(dailyExpiry("breeze-read",at),Date.parse("2026-02-12T18:30Z"));
});

for(const provider of ["groww","breeze"])test(provider+" verifies personal credentials and returns only scoped read-only INR evidence",async t=>{
    const generate=()=>randomBytes(32).toString("hex");
    const origin="https://terminal.invalid",sessionId=generate(),token=generate(),sessionToken=generate();
    const clientId=generate()+"+=",secret=generate(),groww=provider==="groww";
    const environment=provider+"-read",accountId=groww?"102030":"AA123456";
    const user={tenantId:"org",userId:"member",sessionRevision:"1",permissions:["catalog.read","account.read"],
        csrfToken:"csrf",expiresAt:new Date(Date.now()+3600000).toISOString()};
    let current=user,now=Date.now()-2000,owner="OTHER",rows=[],confirmed=0,limited=false,invalid=false;
    const auth={read:async()=>current,withSession:async(_,s,fn)=>{assert.equal(current,s);return fn();}};
    const access=workspaceAccess({async control(tenant,member,op,p){
        if(op==="load")return tenant===user.tenantId&&member===user.userId?rows:[];
        if(op==="save")rows=[{environment:p.environment,sealed:p.sealed,revision:p.revision}];
        else if(op==="confirm"){assert.equal(p.previous,rows[0].revision);confirmed++;}
        else if(op==="forget")rows=[];
        else throw Error("unexpected access");
        return {};
    }},auth,generate());
    const calls=[],isin="INE000A01010",balance="120.00000000000000001";
    const growwFetch=async(url,init)=>{
        assert.ok(groww&&init.redirect==="error"&&init.method==="GET"&&!init.body);
        assert.ok(init.headers.Authorization==="Bearer "+token&&init.headers["X-API-VERSION"]==="1.0");
        calls.push(url);
        if(limited)return new Response(null,{status:429});
        const wrap=payload=>Response.json({status:"SUCCESS",payload});
        switch(url){
            case "https://api.groww.in/v1/user/detail":return wrap({ucc:owner});
            case "https://api.groww.in/v1/margins/detail/user":return wrap({clear_cash:balance});
            case "https://api.groww.in/v1/holdings/user":return wrap({holdings:[{isin,trading_symbol:"EXAMPLE",quantity:invalid?null:4}]});
            default:throw Error("unexpected endpoint");
        }
    };
    const send=async(path,body,headers)=>{
        assert.ok(!groww);calls.push(path);
        if(limited)return new Response(null,{status:429});
        const wrap=Success=>Response.json({Success,Status:200,Error:null});
        if(path==="customerdetails"){
            assert.ok(body===JSON.stringify({SessionToken:token,AppKey:clientId}));
            return wrap({idirect_userid:owner,session_token:sessionToken});
        }
        const timestamp=new Date(now).toISOString().slice(0,19)+".000Z";
        assert.ok(body==="{}"&&headers["X-SessionToken"]===sessionToken&&headers["X-AppKey"]===clientId);
        assert.ok(headers["X-Timestamp"]===timestamp&&headers["X-Checksum"]==="token "+createHash("sha256").update(timestamp+body+secret).digest("hex"));
        if(path==="funds")return wrap({unallocated_balance:balance,bank_account:accountId});
        if(path==="dematholdings")return wrap([{stock_ISIN:isin,stock_code:"EXAMPLE",quantity:invalid?null:"4"}]);
        throw Error("unexpected endpoint");
    };
    const broker=brokerConnections({},origin,auth,growwFetch,()=>now,undefined,access,send);
    const app=express(),extension=express.Router();
    extension.use("/workspace-access",access.router);extension.use("/broker-connections",broker.router);
    app.use("/api/v1",sessionRouter(origin,auth,{},undefined,extension));
    const server=app.listen(0,"127.0.0.1");t.after(()=>{server.close();broker.close()});await once(server,"listening");
    const base="http://127.0.0.1:"+server.address().port+"/api/v1";
    const request=(path,body,csrf="csrf")=>fetch(base+path,{method:body?"POST":"GET",headers:{origin,
        cookie:"__Host-ta_session="+sessionId,"X-CSRF-Token":csrf,"Content-Type":"application/json"},body:JSON.stringify(body)});
    const path="/broker-connections/"+provider+"/",connect=()=>request(path+"connect",{environment});
    const read=()=>request(path+"read?resource=account");
    const profile=async()=>(await (await request("/broker-connections")).json()).items.find(r=>r.environment===environment);
    assert.equal((await profile()).connection,"unavailable");
    const save={environment,action:"save",accountId,token,...groww?{}:{clientId,secret},expires:now+3600000,previous:null,consent:true};
    assert.equal((await request("/workspace-access",{...save,consent:false})).status,422);
    assert.equal((await request("/workspace-access",save)).status,200);
    const leaks=value=>[token,clientId,secret,sessionToken,accountId].some(k=>JSON.stringify(value).includes(k));
    assert.ok(!leaks(rows));
    assert.equal((await request(path+"connect",{environment},"wrong")).status,403);
    assert.equal((await request(path+"connect",{environment:"dhan-read"})).status,422);
    assert.equal(calls.length,0);
    assert.equal((await connect()).status,403);assert.equal(confirmed,0);
    owner=accountId;
    assert.equal((await connect()).status,204);assert.equal(confirmed,1);
    const p=await profile();assert.deepEqual(p.enabled,["balances","holdings"]);
    assert.equal(p.execution,false);assert.equal(p.access,"production-read");
    assert.equal((await request(path+"read?resource=orders")).status,422);
    const before=calls.length;
    for(const res of await Promise.all([read(),read()])){
        const value=await res.json();
        assert.ok(futuresValid(groww?"GrowwObservation":"BreezeObservation",value));
        assert.deepEqual(value.data,{balance,currency:"INR",holdings:[{isin,symbol:"EXAMPLE",quantity:"4"}]});
        assert.ok(!leaks(value));
    }
    assert.equal(calls.length-before,2);
    for(const scope of [{tenantId:"other"},{userId:"other"},{permissions:["catalog.read"]}]){
        current={...user,...scope};assert.equal((await read()).status,403);
    }
    current=user;now+=1100;
    assert.equal((await connect()).status,204);
    invalid=true;assert.equal((await read()).status,503);
    limited=true;assert.equal((await read()).status,429);
    const total=calls.length;assert.equal((await read()).status,429);assert.equal(calls.length,total);
    assert.equal((await request(path+"disconnect",{environment})).status,204);
    assert.equal((await read()).status,403);
    assert.equal((await request("/workspace-access",{action:"forget",environment,previous:rows[0].revision})).status,200);
    assert.equal((await profile()).connection,"unavailable");
});

test("expired Breeze sessions cannot reach the signed account calls",async()=>{
    const {retailReads}=await import("../src/brokers/india/retail.ts");
    const routes=[];
    const api=retailReads("breeze","TEST",{clientId:"",secret:""},assert.fail,Date.now,
        {take:async()=>{},block:assert.fail},async path=>{
            routes.push(path);
            return Response.json({Status:500,Success:null,Error:"Resource not available."});
        });
    await assert.rejects(api.verify({token:randomBytes(32).toString("hex"),expires:Date.now()+60000}),{reason:"reauthorization_required"});
    assert.deepEqual(routes,["customerdetails"]);
});

test("Breeze transport preserves the signed GET body on the fixed HTTPS host and refuses redirects",async t=>{
    const {default:https}=await import("node:https");
    const {syncBuiltinESMExports}=await import("node:module");
    const {PassThrough,Readable}=await import("node:stream");
    const {breezeGet}=await import("../src/brokers/india/retail.ts");
    const seen=[];
    const mock=t.mock.method(https,"request",(url,options,reply)=>{
        assert.equal(url,"https://api.icicidirect.com/breezeapi/api/v1/funds");
        assert.equal(options.method,"GET");assert.equal(options.headers["Content-Length"],2);
        assert.ok(options.signal instanceof AbortSignal);
        const req=new PassThrough();
        req.on("data",part=>seen.push(part.toString()));
        req.on("finish",()=>{
            const statusCode=seen.length===1?302:200;
            reply(Object.assign(Readable.from([Buffer.from("{}")]),{statusCode,headers:{location:"https://other.invalid"}}));
        });
        return req;
    });
    syncBuiltinESMExports();
    t.after(()=>{mock.mock.restore();syncBuiltinESMExports();});
    assert.equal((await breezeGet("funds","{}",{})).status,302);
    assert.equal(await (await breezeGet("funds","{}",{})).text(),"{}");
    assert.deepEqual(seen,["{}","{}"]);
});
