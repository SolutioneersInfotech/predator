import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {randomBytes,createHash} from "node:crypto";
import express from "express";
import {sessionRouter} from "../src/session/router.ts";
import {brokerConnections} from "../src/brokers/upstox/router.ts";
import {dailyExpiry,retailReadFlags,retailReadAllowed} from "../src/brokers/india/retail.ts";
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
    const env=groww?{TA_GROWW_PRODUCTION_READ:"1"}:{TA_BREEZE_PRODUCTION_READ:"1"},flags=retailReadFlags(env);
    const access=workspaceAccess({async control(tenant,member,op,p){
        if(op==="load")return tenant===user.tenantId&&member===user.userId?rows:[];
        if(op==="save")rows=[{environment:p.environment,sealed:p.sealed,revision:p.revision}];
        else if(op==="confirm"){assert.equal(p.previous,rows[0].revision);confirmed++;}
        else if(op==="forget")rows=[];
        else throw Error("unexpected access");
        return {};
    }},auth,generate(),false,flags);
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
        if(path==="dematholdings")return wrap([{stock_ISIN:"INE 000 A 01010",stock_code:"EXAMPLE",quantity:invalid?null:"4"}]);
        throw Error("unexpected endpoint");
    };
    const broker=brokerConnections(env,origin,auth,growwFetch,()=>now,undefined,access,send);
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
    const other=groww?"breeze":"groww",otherEnvironment=other+"-read";
    assert.ok(!(await (await request("/broker-connections")).json()).items.some(p=>p.environment===otherEnvironment));
    assert.equal((await request("/workspace-access",{action:"save",environment:otherEnvironment,previous:null})).status,403);
    assert.equal((await request("/broker-connections/"+other+"/connect",{environment:otherEnvironment})).status,403);
    assert.equal(calls.length,0);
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

test("retail production flags are independently strict and default off",()=>{
    assert.deepEqual(retailReadFlags({}),{groww:false,breeze:false});
    assert.deepEqual(retailReadFlags({TA_GROWW_PRODUCTION_READ:"true",TA_BREEZE_PRODUCTION_READ:"01"}),{groww:false,breeze:false});
    assert.deepEqual(retailReadFlags({TA_GROWW_PRODUCTION_READ:"1"}),{groww:true,breeze:false});
    assert.deepEqual(retailReadFlags({TA_BREEZE_PRODUCTION_READ:"1"}),{groww:false,breeze:true});
    assert.equal(retailReadAllowed("upstox-read",{}),true);
});

test("disabled retail production accounts are absent, opaque, unusable and explicitly forgettable",async t=>{
    const origin="https://terminal.invalid",sessionId=randomBytes(32).toString("hex");
    const user={tenantId:"org",userId:"member",sessionRevision:"1",permissions:["catalog.read","account.read"],
        csrfToken:"csrf",expiresAt:new Date(Date.now()+3600000).toISOString()};
    const auth={read:async()=>user,withSession:async(_,s,fn)=>{assert.equal(s,user);return fn();}};
    const env={TA_GROWW_PRODUCTION_READ:"true",TA_BREEZE_PRODUCTION_READ:"0"},flags=retailReadFlags(env);
    const original=[{environment:"groww-read",revision:"01234567-89ab-4def-8901-23456789abcd",sealed:"opaque unreadable prior Groww record"},
        {environment:"breeze-read",revision:"01234567-89ab-4def-8901-23456789abce",sealed:"opaque unreadable prior Breeze record"}];
    let rows=original.slice(),writes=[],calls=0;
    const directory={async control(tenant,member,op,p){
        assert.equal(tenant,user.tenantId);assert.equal(member,user.userId);
        if(op==="load")return rows;
        if(op==="status")return {role:"owner"};
        if(op==="forget"){
            assert.equal(rows.find(r=>r.environment===p.environment).revision,p.previous);
            rows=rows.filter(r=>r.environment!==p.environment);writes.push(p.environment);return {};
        }
        throw Error("Unexpected write: "+op);
    }};
    const access=workspaceAccess(directory,auth,randomBytes(32).toString("hex"),false,flags);
    const never=async()=>{calls++;throw Error("Unexpected retail provider request");};
    const broker=brokerConnections(env,origin,auth,never,Date.now,undefined,access,never);
    const app=express(),extension=express.Router();extension.use("/workspace-access",access.router);
    extension.use("/broker-connections",broker.router);app.use("/api/v1",sessionRouter(origin,auth,{},undefined,extension));
    const server=app.listen(0,"127.0.0.1");t.after(()=>{server.close();broker.close()});await once(server,"listening");
    const base="http://127.0.0.1:"+server.address().port+"/api/v1";
    const request=(path,body,csrf="csrf")=>fetch(base+path,{method:body?"POST":"GET",headers:{origin,
        cookie:"__Host-ta_session="+sessionId,"X-CSRF-Token":csrf,"Content-Type":"application/json"},body:JSON.stringify(body)});
    const listing=await request("/broker-connections");assert.equal(listing.status,200);
    const items=(await listing.json()).items;assert.ok(items.some(p=>p.environment==="upstox-read"));
    assert.ok(!items.some(p=>original.some(r=>r.environment===p.environment)));
    assert.deepEqual((await (await request("/workspace-access")).json()).saved,original.map(({environment,revision})=>({environment,revision})));
    assert.deepEqual([...(await access.load(user))],[]); // invalid ciphertext would fail if decrypted
    for(const {environment,revision} of original){
        const provider=environment.split("-")[0],path="/broker-connections/"+provider;
        assert.equal(await access.current(user,environment,revision),false);
        await assert.rejects(access.confirm(user,environment,{revision,accountId:"not-authorized",expires:0}),{reason:"broker_profile_unavailable"});
        const save={action:"save",environment,previous:revision,accountId:"EXAMPLE",expires:Date.now()+60000,consent:true,
            token:randomBytes(32).toString("hex"),...(provider==="breeze"?{clientId:randomBytes(16).toString("hex"),secret:randomBytes(32).toString("hex")}:{})};
        for(const [url,body] of [["/workspace-access",save],["/workspace-access",{action:"save",environment,previous:revision}],
            [path+"/connect",{environment}],[path+"/read?resource=account",undefined],[path+"/disconnect",{environment}]]){
            const res=await request(url,body);assert.equal(res.status,403);assert.deepEqual(await res.json(),{code:"broker_profile_unavailable"});
        }
        assert.equal((await request("/workspace-access",{action:"forget",environment,previous:revision},"wrong")).status,403);
        assert.equal((await request("/workspace-access",{action:"forget",environment,previous:revision})).status,200);
    }
    assert.deepEqual(writes,["groww-read","breeze-read"]);assert.deepEqual(rows,[]);assert.equal(calls,0);
});

test("router and vault must both allow a retail flag; runtime-disabled stale records are never decrypted on discovery",async t=>{
    const origin="https://terminal.invalid",sessionId=randomBytes(32).toString("hex");
    const user={tenantId:"org",userId:"member",sessionRevision:"1",permissions:["catalog.read","account.read"],csrfToken:"csrf",expiresAt:new Date(Date.now()+3600000).toISOString()};
    const auth={read:async()=>user,withSession:async(_,s,fn)=>{assert.equal(s,user);return fn();}};
    const revision="01234567-89ab-4def-8901-23456789abcd";
    let rows=[{environment:"groww-read",revision,sealed:"opaque unreadable fixture"}],writes=[];
    const access=workspaceAccess({control:async(tenant,member,op,p)=>{
        assert.equal(tenant,user.tenantId);assert.equal(member,user.userId);
        if(op==="load")return rows;
        if(op==="forget"){assert.equal(p.environment,"groww-read");assert.equal(p.previous,revision);rows=[];writes.push(op);return {};}
        throw Error("Unexpected operation: "+op);
    }},auth,randomBytes(32).toString("hex"),false,{groww:true});
    const never=async()=>assert.fail("disabled provider outbound");
    // Simulate a mistakenly different runtime/router and vault config. Neither
    // retail profile has matching enablement; the Groww opaque record is not used.
    const broker=brokerConnections({TA_BREEZE_PRODUCTION_READ:"1"},origin,auth,never,Date.now,undefined,access,never);
    const app=express(),extension=express.Router();extension.use("/workspace-access",access.router);extension.use("/broker-connections",broker.router);
    app.use("/api/v1",sessionRouter(origin,auth,{},undefined,extension));
    const server=app.listen(0,"127.0.0.1");t.after(()=>{server.close();broker.close()});await once(server,"listening");
    const base="http://127.0.0.1:"+server.address().port+"/api/v1";
    const request=(path,body)=>fetch(base+path,{method:body?"POST":"GET",headers:{origin,cookie:"__Host-ta_session="+sessionId,"X-CSRF-Token":"csrf","Content-Type":"application/json"},body:JSON.stringify(body)});
    const res=await request("/broker-connections");assert.equal(res.status,200);
    assert.ok(!(await res.json()).items.some(p=>p.environment==="groww-read"||p.environment==="breeze-read"));
    assert.deepEqual([...(await access.load(user))],[]); // both deny even the direct vault load
    for(const environment of ["groww-read","breeze-read"]){
        const provider=environment.split("-")[0];
        for(const [path,body] of [["/workspace-access",{action:"save",environment,previous:null}],["/broker-connections/"+provider+"/connect",{environment}],
            ["/broker-connections/"+provider+"/read?resource=account",undefined]]){
            const r=await request(path,body);assert.equal(r.status,403);assert.deepEqual(await r.json(),{code:"broker_profile_unavailable"});
        }
    }
    assert.equal((await request("/workspace-access",{action:"forget",environment:"groww-read",previous:revision})).status,200);
    assert.deepEqual(rows,[]);assert.deepEqual(writes,["forget"]);
});

test("Breeze accepts only the official grouped ASCII ISIN format and deduplicates canonical holdings",async()=>{
    const {retailReads}=await import("../src/brokers/india/retail.ts");
    const access={token:randomBytes(32).toString("hex"),expires:Date.now()+60000};
    let values=["INE 694 A 01020","INE000A01010"];
    const row=v=>({stock_ISIN:v,stock_code:"EXAMPLE",quantity:"1"});
    const api=retailReads("breeze","EXAMPLE",{clientId:"fixture",secret:"fixture"},assert.fail,Date.now,
        {take:async()=>{},block:assert.fail},async path=>Response.json({Status:200,Error:null,Success:path==="funds"?{unallocated_balance:"1"}:values.map(row)}));
    const good=await api.account(access);
    assert.deepEqual(good.data.holdings.map(h=>h.isin),["INE694A01020","INE000A01010"]);
    for(const invalid of [["INE 694 A 01020","INE694A01020"],["INE  694 A 01020"],["INE-694-A-01020"],["INE\t694 A 01020"],["INE 694 A 0102O"],[" INE 694 A 01020"],["INE694 A 01020"],["INE 694 A 01020 "]]){
        values=invalid;await assert.rejects(api.account(access),/invalid_broker_data/);
    }
    const groww=retailReads("groww","EXAMPLE",{clientId:"",secret:""},async url=>Response.json({status:"SUCCESS",payload:url.endsWith("margins/detail/user")?{clear_cash:"1"}:{holdings:[{isin:"INE 694 A 01020",trading_symbol:"EXAMPLE",quantity:"1"}]}}),Date.now,
        {take:async()=>{},block:assert.fail},assert.fail);
    await assert.rejects(groww.account(access),/invalid_broker_data/);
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
