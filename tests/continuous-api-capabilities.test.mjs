import {test} from "node:test";
import assert from "node:assert/strict";
import {multiOptions,enrollment} from "../src/derivatives/api/bots.ts";
test("catalogue capabilities and enrollment reject unsupported products and signed strategies",()=>{
 assert.equal(multiOptions.instruments.length,9);
 for(const i of multiOptions.instruments){
  for(const variant of i.eligibleStrategies){
   const p=enrollment({instrument:i.id,variant,frame:"1d",scenario:i.scenarios[0],capital:"3200"},true);
   assert.ok(p);
   if(p.terms)assert.equal(p.terms.revision,i.id);
  }
 }
 const input={instrument:"synthetic.wti.1",variant:"TA-001.futures@1",frame:"1d",scenario:"synthetic",capital:"3200"};
 assert.equal(enrollment(input,true),null);
 assert.equal(enrollment({...input,variant:"TA-002.futures@1"},false),null);
 for(const instrument of ["unknown","synthetic.gold.2","synthetic.sp500.reference"])
  assert.equal(enrollment({...input,instrument},true),null);
 for(const capital of ["3199","100001"])assert.equal(enrollment({...input,instrument:"synthetic.crypto.1",capital},true),null);
});

test("strict legacy schemas remain byte-equivalent to the approved producer",async()=>{
 const {execFileSync}=await import("node:child_process"),{readFileSync}=await import("node:fs");
 const old=JSON.parse(execFileSync("git",["show","24c5cdbf959c34aa6dee86b45864917f4011d2c6:contracts/futures-v1/openapi.json"],{encoding:"utf8"}));
 const current=JSON.parse(readFileSync("contracts/futures-v1/openapi.json","utf8"));
 for(const name of ["BotBoard","BotReport","BotCommand","BotReply"])
  assert.deepEqual(current.components.schemas[name],old.components.schemas[name]);
});

test("opt-in responses require the new schema and capital includes both boundaries",async()=>{
 const {futuresValid}=await import("../src/derivatives/api/validation.ts");
 const board={...multiOptions,items:[]};
 assert.equal(futuresValid("MultiMarketBotBoard",board),true);
 assert.equal(futuresValid("BotBoard",board),false);
 for(const capital of ["3200","100000"])
  assert.ok(enrollment({instrument:"synthetic.gold.1",variant:"TA-002.futures@1",frame:"1d",scenario:"synthetic",capital},true));
});

test("perpetual projection retains exact legacy fields including null gross and maintenance",async()=>{
 const {botRiskFields}=await import("../src/derivatives/api/bots.ts");
 const risk={grossUSD:null,collateralUSD:"14",maintenanceUSD:null,stressedHeadroomUSD:"-3",liquidationState:"clear",fundingStatus:"missing_rate"};
 const v={perpetualRisk:risk,grossStressExposureUSD:"900",maintenanceUSD:"999",balance:{collateral:"500"}};
 assert.deepEqual(botRiskFields(v),{exposure:null,margin:"14",maintenance:null,headroom:"-3",liquidation:"clear",fundingState:"missing_rate"});
 assert.equal(botRiskFields({...v,perpetualRisk:{...risk,grossUSD:"0",maintenanceUSD:"0"}}).exposure,"0");
 assert.deepEqual(botRiskFields({...v,perpetualRisk:undefined}),{exposure:"900",margin:"500",maintenance:"999",headroom:null,liquidation:"not_applicable",fundingState:"not_applicable"});
});
