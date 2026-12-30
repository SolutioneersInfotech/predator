import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {randomUUID} from "node:crypto";
import {sessionRouter} from "../src/session/router.ts";
import {bindSessionAccounts} from "../src/demo/profile.ts";
import {astraRouter,testnetAnswer} from "../src/runtime/astra.ts";
import {localIntent,routeQuestion,gemini} from "../src/runtime/astra-intent.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";

const ask=q=>localIntent({question:q});
test("common questions, follow-ups and unsupported writes",()=>{
    for(const [question,topic] of [
        ["Which bots are running?","running"],["How did my portfolio perform?","portfolio"],
        ["Why is archive disabled?","archive"],["open positions","exposure"],["How much margin is blocked?","margin"],
        ["Why did my order fail?","orders"],["What happened since my last login?","activity"],
        ["How do I connect a broker?","connect"],["Show my API key","blocked"],["Sell BTCUSD","blocked"],
        ["Restart my bot","blocked"],["Which bots need attention?","attention"],["Why is my bot in reconciliation?","reconcile"]
    ])assert.equal(ask(question),topic,question);
    assert.equal(localIntent({question:"What about ETHUSD?",previous:"exposure"}),"exposure");
});

test("authorization, CSRF, no-store, PAPER account and provider isolation, bounded rate",async t=>{
    const tenantId=randomUUID(),accountId=randomUUID(),other=randomUUID(),userId=randomUUID();
    const session={tenantId,userId,csrfToken:randomUUID(),permissions:["account.read","bot.manage","audit.read"]};
    bindSessionAccounts(session,{PAPER:accountId,BACKTEST:other});
    const origin="https://workspace.invalid";
    let revoked=false,reads=0;
    const auth={read:async()=>session,authorize:async(_,s)=>s.accountId===accountId,
        withSession:async(_,s,work,id)=>{assert.equal(id,accountId);if(revoked)throw Error("unauthorized");return work();}};
    const astra=astraRouter({},auth,async scope=>{
        reads++;assert.deepEqual(scope,{mode:"PAPER",tenantId,memberId:userId,accountId});
        const row={state:"running",instrument:"fixture.btc.paper.1",valuation:"stale",unrealized:"9876.00001",realized:"1.05",
            brokerSelection:{accountId,provider:"synthetic-primary",environment:"PAPER"}};
        return [row,{...row,brokerSelection:{...row.brokerSelection,provider:"synthetic-secondary"}},
            {...row,brokerSelection:{...row.brokerSelection,accountId:other}}];
    });
    const app=express();
    app.use("/api/v1",sessionRouter(origin,auth,{},undefined,express.Router().use("/copilot",astra.router)));
    const server=await new Promise(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));});
    t.after(()=>{astra.close();server.close();});
    const request=(overrides={},csrf=session.csrfToken)=>fetch("http://127.0.0.1:"+server.address().port+"/api/v1/copilot/ask",{
        method:"POST",headers:{origin,cookie:"__Host-ta_session="+"z".repeat(43),"X-CSRF-Token":csrf,"Content-Type":"application/json"},
        body:JSON.stringify({mode:"paper",accountId,provider:"synthetic-primary",question:"Portfolio for BTCUSD",...overrides})
    });
    assert.equal((await request({},"wrong")).status,403);
    assert.equal((await request({tenantId:other})).status,422);
    assert.equal((await request({accountId:other})).status,403);
    assert.equal((await request({provider:"unknown"})).status,403);
    assert.equal((await request({mode:"testnet"})).status,422);
    assert.equal((await request({question:"x".repeat(401)})).status,422);
    session.permissions.pop();
    assert.equal((await request()).status,403);
    session.permissions.push("audit.read");
    revoked=true;assert.equal((await request()).status,401);revoked=false;
    assert.equal(reads,0);
    const response=await request();
    assert.match(response.headers.get("cache-control"),/no-store/);
    const body=await response.json();
    assert.ok(futuresValid("AstraAnswer",body));
    assert.equal(body.rows.length,1);
    assert.match(body.rows[0].value,/1.05 USD.*stale valuation/);
    assert.ok(!JSON.stringify(body).includes("9876"));
    assert.match((await (await request({question:"BTCUSD ETHUSD positions"})).json()).summary,/one instrument/);
    assert.equal((await (await request({question:"cancel all orders"})).json()).topic,"blocked");
    assert.equal(reads,1);
    let last;
    for(let i=0;i<16;i++)last=await request({question:"help"});
    assert.equal(last.status,429);
});

test("verified TESTNET evidence, uncertainty and retirement blockers remain scoped and fresh",async()=>{
    const now=Date.now(),stamp=new Date(now).toISOString(),scope={tenantId:randomUUID(),memberId:randomUUID()};
    let generation="9",revision="4",clock=now;
    const proof=async s=>{assert.deepEqual(scope,s);return {generation,stamp};};
    const status={mode:"TESTNET",state:"connected",provider:"delta-india",environment:"india-testnet",lastVerifiedAt:stamp,
        positions:[{symbol:"BTCUSD",size:"-10",markPrice:"40000"},{symbol:"ETHUSD",size:"-12",markPrice:"2200"}],
        balances:[{asset:"USD",balance:"1234.3502",blockedMargin:"0",available:"4.33"}],instruments:[{}]};
    const report={id:randomUUID(),symbol:"BTCUSD",revision,state:"running",lastError:"Order submission uncertain/rejected (insufficient_margin); reconciliation required.",
        activity:[{event:"order_uncertain",at:stamp,detail:"not for display"}],fills:[]};
    const reads={store:{watermark:async()=>"abc",proof,botCount:async()=>1},service:{
        getStatus:async()=>status,board:async()=>({items:[report]}),
        retirement:{list:async()=>({items:[{...report,revision,generation,lifecycle:"running",reason:"not_stopped",snapshotFresh:true,verifiedAt:stamp,actions:[]}]})},
        performance:async()=>({observedAt:stamp,bots:[{id:report.id,revision:"4",currency:"USD",
            realized:{reason:"available",value:"-3.4"},unrealized:{reason:"inventory_mismatch",value:null},
            fees:{reason:"available",value:"0.4"}}],account:{state:"open_positions",byCurrency:[{currency:"USD",realizedOpen:{value:null},unrealized:{value:"-0.245"}}]}})
    }};
    const run=(topic,question="BTCUSD")=>testnetAnswer(reads,scope,{question},topic,()=>clock);
    assert.match((await run("orders")).rows[0].value,/remains uncertain/);
    assert.ok(!JSON.stringify(await run("activity")).includes("not for display"));
    assert.match((await run("archive")).rows[0].value,/must be stopped/);
    const exposure=await run("exposure");
    assert.equal(exposure.rows.length,1);assert.match(exposure.rows[0].value,/-10/);
    assert.match((await run("margin")).rows[0].value,/1234.3502.*zero or unreported/);
    assert.match((await run("portfolio","account portfolio")).rows[0].value,/unavailable.*-0.245/);
    const stampBefore=reads.store.watermark;
    let stampCounter=0;
    reads.store.watermark=async()=>String(stampCounter++);
    assert.deepEqual((await run("exposure")).rows,[]);
    reads.store.watermark=stampBefore;
    const scoped=await run("portfolio","Why is BTCUSD losing money?");
    assert.match(scoped.rows[0].value,/-3.4 USD.*inventory mismatch.*0.4 USD/);
    assert.doesNotMatch(JSON.stringify(scoped),/-0.245/);
    assert.equal((await run("portfolio","ETHUSD")).rows.length,0);
    assert.equal((await run("portfolio","BTCUSD yesterday")).rows.length,0);
    reads.service.performance=async()=>({observedAt:stamp,account:{state:"flat",byCurrency:[]}});
    assert.match((await run("portfolio","account portfolio")).summary,/No open positions/);
    revision="5";assert.deepEqual((await run("archive")).rows,[]);
    clock+=15000;assert.deepEqual((await run("margin")).rows,[]);
    clock=now;reads.service.getStatus=async()=>{generation="10";return status;};
    assert.deepEqual((await run("exposure")).rows,[]);
});

test("optional Gemini matches only approved words with permission and enforced budgets",async()=>{
    const env={TA_ASTRA_AI_TENANTS:"tenant",TA_ASTRA_AI_PER_HOUR:"3",TA_ASTRA_MODEL:"gemini-2.5-flash",TA_ASTRA_GEMINI_KEY:randomUUID()};
    const q={question:"how much money tied up? 999 PRIVATE_TEXT",useAI:true};
    let calls=0,body,output="margin";
    const adapter=gemini(env,async(url,init)=>{
        calls++;body=init.body;
        assert.equal(new URL(url).origin,"https://generativelanguage.googleapis.com");
        assert.equal(init.redirect,"error");
        return Response.json({candidates:[{content:{parts:[{text:output}]}}]});
    });
    const yes=async()=>true;
    for(const [user,allow] of [["other",yes],["tenant",async()=>false],["tenant",async()=>{throw Error("redis");}]]){
        assert.equal((await routeQuestion(q,user,env,allow,adapter)).routing,"unavailable");
    }
    assert.equal((await routeQuestion({...q,useAI:false},"tenant",env,yes,adapter)).routing,"local");
    assert.equal(calls,0);
    const keys=[];
    assert.equal((await routeQuestion(q,"tenant",env,async k=>{keys.push(k);return true;},adapter)).topic,"margin");
    assert.deepEqual(keys,[["ai","tenant"],["ai"]]);
    assert.equal(calls,1);assert.match(body,/money tied/);assert.doesNotMatch(body,/PRIVATE_TEXT|999|tenant/);
    output="place_order";assert.equal((await routeQuestion(q,"tenant",env,yes,adapter)).topic,"help");
});

test("in-memory admission rejects concurrent same-member work and releases slots after errors",async t=>{
    const {scopedCache}=await import("../src/infrastructure/scopedCache.ts");
    const limits=scopedCache({},"astra");
    t.after(()=>limits.close());
    const {promise,resolve}=Promise.withResolvers();
    const first=limits.admitted(["one"],2,()=>promise);
    await assert.rejects(limits.admitted(["one"],2,async()=>assert.fail()),{status:429});
    const second=limits.admitted(["two"],2,()=>promise);
    await assert.rejects(limits.admitted(["three"],2,async()=>assert.fail()),{status:429});
    resolve();
    await Promise.all([first,second]);
    await assert.rejects(limits.admitted(["one"],2,async()=>{throw Error("read failed");}),/read failed/);
    assert.equal(await limits.admitted(["one"],2,async()=>true),true);
});

test("research is opt-in, carries only explicit follow-ups and never accepts an AI-selected research tool",async()=>{
    const q={question:"Analyse BTCUSD on 5m and 1h",mode:"testnet"};
    assert.equal(localIntent(q),"help");
    assert.equal(localIntent({...q,research:true}),"technical");
    assert.equal(localIntent({...q,research:true,previous:"technical",question:"What about ETHUSD?"}),"technical");
    assert.equal(localIntent({...q,research:true,previous:"technical",question:"What about my portfolio?"}),"portfolio");
    assert.equal(ask("Should I sell BTCUSD?"),"blocked");
    assert.equal(ask("Why is my ETHUSD bot losing money?"),"portfolio");
    assert.equal(ask("Compare my strategies"),"portfolio");
    const result=await routeQuestion({question:"cash tied up",useAI:true},"t",
        {TA_ASTRA_AI_TENANTS:"t",TA_ASTRA_AI_PER_HOUR:"1"},async()=>true,{classify:async()=>"technical"});
    assert.equal(result.topic,"help");
});
