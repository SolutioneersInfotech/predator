import {deltaTestnetProfile,openDeltaReadBroker} from "./deltaRead.js";
import type {MarketDataProvider} from "../marketData/public/provider.js";

// Shape-only fixtures from the official v2 schemas. IDs and all account values
// are invented. The transport has no network dependency.
export function fixtureProduct(){
    return {id:17,symbol:"BTCUSD",contract_type:"perpetual_futures",notional_type:"vanilla",is_quanto:false,is_inverse:false,
        tick_size:"0.5",contract_value:"0.001",lot_size:null,contract_unit_currency:"BTC",settling_asset:{symbol:"USD"},
        initial_margin:"0.5",maintenance_margin:"0.25",default_leverage:"200",funding_method:"mark_price",
        product_specs:{rate_exchange_interval:28800}};
}
export const sampleOrder={id:932,product_id:17,side:"buy",size:2,unfilled_size:1,limit_price:"100",state:"open"};
export const fixtureData:Readonly<Record<string,unknown>>=Object.freeze({
    "/v2/wallet/balances":[{asset_symbol:"USD",balance:"800.25",available_balance:"780.25",blocked_margin:"20"}],
    "/v2/positions/margined":[{product_id:17,size:-1,entry_price:"99",margin:"15",liquidation_price:null}],
    "/v2/orders":[sampleOrder],
    "/v2/fills":[{id:41,order_id:932,product_id:17,side:"buy",size:1,price:"100",commission:"0.01"}],
    "/v2/users/trading_preferences":{user_id:79,default_auto_topup:false,margin_mode:"isolated"},
    "/v2/products/17":fixtureProduct(),
    "/v2/products/17/orders/leverage":{leverage:5},
});
export const fixturePublic=():MarketDataProvider=>({
    provider:"delta-india",environment:"india-testnet",async discover(){return [];},
    resolve(){throw Error("fixture_public_unavailable");},async history(){throw Error("fixture_public_unavailable");},
    quotes(){throw Error("fixture_public_unavailable");},closedBars(){throw Error("fixture_public_unavailable");},close(){}
});
export const fixtureFactory={
    capability:deltaTestnetProfile,
    async open(){
        const derived="offline-recorded-fixture-".repeat(2);
        return openDeltaReadBroker({key:derived,secret:derived,account:"79",generation:1},fixturePublic(),{
            now:Date.now,
            async request(url){
                const result=fixtureData[url.pathname];
                return Response.json(result===undefined?{success:false}:{success:true,result});
            },
            socket(_url,events){
                let active=true;
                queueMicrotask(()=>active&&events.open());
                return {
                    send(text){if(active&&JSON.parse(text).type==="key-auth") queueMicrotask(()=>{
                        if(active)events.message('{"type":"key-auth","success":true,"status_code":200,"status":"authenticated"}');
                    });},
                    close(){active=false;}
                };
            }
        });
    }
};
