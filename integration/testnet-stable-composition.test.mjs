import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {fork} from "node:child_process";
import {fileURLToPath} from "node:url";
import {admin} from "../db/scripts/admin.mjs";
import {createPostgresTestnetStore,createTestnetPool} from "../src/testnet/store.ts";
import {createTestnetControlService} from "../src/testnet/service.ts";

const fixturePath=fileURLToPath(new URL("./fixtures/stable-testnet-kernel-process.mjs",import.meta.url));
function childFixture(t,role,version,env){
    const child=fork(fixturePath,[role,version],{env,execArgv:["--import","tsx"],stdio:["ignore","ignore","pipe","ipc"]});
    const queue=[],pending=[];let failure;
    child.stderr.resume();
    child.on("message",m=>pending.length?pending.shift().resolve(m):queue.push(m));
    const exit=new Promise(resolve=>child.once("exit",(code,signal)=>{
        failure=Error("Fixture exited before expected response");
        for(const p of pending.splice(0))p.reject(failure);
        resolve({code,signal});
    }));
    child.on("error",e=>{failure=e;for(const p of pending.splice(0))p.reject(e);});
    t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill("SIGKILL");});
    const next=()=>queue.length?Promise.resolve(queue.shift()):failure?Promise.reject(failure):new Promise((resolve,reject)=>pending.push({resolve,reject}));
    const expect=async kind=>{
        const message=await next();assert.equal(message.kind,kind,JSON.stringify(message));return message;
    };
    return {child,next,expect,exit};
}

test("staged stable composition retains actual PostgreSQL owner lifecycle across representative component revisions",{timeout:90000},async t=>{
    const db=await admin("ta_paper"),store=createPostgresTestnetStore(createTestnetPool(process.env));
    const scope={tenantId:randomUUID(),memberId:randomUUID()},issuer="https://"+randomUUID()+".invalid",subject=randomUUID();
    const venue=String(parseInt(randomUUID().slice(0,8),16)+1),clientId=randomUUID().replaceAll("-",""),botId=randomUUID(),secret=randomUUID();
    const children=[];
    let setup;
    const spawn=(...args)=>{const child=childFixture(t,...args);children.push(child);return child;};
    t.after(async()=>{
        // On failure too, terminate only our isolated subprocesses before
        // changing the disposable scope. Retain the synthetic journal.
        for(const proc of children)if(proc.child.exitCode===null&&proc.child.signalCode===null)proc.child.kill("SIGKILL");
        await Promise.all(children.map(proc=>proc.exit));
        try{
            await db.query(`update ta_testnet.broker_account set state='disconnected',encrypted_credentials=''::bytea,snapshot=null,
                last_verified_at=null,last_error=null where tenant_id=$1 and member_id=$2 and verified_venue_id=$3`,
                [scope.tenantId,scope.memberId,venue]);
        }finally{
            await setup?.close();
            await Promise.all([store.close(),db.end()]);
        }
    });
    await db.query("insert into ta.tenant values($1,'active')",[scope.tenantId]);
    await db.query("insert into ta.member values($1,$2,$3,$4,'active')",[scope.tenantId,scope.memberId,issuer,subject]);
    await db.query(`insert into ta.runtime_binding(issuer,subject,tenant_id,member_id,paper_id,backtest_id,permissions,state)
       values($1,$2,$3,$4,$5,$6,ARRAY['bot.manage','audit.read'],'ready')`,[issuer,subject,scope.tenantId,scope.memberId,randomUUID(),randomUUID()]);
    const reset=()=>db.query("update ta_testnet.request_budget set admissions='{}',blocked_until='-infinity'");
    const scopeEnv={PATH:process.env.PATH,B03_HOST:"127.0.0.1",B03_PORT:process.env.B03_PORT,
        B04_PAPER_PASSWORD:process.env.B04_PAPER_PASSWORD,STABLE_FIXTURE_SCOPE:JSON.stringify(scope)};
    const ownerEnv={...scopeEnv,B10_OPERATOR_PASSWORD:process.env.B10_OPERATOR_PASSWORD,TA_IDENTITY_STORE:"database",
        TA_TESTNET_ARMED:"1",TA_TESTNET_SECRET_KEY:secret,STABLE_FIXTURE_VENUE:venue,STABLE_FIXTURE_CLIENT:clientId};
    // Enrollment fixture uses the same encryption/storage path, all GETs
    // mocked. No actual provider call and no execution order is attempted.
    let setupGets=0;
    setup=createTestnetControlService(ownerEnv,store,async(url,init)=>{
        assert.equal(init.method,"GET");setupGets++;
        const pathname=new URL(url).pathname;
        const result=pathname.endsWith("balances")?[{user_id:venue,asset_symbol:"USD",balance:"100"}]:
          pathname.endsWith("trading_preferences")?{user_id:venue}:pathname.endsWith("products")?
          [{id:"91",symbol:"BTCUSD",contract_type:"perpetual_futures",state:"live",tick_size:"0.5",contract_value:"0.001",settling_asset:{symbol:"USD"}}]:[];
        return Response.json({success:true,result,meta:{after:null}});
    });
    await reset();
    assert.equal((await setup.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()})).state,"connected");
    assert.ok(setupGets>0);
    await store.insertBot({...scope,id:botId,revision:1,state:"running",instrumentId:"91",symbol:"BTCUSD",
        strategyId:"TA-001.futures@1",frame:"5m",positionSize:"1",maxPositionSize:"2",maxDailyLoss:"10",
        stopLossPct:"1",takeProfitPct:"2",leverage:"1",cumulativeLoss:"0",lastSignal:null,lastError:null});
    await store.beginIntent({...scope,clientId,botId,instrumentId:"91",
        terms:{action:"open",product:"91",side:"buy",size:1,limit:null},reservation:"1"});
    const accountBefore=await store.getBroker(scope);
    // Startup prerequisites fail closed with no adapter call or store.
    for(const [v,env] of [["owner-already-lost",ownerEnv],["bad-identity",{...ownerEnv,B04_PAPER_PASSWORD:randomUUID()}],
        ["bad-storage",{...ownerEnv,B10_OPERATOR_PASSWORD:randomUUID()}]]){
        const failed=spawn("owner",v,env),result=await failed.expect("start-rejected");
        assert.equal(result.gets,0);assert.equal(result.writes,0);assert.equal(result.state,"closed");assert.equal(result.disposals,0);
        assert.deepEqual(await failed.exit,{code:0,signal:null});
    }
    // One actual execution lifecycle recovers its durable pending intent
    // exactly once via GET and then continues its original owner cadence.
    await reset();
    const kernel=spawn("owner","v1",ownerEnv),original=kernel.child.pid;
    const started=await kernel.expect("started");assert.equal(started.state,"running");assert.equal(started.pid,original);
    let tick=await kernel.expect("tick");assert.equal(tick.pid,original);assert.equal(tick.ticks,1);assert.equal(tick.writes,0);assert.equal(tick.lookups,1);
    assert.equal((await store.listUnresolvedIntents(botId)).length,0);
    const receipt=async()=> (await db.query(`select i.state,i.venue_order_id,
        (select count(*)::int from ta_testnet.event e where e.client_id=i.client_id and e.kind='observed') as observed
        from ta_testnet.intent i where i.client_id=$1`,[clientId])).rows[0];
    assert.deepEqual(await receipt(),{state:"observed_canceled",venue_order_id:"811",observed:1});
    const initialReceipt=await receipt();
    assert.equal((await store.getBot(scope,botId)).state,"running");
    const component=async version=>{
        const proc=spawn("component",version,scopeEnv),reply=await proc.expect("component");
        assert.equal(reply.version,version);assert.notEqual(reply.pid,original);
        assert.deepEqual(await proc.exit,{code:0,signal:null});return reply;
    };
    assert.equal((await component("v1")).authorized,true);
    await reset();kernel.child.send("step");
    tick=await kernel.expect("tick");assert.equal(tick.pid,original);assert.equal(tick.ticks,2);assert.equal(tick.lookups,1);assert.equal(tick.writes,0);
    assert.equal((await component("v2")).authorized,true);
    await reset();kernel.child.send("step");
    tick=await kernel.expect("tick");assert.equal(tick.pid,original);assert.equal(tick.ticks,3);assert.equal(tick.lookups,1);assert.equal(tick.writes,0);
    assert.deepEqual(await receipt(),initialReceipt);assert.equal(await store.countIntents(botId),1);
    assert.equal((await store.getBroker(scope)).generation,accountBefore.generation);
    // Real directory revocation is re-read rather than inherited from the
    // replaceable component or cached at owner acquisition.
    const beforeRevocation=tick.gets;
    await db.query("update ta.runtime_binding set permissions=ARRAY['audit.read'] where issuer=$1 and subject=$2",[issuer,subject]);
    assert.equal((await component("v2")).authorized,false);
    await reset();kernel.child.send("step");
    tick=await kernel.expect("tick");assert.equal(tick.pid,original);assert.equal(tick.ticks,4);
    assert.equal(tick.gets,beforeRevocation);assert.equal((await store.getBot(scope,botId)).state,"paused");
    await db.query("update ta.runtime_binding set permissions=ARRAY['bot.manage','audit.read'] where issuer=$1 and subject=$2",[issuer,subject]);
    assert.equal((await component("v2")).authorized,true);
    // Re-enabling a grant does not restart the bot. Owner loss while an
    // already admitted ordinary GET is pending waits for that GET to settle
    // and prevents all subsequent adapter admissions, without false revoke.
    await reset();
    kernel.child.send("hold-next");kernel.child.send("step");
    const held=await kernel.expect("read-held");assert.equal(held.pid,original);assert.equal(held.writes,0);
    kernel.child.send("lose");
    await new Promise(resolve=>setTimeout(resolve,30));
    assert.equal(kernel.child.exitCode,null);
    kernel.child.send("release-read");
    const finishedTick=await kernel.expect("tick");assert.equal(finishedTick.gets,held.gets);assert.equal(finishedTick.writes,0);
    const closed=await kernel.expect("closed");assert.equal(closed.pid,original);
    assert.equal(closed.state,"closed");assert.equal(closed.disposals,1);assert.equal(closed.gets,held.gets);assert.equal(closed.writes,0);
    assert.equal(closed.lookups,1);assert.deepEqual(await kernel.exit,{code:0,signal:null});
    assert.deepEqual(await receipt(),initialReceipt);assert.equal(await store.countIntents(botId),1);
    assert.equal((await store.getBot(scope,botId)).state,"paused");
});
