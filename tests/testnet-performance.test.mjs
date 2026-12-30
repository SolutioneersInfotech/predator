import test from "node:test";
import assert from "node:assert/strict";
import {snapshotPerformance,botPerformance,verifyBotHistory} from "../src/testnet/performance.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";
const accountPerformance=(...args)=>snapshotPerformance(...args).account;
const terms={currency:"USD",multiplier:"0.001"},instruments=[{id:"27",settlementCurrency:"USD",symbol:"BTCUSD",lot:"0.001"}];
const product={id:"27",contract_type:"perpetual_futures",notional_type:"vanilla",underlying_asset:{symbol:"BTC"},
 quoting_asset:{symbol:"USD"},settling_asset:{symbol:"USD"},contract_unit_currency:"BTC",contract_value:terms.multiplier};
const base={product_id:"27",size:"-10",entry_price:"100",mark_price:"90",realized_pnl:"0.000000000000000001"};
test("account snapshot P&L uses exact decimal and verified settlement currency, not first wallet",()=>{
 const p=accountPerformance([base],instruments,{"27":terms});
 assert.deepEqual(p,{unknownCurrency:false,byCurrency:[{currency:"USD",realizedOpen:{value:"0.000000000000000001",reason:"available"},unrealized:{value:"0.1",reason:"available"}}]});
 const native=accountPerformance([{...base,unrealized_pnl:"-0.000000000000000001"}],instruments,{"27":terms});
 assert.equal(native.byCurrency[0].unrealized.value,"-0.000000000000000001");
 const missing=accountPerformance([{...base,mark_price:null}],instruments,{"27":terms});
 assert.deepEqual(missing.byCurrency[0].unrealized,{value:null,reason:"missing_mark"});
 const mixed=accountPerformance([base,{product_id:"28",size:"1",realized_pnl:"3",unrealized_pnl:"4"}],
   [...instruments,{id:"28",settlementCurrency:"INR"}],{"27":terms});
 assert.deepEqual(mixed.byCurrency.map(x=>[x.currency,x.unrealized.value]),[["INR","4"],["USD","0.1"]]);
 const partial=accountPerformance([base,{product_id:"28",size:"1",realized_pnl:null,unrealized_pnl:null}],
   [...instruments,{id:"28",settlementCurrency:"USD"}],{"27":terms});
 assert.equal(partial.byCurrency[0].unrealized.value,null);assert.equal(partial.byCurrency[0].realizedOpen.value,null);
 const unknown=accountPerformance([base,{product_id:"999",size:"1",unrealized_pnl:"2"}],instruments,{"27":terms});
 assert.equal(unknown.unknownCurrency,true);assert.equal(unknown.byCurrency[0].unrealized.reason,"unverified_currency");
 assert.equal(accountPerformance([base,base],instruments,{"27":terms}).unknownCurrency,true);
 assert.equal(accountPerformance([{...base,product:{id:"88",settling_asset:{symbol:"USD"}}}],instruments,{"27":terms}).unknownCurrency,true);
 assert.equal(accountPerformance([{...base,mark_price:"90",unrealized_pnl:"NaN"}],instruments,{"27":terms}).byCurrency[0].unrealized.value,null);
});
test("position P&L stays scoped to each product, preserving zero, signs and missing evidence",()=>{
 const catalogue=[...instruments,{id:"28",settlementCurrency:"USD"}];
 const other={...base,product_id:"28",size:"2",mark_price:"97"};
 const proof={"27":terms,"28":terms};
 const result=snapshotPerformance([base,other],catalogue,proof);
 assert.deepEqual([...result.positionPnl],[["27","0.1"],["28","-0.006"]]);
 assert.equal(result.account.byCurrency[0].unrealized.value,"0.094");
 assert.equal(snapshotPerformance([{...base,unrealized_pnl:"0"}],catalogue,proof).positionPnl.get("27"),"0");
 for(const rows of [[base,base],[base,{...base,size:"0"}],[{...base,size:"-0.00"},base],[{...base,mark_price:null}],[{...base,unrealized_pnl:"NaN"}],
                     [{...base,product:{id:"27",settling_asset:{symbol:"INR"}}}]]){
   assert.equal(snapshotPerformance(rows,catalogue,proof).positionPnl.size,0);
 }
 assert.equal(snapshotPerformance([base],catalogue,{}).positionPnl.size,0);
});
test("explicit position evidence records exact row currency, size and method without changing legacy totals",()=>{
 const native={...base,product_id:"28",size:"3",unrealized_pnl:"-0.000000000000000001"};
 const cat=[...instruments,{id:"28",settlementCurrency:"INR",symbol:"ETHINR",lot:"0.01"}],proof={"27":terms,"28":{currency:"INR",multiplier:"0.01"}};
 const result=snapshotPerformance([base,native],cat,proof);
 assert.deepEqual([...result.positionPnlFacts.values()],[{productId:"27",size:"-10",amount:"0.1",currency:"USD",method:"linear_mark",symbol:"BTCUSD",multiplier:"0.001"},{productId:"28",size:"3",amount:"-0.000000000000000001",currency:"INR",method:"venue_reported",symbol:"ETHINR",multiplier:"0.01"}]);
 assert.equal(result.account.byCurrency.find(x=>x.currency==="INR").unrealized.value,"-0.000000000000000001");
 assert.equal(snapshotPerformance([{...base,unrealized_pnl:"0"}],cat,proof).positionPnlFacts.get("27").amount,"0");
 for(const rows of [[base,base],[base,{...base,size:"0"}],[{...base,size:"0.0"},base],[{...base,mark_price:null}],
   [{...base,unrealized_pnl:"NaN"}],[{...base,product:{id:"27",settling_asset:{symbol:"INR"}}}],[{...base,size:"1.5",unrealized_pnl:"2"}]])
   assert.equal(snapshotPerformance(rows,cat,proof).positionPnlFacts.size,0);
 // Native legacy amount does not imply sufficiently qualified product proof.
 const unsupported=snapshotPerformance([{...base,unrealized_pnl:"2"}],cat,{});
 assert.equal(unsupported.positionPnl.get("27"),"2");assert.equal(unsupported.positionPnlFacts.size,0);
 assert.equal(snapshotPerformance([{...base,unrealized_pnl:"2"}],cat,{"27":{currency:"INR",multiplier:"1"}}).positionPnlFacts.size,0);
 assert.equal(snapshotPerformance([base],[...cat,instruments[0]],proof).positionPnlFacts.size,0);
 assert.equal(snapshotPerformance([{...base,unrealized_pnl:"2",product:{id:"27",settling_asset:{symbol:"USD"}}}],[],proof).positionPnlFacts.size,0);
 const valid={revision:"verified-position-pnl.1",productId:"27",size:"-10",amount:"0",currency:"USD",method:"linear_mark",observedAt:"2026-12-30T00:00:00.000Z"};
 assert.equal(futuresValid("TestnetPositionPnlEvidence",valid),true);
 for(const bad of [{...valid,amount:0},{...valid,amount:"1e3"},{...valid,currency:"usd"},{...valid,method:"approximate"},{...valid,size:"0"},{...valid,revision:"legacy"},{...valid,observedAt:"not-a-date"},{...valid,venueUserId:"42"}])assert.equal(futuresValid("TestnetPositionPnlEvidence",bad),false);
});
test("new proof rejects contradictory explicit row identity and nested product terms, preserving legacy amounts",()=>{
 const cat=[...instruments,{id:"28",settlementCurrency:"INR",symbol:"ETHINR",lot:"0.01"}],proof={"27":terms,"28":{currency:"INR",multiplier:"0.01"}},validOther={product_id:"28",size:"1",unrealized_pnl:"0",user_id:"42",product_symbol:"ETHINR"};
 for(const explicit of [
   {product:{id:"27",settling_asset:{symbol:"usd"}}},{product:{settling_asset:{symbol:"INR"}}},{product:{settling_asset:{symbol:"USD"}}},
   {product:{id:"27",settling_asset:null}},{product:{id:"27",settling_asset:{}}},{product:{id:"27",settling_asset:"USD"}},
   {product_symbol:"ETHINR"},{product_symbol:27},{product_symbol:""},{product:{id:"27",symbol:"ETHINR"}},{product:{symbol:"BTCUSD"}},
   {product:{id:"27",contract_value:"0.01"}},{product:{id:"27",contract_value:"NaN"}},{product:{contract_value:"0.001"}},
   {product:{id:"27",contract_type:"futures"}},{product:{id:"27",notional_type:"inverse"}},{product:{id:"27",is_inverse:true}},{product:{id:"27",is_quanto:true}},
   {product:{id:"27",quoting_asset:{symbol:"INR"}}},{product:{id:"27",underlying_asset:{symbol:"ETH"},contract_unit_currency:"BTC"}},
   {user_id:"43"},{user_id:43},{user_id:null},{user_id:"042"},{user_id:"42.0"},{user_id:{}},
 ])for(const method of ["linear_mark","venue_reported"]){
   const r={...base,...(method==="venue_reported"?{unrealized_pnl:"0.1"}:{}),...explicit};
   const value=snapshotPerformance([r,validOther],cat,proof,"42");
   assert.equal(value.positionPnl.get("27"),"0.1",JSON.stringify(explicit));
   assert.equal(value.positionPnlFacts.has("27"),false,JSON.stringify(explicit)+method);
   assert.equal(value.positionPnlFacts.get("28").amount,"0");
   assert.equal(value.account.byCurrency.find(x=>x.currency==="USD").unrealized.value,"0.1");
 }
 for(const identity of [{},{user_id:42},{user_id:"42"}]){
   const valid=snapshotPerformance([{...base,...identity,product_symbol:"BTCUSD",product:{...product,symbol:"BTCUSD",contract_value:"0.0010"}}],cat,proof,"42");
   assert.equal(valid.positionPnlFacts.get("27").amount,"0.1");
 }
 assert.equal(snapshotPerformance([{...base,user_id:"42"}],cat,proof).positionPnlFacts.size,0);
 assert.equal(snapshotPerformance([base],[{id:"27",settlementCurrency:"USD"}],proof,"42").positionPnlFacts.size,0);
});
test("every present settlement currency alias must agree exactly for either proof method",()=>{
 const proof={"27":terms},aliases=["settlement_currency","settling_asset_symbol","settlement_asset_symbol","settling_currency"];
 for(const method of ["linear_mark","venue_reported"]){
   const r=method==="venue_reported"?{...base,unrealized_pnl:"0.1"}:base;
   const expected=snapshotPerformance([r],instruments,proof);
   for(const alias of aliases){
     for(const bad of ["INR","usd"," USD","USD ","",null,0,[],{symbol:"USD"}]){
       for(const explicit of [{[alias]:bad},{product:{...product,[alias]:bad}}]){
         const result=snapshotPerformance([{...r,...explicit}],instruments,proof);
         assert.equal(result.positionPnlFacts.size,0,JSON.stringify(explicit));
         assert.deepEqual(result.account,expected.account);
         assert.deepEqual(result.positionPnl,expected.positionPnl);
       }
     }
     for(const explicit of [{[alias]:"USD"},{product:{...product,[alias]:"USD"}}])
       assert.deepEqual(snapshotPerformance([{...r,...explicit}],instruments,proof).positionPnlFacts,expected.positionPnlFacts);
     assert.equal(snapshotPerformance([{...r,product:{[alias]:"USD"}}],instruments,proof).positionPnlFacts.size,0);
   }
   for(const bad of ["USD",null,{}, {symbol:"INR"},{symbol:"usd"}]){
     const result=snapshotPerformance([{...r,settling_asset:bad}],instruments,proof);
     assert.equal(result.positionPnlFacts.size,0);assert.deepEqual(result.positionPnl,expected.positionPnl);
   }
   const valid=snapshotPerformance([{...r,settling_asset:{symbol:"USD"},settlement_currency:"USD",product:{...product,settling_asset_symbol:"USD"}}],instruments,proof);
   assert.deepEqual(valid.positionPnlFacts,expected.positionPnlFacts);
   const unavailable=snapshotPerformance([r],instruments,proof,undefined,{});
   assert.equal(unavailable.positionPnlFacts.size,0);assert.deepEqual(unavailable.account,expected.account);
 }
});
test("new proof requires exact positive catalogue lot, with decimal-equivalent spellings and legacy values unchanged",()=>{
 for(const method of ["linear_mark","venue_reported"]){
   const r=method==="venue_reported"?{...base,unrealized_pnl:"0.1"}:base;
   const expected=snapshotPerformance([r],instruments,{"27":terms});
   assert.equal(expected.positionPnlFacts.get("27").method,method);
   for(const lot of ["0.01","0","-0.001","NaN","1e-3",0.001,null,undefined,"0.0010000000000000001"]){
     const value=snapshotPerformance([r],[{...instruments[0],lot}],{"27":terms});
     assert.equal(value.positionPnlFacts.size,0,String(lot));
     assert.deepEqual(value.account,expected.account);
     assert.deepEqual(value.positionPnl,expected.positionPnl);
   }
   for(const lot of ["0.0010","0.001000000000000000"]){
     const value=snapshotPerformance([r],[{...instruments[0],lot}],{"27":terms});
     assert.deepEqual(value.positionPnlFacts,expected.positionPnlFacts);
   }
 }
});
const current=1700000000000;
function fixture({short=false,missingFee=false}={}){
 const journal={intents:[],fills:[]};
 const open=short?"sell":"buy",close=short?"buy":"sell";
 const add=(id,action,side,size,price,fee,offset,remaining=0,genesis=false)=>{
   const terms0={product:"27",action,side,size,riskBasis:{...terms,venueUserId:"42",generation:"1",admittedAt:current-10000+offset,flatGenesis:genesis}};
   journal.intents.push({clientId:id,venueOrderId:id+"-order",state:remaining?"observed_canceled":"observed_filled",terms:terms0,submitting:terms0,
     observed:{venueId:id+"-order",riskVenueUserId:"42",rawState:remaining?"canceled":"closed",remaining}});
   journal.fills.push({venueId:id+"-fill",clientId:id,facts:{id:id+"-fill",order_id:id+"-order",product_id:"27",product,
     side,size:String(size-remaining),price,settling_asset_symbol:"USD",meta_data:{total_commission_in_settling_asset:fee},
     created_at:String((current-9000+offset)*1000),fill_type:"normal"}});
 };
 add("a","open",open,3,"100","0.001",1000,0,true);
 add("b","open",open,2,"110","0.002",2000,1);
 add("c","close",close,2,short?"90":"120",missingFee?null:"0.003",3000);
 return {id:"bot",revision:"1",product:"27",terms,venueUserId:"42",now:current,journal,
   position:{size:short?"-2":"2",markPrice:short?"95":"125",entryPrice:"102.5"},exclusive:true,historyVerified:true,micros:Number};
}
test("bot confirmed FIFO partial fills, commissions, long and short, and no account total reuse",()=>{
 const a=botPerformance(fixture());
 assert.deepEqual(a.realized,{value:"0.034",reason:"available"});assert.equal(a.fees.value,"0.006");
 assert.equal(a.unrealized.value,"0.04");
 const b=botPerformance(fixture({short:true}));assert.equal(b.realized.value,"0.014");assert.equal(b.unrealized.value,"0.02");
 const missing=botPerformance(fixture({missingFee:true}));assert.equal(missing.realized.value,null);assert.equal(missing.fees.value,null);assert.equal(missing.unrealized.value,"0.04");
 const shared=botPerformance({...fixture(),exclusive:false});assert.equal(shared.realized.value,"0.034");assert.equal(shared.unrealized.reason,"inventory_mismatch");
 const replaced=botPerformance({...fixture(),position:{size:"2",markPrice:"210",entryPrice:"200"}});assert.equal(replaced.unrealized.reason,"inventory_mismatch");
 const extra=botPerformance({...fixture(),historyVerified:false});assert.equal(extra.unrealized.reason,"inventory_mismatch");
 const neg=fixture();neg.journal.fills[0].facts.meta_data.total_commission_in_settling_asset="-0.001";assert.equal(botPerformance(neg).realized.value,null);assert.equal(botPerformance(neg).fees.value,null);
 const mark=botPerformance({...fixture(),position:{size:"2",markPrice:null,entryPrice:"102.5"}});assert.equal(mark.unrealized.reason,"missing_mark");
});
test("bot fail closed on legacy, ambiguity, incomplete terminal quantity, wrong currency and identity",()=>{
 for(const mutate of [
   x=>delete x.journal.intents[0].submitting.riskBasis,
   x=>x.journal.intents[0].state="observed_working",
   x=>x.journal.intents[0].observed.riskVenueUserId="999",
   x=>x.journal.fills[0].facts.settling_asset_symbol="INR",
   x=>x.journal.fills[0].facts.size="1",
   x=>x.journal.fills.push(x.journal.fills[0]),
   x=>x.journal.fills[1].facts.created_at=x.journal.fills[0].facts.created_at,
   x=>x.journal.fills[0].facts.fill_type="liquidation"
 ]){const x=fixture();mutate(x);assert.equal(botPerformance(x).realized.reason,"incomplete_journal");}
 const empty=botPerformance({...fixture(),journal:{intents:[],fills:[]},position:null});assert.equal(empty.realized.value,"0");assert.equal(empty.unrealized.value,"0");
});
test("new contract rejects contradictory availability reason and unexpected fields",()=>{
 assert.equal(futuresValid("TestnetPerformanceValue",{value:"0",reason:"available"}),true);
 for(const bad of [{value:null,reason:"available"},{value:"0",reason:"missing_mark"},{value:"0",reason:"available",extra:1}])assert.equal(futuresValid("TestnetPerformanceValue",bad),false);
});

test("retained venue history must match every fill since genesis, not merely the current position size",()=>{
 const x=fixture();
 const history=x.journal.fills.map(f=>({id:f.venueId,productId:"27",side:f.facts.side,size:f.facts.size,price:f.facts.price,createdAt:f.facts.created_at}));
 assert.equal(verifyBotHistory(x.journal,"27",history,Number,current),true);
 assert.equal(verifyBotHistory(x.journal,"27",history.slice(1),Number,current),false);
 assert.equal(verifyBotHistory(x.journal,"27",[...history,{...history[0],id:"manual"}],Number,current),false);
 assert.equal(verifyBotHistory(x.journal,"27",[...history,...Array.from({length:1000},(_,i)=>({...history[0],id:String(i),productId:"999"}))],Number,current),false);
});

test("net amount is rounded ties-to-even once, after deducting exact commission",()=>{
 const x=fixture();x.terms={currency:"USD",multiplier:"0.000000000000000001"};
 x.journal.intents=x.journal.intents.filter(i=>i.clientId!=="b");
 x.journal.fills=x.journal.fills.filter(f=>f.clientId!=="b");
 for(const i of x.journal.intents){i.terms.size=1;i.submitting.riskBasis.multiplier=x.terms.multiplier;}
 for(const f of x.journal.fills){
   f.facts.product={...product,contract_value:x.terms.multiplier};f.facts.size="1";
   f.facts.price=f.clientId==="a"?"1":"1.5";
   f.facts.meta_data.total_commission_in_settling_asset=f.clientId==="a"?"0.000000000000000001":"0";
 }
 const value=botPerformance(x);
 assert.equal(value.fees.value,"0.000000000000000001");
 assert.equal(value.realized.value,"0");
});

test("proven local abort is not a fill or venue-history genesis; malformed proof fails closed",()=>{
 const x=fixture(),baseline=botPerformance(x);
 const abortedTerms={product:"27",action:"open",side:"buy",size:1,candleClose:1699999980,
  riskBasis:{...terms,venueUserId:"42",generation:"1",admittedAt:current-20000,flatGenesis:true}};
 const abort={clientId:"abort",venueOrderId:null,state:"not_dispatched",terms:abortedTerms,submitting:abortedTerms,
  observed:{localOutcome:"not_dispatched",reason:"expired_before_dispatch"}};
 x.journal.intents.unshift(abort);
 assert.deepEqual(botPerformance(x),baseline);
 const history=x.journal.fills.map(f=>({id:f.venueId,productId:"27",side:f.facts.side,size:f.facts.size,price:f.facts.price,createdAt:f.facts.created_at}));
 // A manual fill before the actual genesis falls outside the bot history.
 history.push({...history[0],id:"prior-manual",createdAt:String((current-15000)*1000)});
 assert.equal(verifyBotHistory(x.journal,"27",history,Number,current),true);
 for(const mutate of [j=>j.intents[0].observed.reason="order_not_found",j=>j.intents[0].venueOrderId="venue",j=>j.fills.push({...j.fills[0],clientId:"abort",venueId:"contradictory"})]){
  const copy={...x,journal:structuredClone(x.journal)};mutate(copy.journal);
  assert.equal(botPerformance(copy).realized.reason,"incomplete_journal");
  assert.equal(verifyBotHistory(copy.journal,"27",history,Number,current),false);
 }
});

test("strict account P&L rejects contradicted owner, product, currency and multiplier without suppressing valid precision",async()=>{
 const {accountDisplayProjection,legacyAccountPnl}=await import("../src/testnet/performance.ts");
 const proof={"27":terms},wallet=[{user_id:"42",asset_symbol:"USD"}];
 const strict=(rows,cat=instruments,qualified=proof)=>accountDisplayProjection(rows,wallet,cat,proof,qualified,"42",snapshotPerformance(rows,cat,proof,"42",qualified).account);
 const native={...base,user_id:"42",product_symbol:"BTCUSD",unrealized_pnl:"0.123456789012345678"};
 const valid=strict([native]);assert.equal(valid.account.state,"open_positions");assert.deepEqual(valid.qualifiedPositions,["27"]);
 assert.equal(valid.account.byCurrency[0].unrealized.value,"0.123456789012345678");
 assert.equal(valid.account.byCurrency[0].realizedOpen.value,"0.000000000000000001");
 for(const p of [{...native,user_id:"999"},{...native,user_id:null},{...native,settlement_currency:"INR"},
    {...native,product_symbol:"ETHINR"},{...native,unrealized_pnl:null,product:{...product,contract_value:"0.1"}},
    {...native,product:{...product,settling_asset:{symbol:"INR"}}},{...native,size:"1.5"}]){
   const result=strict([p]);assert.equal(result.account.state,"unverified_currency");assert.deepEqual(result.account.byCurrency,[]);
   assert.deepEqual(legacyAccountPnl(result.account),{unrealized:null,realized:null,currency:null});
 }
 assert.equal(strict([native,native]).account.state,"unverified_currency");
 assert.equal(strict([native],[...instruments,instruments[0]]).account.state,"unverified_currency");
 assert.equal(strict([native],instruments,{}).account.state,"unverified_currency");
 const second={product_id:"28",product_symbol:"ETHINR",size:"1",user_id:"42",realized_pnl:"3",unrealized_pnl:"4"};
 const mixedCat=[...instruments,{id:"28",symbol:"ETHINR",lot:"0.01",settlementCurrency:"INR"}],mixedTerms={...proof,"28":{currency:"INR",multiplier:"0.01"}};
 const mixed=accountDisplayProjection([base,second],wallet,mixedCat,mixedTerms,mixedTerms,"42",snapshotPerformance([base,second],mixedCat,mixedTerms,"42",mixedTerms).account);
 assert.deepEqual(mixed.account.byCurrency.map(r=>[r.currency,r.unrealized.value]),[["INR","4"],["USD","0.1"]]);
 assert.deepEqual(legacyAccountPnl(mixed.account),{realized:null,unrealized:null,currency:null});
 const missing=strict([{...base,mark_price:null}]);assert.equal(missing.account.state,"open_positions");
 assert.equal(missing.account.byCurrency[0].unrealized.reason,"missing_mark");assert.equal(missing.account.byCurrency[0].realizedOpen.value,"0.000000000000000001");
 const nativeZero=strict([{...native,unrealized_pnl:"0"}]);assert.equal(nativeZero.account.byCurrency[0].unrealized.value,"0");
});
test("flat zero is only established by exact scoped zero inventory and a genuine denomination, never contradictory row",async()=>{
 const {accountDisplayProjection,legacyAccountPnl}=await import("../src/testnet/performance.ts");
 const proof={"27":terms};
 const strict=(raw,wallet)=>accountDisplayProjection(raw,wallet,instruments,proof,proof,"42",snapshotPerformance(raw,instruments,proof,"42",proof).account);
 const wallet=[{user_id:"42",asset_symbol:"USD"}],zero={product_id:"27",size:"0.0",user_id:"42"};
 for(const raw of [[],[zero]]){const flat=strict(raw,wallet);assert.equal(flat.account.state,"flat");assert.deepEqual(legacyAccountPnl(flat.account),{realized:null,unrealized:"0",currency:"USD"});}
 for(const raw of [[{...zero,user_id:"999"}],[{...zero,user_id:null}],[{...zero,unrealized_pnl:"1"}],[{...zero,realized_pnl:"1"}],
  [{...zero,settlement_currency:"INR"}],[{...zero,product_symbol:"ETHINR"}],[{...zero,product:{settling_asset:{symbol:"USD"}}}],
  [{...zero,product:{id:"27",contract_value:"0.1"}}],[zero,zero]]){
  const bad=strict(raw,wallet);assert.equal(bad.account.state,"unverified_currency");assert.deepEqual(legacyAccountPnl(bad.account),{unrealized:null,realized:null,currency:null});
 }
 for(const b of [[...wallet,{user_id:"42",asset_symbol:"INR"}],[...wallet,{user_id:"42"}]]){
  const flat=strict([],b);assert.equal(flat.account.state,"flat");assert.deepEqual(flat.account.byCurrency,[]);
  assert.deepEqual(legacyAccountPnl(flat.account),{realized:null,unrealized:null,currency:null});
 }
 for(const b of [[],[{user_id:"999",asset_symbol:"USD"}],[...wallet,{asset_symbol:"INR"}]])assert.equal(strict([],b).account.state,"unverified_currency");
});
test("contradictory explicit bot receipt identities and currency aliases block display, missing optional owner remains valid",()=>{
 const x=fixture();x.symbol="BTCUSD";
 assert.equal(botPerformance(x).realized.value,"0.034");
 for(const patch of [{user_id:"999"},{user_id:null},{settlement_currency:"INR"},{product_symbol:"ETHINR"},{client_order_id:"foreign"},
   {product:{...product,symbol:"ETHINR"}},{product:{...product,settling_asset_symbol:"INR"}}]){
  const y=fixture();y.symbol="BTCUSD";Object.assign(y.journal.fills[0].facts,patch);
  const r=botPerformance(y);assert.equal(r.realized.reason,"incomplete_journal");assert.equal(r.unrealized.value,null);assert.equal(r.fees.value,null);
 }
 const valid=fixture();valid.symbol="BTCUSD";valid.journal.fills[0].facts.user_id="42";valid.journal.fills[0].facts.settlement_currency="USD";assert.equal(botPerformance(valid).realized.value,"0.034");
});

test("presentation deduplicates dashed/compact UUID fill aliases without rewriting legacy IDs",async()=>{
 const {uniqueDisplayFillIds,displayFillPageQualified}=await import("../src/testnet/performance.ts");
 const dash="12345678-1234-1234-1234-123456789abc",compact=dash.replaceAll("-","");
 assert.equal(uniqueDisplayFillIds([dash,compact]),false);assert.equal(uniqueDisplayFillIds([dash,compact.toUpperCase()]),false);
 assert.equal(uniqueDisplayFillIds(["historical-fill","legacy-123"]),true);
 const x=fixture();
 x.journal.fills[0].venueId=x.journal.fills[0].facts.id=dash;
 x.journal.fills[1].venueId=x.journal.fills[1].facts.id=compact;
 assert.equal(botPerformance(x).realized.reason,"incomplete_journal");
 assert.equal(displayFillPageQualified(x.journal.fills.map(f=>f.facts),instruments,{"27":terms},"42"),false);
 const valid=fixture();assert.equal(displayFillPageQualified(valid.journal.fills.map(f=>f.facts),instruments,{"27":terms},"42"),true);
});
