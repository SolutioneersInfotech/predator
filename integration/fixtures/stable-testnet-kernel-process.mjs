// Disposable subprocess fixture. This IPC is NOT a production entrypoint,
// ownership election, or a broker command/control protocol.
import assert from "node:assert/strict";
import {identityDirectory} from "../../src/runtime/directory.ts";
import {executionScopeAuthority} from "../../src/runtime/executionKernel.ts";
import {createStableTestnetKernel} from "../../src/runtime/stableTestnetKernel.ts";
import {createPostgresTestnetStore,createTestnetPool} from "../../src/testnet/store.ts";

const env=process.env,role=process.argv[2],version=process.argv[3],scope=JSON.parse(env.STABLE_FIXTURE_SCOPE);
const say=message=>process.send?.({...message,pid:process.pid});
if(role==="component"){
    // Representative replaceable revision components have only the
    // existing identity read role, no TESTNET operator or master key.
    assert.ok(!env.B10_OPERATOR_PASSWORD&&!env.TA_TESTNET_SECRET_KEY&&!env.B03_ADMIN_PASSWORD);
    const directory=identityDirectory(env);
    let authorized;
    try{
        if(version==="v1"){
            const rows=await directory.list(undefined,undefined,scope.tenantId,scope.memberId);
            authorized=rows.some(b=>b.state==="ready"&&b.tenantId===scope.tenantId&&b.memberId===scope.memberId&&
                ["bot.manage","audit.read"].every(p=>b.permissions.includes(p)));
        }else if(version==="v2")authorized=await executionScopeAuthority([],directory)(scope);
        else throw Error("invalid fixture revision");
    }finally{await directory.close();}
    process.send({kind:"component",version,authorized,pid:process.pid},()=>process.disconnect());
}else{
    assert.equal(role,"owner");
    const owner=new AbortController(),shutdown=new AbortController(),clientId=env.STABLE_FIXTURE_CLIENT,venue=env.STABLE_FIXTURE_VENUE;
    let clock=Date.now(),ticks=0,gets=0,writes=0,lookups=0,queued=0,wake,holdNext=false,releaseRead,disposals=0;
    const transport=async(url,init)=>{
        if(init.method!=="GET"){writes++;throw Error("Fixture rejects exchange mutation");}
        const pathname=new URL(url).pathname;
        gets++;
        if(holdNext){holdNext=false;say({kind:"read-held",gets,writes});await new Promise(resolve=>releaseRead=resolve);}
        let result;
        if(pathname==="/v2/wallet/balances")result=[{user_id:venue,asset_symbol:"USD",balance:"100"}];
        else if(pathname==="/v2/users/trading_preferences")result={user_id:venue};
        else if(pathname==="/v2/products")result=[{id:"91",symbol:"BTCUSD",contract_type:"perpetual_futures",state:"live",
          tick_size:"0.5",contract_value:"0.001",settling_asset:{symbol:"USD"},mark_price:"95000"}];
        else if(pathname==="/v2/orders/client_order_id/"+clientId){
            lookups++;
            result={id:"811",client_order_id:clientId,product_id:"91",size:"1",unfilled_size:"1",side:"buy",reduce_only:false,state:"canceled"};
        }else if(["/v2/positions/margined","/v2/orders","/v2/fills","/v2/history/candles"].includes(pathname))result=[];
        else throw Error("Unexpected fixture GET");
        return Response.json({success:true,result,meta:{after:null}});
    };
    const wait=async signal=>{
        say({kind:"tick",ticks:++ticks,gets,writes,lookups});
        if(signal.aborted)return;
        if(queued){queued--;return;}
        await new Promise(resolve=>{
            const finish=()=>{wake=undefined;signal.removeEventListener("abort",finish);resolve();};
            wake=finish;signal.addEventListener("abort",finish,{once:true});
        });
    };
    // CI's disposable database contains earlier integration fixtures. Use
    // the real restricted store for every read/write/lock/quota operation,
    // narrowing enumeration ONLY to this fixture's own generated scope.
    const makeStore=e=>{
        const store=createPostgresTestnetStore(createTestnetPool(e));
        return {...store,listAllConnectedScopes:async()=> (await store.listAllConnectedScopes()).filter(s=>
            s.tenantId===scope.tenantId&&s.memberId===scope.memberId),close:async()=>{disposals++;await store.close();}};
    };
    if(version==="owner-already-lost")owner.abort();
    const kernel=createStableTestnetKernel({env,ownerLost:owner.signal,shutdown:shutdown.signal,transport,now:()=>clock,wait,makeStore});
    let closing;
    const finish=()=>{
        if(closing)return closing;
        closing=(async()=>{
            await kernel.close();
            await new Promise(resolve=>process.send({kind:"closed",pid:process.pid,ticks,gets,writes,lookups,disposals,state:kernel.state},resolve));
            if(process.connected)process.disconnect();
        })();
        return closing;
    };
    process.once("disconnect",()=>{owner.abort();void kernel.close().catch(()=>{});});
    process.on("SIGTERM",()=>{owner.abort();void finish().catch(()=>{process.exitCode=1;});});
    process.on("message",message=>{
        if(message==="step"){clock+=80_000;if(wake)wake();else queued++;}
        if(message==="hold-next")holdNext=true;
        if(message==="release-read"){releaseRead?.();releaseRead=undefined;}
        if(message==="lose"){owner.abort();void finish().catch(()=>{process.exitCode=1;});}
    });
    try{await kernel.start();say({kind:"started",state:kernel.state});}
    catch{
        await kernel.close().catch(()=>{});
        await new Promise(resolve=>process.send({kind:"start-rejected",pid:process.pid,gets,writes,disposals,state:kernel.state},resolve));
        if(process.connected)process.disconnect();
    }
}
