import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Socket } from "node:net";
import { admin } from "../db/scripts/admin.mjs";
import { startDemo } from "../src/demo/server.ts";
import { createFuturesRunner } from "../src/derivatives/futuresRunner.ts";
import { createFuturesStore } from "../src/derivatives/store.ts";
import { futuresValid } from "../src/derivatives/api/validation.ts";

test("authenticated synthetic futures API progresses durable BACKTEST and paused PAPER through PostgreSQL",async t=>{
    const connect=Socket.prototype.connect;
    t.mock.method(Socket.prototype,"connect",function(...args) {
        const opts=Array.isArray(args[0])?args[0][0]:args[0];
        assert.equal(typeof opts==="object"?(opts.host??opts.hostname):args[1],"127.0.0.1");
        return connect.apply(this,args);
    });
    const config={...process.env,B11_PORT:"35622",B11_OFFLINE_DEMO:"1",B12_FUTURES_API:"1",B11_UI_DIST:undefined};
    const db=await admin("ta_paper"), bt=await admin("ta_backtest");
    let runtime=await startDemo(config);
    t.after(async()=>{
        await db.query(`insert into ta.account_grant values
          ('00000000-0000-4000-8000-000000000001','b1100000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002'),
          ('00000000-0000-4000-8000-000000000005','b1100000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000006')
          on conflict do nothing`);
        await Promise.all([runtime.close(),db.end(),bt.end()]);
    });
    await db.query(`insert into ta.futures_api_metadata_grant
      values('00000000-0000-4000-8000-000000000001','b1100000-0000-4000-8000-000000000001',now()+interval '1 hour')`);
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
            if(path.startsWith("/futures")) assert.equal(response.headers.get("cache-control"),"no-store");
            return value;
        };
    }
    const a=client(),b=client(),anonymous=client();
    const nonce=()=>({"Idempotency-Key":randomUUID()});
    const post=(path,body={},options={})=>a(path,{method:"POST",body,...options,headers:{...nonce(),...options.headers}});
    await anonymous("/futures/PAPER/catalogue",{status:401});
    await a("/demo/session",{method:"POST",headers:{"X-TradeAstra-Demo":"first"}});
    await b("/demo/session",{method:"POST",headers:{"X-TradeAstra-Demo":"second"}});
    const cat=await a("/futures/PAPER/catalogue",{schema:"Catalogue"});
    assert.equal(cat.contracts.length,8);
    assert.deepEqual((await a("/futures/PAPER/scenarios",{schema:"ScenarioPage"})).items.map(x=>x.id),["up","down"]);
    await anonymous("/futures/PAPER/scenarios",{status:401});
    assert.deepEqual(cat.contracts.find(x=>x.contractId==="synthetic.wti.1").strategies.map(x=>x.version),["TA-002.futures@1"]);
    assert.equal(cat.contracts.find(x=>x.contractId==="synthetic.sp500.1").strategies[2].directions.includes("short"),false);
    assert.equal((await a("/futures/PAPER/market-data",{schema:"Metadata"})).items.length,1);
    assert.equal((await b("/futures/PAPER/market-data",{schema:"Metadata"})).items.length,0);
    assert.equal((await a("/futures/paper/portfolio",{schema:"Portfolio"})).state,"empty");
    assert.equal((await a("/futures/PAPER/resources",{schema:"Resources"})).items.length,0);
    await a("/futures/LIVE/catalogue",{status:404});
    const choice={contractId:"synthetic.gold.1",strategy:"TA-002.futures@1",scenario:"up"};
    await post("/futures/backtests",{...choice,events:[{}]},{status:422});
    await post("/futures/backtests",choice,{headers:{"X-CSRF-Token":"invalid"},status:403});
    await post("/futures/backtests",choice,{headers:{Origin:"http://unrelated.invalid"},status:403});
    const k=nonce();
    const [submitted,duplicate]=await Promise.all([post("/futures/backtests",choice,{headers:k,status:202,schema:"Receipt"}),
        post("/futures/backtests",choice,{headers:k,status:202,schema:"Receipt"})]);
    assert.equal(duplicate.id,submitted.id);
    await post("/futures/backtests",{...choice,scenario:"down"},{headers:k,status:409});
    const base="/futures/BACKTEST/resources/"+submitted.id;
    await b(base,{status:404});
    await a("/futures/PAPER/resources/"+submitted.id,{status:404});
    await a("/futures/backtests/"+submitted.id+"/result",{status:409});
    await post(base+"/advance",{fromCursor:0,count:17},{status:422});
    await post(base+"/advance",{fromCursor:0,count:1,observations:[{}]},{status:422});
    const step=(path,fromCursor,count=16,headers={})=>post(path+"/advance",{fromCursor,count},{schema:"Status",headers});
    const ak=nonce();
    let run=await step(base,0,16,ak);
    await runtime.close();
    runtime=await startDemo(config);
    assert.equal((await step(base,0,16,ak)).cursor,run.cursor);
    for(let i=0;i<15&&run.state!=="complete";i++) run=await step(base,run.cursor);
    assert.equal(run.state,"complete");
    const curve=await a("/futures/backtests/"+submitted.id+"/result?limit=2",{schema:"Result"});
    assert.equal(curve.points.length,2);
    assert.ok(curve.nextCursor);
    assert.equal(curve.portfolio.projection.signedLots,0);
    const fills=await a(base+"/fills?limit=1",{schema:"FillPage"});
    assert.equal(fills.items[0].side,"buy");
    assert.ok(fills.nextCursor);
    const another=await a(base+"/fills?limit=2&cursor="+encodeURIComponent(fills.nextCursor),{schema:"FillPage"});
    assert.ok(another.items.every(f=>f.id!==fills.items[0].id));
    assert.ok((await a(base+"/audit",{schema:"AuditPage"})).items.length>0);
    assert.equal((await db.query("select 1 from ta.account where account_id=$1",[submitted.id])).rowCount,0);
    const cancel=await post("/futures/backtests",{...choice,scenario:"down"},{status:202,schema:"Receipt"});
    const cb="/futures/BACKTEST/resources/"+cancel.id;
    let short=await step(cb,0);
    while(short.cursor<92) short=await step(cb,short.cursor,Math.min(16,92-short.cursor));
    assert.equal((await a(cb+"/portfolio",{schema:"Portfolio"})).projection.reservedUSD==="0",false);
    const cancelKey=nonce();
    const done=await post("/futures/backtests/"+cancel.id+"/cancel",{},{headers:cancelKey,schema:"Status"});
    assert.equal(done.state,"canceled");
    assert.equal((await post("/futures/backtests/"+cancel.id+"/cancel",{},{headers:cancelKey,schema:"Status"})).cursor,done.cursor);
    assert.equal((await a(cb+"/portfolio",{schema:"Portfolio"})).projection.reservedUSD,"0");

    const paperChoice={contractId:"synthetic.crypto.1",strategy:"TA-001.futures@1",scenario:"up"};
    const stale=await post("/futures/paper/previews",paperChoice,{schema:"Preview"});
    assert.equal((await db.query(`select count(*)::int n from ta.futures_api_state s
        where not exists(select 1 from ta.continuous_paper c
            where (c.tenant_id,c.account_id)=(s.tenant_id,s.account_id))`)).rows[0].n,0);
    await post("/futures/paper/bots",{previewId:stale.previewId},{headers:{"If-Match":'"999"'},status:412});
    const pk=nonce(), headers={...pk,"If-Match":'"'+stale.revision+'"'};
    const paper=await post("/futures/paper/bots",{previewId:stale.previewId},{headers,status:202,schema:"Receipt"});
    assert.equal((await post("/futures/paper/bots",{previewId:stale.previewId},{headers,status:202,schema:"Receipt"})).id,paper.id);
    await post("/futures/paper/bots",{previewId:stale.previewId},{headers:{"If-Match":'"'+stale.revision+'"'},status:412});
    const pb="/futures/PAPER/resources/"+paper.id;
    await post(pb+"/advance",{fromCursor:0,count:1},{status:409});
    const control="/futures/paper/bots/"+paper.id+"/lifecycle";
    await post(control,{action:"start"},{headers:{"If-Match":'"1"'},schema:"Receipt"});
    let p=await a(pb,{schema:"Status"});
    while(p.cursor<94) p=await step(pb,p.cursor,Math.min(16,94-p.cursor));
    const open=await a(pb+"/portfolio",{schema:"Portfolio"});
    assert.ok(open.projection.signedLots>0&&open.protection);
    await post(control,{action:"pause"},{headers:{"If-Match":'"'+p.revision+'"'},schema:"Receipt"});
    p=await step(pb,p.cursor);
    const stopped=await a(pb+"/portfolio",{schema:"Portfolio"});
    assert.equal(p.state,"paused");
    assert.equal(stopped.projection.signedLots,0);
    assert.ok(Number(stopped.projection.fundingUSD)<0);
    assert.equal(stopped.projection.collateralUSD,"0");
    assert.ok((await a(pb+"/fills",{schema:"FillPage"})).items.some(fill=>fill.side==="sell"));
    // A different scoped wallet deliberately pauses while an opening remainder is still working.
    const postOther=(path,body,options={})=>b(path,{method:"POST",body,...options,headers:{...nonce(),...options.headers}});
    const range={contractId:"synthetic.silver.1",strategy:"TA-004.futures@1",scenario:"down"};
    const pv=await postOther("/futures/paper/previews",range,{schema:"Preview"});
    const secondPaper=await postOther("/futures/paper/bots",{previewId:pv.previewId},
        {headers:{"If-Match":'"'+pv.revision+'"'},status:202,schema:"Receipt"});
    const secondPath="/futures/PAPER/resources/"+secondPaper.id;
    const secondControl="/futures/paper/bots/"+secondPaper.id+"/lifecycle";
    await postOther(secondControl,{action:"start"},{headers:{"If-Match":'"1"'},schema:"Receipt"});
    let st=await b(secondPath,{schema:"Status"});
    while(st.cursor<93) st=await postOther(secondPath+"/advance",{fromCursor:st.cursor,count:Math.min(16,93-st.cursor)},{schema:"Status"});
    const partial=await b(secondPath+"/portfolio",{schema:"Portfolio"});
    assert.equal(Math.abs(partial.projection.signedLots),1);
    assert.notEqual(partial.projection.reservedUSD,"0");
    await postOther(secondControl,{action:"pause"},{headers:{"If-Match":'"2"'},schema:"Receipt"});
    await postOther(secondControl,{action:"resume"},{headers:{"If-Match":'"3"'},schema:"Receipt"});
    await postOther(secondPath+"/advance",{fromCursor:st.cursor,count:1},{schema:"Status"});
    const afterResume=await b(secondPath+"/portfolio",{schema:"Portfolio"});
    assert.equal(afterResume.projection.signedLots,partial.projection.signedLots);
    assert.equal(afterResume.projection.reservedUSD,"0");
    await postOther(secondControl,{action:"stop"},{headers:{"If-Match":'"4"'},schema:"Receipt"});

    // The worker still loses authority when its parent grant is revoked, even if its child grant remains.
    const worker=createFuturesStore("PAPER",config);
    t.after(worker.close);
    const actor={tenantId:"00000000-0000-4000-8000-000000000005",memberId:"00000000-0000-4000-8000-000000000006",
        accountId:"b1100000-0000-4000-8000-000000000002"};
    const plan=await worker.api(actor,"plan",null,{id:secondPaper.id});
    await db.query("delete from ta.account_grant where account_id=$1",[actor.accountId]);
    const isolated=createFuturesRunner("PAPER",config,undefined,worker);
    await assert.rejects(isolated.consume({...actor,accountId:secondPaper.id},plan.events[plan.cursor],plan.cursor),{code:"42501"});

    await db.query("delete from ta.account_grant where account_id='b1100000-0000-4000-8000-000000000001'");
    await a(pb,{status:404});
});
