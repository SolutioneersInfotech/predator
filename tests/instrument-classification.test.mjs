import {test} from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {catalogue} from "../src/marketData/public/catalogue.ts";
import {classify,newsIdentity} from "../src/marketData/public/classification.ts";
import {listing,readJSON} from "../src/marketData/delta/wire.ts";
import {catalog} from "../src/derivatives/api/router.ts";
import {futuresValid} from "../src/derivatives/api/validation.ts";

const raw=readJSON(readFileSync(new URL("fixtures/delta-public.json",import.meta.url),"utf8")).product;
function listed(code){
 return catalogue([listing({...raw,underlying_asset:code?{symbol:code}:null},"india-testnet","products")]).entries[0];
}
test("underlying metadata controls classification, preserving pinned revisions and token exposure",()=>{
 const btc=listed("BTC");
 assert.equal(btc.instrumentKey,"31b3b7aece35755c03c9d4cb23349228a53c1dd934bfd3f8671d56f2228e13ff");
 assert.equal(btc.revision,"3791699e874b86f8a0fcc37cbc0f4662cc861ba139628166cf7a7d9349d27e9c");
 for(const [code,asset,exposure] of [["BTC","crypto","crypto"],["XAUT","crypto","metal"],["PAXG","crypto","metal"],
  ["XAU","metal","metal"],["NVDAX","crypto","equity"],["SPYX","crypto","etf"],["SPX","index","index"],
  ["BRENT","energy","energy"],[null,"unknown","unknown"],["UNMAPPED","unknown","unknown"]]){
  const p=listed(code),c=classify(p);
  assert.equal(p.symbol,"BTCUSD");
  assert.deepEqual([c.assetClass,c.exposureClass,c.contractType],[asset,exposure,"perpetual"]);
  assert.equal(p.executionEligible,false);
  assert.ok(futuresValid("InstrumentClassification",c));
 }
 assert.equal(classify({...listed("NVDAX"),environment:"india-production"}).assetClass,"unknown");
 assert.equal(classify({...listed("PAXG"),environment:"india-production"}).assetClass,"unknown");
 assert.equal(listed("XAUT").historyEligible,false);
});
test("news scope is shared by underlying, isolated across wrappers, provider IDs and environments",()=>{
 const gold=listed("XAUT"),a=newsIdentity(gold);
 assert.equal(a.code,"XAU");assert.equal(a.kind,"commodity");
 assert.equal(newsIdentity(listed("NVDAX")).code,"NVDA");
 assert.deepEqual(newsIdentity({...gold,symbol:"DIFFERENT"}),a);
 for(const p of [listed("PAXG"),listed("XAU"),{...gold,underlyingAssetId:"2"},
  {...gold,environment:"india-production"},{...gold,provider:"bybit",environment:"bybit-testnet"}])
  assert.notDeepEqual(newsIdentity(p).scope,a.scope);
});
test("verified security master distinguishes cash, fund, index, future and option terms",()=>{
 for(const [exchange,assetClass,kind] of [["NSE","equity","spot"],["BSE","etf","spot"],["BSE","index","index"],
  ["NSE","equity","future"],["MCX","metal","option"],["NSE","forex","future"],["MCX","other","future"]]){
  const derivative=["future","option"].includes(kind);
  const c=classify({provider:"fixture",environment:"simulation",underlying:"TEST",market:"unclassified",kind,
   quoteCurrency:"INR",settlementCurrency:"INR",expiry:derivative?"2030-01-01T10:00:00Z":null,
   lotStep:kind==="index"?null:"10",calendar:"unverified"},
   {assetClass,exchange,calendar:"fixture-weekdays",isin:kind==="spot"?"IN0000000000":null,
    strike:kind==="option"?"100.125":null,optionType:kind==="option"?"call":null});
  assert.deepEqual([c.exchange,c.assetClass,c.contractType],[exchange,assetClass,kind]);
  assert.equal(c.strike,kind==="option"?"100.125":null);
  assert.ok(futuresValid("InstrumentClassification",c));
 }
});
test("catalogue opt-in adds only display metadata",()=>{
 for(const mode of ["BACKTEST","PAPER"]){
  const old=catalog(mode),next=catalog(mode,true);
  assert.ok(futuresValid("Catalogue",old));assert.ok(futuresValid("Catalogue",next));
  assert.deepEqual(next.contracts.map(({classification,...rest})=>rest),old.contracts);
  assert.deepEqual(next.contracts.map(i=>i.classification.assetClass),["crypto","metal","metal","energy","energy","index","index","equity"]);
 }
});
