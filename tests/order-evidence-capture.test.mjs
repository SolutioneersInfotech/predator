import test from "node:test";
import assert from "node:assert/strict";
import {captureOpenOrders,captureReconciliation,recoverOpenOrders,recoverReconciliation,completeProductFillIdentities} from "../src/testnet/orderEvidenceCapture.ts";

const scope={tenantId:"11111111-1111-4111-8111-111111111111",memberId:"22222222-2222-4222-8222-222222222222",venueUserId:"42",generation:"9"};
const identity={...scope,botId:"33333333-3333-4333-8333-333333333333",product:"84",clientId:"a".repeat(32)};
const now=Date.parse("2026-01-02T00:00:10Z"),stamp=new Date(now).toISOString(),projection={positions:[],orders:[],fills:[]};
const order={id:"123",client_order_id:identity.clientId,product_id:"84",user_id:"42",size:"10",unfilled_size:"6",side:"buy",reduce_only:false,state:"open",order_type:"market_order",unexpectedSecret:"never-store"};
const fill={id:"aabbccdd-1111-4111-8111-112233445566",order_id:"123",product_id:"84",user_id:"42",size:"4",price:"1.000000000000000001",side:"buy",created_at:"2026-01-02T00:00:05Z",
 product:{id:"84",settling_asset:{symbol:"USD"},other:"never-store"},meta_data:{ip:"never-store"}};
const open=()=>captureOpenOrders(scope,{started:now-3000,ended:now},stamp,[order],projection);
const reconcile=()=>captureReconciliation(identity,{started:now-6000,ended:now-4000},order,[fill]);
test("minimal optional captures bind exact scope, projected observation and independent fetched fill digest",()=>{
 const o=open(),r=reconcile();assert.ok(o&&r);assert.doesNotMatch(JSON.stringify([o,r]),/never-store|meta_data/);
 assert.deepEqual(recoverOpenOrders(o,scope,stamp,projection,now),o);
 const proof=recoverReconciliation(r,identity,[fill],o,now);
 assert.ok(proof);assert.equal(proof.venueFills[0].id,fill.id);assert.doesNotMatch(JSON.stringify(proof),/never-store/);
 assert.equal(recoverReconciliation({...r,fillCount:2},identity,[fill],o,now),undefined);
 assert.equal(recoverReconciliation(r,identity,[{...fill,size:"5"}],o,now),undefined);
 assert.equal(recoverReconciliation(r,identity,[],o,now),undefined);
 assert.equal(recoverReconciliation(r,{...identity,botId:scope.tenantId},[fill],o,now),undefined);
 assert.equal(recoverOpenOrders(o,{...scope,generation:"10"},stamp,projection,now),undefined);
 assert.equal(recoverOpenOrders(o,scope,stamp,{...projection,fills:[{}]},now),undefined);
 assert.equal(recoverOpenOrders(o,scope,stamp,projection,now+15000),undefined);
 assert.equal(recoverReconciliation(captureReconciliation(identity,{started:now-2000,ended:now-1000},order,[fill]),identity,[fill],o,now),undefined);
});
test("invalid explicit optional facts or unowned IDs cannot be dropped to manufacture proof",()=>{
 for(const changed of [{...order,order_type:"limit_order"},{...order,client_order_id:"external-name"},{...order,user_id:"43"},{...order,reduce_only:"false"},
   {...order,trail_amount:"1"},{...order,unfilled_size:6},{...order,product:{id:"85"}}]){
  assert.equal(captureOpenOrders(scope,{started:now-1000,ended:now},stamp,[changed],projection),undefined);
 }
 const alias={...fill,id:fill.id.replaceAll("-","")};
 for(const rows of [[fill,alias],[{...fill,fill_type:"liquidation"}],[{...fill,user_id:"43"}],[{...fill,client_order_id:"b".repeat(32)}],
  [{...fill,product:{id:"not-an-id"}}]])assert.equal(captureReconciliation(identity,{started:now-6000,ended:now-4000},order,rows),undefined);
 assert.equal(captureOpenOrders(scope,{started:now-1000,ended:now},stamp,[order,order],projection),undefined);
});


test("a complete product page cannot hide malformed or alias-duplicated order/fill identities outside matched rows",()=>{
 const other={...fill,id:"bbbbccdd-1111-4111-8111-112233445566",order_id:"777"};
 assert.equal(completeProductFillIdentities([fill,other],"84","42","BTCUSD"),true);
 for(const malformed of [{...other,order_id:"0123"},{...other,order_id:undefined},{...other,order_id:123},
   {...other,product_id:"85"},{...other,id:fill.id.replaceAll("-","")},{...other,id:"invalid"},
   {...other,user_id:null},{...other,product_symbol:"OTHER"},{...other,product:{id:"85"}},{...other,product:{id:"84",symbol:"OTHER"}}]){
  assert.equal(completeProductFillIdentities([fill,malformed],"84","42","BTCUSD"),false);
 }
});
