import assert from "node:assert/strict";
import {test} from "node:test";
import {createHmac} from "node:crypto";
import {credentialSlot,containmentAttestation,ownerGate} from "../src/brokers/credentials.ts";
import {brokerRegistry} from "../src/brokers/registry.ts";
import {connection} from "../src/brokers/connection.ts";
import {fixtureData,fixturePublic,fixtureFactory,sampleOrder} from "../src/brokers/fixture.ts";
import {deltaHmac,deltaTestnetRest,deltaTestnetSocket,openDeltaReadBroker,testnetTransport} from "../src/brokers/deltaRead.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";

const secret="shape-only-test-fixture-".repeat(2);
const credential={key:secret,secret,account:"79",generation:1};
const now=1_700_000_000_000;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const scope={tenantId:"fixture",memberId:"owner",accountId:"account"};
const signed=(url,header)=>header.signature===createHmac("sha256",secret)
    .update("GET"+header.timestamp+url.pathname+url.search).digest("hex");

function exchange(options={}){
    const requests=[],sockets=[];
    const transport={
        now:()=>now,
        async request(url,init){
            requests.push([url,init]);
            assert.equal(url.origin,deltaTestnetRest);
            assert.equal(init.method,"GET");
            assert.equal(init.redirect,"error");
            assert.equal(init.body,undefined);
            if(url.pathname==="/v2/products/17")assert.equal(init.headers["api-key"],undefined);
            else assert.ok(signed(url,init.headers));
            const result=Object.hasOwn(options.overrides??{},url.pathname)?options.overrides[url.pathname]:fixtureData[url.pathname];
            return options.reply?.(url,init)??Response.json(result===undefined?{success:false}:{success:true,result});
        },
        socket(url,callbacks){
            assert.equal(url,deltaTestnetSocket);
            const mock={callbacks,frames:[],closed:false};
            sockets.push(mock);
            return {close(){mock.closed=true;},send(text){mock.frames.push(JSON.parse(text));}};
        }
    };
    const rest=openDeltaReadBroker(credential,fixturePublic(),transport,options.diagnose);
    return {rest,requests,sockets};
}

test("fixed testnet registry and transport reject production, writes and secrets in public reads",async t=>{
    const registry=brokerRegistry([fixtureFactory]);
    assert.throws(()=>registry.resolve("delta-india","india-production"),/denied/);
    const net=testnetTransport(Date.now()+1000,new AbortController().signal);
    assert.throws(()=>net.request(new URL("https://api.india.delta.exchange/v2/orders"),{method:"GET",redirect:"error"}),/denied/);
    assert.throws(()=>net.request(new URL(deltaTestnetRest+"/v2/orders"),{method:"POST",redirect:"error"}),/denied/);
    assert.throws(()=>net.request(new URL(deltaTestnetRest+"/v2/orders/anything"),{method:"GET",redirect:"error"}),/denied/);
    const broker=exchange();
    t.after(broker.rest.close);
    const snapshot=await broker.rest.snapshot();
    assert.ok(futuresValid("BrokerSnapshot",snapshot));
    assert.equal(snapshot.positions[0].size,"-1");
    assert.equal(snapshot.terms[0].observedLeverage,"5");
    assert.equal(snapshot.terms[0].lot,null);
    assert.equal(snapshot.terms[0].executionEligible,false);
    const material=JSON.stringify(snapshot);
    assert.ok(!material.includes(secret)&&!material.includes("user_id"));
});
test("a skew retry signs the exact query, accepts only bounded server time and never echoes raw errors",async t=>{
    assert.equal(deltaHmac("key","1700000000","/v2/orders","?product_id=1&state=open"),
        "2d2e76ec02dd9e72abb9f079c7b8a366fc5d6da89dd6fd7044a54354e4fba6c7");
    let expired=true;
    const ex=exchange({reply(url){
        if(url.pathname!=="/v2/users/trading_preferences"||!expired)return;
        expired=false;
        return Response.json({success:false,error:"SignatureExpired",message:secret},{status:401,
            headers:{date:new Date(now+12000).toUTCString()}});
    }});
    t.after(ex.rest.close);
    await ex.rest.snapshot();
    assert.equal(ex.requests[0][1].headers.timestamp,"1700000000");
    assert.equal(ex.requests[1][1].headers.timestamp,"1700000012");
    const wrong=exchange({overrides:{"/v2/users/trading_preferences":{user_id:80}}});
    t.after(wrong.rest.close);
    await assert.rejects(wrong.rest.snapshot(),{message:"broker_account_mismatch"});
    assert.equal(wrong.requests.length,1);
});
test("owner evidence is required and replacing or revoking a slot fences previous leases",async()=>{
    await assert.rejects(ownerGate({}),/containment_unverified/);
    const proof={environment:"india-testnet",issuerRevoked:true,exposedWorkersDisabled:true,liveEgressDenied:true,
        freshReadOnlyKey:true,reference:"operator-check",verifiedAt:new Date(now-1000).toISOString()};
    assert.equal(containmentAttestation(proof,now),now-1000+86400000);
    assert.throws(()=>containmentAttestation({...proof,issuerRevoked:false},now),/containment_unverified/);
    assert.throws(()=>containmentAttestation(proof,now+86400000),/containment_unverified/);
    const slot=credentialSlot();slot.replace(credential);
    const first=slot.take();
    slot.replace({...credential,generation:2});
    assert.equal(first.signal.aborted,true);
    assert.throws(()=>slot.replace(credential),/regressed/);
    const second=slot.take();slot.revoke();
    assert.equal(second.signal.aborted,true);
    assert.throws(()=>slot.take(),/unavailable/);
});

test("private socket authenticates before subscriptions, gaps reconnect and old generations cannot publish",async t=>{
    const {rest,sockets}=exchange();
    t.after(rest.close);
    assert.throws(()=>rest.stream(()=>{}),/identity_unverified/);
    await rest.snapshot();
    const events=[],close=rest.stream(e=>events.push(e));
    t.after(close);
    const first=sockets[0];
    first.callbacks.open();
    assert.deepEqual(first.frames[0],{type:"key-auth",payload:{"api-key":secret,timestamp:1700000000,
        signature:deltaHmac(secret,"1700000000","/live")}});
    assert.equal(first.frames.length,1);
    first.callbacks.message(JSON.stringify({type:"key-auth",success:true}));
    assert.equal(first.frames.at(-1).type,"subscribe");
    first.callbacks.message(JSON.stringify({...sampleOrder,type:"orders",action:"update",symbol:"BTCUSD",seq_id:10}));
    first.callbacks.message(JSON.stringify({...sampleOrder,type:"orders",action:"update",symbol:"BTCUSD",seq_id:10}));
    assert.equal(events.length,2);
    first.callbacks.message(JSON.stringify({...sampleOrder,type:"orders",action:"update",symbol:"BTCUSD",seq_id:12}));
    assert.equal(events.at(-1).kind,"gap");
    assert.equal(first.closed,true);
    await sleep(300);
    assert.ok(sockets.length>=2);
    first.callbacks.message(JSON.stringify({...sampleOrder,type:"orders",symbol:"BTCUSD",seq_id:13}));
    assert.equal(events.length,3);
});

test("reconciliation retains UNKNOWN when an order disappears and ignores account data after disconnect",async t=>{
    const options={overrides:{}},ex=exchange(options);
    let projectedAt=now;
    const managed=connection({capability:fixtureFactory.capability,open:async()=>ex.rest},scope,"fixture",()=>projectedAt);
    t.after(managed.close);
    assert.equal((await managed.connect()).state,"ready");
    projectedAt+=30001;
    assert.equal(managed.status().state,"stale");
    projectedAt=now;
    options.overrides["/v2/orders"]=[];
    const snapshot=await managed.refresh();
    assert.equal(snapshot.state,"unknown");
    assert.deepEqual(snapshot.projection.unknownOrderIds,["932"]);
    options.overrides["/v2/orders/932"]={...sampleOrder,state:"cancelled"};
    assert.equal((await managed.refresh()).state,"ready");
    const sock=ex.sockets[0];
    sock.callbacks.open();
    sock.callbacks.message(JSON.stringify({type:"key-auth",success:true}));
    sock.callbacks.message(JSON.stringify({type:"margins",asset_symbol:"USD",balance:"900"}));
    assert.equal(managed.status().state,"unknown");
    sock.callbacks.message(JSON.stringify({...sampleOrder,id:944,type:"orders",action:"create",symbol:"BTCUSD",seq_id:1}));
    const missing=await managed.refresh();
    assert.deepEqual(missing.projection.unknownOrderIds,["944"]);
    assert.equal(missing.streamState,"connected");
    sock.callbacks.gap();
    assert.equal(managed.status().streamState,"gap");
    managed.close();
    assert.equal(managed.status().projection,null);
});


test("rate limiting is bounded and never retries a throttled upstream request",async t=>{
    const ex=exchange({reply(){
        return Response.json({error:"rate_limit",detail:secret},{status:429,headers:{"X-Rate-Limit-Reset":"10000"}});
    }});
    t.after(ex.rest.close);
    await assert.rejects(ex.rest.snapshot(),{message:"broker_throttled"});
    await assert.rejects(ex.rest.snapshot(),{message:"broker_throttled"});
    assert.equal(ex.requests.length,1);
});

test("snapshot diagnostics expose only allowlisted metadata and validated progress",async()=>{
    for(const [body,status,reason,code] of [
        [{error:"UnauthorizedApiAccess"},403,"permission_denied","UnauthorizedApiAccess"],
        [{error:{code:"Signature Mismatch",context:secret}},401,"signature_mismatch","Signature Mismatch"],
        [{error:"SignatureExpired"},401,"clock_skew","SignatureExpired"],
        [{error:{code:secret}},403,"permission_denied",null],
        [{success:true,result:{secret}},200,"response_schema_failure",null],
        [{success:true,result:[{product_id:17,size:"invalid"}]},200,"response_schema_failure",null],
    ]){
        const events=[];
        const ex=exchange({diagnose:event=>events.push(event),reply:url=>
            url.pathname==="/v2/positions/margined"?Response.json(body,{status}):undefined});
        const session=connection({...fixtureFactory,open:async()=>ex.rest},scope,"fixture");
        await assert.rejects(session.connect(),/broker_snapshot_unavailable/);
        assert.deepEqual(events,[{stage:"positions",endpoint:"/v2/positions/margined",httpStatus:status,
            deltaCode:code,reason,completed:["identity","wallet"]}]);
        assert.equal(ex.requests.length,3);
        assert.equal(session.status().projection,null);
    }
});

test("snapshot diagnostics distinguish account mismatch from external cancellation",async()=>{
    const events=[];
    const ex=exchange({diagnose:event=>events.push(event),
        overrides:{"/v2/users/trading_preferences":{user_id:80}}});
    await assert.rejects(ex.rest.snapshot(),/broker_account_mismatch/);
    await assert.rejects(ex.rest.snapshot(AbortSignal.abort()),/abort/i);
    assert.deepEqual(events.map(({reason,httpStatus,completed})=>[reason,httpStatus,completed]),
        [["account_mismatch",200,[]],["aborted",null,[]]]);
    assert.equal(ex.requests.length,1);
});

test("snapshot diagnostics distinguish request timeout from malformed data",async t=>{
    const timeout=AbortSignal.timeout;
    t.mock.method(AbortSignal,"timeout",ms=>ms===4500?
        AbortSignal.abort(new DOMException("fixture timeout","TimeoutError")):timeout(ms));
    const events=[];
    const ex=exchange({diagnose:event=>events.push(event),reply:(_url,init)=>init.signal.throwIfAborted()});
    await assert.rejects(ex.rest.snapshot(),/broker_transport_unavailable/);
    assert.equal(events[0].reason,"timeout");
    assert.equal(events[0].httpStatus,null);
});
