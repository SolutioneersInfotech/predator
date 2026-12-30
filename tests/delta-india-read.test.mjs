import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {randomBytes,createHmac} from "node:crypto";
import express from "express";
import {sessionRouter} from "../src/session/router.ts";
import {brokerConnections} from "../src/brokers/upstox/router.ts";
import {workspaceAccess} from "../src/runtime/workspaceAccess.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";

test("Delta India production reads use independent encrypted credentials, owner checks and a GET-only boundary",async t=>{
    const generate=()=>randomBytes(32).toString("hex");
    const origin="https://terminal.invalid",sessionId=generate(),token=generate(),feedToken=generate();
    const environment="india-production",accountId="123456",user={tenantId:"org",userId:"member",sessionRevision:"1",
        permissions:["catalog.read","account.read"],csrfToken:"csrf",expiresAt:new Date(Date.now()+3600000).toISOString()};
    let current=user,now=Date.now(),owner="456",rows=[],confirmed=0,limited=false,scopeRejected=false,positionOwner=accountId;
    const auth={read:async()=>current,withSession:async(_,s,fn)=>{assert.equal(current,s);return fn();}};
    const access=workspaceAccess({async control(tenant,member,op,p){
        if(op==="load")return tenant===user.tenantId&&member===user.userId?rows:[];
        if(op==="save")rows=[{environment:p.environment,sealed:p.sealed,revision:p.revision}];
        else if(op==="confirm"){assert.equal(p.previous,rows[0].revision);confirmed++;}
        else if(op==="forget")rows=[];
        else throw Error("unexpected access");
        return {};
    }},auth,generate(),true);
    const calls=[];
    const broker=brokerConnections({TA_DELTA_INDIA_PRODUCTION_READ:"1"},origin,auth,async(input,init)=>{
        const url=new URL(input),headers=new Headers(init.headers);
        calls.push(url.pathname);
        assert.equal(url.origin,"https://api.india.delta.exchange");
        assert.equal(init.method,"GET");assert.equal(url.search,"");assert.equal(init.redirect,"error");
        assert.ok(headers.get("api-key")===token);
        const timestamp=String(Math.floor(now/1000));
        assert.equal(headers.get("timestamp"),timestamp);
        assert.ok(headers.get("signature")===createHmac("sha256",feedToken).update("GET"+timestamp+url.pathname).digest("hex"));
        const reply=result=>Response.json({success:true,result});
        if(scopeRejected)return new Response(null,{status:403});
        if(limited)return new Response(null,{status:429,headers:{"retry-after":"90"}});
        if(url.pathname==="/v2/users/trading_preferences")return reply({user_id:Number(accountId)});
        if(url.pathname==="/v2/wallet/balances")return reply([{user_id:owner,asset_symbol:"USD",balance:"12.00000000000000001",available_balance:"2",blocked_margin:"10"}]);
        if(url.pathname==="/v2/positions/margined")return reply([{product_id:84,product_symbol:"BTCUSD",size:-2,user_id:positionOwner,entry_price:"48100.25"}]);
        throw Error("unexpected request");
    },()=>now,undefined,access);
    const app=express(),extension=express.Router();
    extension.use("/workspace-access",access.router);extension.use("/broker-connections",broker.router);
    app.use("/api/v1",sessionRouter(origin,auth,{},undefined,extension));
    const server=app.listen(0,"127.0.0.1");t.after(()=>{server.close();broker.close()});await once(server,"listening");
    const base="http://127.0.0.1:"+server.address().port+"/api/v1";
    const request=(path,body,csrf="csrf")=>fetch(base+path,{method:body?"POST":"GET",headers:{origin,
        cookie:"__Host-ta_session="+sessionId,"X-CSRF-Token":csrf,"Content-Type":"application/json"},body:JSON.stringify(body)});
    const profile=async()=>(await (await request("/broker-connections")).json()).items.find(r=>r.environment===environment);
    const path="/broker-connections/delta-india/",connect=()=>request(path+"connect",{environment});
    const read=()=>request(path+"read?resource=account");
    assert.equal((await profile()).connection,"unavailable");
    const save={environment,action:"save",accountId,token,feedToken,expires:now+3600000,previous:null,consent:true};
    assert.equal((await request("/workspace-access",{...save,accountId:"0123"})).status,422);
    assert.equal((await request("/workspace-access",save)).status,200);
    assert.ok(![token,feedToken].some(k=>JSON.stringify(rows).includes(k)));
    assert.equal((await request(path+"connect",{environment},"wrong")).status,403);
    assert.equal((await request(path+"connect",{environment:"india-testnet"})).status,422);
    assert.equal(calls.length,0);
    assert.equal((await connect()).status,403);assert.equal(confirmed,0);
    scopeRejected=true;
    const rejected=await connect();assert.equal(rejected.status,403);assert.deepEqual(await rejected.json(),{code:"reauthorization_required"});
    assert.equal(confirmed,0);assert.equal((await profile()).connection,"disconnected");scopeRejected=false;
    owner=accountId;now+=1100;
    assert.equal((await connect()).status,204);assert.equal(confirmed,1);
    const p=await profile();assert.deepEqual(p.enabled,["balances","positions"]);
    assert.equal(p.mode,"READ_ONLY");assert.equal(p.execution,false);
    assert.equal((await request(path+"read?resource=orders")).status,422);
    assert.equal((await request(path+"read?resource=account&symbol=ETHUSD")).status,422);
    const before=calls.length;
    const results=await Promise.all([read(),read()]);
    assert.equal(calls.length-before,3);
    for(const res of results){
        const value=await res.json();assert.ok(futuresValid("DeltaIndiaObservation",value));
        assert.equal(value.data.balances[0].balance,"12.00000000000000001");
        assert.equal(value.data.positions[0].size,"-2");
        assert.ok(![token,feedToken,accountId].some(k=>JSON.stringify(value).includes(k)));
    }
    for(const scope of [{tenantId:"other"},{userId:"other"},{permissions:["catalog.read"]}]){
        current={...user,...scope};assert.equal((await read()).status,403);
    }
    current=user;now+=4000;positionOwner="456";
    assert.equal((await read()).status,403);assert.equal((await profile()).connection,"disconnected");
    limited=true;assert.equal((await connect()).status,429);
    const count=calls.length;limited=false;now+=61000;
    assert.equal((await connect()).status,429);assert.equal(calls.length,count);
    now+=30000;assert.equal((await connect()).status,204);
    assert.equal((await request(path+"disconnect",{environment})).status,204);
    assert.equal((await read()).status,403);
    assert.equal((await connect()).status,204);
    assert.equal((await request("/workspace-access",{action:"forget",environment,previous:rows[0].revision})).status,200);
    assert.equal((await read()).status,403);
    assert.equal((await request("/workspace-access",save)).status,200);
    now+=1100;assert.equal((await connect()).status,204);
    now+=3600000;
    assert.equal((await read()).status,403);
    assert.notEqual((await profile()).connection,"connected");
});

test("production account reads default off: no listing, credential writes, decryption or outbound calls; forget remains available",async t=>{
    const origin="https://terminal.invalid",sessionId=randomBytes(32).toString("hex");
    const user={tenantId:"org",userId:"member",sessionRevision:"1",permissions:["catalog.read","account.read"],
        csrfToken:"csrf",expiresAt:new Date(Date.now()+3600000).toISOString()};
    const auth={read:async()=>user,withSession:async(_,s,fn)=>{assert.equal(s,user);return fn();}};
    const revision="01234567-89ab-4def-8901-23456789abcd",environment="india-production";
    // A previously saved opaque record must be removable even after disabling
    // or losing the original vault key. It must not be decrypted while disabled.
    let rows=[{environment,revision,sealed:"opaque prior encrypted record"}],writes=[],calls=0;
    const access=workspaceAccess({async control(tenant,member,op,p){
        assert.equal(tenant,user.tenantId);assert.equal(member,user.userId);
        if(op==="load")return rows;
        if(op==="status")return {role:"owner"};
        if(op==="forget"){assert.equal(p.environment,environment);assert.equal(p.previous,revision);rows=[];writes.push(op);return {};}
        throw Error("Unexpected write: "+op);
    }},auth,randomBytes(32).toString("hex"));
    const broker=brokerConnections({},origin,auth,async()=>{calls++;throw Error("Unexpected provider request");},Date.now,undefined,access);
    const app=express(),extension=express.Router();extension.use("/workspace-access",access.router);
    extension.use("/broker-connections",broker.router);app.use("/api/v1",sessionRouter(origin,auth,{},undefined,extension));
    const server=app.listen(0,"127.0.0.1");t.after(()=>{server.close();broker.close()});await once(server,"listening");
    const base="http://127.0.0.1:"+server.address().port+"/api/v1";
    const request=(path,body)=>fetch(base+path,{method:body?"POST":"GET",headers:{origin,
        cookie:"__Host-ta_session="+sessionId,"X-CSRF-Token":"csrf","Content-Type":"application/json"},body:JSON.stringify(body)});
    assert.ok(!(await (await request("/broker-connections")).json()).items.some(p=>p.environment===environment));
    assert.deepEqual((await (await request("/workspace-access")).json()).saved,[{environment,revision}]);
    const save={action:"save",environment,accountId:"123456",expires:Date.now()+3600000,previous:revision,consent:true,
        token:randomBytes(32).toString("hex"),feedToken:randomBytes(32).toString("hex")};
    for(const [path,body] of [["/workspace-access",save],["/broker-connections/delta-india/connect",{environment}],
        ["/broker-connections/delta-india/read?resource=account",undefined]]){
        const res=await request(path,body);assert.equal(res.status,403);assert.deepEqual(await res.json(),{code:"broker_profile_unavailable"});
    }
    assert.equal(calls,0);assert.deepEqual(writes,[]);
    assert.equal((await request("/workspace-access",{action:"forget",environment,previous:revision})).status,200);
    assert.deepEqual(writes,["forget"]);assert.deepEqual(rows,[]);assert.equal(calls,0);
});
