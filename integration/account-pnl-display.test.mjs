import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createTestnetService} from "../src/testnet/service.ts";
import {createPostgresTestnetStore,createTestnetPool} from "../src/testnet/store.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";

test("P&L read-only internal provenance survives real JSONB roundtrip and rejects tampering, no extra GETs",async t=>{
 const store=createPostgresTestnetStore(createTestnetPool(process.env));const env={...process.env,TA_TESTNET_ARMED:"0",TA_TESTNET_SECRET_KEY:randomUUID()};
 const scope={tenantId:randomUUID(),memberId:randomUUID()},owner=String(100000000+Math.floor(Math.random()*800000000));
 const product={id:"27",symbol:"BTCUSD",contract_type:"perpetual_futures",state:"live",tick_size:"0.5",contract_value:"0.001",notional_type:"vanilla",
  underlying_asset:{symbol:"BTC"},quoting_asset:{symbol:"USD"},settling_asset:{symbol:"USD"},contract_unit_currency:"BTC"};
 let positions=[{product_id:"27",product_symbol:"BTCUSD",user_id:owner,size:"2",entry_price:"100",mark_price:"125",realized_pnl:"0.000000000000000001"}];
 const calls=[];let clock=Date.now();
 const transport=async(url,init)=>{assert.equal(init.method,"GET");const path=new URL(url).pathname;calls.push(path);
  if(path==="/v2/users/trading_preferences")return Response.json({success:true,result:{user_id:owner}});
  if(path==="/v2/wallet/balances")return Response.json({success:true,result:[{user_id:owner,asset_symbol:"USD",balance:"100",available_balance:"100"}]});
  if(path==="/v2/products")return Response.json({success:true,result:[product],meta:{after:null}});
  if(path==="/v2/positions/margined")return Response.json({success:true,result:positions});
  if(path==="/v2/orders"||path==="/v2/fills")return Response.json({success:true,result:[],meta:{after:null}});
  assert.fail("unexpected mock GET "+path);
 };
 // Transport is a local mock; isolate fixture admission from the shared
 // request-budget table used by independent subsequent integration cases.
 const service=createTestnetService(env,{...store,admitRequest:async()=>true},transport,()=>clock);
 t.after(async()=>{service.close();await store.close();});
 await service.enroll(scope,{apiKey:randomUUID(),apiSecret:randomUUID()});
 const before=calls.length,p=await service.performance(scope,true),status=await service.getStatus(scope,true);
 assert.ok(futuresValid("TestnetPerformance",p));assert.ok(futuresValid("TestnetBrokerStatus",status));
 assert.deepEqual(p.accountPnlEvidence,{revision:"verified-account-pnl.1",observedAt:p.observedAt});
 assert.equal(p.account.byCurrency[0].realizedOpen.value,"0.000000000000000001");assert.equal(status.pnl.unrealized,"0.05");assert.equal(status.sync,undefined);
 assert.equal(p.historicalRealized.value,null);assert.equal(calls.length,before);
 const persisted=await store.getBroker(scope);assert.equal(persisted.snapshot.sync.accountPnlProof.revision,"verified-account-pnl.1");
 const old=structuredClone(persisted);delete old.snapshot.sync.accountPnlProof;assert.equal(await store.refreshBroker(old),true);
 assert.equal((await service.performance(scope,true)).accountPnlEvidence,undefined);assert.equal((await service.performance(scope)).account.state,"unavailable");assert.equal((await service.getStatus(scope)).pnl.unrealized,null);assert.equal(calls.length,before);
 assert.equal(await store.refreshBroker(persisted),true);
 const tampered=structuredClone(persisted);tampered.snapshot.sync.accountPnlProof.account.byCurrency[0].unrealized.value="999";
 assert.equal(await store.refreshBroker(tampered),true);assert.equal((await service.performance(scope)).account.state,"unavailable");
 assert.equal((await service.getStatus(scope)).pnl.unrealized,null);assert.equal(calls.length,before);
 assert.equal(await store.refreshBroker(persisted),true);
 positions=[{...positions[0],user_id:"999"}];clock+=3000;
 await service.refresh(scope,true);assert.equal(calls.length-before,4);
 const bad=await service.performance(scope,true);assert.deepEqual(bad.accountPnlEvidence,{revision:"verified-account-pnl.1",observedAt:bad.observedAt});assert.equal(bad.account.state,"unverified_currency");assert.deepEqual(bad.account.byCurrency,[]);
 assert.equal((await service.getStatus(scope)).pnl.unrealized,null);assert.equal(calls.length-before,4);
});
