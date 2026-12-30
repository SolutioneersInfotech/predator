import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {listenOnLoopback,loopbackPort} from "./fixtures/loopback.mjs";
import {startDemo} from "../src/demo/server.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";
import {continuousRuntime} from "../src/derivatives/continuous/runtime.ts";
test("continuous dashboard binds PAPER grants, receipts, exact amounts and restart",async t=>{
    const config={...process.env,B11_PORT:await loopbackPort(),B11_OFFLINE_DEMO:"1",B132B_OFFLINE_PAPER:"1"};
    const listen=()=>listenOnLoopback(config.B11_PORT,port=>{
        config.B11_PORT=port;
        return startDemo(config);
    });
    let runtime=await listen();
    t.after(()=>runtime.close());
    const worker=continuousRuntime(config);
    t.after(()=>worker.close());
    function client(){
        let cookie,csrf;
        return async(path,{method="GET",body,status=200,schema,headers={}}={})=>{
            const response=await fetch(runtime.origin+"/api/v1"+path,{method,headers:{
                ...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-CSRF-Token":csrf}:{}),
                ...(method==="POST"?{Origin:runtime.origin,"Content-Type":"application/json"}:{}),...headers},
                ...(method==="POST"?{body:JSON.stringify(body??{})}:{})});
            const value=await response.json().catch(()=>null);
            assert.equal(response.status,status,path+" "+String(value?.code??""));
            if(schema) assert.ok(futuresValid(schema,value),path+" "+schema);
            if(path==="/demo/session"&&response.ok){cookie=response.headers.get("set-cookie").split(";")[0];csrf=value.csrfToken;}
            if(path.startsWith("/continuous")) assert.equal(response.headers.get("cache-control"),"no-store");
            return value;
        };
    }
    const a=client(),b=client(),anonymous=client();
    const nonce=()=>({"Idempotency-Key":randomUUID()});
    const post=(path,body={},options={})=>a(path,{method:"POST",body,...options,headers:{...nonce(),...options.headers}});

    const path="/continuous";
    await anonymous(path,{status:401});
    for(const [call,name] of [[a,"first"],[b,"second"]])
        await call("/demo/session",{method:"POST",headers:{"X-TradeAstra-Demo":name}});
    const board=()=>a(path,{schema:"BotBoard"});
    await a(path,{headers:{"X-CSRF-Token":"stale-tab"},status:403});
    const cat=await board();
    assert.equal(cat.frames.length,6);
    assert.equal(cat.strategies.length,4);
    const input={action:"create",instrument:cat.instruments[0].id,variant:cat.strategies[0].id,
        frame:"5m",scenario:"up",capital:"3200.01"};
    await post(path,input,{headers:{"X-CSRF-Token":"bad"},status:403});
    await post(path,{...input,mode:"LIVE"},{status:422});
    await post(path,{...input,instrument:"external"},{status:422});
    const headers=nonce();
    const {id}=await post(path,input,{headers,schema:"BotReply"});
    assert.equal((await post(path,input,{headers})).id,id);
    await post(path,{...input,capital:"4000"},{headers,status:409});
    const action={action:"start",id,revision:"1"};
    assert.ok(!(await b(path)).items.some(item=>item.id===id));
    await b(path,{method:"POST",body:action,headers:nonce(),status:404});
    await post(path,action);
    await post(path,action,{status:412});
    const scope={tenantId:"00000000-0000-4000-8000-000000000001",accountId:"b1100000-0000-4000-8000-000000000001",memberId:"00000000-0000-4000-8000-000000000002"};
    const pass=async n=>{await new Promise(r=>setTimeout(r,150));assert.equal(await worker.pass(scope,id,n),n);};
    await pass(12);await pass(6);
    const read=async()=> (await board()).items.find(item=>item.id===id);
    const before=await read();
    assert.equal(before.lots,4);
    await runtime.close();runtime=await listen();
    assert.equal((await read()).cursor,18);
    await post(path,{...action,action:"pause",revision:"2"});
    await pass(6);
    const flat=await read();
    assert.equal(flat.equity,"3199.14936436");
    assert.equal(flat.metrics.feesUSD,"0.24024564");
    assert.equal(flat.orders[0].reason,"protection");
    assert.equal(flat.fills.length,4);
    assert.equal(flat.lots,0);
    assert.equal(flat.feed,"fixture complete");
    await post(path,{...action,action:"resume",revision:"3"});
    await post(path,{...action,action:"stop",revision:"4"});
    assert.equal((await read()).state,"stopped");
    const another=await post(path,{...input,instrument:cat.instruments[1].id,scenario:"synthetic"});
    const db=await admin("ta_paper");
    t.after(()=>db.end());
    await db.query("delete from ta.account_grant where account_id=$1",[id]);
    try{
        const visible=await board();
        assert.equal(visible.items.find(x=>x.id===another.id).state,"stopped");
        assert.ok(!visible.items.some(x=>x.id===id));
        await post(path,input,{headers,status:404});
        await post(path,{...action,revision:"5"},{status:404});
    }finally{
        await db.query("insert into ta.account_grant values ($1,$2,$3)",[scope.tenantId,id,scope.memberId]);
    }
});
