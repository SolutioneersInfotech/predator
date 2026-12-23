import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {Socket,createServer} from "node:net";
import {admin} from "../db/scripts/admin.mjs";
import {startDemo} from "../src/demo/server.ts";
import {draftTerms,experiment} from "../src/demo/profile.ts";
import {validateContract} from "../src/contracts/validation.ts";

test("loopback authenticated vertical slice commits isolated synthetic replay and supervised PAPER exits",async t=>{
    const raw=Socket.prototype.connect,accessed=new Set(),allowed=new Set(["B11_PORT","B11_OFFLINE_DEMO","B11_UI_DIST","B03_HOST","B03_PORT",
        "B04_PAPER_PASSWORD","B04_BACKTEST_PASSWORD","B09_BACKTEST_PASSWORD","B10_OPERATOR_PASSWORD","B10_FORWARD_PASSWORD"]);
    t.mock.method(Socket.prototype,"connect",function(...args){
        const opt=Array.isArray(args[0])?args[0][0]:args[0];
        assert.equal(typeof opt==="object"?(opt.host??opt.hostname):args[1],"127.0.0.1");
        return raw.apply(this,args);
    });
    const port=await new Promise((resolve,reject)=>{const probe=createServer();probe.once("error",reject);probe.listen(0,"127.0.0.1",()=>{const selected=probe.address().port;probe.close(()=>resolve(selected));});});
    const config={...process.env,B11_PORT:String(port),B11_OFFLINE_DEMO:"1",B11_UI_DIST:undefined};
    const env=new Proxy(config,{get(obj,key){assert.ok(allowed.has(key));accessed.add(key);return obj[key];}});
    let runtime=await startDemo(env);
    const paper=await admin("ta_paper"),back=await admin("ta_backtest");
    t.after(()=>Promise.all([runtime.close(),paper.end(),back.end()]));
    function client() {
        let cookie,csrf;
        return async(path,{method="GET",value,headers={},status=200,schema}={})=>{
            const res=await fetch(runtime.origin+"/api/v1"+path,{method,headers:{
                ...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-CSRF-Token":csrf}:{}),
                ...(method==="POST"?{Origin:runtime.origin,"Content-Type":"application/json"}:{}),...headers},
                ...(method==="POST"?{body:JSON.stringify(value??{})}:{})});
            const payload=await res.json().catch(()=>null);
            assert.equal(res.status,status,path+" "+JSON.stringify(payload?.code??""));
            if(schema) assert.ok(validateContract(schema,payload),path);
            if(path==="/demo/session"&&res.ok){cookie=res.headers.get("set-cookie").split(";")[0];csrf=payload.csrfToken;}
            return payload;
        };
    }
    const api=client(),other=client(),anon=client();
    const first="b1100000-0000-4000-8000-000000000001";
    const second="b1100000-0000-4000-8000-000000000002";
    const base="/modes/PAPER/accounts/"+first;
    const nonce=()=>({"Idempotency-Key":randomUUID()});
    const post=(path,value,headers={},schema,status=200)=>api(path,{method:"POST",value,headers,schema,status});
    await anon("/modes/PAPER/instruments",{status:401});
    await api("/demo/session",{method:"POST",headers:{Origin:"http://unrelated.invalid","X-TradeAstra-Demo":"first"},status:403});
    await api("/demo/session",{method:"POST",headers:{"X-TradeAstra-Demo":"first"},schema:"Session"});
    await other("/demo/session",{method:"POST",headers:{"X-TradeAstra-Demo":"second"},schema:"Session"});
    await other(base+"/portfolio",{status:404});
    await api("/modes/PAPER/accounts/00000000-0000-4000-8000-000000000004/portfolio",{status:404});
    await api("/modes/LIVE/instruments",{status:404});
    await api("/modes/PAPER/instruments",{schema:"InstrumentPage"});
    await api("/modes/PAPER/strategies",{schema:"StrategyPage"});
    await api("/modes/PAPER/strategies/"+experiment.strategyVersionId,{schema:"Strategy"});
    await api(base+"/strategies/"+experiment.strategyVersionId+"/eligibility?specId="+experiment.specId+"&timeframe=1d",{schema:"Eligibility"});
    await post("/backtests",experiment,{...nonce(),"X-CSRF-Token":"bad"},undefined,403);
    const backKey=nonce();
    const [submit,retry]=await Promise.all([post("/backtests",experiment,backKey,"Operation",202),post("/backtests",experiment,backKey,"Operation",202)]);
    const rid=submit.resource.id;
    assert.equal(retry.operationId,submit.operationId);
    await post("/backtests",{...experiment,seed:"2"},backKey,undefined,409);
    assert.equal((await post("/backtests",experiment,backKey,"Operation",202)).operationId,submit.operationId);
    await other("/backtests/"+rid,{status:404});
    await api("/backtests/"+rid,{schema:"Run"});
    await api("/backtests/"+rid+"/result",{status:409});
    const pump="/demo/backtests/"+rid+"/advance";
    await post(pump,{count:20});
    assert.equal((await api("/operations/"+rid,{schema:"Operation"})).state,"running");
    await runtime.close();
    await back.query("update ta.b09_run set lease_until=now()-interval '1 second' where account_id=$1",[rid]);
    runtime=await startDemo(env);
    // Each request has its own wall-clock budget and may process fewer than 64 events.
    const deadline=performance.now()+360_000;
    let previousCursor=0;
    while(performance.now()<deadline){
        const step=await post(pump,{count:64});
        if(step.state==="complete") break;
        assert.ok(step.cursor>previousCursor,"bounded replay advance must make durable progress");
        previousCursor=step.cursor;
    }
    assert.equal((await api("/backtests/"+rid,{schema:"Run"})).state,"complete");
    const result=await api("/backtests/"+rid+"/result",{schema:"RunResult"});
    assert.equal(result.datasetOrigin,"simulated");assert.ok(result.points.length&&result.nextCursor);
    const page=await api("/backtests/"+rid+"/result?limit=1&cursor="+encodeURIComponent(result.nextCursor),{schema:"RunResult"});
    assert.equal(page.points.length,1);
    assert.ok((await api("/backtests/"+rid+"/fills",{schema:"FillPage"})).items.some(fill=>fill.side==="sell"));
    assert.equal((await paper.query("select 1 from ta.account where account_id=$1",[rid])).rowCount,0);

    const draft={...draftTerms,name:"Synthetic Trend Rider"};
    const preview=await post(base+"/bot-previews",draft,{},"Preview");
    assert.equal((await paper.query("select 1 from ta.posting where account_id=$1",[first])).rowCount,0);
    const confirm={previewId:preview.previewId,draftHash:preview.draftHash};
    await post(base+"/bots",confirm,nonce(),undefined,428);
    await post(base+"/bots",confirm,{...nonce(),"If-Match":'"999"'},undefined,412);
    const ck={...nonce(),"If-Match":'"'+preview.accountVersion+'"'};
    const [deployment,duplicate]=await Promise.all([post(base+"/bots",confirm,ck,"Operation",202),post(base+"/bots",confirm,ck,"Operation",202)]);
    assert.equal(duplicate.operationId,deployment.operationId);
    const bot=base+"/bots/"+deployment.resource.id;
    assert.equal((await post(base+"/bots",confirm,ck,"Operation",202)).operationId,deployment.operationId);
    assert.equal((await api(bot,{schema:"Bot"})).desired,"stopped");
    assert.equal((await api(base+"/bots",{schema:"BotPage"})).items.length,1);
    assert.equal((await api("/operations/"+deployment.operationId,{schema:"Operation"})).state,"succeeded");
    await other("/operations/"+deployment.operationId,{status:404});
    await other("/modes/PAPER/accounts/"+second+"/bots",{schema:"BotPage"});
    const lifecycle=async desired=>{
        const state=await api(bot,{schema:"Bot"});
        const headers={...nonce(),"If-Match":'"'+state.revision+'"'};
        const [cmd,retry]=await Promise.all(Array.from({length:2},()=>post(bot+"/lifecycle",{desired},headers,"Operation",202)));
        assert.equal(retry.operationId,cmd.operationId);
        assert.equal((await post(bot+"/lifecycle",{desired},headers,"Operation",202)).operationId,cmd.operationId);
    };
    await lifecycle("running");
    const forward="/demo/paper/"+first+"/advance";
    for(let i=0;i<18;i++){
        const step=await post(forward,{count:32,acknowledgeGaps:true});
        if(step.cursor>=550) break;
    }
    let fills=await api(base+"/fills",{schema:"FillPage"});
    assert.ok(fills.items.some(f=>f.side==="buy"));
    await lifecycle("paused");
    await paper.query("delete from ta.account_grant where account_id=$1",[first]);
    await post(forward,{count:32},undefined,undefined,404);
    await paper.query("insert into ta.account_grant values('00000000-0000-4000-8000-000000000001',$1,'00000000-0000-4000-8000-000000000002')",[first]);
    for(let i=0;i<6;i++) await post(forward,{count:32});
    fills=await api(base+"/fills",{schema:"FillPage"});
    assert.ok(fills.items.some(f=>f.side==="sell"));
    assert.equal((await api(bot,{schema:"Bot"})).desired,"paused");
    const book=await api(base+"/portfolio",{schema:"Portfolio"});
    assert.equal(book.balances[0].reserved.value.amount,"0");
    assert.ok((await api(base+"/risk/reservations",{schema:"ReservationPage"})).items.length);
    await api(base+"/risk/protection",{schema:"Protection"});
    const audit=await api(base+"/audit?limit=8",{schema:"AuditPage"});
    assert.ok(audit.items.length&&audit.nextCursor);
    await api(base+"/fills?cursor="+encodeURIComponent(audit.nextCursor),{status:410});
    await api(base+"/audit?cursor="+encodeURIComponent(audit.nextCursor+"A"),{status:410});
    const next=await api(base+"/audit?limit=8&cursor="+encodeURIComponent(audit.nextCursor),{schema:"AuditPage"});
    assert.notEqual(next.items[0].auditId,audit.items[0].auditId);
    assert.equal((await paper.query("select sum(delta)=0 balanced from ta.posting where account_id=$1",[first])).rows[0].balanced,true);
    assert.equal((await back.query("select 1 from ta.account where account_id=$1",[first])).rowCount,0);
    await post("/session/revoke",{},undefined,undefined,204);
    await api(base+"/portfolio",{status:401});
    await post(forward,{count:1},undefined,undefined,401);
    assert.deepEqual(accessed,allowed);
});
