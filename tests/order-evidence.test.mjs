import assert from "node:assert/strict";
import test from "node:test";
import {classifyOrderEvidence} from "../src/testnet/orderEvidence.ts";

const scope={tenantId:"11111111-1111-4111-8111-111111111111",memberId:"22222222-2222-4222-8222-222222222222",venueUserId:"42",generation:"9"};
const clientId="a".repeat(32),botId="33333333-3333-4333-8333-333333333333";
const now=Date.parse("2026-01-02T00:00:10Z");
const fixture=(state="open",remaining="6",action="open")=>{
  const terms={action,product:"84",side:action==="close"?"sell":"buy",size:10,limit:null,riskBasis:{
    venueUserId:scope.venueUserId,generation:scope.generation,admittedAt:now-5000,flatGenesis:action==="open",
    currency:"USD",multiplier:"0.001"}};
  const lookup={id:"123",client_order_id:clientId,product_id:"84",side:terms.side,order_type:"market_order",
    reduce_only:action==="close",size:"10",unfilled_size:remaining,state,user_id:scope.venueUserId,created_at:"2026-01-02T00:00:05.000001Z",updated_at:"2026-01-02T00:00:09Z"};
  const fill={id:"aabbccdd-1111-4111-8111-112233445566",order_id:"123",product_id:"84",side:terms.side,size:String(10-Number(remaining)),price:"100.000000000000000001",
    created_at:"2026-01-02T00:00:06.000001Z",user_id:scope.venueUserId};
  return {scope:{...scope},authenticatedScope:{...scope},asOf:now,now,completeOpenOrders:true,completeCandidates:true,completeFills:true,expectedCandidates:[{...scope,botId,product:"84",clientId}],
    openOrders:["open","pending"].includes(state)?[structuredClone(lookup)]:[],candidates:[{scope:{...scope},botId,product:"84",
    intent:{clientId,venueOrderId:"123",state:["open","pending"].includes(state)?"observed_working":state==="filled"?"observed_filled":"observed_canceled",
      terms,submitting:structuredClone(terms),observed:{venueId:"123",rawState:state,remaining:Number(remaining),riskVenueUserId:scope.venueUserId}},
    lookup,journalFills:remaining==="10"?[]:[{venueId:fill.id,clientId,facts:structuredClone(fill)}],venueFills:remaining==="10"?[]:[fill]}]};
};
test("exact attributed working, partial, reduce-only and terminal receipts classify without implying admission",()=>{
  for(const [state,remaining,action,kind] of [["open","6","open","attributed_working"],["pending","10","open","attributed_working"],["open","6","close","attributed_working"],["filled","0","open","terminal"],["canceled","6","open","terminal"]]){
    const cut=fixture(state,remaining,action),before=structuredClone(cut);
    const result=classifyOrderEvidence(cut);
    assert.equal(result.kind,"classified");assert.equal(result.orders[0].kind,kind);
    assert.equal(result.orders[0].remaining,remaining);assert.equal(result.orders[0].reduceOnly,action==="close");
    assert.deepEqual(cut,before);assert.equal("safeToDeploy" in result,false);
  }
});
test("every uncertain, malformed, stale, foreign, incomplete or changing cut fails closed",()=>{
  const cases=[
    c=>c.authenticatedScope.memberId=botId,c=>c.candidates[0].scope.generation="8",
    c=>c.candidates[0].intent.submitting.riskBasis.venueUserId="43",
    c=>c.candidates[0].intent.state="unknown",c=>c.candidates[0].intent.state="submitting",
    c=>c.candidates[0].intent.venueOrderId=null,c=>c.candidates[0].intent.observed.rawState="pending",
    c=>c.candidates[0].intent.observed.remaining=7,c=>c.candidates[0].intent.observed.riskVenueUserId="43",
    c=>c.openOrders[0].size=10,c=>c.openOrders[0].updated_at="2026-01-02T00:00:10.000001Z",c=>c.openOrders[0].created_at="2026-01-02T00:00:04Z",c=>c.openOrders[0].stop_order_type="stop_loss_order",c=>c.openOrders[0].bracket_order=true,c=>delete c.openOrders[0].client_order_id,c=>c.openOrders[0].unfilled_size="5",
    c=>c.openOrders[0].reduce_only="false",c=>c.openOrders[0].product_id="85",c=>c.openOrders[0].user_id="43",
    c=>c.openOrders.push({...c.openOrders[0]}),c=>c.openOrders.push({...c.openOrders[0],id:"222"}),
    c=>c.openOrders=[],c=>c.candidates.push(structuredClone(c.candidates[0])),
    c=>c.candidates[0].lookup.state="closed",c=>c.candidates[0].lookup.order_type="limit_order",
    c=>c.candidates[0].lookup.id="999",c=>c.candidates[0].lookup.side="sell",c=>c.candidates[0].lookup.unfilled_size="0",
    c=>c.completeOpenOrders=false,c=>c.completeCandidates=false,c=>c.completeFills=false,
    c=>c.expectedCandidates=[],c=>c.expectedCandidates[0].clientId="b".repeat(32),c=>c.expectedCandidates.push(structuredClone(c.expectedCandidates[0])),
    c=>c.candidates[0].botId="44444444-4444-4444-8444-444444444444",c=>c.expectedCandidates[0].tenantId=botId,
    c=>c.expectedCandidates[0].product="85",c=>c.expectedCandidates[0].generation="8",
    c=>c.candidates[0].venueFills[0].fill_type="liquidation",c=>c.candidates[0].venueFills[0].settling_asset_symbol="INR",
    c=>c.candidates[0].venueFills[0].product={id:"85"},c=>c.candidates[0].venueFills[0].client_order_id="b".repeat(32),
    c=>c.now+=15000,c=>c.asOf=c.now+1,
    c=>c.candidates[0].venueFills=[],c=>c.candidates[0].journalFills[0].clientId="b".repeat(32),
    c=>c.candidates[0].venueFills[0].order_id="234",c=>c.candidates[0].venueFills[0].product_id="85",
    c=>c.candidates[0].venueFills[0].size="3",c=>c.candidates[0].venueFills[0].price="100",
    c=>{const f=c.candidates[0].venueFills[0];f.created_at="2026-01-02T00:00:10.000001Z";c.candidates[0].journalFills[0].facts.created_at=f.created_at;},
    c=>{const f=c.candidates[0].venueFills[0];f.created_at="2026-02-30T00:00:01Z";c.candidates[0].journalFills[0].facts.created_at=f.created_at;},
    c=>{const x=c.candidates[0];x.journalFills.push(structuredClone(x.journalFills[0]));x.venueFills.push(structuredClone(x.venueFills[0]));},
  ];
  for(const [index,change] of cases.entries()){
    const c=fixture();change(c);assert.equal(classifyOrderEvidence(c).kind,"unverified",String(index));
  }
});
test("empty cut is classified only when collector independently proves completeness, unowned rows remain blocked",()=>{
  const empty=fixture();empty.candidates=[];assert.deepEqual(classifyOrderEvidence(empty),{kind:"unverified",reason:"incomplete"});
  empty.expectedCandidates=[];assert.deepEqual(classifyOrderEvidence(empty),{kind:"unverified",reason:"unowned"});
  empty.openOrders=[];assert.deepEqual(classifyOrderEvidence(empty),{kind:"classified",orders:[]});
  empty.completeCandidates=false;assert.equal(classifyOrderEvidence(empty).kind,"unverified");
});
test("late fill changes cut only after matching durable observed receipt and fills; repeat is read-only",()=>{
  const before=fixture("open","6"),after=fixture("filled","0");
  const old=classifyOrderEvidence(before);assert.equal(old.orders[0].kind,"attributed_working");
  const inFlight=structuredClone(after);
  inFlight.candidates[0].intent.observed=before.candidates[0].intent.observed;
  inFlight.candidates[0].intent.state=before.candidates[0].intent.state;
  inFlight.candidates[0].journalFills=before.candidates[0].journalFills;
  assert.equal(classifyOrderEvidence(inFlight).kind,"unverified");
  // A terminal cut must retain the original fill unchanged and add a new one.
  const c=after.candidates[0],first=before.candidates[0].venueFills[0];
  const late={...first,id:"aabbccdd222242228222112233445566",size:"6",created_at:"2026-01-02T00:00:09.000001Z"};
  c.venueFills=[first,late];c.journalFills=c.venueFills.map(f=>({venueId:f.id,clientId,facts:structuredClone(f)}));
  const settled=classifyOrderEvidence(after);assert.equal(settled.orders[0].kind,"terminal");
  assert.deepEqual(classifyOrderEvidence(after),settled);
});


test("documented UUID spellings are supported exactly, aliases cannot duplicate lots",()=>{
  const cut=fixture(),c=cut.candidates[0];
  const dashed=c.venueFills[0].id,compact=dashed.replaceAll("-","");
  c.venueFills[0].id=compact;c.journalFills[0].venueId=compact;c.journalFills[0].facts.id=compact;
  assert.equal(classifyOrderEvidence(cut).kind,"classified");
  const mismatch=structuredClone(cut);mismatch.candidates[0].venueFills[0].id=dashed;
  assert.equal(classifyOrderEvidence(mismatch).kind,"unverified");
  const alias={...c.venueFills[0],id:dashed,size:"2"};
  c.venueFills[0].size="2";c.journalFills[0].facts.size="2";c.venueFills.push(alias);
  c.journalFills.push({venueId:dashed,clientId,facts:structuredClone(alias)});
  assert.equal(classifyOrderEvidence(cut).kind,"unverified");
});
