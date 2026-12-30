import {test} from "node:test";
import assert from "node:assert/strict";
import {Socket} from "node:net";
import {startDemo} from "../src/demo/server.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";

test("fixture broker connection is authenticated, scoped and cannot request venue execution",async t=>{
    const connect=Socket.prototype.connect;
    t.mock.method(Socket.prototype,"connect",function(...args){
        const opts=Array.isArray(args[0])?args[0][0]:args[0];
        assert.equal(typeof opts==="object"?(opts.host??opts.hostname):args[1],"127.0.0.1");
        return connect.apply(this,args);
    });
    const runtime=await startDemo({...process.env,B11_PORT:"35627",B11_OFFLINE_DEMO:"1",B11_UI_DIST:undefined,B13_BROKER_FIXTURE:"1"});
    t.after(runtime.close);
    function client(){
        let cookie,csrf;
        return async(path,{method="GET",body,headers={},status=200}={})=>{
            const res=await fetch(runtime.origin+"/api/v1"+path,{method,headers:{
                ...(cookie?{Cookie:cookie}:{}),...(csrf?{"X-CSRF-Token":csrf}:{}),
                ...(method==="POST"?{Origin:runtime.origin,"Content-Type":"application/json"}:{}),...headers},
                ...(method==="POST"?{body:JSON.stringify(body??{})}:{})});
            const data=await res.json().catch(()=>null);
            assert.equal(res.status,status,path);
            if(path==="/demo/session"&&res.ok){cookie=res.headers.get("set-cookie").split(";")[0];csrf=data.csrfToken;}
            if(path.startsWith("/integrations"))assert.equal(res.headers.get("cache-control"),"no-store");
            return data;
        };
    }
    const a=client(),b=client(),anonymous=client();
    await anonymous("/integrations",{status:401});
    await a("/demo/session",{method:"POST",headers:{"X-TradeAstra-Demo":"first"}});
    await b("/demo/session",{method:"POST",headers:{"X-TradeAstra-Demo":"second"}});
    const page=await a("/integrations");
    assert.ok(futuresValid("BrokerCatalogue",page));
    const path="/integrations/"+page.items[0].provider;
    const post=(action,body={environment:"india-testnet"},options={})=>a(path+"/"+action,{method:"POST",body,...options});
    assert.equal((await a(path)).state,"disconnected");
    const concurrent=await Promise.all(Array.from({length:8},()=>a(path)));
    assert.ok(concurrent.every(status=>status.state==="disconnected"));
    await a(path+"?environment=india-production",{status:422});
    await post("connect",{environment:"india-production"},{status:422});
    await post("connect",{environment:"india-testnet",credential:"unexpected"},{status:422});
    await post("connect",undefined,{headers:{"X-CSRF-Token":"wrong"},status:403});
    await post("order",undefined,{status:404});
    const ready=await post("connect");
    assert.ok(futuresValid("BrokerStatus",ready));
    assert.equal(ready.projection.balances.length,1);
    assert.equal(ready.source,"fixture");
    assert.equal(ready.projection.terms[0].executionEligible,false);
    assert.equal((await b(path)).projection,null);
    const updated=await post("refresh");
    assert.ok(["connecting","connected"].includes(updated.streamState));
    assert.equal((await post("disconnect")).projection,null);
    await post("refresh",undefined,{status:409});
});
