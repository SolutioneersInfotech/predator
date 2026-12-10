import {test} from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {deltaSandbox,sandboxAllow} from "../src/brokers/sandbox/delta.ts";
import {deltaTestnetRest} from "../src/brokers/deltaRead.ts";

test("testnet-only sandbox routes and signed immutable bodies",async()=>{
    const fixture="sandbox-fixture-material";
    const now=1_700_000_000_000;
    const client="a".repeat(32);
    const requests=[];
    const adapter=deltaSandbox({key:fixture,secret:fixture,account:"79",generation:1},now+30000,async(url,init)=>{
        requests.push([url.pathname,init.method]);
        assert.equal(url.origin,deltaTestnetRest);
        assert.equal(init.redirect,"error");
        const body=init.body??"";
        assert.equal(init.headers.signature,createHmac("sha256",fixture)
            .update(init.method+init.headers.timestamp+url.pathname+url.search+body).digest("hex"));
        if(init.method!=="DELETE")assert.equal(JSON.parse(body).reduce_only,true);
        return Response.json({success:true,result:{id:23,client_order_id:client,product_id:17,side:"sell",
            size:1,unfilled_size:1,reduce_only:true,order_type:"market_order",state:"open"}});
    },()=>now);
    assert.equal(sandboxAllow(new URL("https://api.india.delta.exchange/v2/orders"),"POST"),false);
    assert.equal(sandboxAllow(new URL(deltaTestnetRest+"/v2/products/17/orders/leverage"),"POST"),false);
    await assert.rejects(adapter.execution.submit({action:"open",product:"17",side:"sell",size:1,limit:null},client),/sandbox_terms/);
    const order=await adapter.execution.submit({action:"close",product:"17",side:"sell",size:1,limit:null},client);
    await adapter.execution.cancel(order);
    assert.deepEqual(requests,[["/v2/orders","POST"],["/v2/orders","DELETE"]]);
});
test("sandbox verifies margin and account identity", async () => {
    const cases = [
        ["isolated", false, 79, 79, null],
        ["cross", false, 79, 79, "sandbox_margin_unqualified"],
        [null, false, 79, 79, "sandbox_margin_unqualified"],
        ["isolated", true, 79, 79, "sandbox_margin_unqualified"],
        ["isolated", null, 79, 79, "sandbox_margin_unqualified"],
        ["isolated", false, 80, 79, "sandbox_account_mismatch"],
        ["isolated", false, 79, 80, "sandbox_account_mismatch"]
    ];

    for (const [mode, topup, prefId, profileId, error] of cases) {
        const now = 1700000000000;

        const adapter = deltaSandbox(
            {
                key: "fixture",
                secret: "fixture",
                account: "79",
                generation: 1
            },
            now + 30000,
            async (url, init) => {
                assert.equal(url.origin, deltaTestnetRest);
                assert.equal(init.method, "GET");

                if (url.pathname === "/v2/users/trading_preferences") {
                    return Response.json({
                        success: true,
                        result: {
                            user_id: prefId,
                            default_auto_topup: topup
                        }
                    });
                }

                assert.equal(url.pathname, "/v2/profile");

                return Response.json({
                    success: true,
                    result: {
                        id: profileId,
                        margin_mode: mode
                    }
                });
            },
            () => now
        );

        if (error) {
            await assert.rejects(adapter.auth(), new RegExp(error));
        } else {
            await adapter.auth();
        }
    }
});

test("profile endpoint remains testnet GET-only", () => {
    const url = new URL(deltaTestnetRest + "/v2/profile");

    assert.equal(sandboxAllow(url, "GET"), true);
    assert.equal(sandboxAllow(url, "POST"), false);
    assert.equal(sandboxAllow(url, "PUT"), false);
    assert.equal(sandboxAllow(url, "DELETE"), false);

    assert.equal(
        sandboxAllow(
            new URL("https://api.india.delta.exchange/v2/profile"),
            "GET"
        ),
        false
    );
});