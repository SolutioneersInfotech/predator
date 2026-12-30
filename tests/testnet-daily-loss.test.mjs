import test from "node:test";
import assert from "node:assert/strict";
import { evaluateDailyLoss, qualifiedProduct } from "../src/testnet/dailyLoss.ts";
const day=Date.parse("2026-12-30T00:00:00Z");
const now=day+60000;
const product={id:"17",contract_type:"perpetual_futures",notional_type:"vanilla",contract_value:"0.5",
  quoting_asset:{symbol:"USD"},settling_asset:{symbol:"USD"},underlying_asset:{symbol:"BTC"},contract_unit_currency:"BTC"};
const terms=qualifiedProduct(product,"17");
function fixture(rows){
  const journal={intents:[],fills:[]};
  for(const [idx,f] of rows.entries()){
    const id="order"+idx;
    const intentTerms={action:f.close?"close":"open",side:f.side,size:f.orderSize??f.qty,product:"17",
      riskBasis:{...terms,venueUserId:"42",generation:"2",admittedAt:f.at-100,flatGenesis:idx===0}};
    journal.intents.push({clientId:"client"+idx,venueOrderId:id,state:f.orderSize?"observed_canceled":"observed_filled",
      terms:intentTerms,submitting:intentTerms,observed:{venueId:id,rawState:f.orderSize?"canceled":"closed",
        remaining:f.orderSize?f.orderSize-f.qty:0,riskVenueUserId:"42"}});
    journal.fills.push({clientId:"client"+idx,venueId:"fill"+idx,facts:{id:"fill"+idx,order_id:id,product_id:"17",side:f.side,
      size:String(f.qty),price:f.price,created_at:String(f.at*1000),product,settling_asset_symbol:"USD",
      meta_data:{total_commission_in_settling_asset:f.fee??"0"}}});
  }
  return journal;
}
const evaluate=(journal,overrides={})=>evaluateDailyLoss({journal,product:"17",venueUserId:"42",terms,
  currentSize:0,mark:null,entryPrice:null,maxLoss:"100",now,micros:v=>typeof v==="string"&&/^\d+$/.test(v)?Number(v):null,...overrides});
const buy=(qty,price,at,fee,close=false)=>({side:"buy",qty,price,at,fee,close});
const sell=(qty,price,at,fee,close=false)=>({side:"sell",qty,price,at,fee,close});
test("flat genesis, prior-day weighted cost, partial close, realized losses and fees without profit offsets",()=>{
  assert.deepEqual(evaluate(fixture([])),{breached:false,numerator:"0",denominator:"1",flatGenesis:true,historyStart:null});
  const history=fixture([buy(2,"100",day-5000,"1"),buy(1,"103",day-3000,"1"),
    {...sell(1,"98",day+1000,"0.1",true),orderSize:2},sell(2,"105",day+2000,"0.2",true)]);
  assert.deepEqual(evaluate(history,{maxLoss:"1.8"}),{breached:true,numerator:"9",denominator:"5",flatGenesis:false,historyStart:day-5100});
  assert.equal(evaluate(history,{maxLoss:"1.800000000000000001"}).breached,false);
});
test("short scale-in, reversal, prior carry, precise unrealized and no positive marking credit",()=>{
  const history=fixture([sell(2,"100",day-1000),sell(1,"101",day+1000,"0.01"),buy(4,"102",day+2000,"0.02")]);
  // Short average 100 1/3, closed three lots at 102, loss 2.5; new long 102 marked 101: 0.5.
  assert.deepEqual(evaluate(history,{currentSize:1,entryPrice:"102",mark:"101",maxLoss:"3.03"}),
    {breached:true,numerator:"303",denominator:"100",flatGenesis:false,historyStart:day-1100});
  assert.equal(evaluate(history,{currentSize:1,entryPrice:"102",mark:"120",maxLoss:"2.53"}).breached,true);
});
test("rejects incomplete, inconsistent, or unsupported evidence instead of assuming zero",()=>{
  const original=fixture([buy(1,"100",day+1000),sell(1,"99",day+2000,"0.01",true)]);
  for(const mutate of [
    j=>j.fills.pop(),j=>j.fills.push(j.fills[0]),j=>j.intents[0].submitting.riskBasis.venueUserId="99",
    j=>j.intents[0].submitting.riskBasis.flatGenesis=false,j=>j.intents[1].observed.riskVenueUserId="99",
    j=>j.intents[1].state="unknown",j=>j.fills[0].facts.meta_data={},j=>j.fills[0].facts.meta_data.total_commission_in_settling_asset="-1",
    j=>j.fills[0].facts.product={...product,notional_type:"inverse"},
    j=>j.fills[0].facts.settling_asset_symbol="INR",j=>j.fills[1].facts.created_at=String((now+1)*1000),
    j=>j.fills[0].facts.created_at=j.fills[1].facts.created_at,
    j=>j.fills[0].facts.created_at=null,j=>j.fills[0].facts.price=100,
    j=>j.fills[1].facts.order_id="unrelated",j=>j.intents[1].terms.size=2,
    j=>j.fills[0].clientId="foreign",j=>j.intents[0].submitting={}
  ]){
    const history=structuredClone(original);mutate(history);
    assert.throws(()=>evaluate(history),/daily_loss_evidence_unavailable|Invalid feature decimal/);
  }
  assert.throws(()=>evaluate(fixture([buy(1,"100",day+1000)]),{currentSize:1,entryPrice:"101",mark:"100"}));
  assert.throws(()=>evaluate(fixture([buy(1,"100",day+1000),sell(2,"99",day+2000,"0",true)])));
});

test("user-configured loss limits normalize redundant zeros and retain exact fractional precision",async()=>{
  const {dailyLossLimit}=await import("../src/testnet/dailyLoss.ts");
  assert.deepEqual(dailyLossLimit("0100"),{n:100n,d:1n});
  assert.deepEqual(dailyLossLimit("000100.00000000000000000000000"),{n:100n,d:1n});
  assert.deepEqual(dailyLossLimit("000.000000000000000000001"),{n:1n,d:10n**21n});
  assert.deepEqual(dailyLossLimit("0001000000.0000"),{n:1000000n,d:1n});
  assert.throws(()=>dailyLossLimit("1000000.000000000000000000001"));
  assert.throws(()=>dailyLossLimit("000.0000"));
  assert.throws(()=>dailyLossLimit("1e2"));
  const history=fixture([buy(2,"100",day-5000,"1"),buy(1,"103",day-3000,"1"),
    {...sell(1,"98",day+1000,"0.1",true),orderSize:2},sell(2,"105",day+2000,"0.2",true)]);
  assert.equal(evaluate(history,{maxLoss:"0001.8000000000000000000000"}).breached,true);
  assert.equal(evaluate(history,{maxLoss:"1.80000000000000000000001"}).breached,false);
});

test("proven local non-dispatch contributes no fills and never establishes or resets genesis",()=>{
 const termsAbort={action:"open",side:"buy",size:1,product:"17",candleClose:1798588800};
 const abort={clientId:"abort",venueOrderId:null,state:"not_dispatched",terms:termsAbort,submitting:termsAbort,
   observed:{localOutcome:"not_dispatched",reason:"expired_before_dispatch"}};
 assert.deepEqual(evaluate({intents:[abort],fills:[]}),evaluate(fixture([])));
 const history=fixture([buy(1,"100",day+1000),sell(1,"98",day+2000,"0.1",true)]);
 const baseline=evaluate(history);
 history.intents.unshift(abort);assert.deepEqual(evaluate(history),baseline);
 const later={...abort,clientId:"abort-2",terms:{...termsAbort,action:"close",side:"sell"},
   submitting:{...termsAbort,action:"close",side:"sell"}};
 history.intents.push(later);assert.deepEqual(evaluate(history),baseline);
 for(const mutate of [h=>h.intents[0].observed={reason:"order_not_found"},h=>h.intents[0].venueOrderId="44",
   h=>h.fills.push({...h.fills[0],clientId:"abort",venueId:"contrary"}),h=>h.intents[0].submitting={...termsAbort,candleClose:1}]){
   const copy=structuredClone(history);mutate(copy);assert.throws(()=>evaluate(copy),/daily_loss_evidence_unavailable/);
 }
});
