import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {randomBytes} from "node:crypto";
import express from "express";
import {sessionRouter} from "../src/session/router.ts";
import {brokerConnections} from "../src/brokers/upstox/router.ts";
import {retailReadFlags} from "../src/brokers/india/retail.ts";
import {workspaceAccess} from "../src/runtime/workspaceAccess.ts";

for(const provider of ["delta-india","groww","breeze"])test(provider+" member verification quotas resist credential rotation and preserve aggregate ceiling",async t=>{
    const generate=()=>randomBytes(32).toString("hex");
    const delta=provider==="delta-india",groww=provider==="groww",breeze=provider==="breeze";
    const environment=delta?"india-production":provider+"-read";
    const env=delta?{TA_DELTA_INDIA_PRODUCTION_READ:"1"}:groww?{TA_GROWW_PRODUCTION_READ:"1"}:{TA_BREEZE_PRODUCTION_READ:"1"};
    const origin="https://terminal.invalid",sessions=new Map(),records=new Map();
    // One deterministic clock for credential-vault daily expiry, sessions,
    // broker reads and quota windows. Keep the quota scenario away from the
    // separately tested IST daily reset; synthetic advances cannot cross it.
    const start=Date.parse("2026-06-15T06:00:00.000Z");
    t.mock.timers.enable({apis:["Date"],now:start});
    let now=start,calls=0,victimCalls=0,limitedToken;
    const advance=ms=>{now+=ms;t.mock.timers.setTime(now);};
    const members=(tenantId,userId)=>({tenantId,userId,sessionRevision:"1",permissions:["catalog.read","account.read"],
        csrfToken:"csrf",expiresAt:new Date(Date.now()+3600000).toISOString()});
    function session(user){const token=generate();sessions.set(token,user);return token;}
    const owner=(tenant,member)=>JSON.stringify([tenant,member]);
    const auth={read:async id=>sessions.get(id),withSession:async(id,s,fn)=>{assert.equal(s,sessions.get(id));return fn();}};
    const access=workspaceAccess({async control(tenant,member,op,p){
        const key=owner(tenant,member),row=records.get(key);
        if(op==="load")return row?[row]:[];
        if(op==="save"){assert.equal(p.previous,row?.revision??null);records.set(key,{environment,revision:p.revision,sealed:p.sealed});}
        else if(op==="confirm")assert.equal(p.previous,row.revision);
        else if(op==="forget"){assert.equal(p.previous,row.revision);records.delete(key);}
        else throw Error("unexpected workspace operation");
        return {};
    }},auth,generate(),delta,retailReadFlags(env));
    const victimToken=generate(),sessionToken=generate(),victimAccount="123456";
    function response(token,body){
        calls++;
        if(token===limitedToken)return new Response(null,{status:429,headers:{"retry-after":"90"}});
        if(token!==victimToken&&token!==sessionToken)return new Response(null,{status:401});
        victimCalls++;
        return Response.json(body);
    }
    const wire=async(input,init)=>{
        const url=new URL(input),headers=new Headers(init.headers);
        assert.equal(init.method,"GET");
        if(delta){
            const token=headers.get("api-key");
            const result=url.pathname.endsWith("trading_preferences")?{user_id:victimAccount}:
                url.pathname.endsWith("balances")?[{user_id:victimAccount,asset_symbol:"USD",balance:"2",available_balance:"2",blocked_margin:"0"}]:[];
            return response(token,{success:true,result});
        }
        assert.ok(groww);
        const token=headers.get("authorization").slice(7);
        return response(token,{status:"SUCCESS",payload:url.pathname.endsWith("/detail")?
            {ucc:victimAccount}:url.pathname.endsWith("margins/detail/user")?{clear_cash:"2"}:{holdings:[]}});
    };
    const send=async(path,body,headers)=>{
        assert.ok(breeze);
        const token=path==="customerdetails"?JSON.parse(body).SessionToken:headers["X-SessionToken"];
        return response(token,{Status:200,Error:null,Success:path==="customerdetails"?
            {idirect_userid:victimAccount,session_token:sessionToken}:path==="funds"?{unallocated_balance:"2"}:[]});
    };
    const broker=brokerConnections(env,origin,auth,wire,()=>now,undefined,access,send);
    const app=express(),extension=express.Router();extension.use("/workspace-access",access.router);extension.use("/broker-connections",broker.router);
    app.use("/api/v1",sessionRouter(origin,auth,{},undefined,extension));
    const server=app.listen(0,"127.0.0.1");t.after(()=>{server.close();broker.close()});await once(server,"listening");
    const base="http://127.0.0.1:"+server.address().port+"/api/v1";
    const request=(id,path,body)=>fetch(base+path,{method:body?"POST":"GET",headers:{origin,
        cookie:"__Host-ta_session="+id,"X-CSRF-Token":"csrf","Content-Type":"application/json"},body:JSON.stringify(body)});
    const path="/broker-connections/"+provider+"/";
    const connect=id=>request(id,path+"connect",{environment});
    const save=async(id,accountId,token=generate())=>{
        const s=sessions.get(id),row=records.get(owner(s.tenantId,s.userId));
        const res=await request(id,"/workspace-access",{action:"save",environment,accountId,token,
            ...(delta?{feedToken:generate()}:breeze?{clientId:generate(),secret:generate()}:{}),
            expires:Date.now()+3600000,previous:row?.revision??null,consent:true});
        assert.equal(res.status,200);
    };
    let attacker=session(members("attacker","shared-member"));
    const victim=session(members("victim","shared-member"));
    // Same claimed venue UID (including across tenants) and same member label
    // do not share a budget. No verified duplicate ownership is created.
    await save(victim,victimAccount,victimToken);
    // Burst rejected locally after 4 outbound failed verification calls.
    for(let i=0;i<8;i++){
        await save(attacker,victimAccount);
        const res=await connect(attacker);
        assert.equal(res.status,i<4?403:429);
    }
    assert.equal(calls,4);
    // 45+ consecutive requests including credential, claimed account, and
    // session revision rotation must consume only 10 outbound calls per minute.
    for(let i=0;i<45;i++){
        advance(1100);
        if(i===5)attacker=session({...sessions.get(attacker),sessionRevision:"2"});
        await save(attacker,String(700000+i));
        const res=await connect(attacker);
        assert.equal(res.status,i<6?403:429);
    }
    assert.equal(calls,10);
    assert.equal((await connect(victim)).status,204);
    const read=await request(victim,path+"read?resource=account");
    assert.equal(read.status,200);assert.equal(victimCalls,delta?5:groww?3:4);
    // New minute, still same users and no real credentials. Multiple
    // tenants together cannot exceed the aggregate ceilings, even when
    // each individually remains below its own allowance.
    advance(61000);
    const cap=delta?45:60,baseline=calls;
    const ids=[];
    for(let j=0;j<10;j++){
        const id=session(members("other-"+j,"member"));
        await save(id,String(800000+j));ids.push(id);
    }
    for(let i=0;i<10;i++){
        advance(1100);
        const prior=calls-baseline;
        for(const id of ids){
            const res=await connect(id);
            assert.ok([403,429].includes(res.status));
        }
        assert.equal(calls-baseline-prior,Math.min(8,cap-prior));
    }
    assert.equal(calls-baseline,cap);
    const previous=calls;
    assert.equal((await connect(victim)).status,429);
    assert.equal(calls,previous);
    // A provider-side Retry-After also survives account/credential rotation
    // for that member only, without blocking an unrelated verified owner.
    advance(61000);
    const bad=generate();limitedToken=bad;
    await save(attacker,"333333",bad);
    assert.equal((await connect(attacker)).status,429);
    await save(attacker,"444444");
    const blocked=calls;
    assert.equal((await connect(attacker)).status,429);
    assert.equal(calls,blocked);
    assert.equal((await connect(victim)).status,204);
});
