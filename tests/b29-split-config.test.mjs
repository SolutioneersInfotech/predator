import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {attestSplitConfiguration,SplitConfigError} from "../src/runtime/splitConfigAttestation.ts";

const token=()=>randomBytes(32).toString("hex");
const common=()=>({TA_PROFILE:"gcp-loopback",TA_RUNTIME:"postgres",B03_HOST:"127.0.0.1",B03_PORT:"5432",TA_IDENTITY_STORE:"database",TA_EXECUTION_MODE:"PAPER"});
const pairedFlags=["TA_MARKET_PICKS","TA_INTELLIGENCE_PICKS","TA_ONCHAIN_SPOT_PICKS","TA_SYNTHETIC_PICKS","TA_STRATEGY_SIMULATION"];
const fixture=()=>({
 kernel:{uid:2001,env:{...common(),TA_TESTNET_ARMED:"0",TA_TESTNET_SECRET_KEY:token(),TA_TESTNET_KERNEL_PASSWORD:token(),TA_TESTNET_AUTHORITY_PASSWORD:token(),TA_TESTNET_ATTESTATION_PASSWORD:token()}},
 api:{uid:2002,env:{...common(),PORT:"3000",TA_ORIGIN:"https://tradeastra.solutioneers.in",TA_OIDC_ISSUER:"https://auth.solutioneers.in",TA_OIDC_CLIENT_ID:"fixture-web",TA_OIDC_CLIENT_AUTH_METHOD:"client_secret_basic",
  TA_WORKSPACE_SECRET_KEY:token(),TA_OIDC_CLIENT_SECRET:token(),TA_DELTA_INDIA_PRODUCTION_READ:"0",TA_GROWW_PRODUCTION_READ:"0",TA_BREEZE_PRODUCTION_READ:"0",
  ...Object.fromEntries(pairedFlags.map(k=>[k,"0"])),
  ...Object.fromEntries(["PAPER_IDENTITY","BACKTEST_IDENTITY","PAPER_ONBOARDING","BACKTEST_ONBOARDING","PAPER_LINEAR","BACKTEST_LINEAR","BACKTEST_REPLAY","PAPER_OPERATOR"].map(k=>["TA_API_"+k+"_PASSWORD",token()]))}},
 paper:{uid:2003,env:{...common(),TA_MARKET_PICKS:"0",TA_INTELLIGENCE_PICKS:"0",TA_ONCHAIN_SPOT_PICKS:"0",TA_SYNTHETIC_PICKS:"0",TA_STRATEGY_SIMULATION:"0",
  ...Object.fromEntries(["AUTHORITY","LINEAR","BACKTEST_LINEAR","BACKTEST_REPLAY","OPERATOR","FORWARD"].map(k=>["TA_PAPER_"+k+"_PASSWORD",token()]))}}
});
function reject(mutate,code){
 const f=fixture();mutate(f);
 assert.throws(()=>attestSplitConfiguration(f),e=>e instanceof SplitConfigError&&e.code===code&&e.message==="Split configuration rejected: "+code);
}
test("split configuration only: no secret, digest, health, or ownership claim",()=>{
 const f=fixture(),output=attestSplitConfiguration(f);
 assert.deepEqual(output.testnet,{configured:true,requestedArmed:false,runtimeHealth:"unverified",physicalOwner:"unverified"});
 assert.equal(output.actualPrivileges,"unverified");
 assert.deepEqual(output.services[0].databaseRoles,["ta_paper_testnet_kernel","ta_paper_testnet_authority","ta_paper_testnet_attestation"]);
 assert.equal(new Set(output.services.flatMap(x=>x.databaseRoles)).size,output.services.flatMap(x=>x.databaseRoles).length);
 for(const {env} of Object.values(f))for(const [k,v] of Object.entries(env))if(/PASSWORD|SECRET/.test(k))assert.ok(!JSON.stringify(output).includes(v));
 assert.ok(Object.isFrozen(output.services[0].databaseRoles));
 f.kernel.env.TA_TESTNET_ARMED="1";assert.equal(attestSplitConfiguration(f).testnet.requestedArmed,true);
});
test("split rejects inherited or forbidden role/key/configuration and identity alias",()=>{
 for(const service of ["api","paper","kernel"])for(const key of ["B03_ADMIN_PASSWORD","DATABASE_URL","B10_OPERATOR_PASSWORD","B04_PAPER_PASSWORD","TA_BINDINGS","TA_ISSUER_MODULE","NODE_OPTIONS","PGPASSWORD","TA_POSTGRES_CA"])
  reject(f=>{f[service].env[key]=token()},"unknown_field");
 for(const service of ["api","paper"])for(const key of ["TA_TESTNET_SECRET_KEY","TA_TESTNET_KERNEL_PASSWORD","TA_TESTNET_ARMED"])
  reject(f=>{f[service].env[key]=token()},"unknown_field");
 reject(f=>{f.kernel.env.TA_WORKSPACE_SECRET_KEY=token()},"unknown_field");
 reject(f=>{f.api.uid=f.kernel.uid},"duplicate_identity");
 reject(f=>{f.kernel.uid=0},"invalid_configuration");
 reject(f=>{f.api.env.B03_HOST="localhost"},"invalid_configuration");
 reject(f=>{f.paper.env.B03_PORT="5433"},"invalid_configuration");
 reject(f=>{f.paper.env.B03_PORT="05432"},"invalid_configuration");
 reject(f=>{f.api.env.TA_ORIGIN="https://attacker.invalid"},"invalid_configuration");
 reject(f=>{f.kernel.env.TA_EXECUTION_MODE="LIVE"},"invalid_configuration");
 reject(f=>{f.kernel.env.TA_TESTNET_ARMED="true"},"invalid_configuration");
});
test("keys are independently required; reject cross-profile secret reuse and no fallback",()=>{
 for(const [service,key] of [["kernel","TA_TESTNET_SECRET_KEY"],["kernel","TA_TESTNET_ATTESTATION_PASSWORD"],["api","TA_WORKSPACE_SECRET_KEY"],["paper","TA_PAPER_OPERATOR_PASSWORD"]])
  reject(f=>{delete f[service].env[key]},"missing_field");
 reject(f=>{f.api.env.TA_WORKSPACE_SECRET_KEY=f.kernel.env.TA_TESTNET_SECRET_KEY},"shared_secret");
 reject(f=>{f.paper.env.TA_PAPER_OPERATOR_PASSWORD=f.kernel.env.TA_TESTNET_KERNEL_PASSWORD},"shared_secret");
 reject(f=>{f.api.env.TA_API_PAPER_LINEAR_PASSWORD=f.paper.env.TA_PAPER_LINEAR_PASSWORD},"shared_secret");
 reject(f=>{f.api.env.TA_OIDC_CLIENT_SECRET=f.kernel.env.TA_TESTNET_SECRET_KEY},"shared_secret");
 reject(f=>{f.api.env.TA_WORKSPACE_SECRET_KEY=" "+token()},"invalid_configuration");
 reject(f=>{f.kernel.env.TA_TESTNET_SECRET_KEY="short"},"invalid_configuration");
 reject(f=>{delete f.api.env.TA_OIDC_CLIENT_SECRET},"missing_field");
 reject(f=>{f.api.env.TA_OIDC_CLIENT_AUTH_METHOD="none"},"invalid_configuration");
 const publicClient=fixture();publicClient.api.env.TA_OIDC_CLIENT_AUTH_METHOD="none";delete publicClient.api.env.TA_OIDC_CLIENT_SECRET;
 assert.equal(attestSplitConfiguration(publicClient).status,"configuration_only");
});
test("only enabled PAPER poll and spot capabilities get dedicated distinct credentials",()=>{
 const f=fixture();f.paper.env.TA_INTELLIGENCE_PICKS=f.api.env.TA_INTELLIGENCE_PICKS="1";f.paper.env.TA_ONCHAIN_SPOT_PICKS=f.api.env.TA_ONCHAIN_SPOT_PICKS="1";
 assert.throws(()=>attestSplitConfiguration(f),{code:"missing_field"});
 f.paper.env.TA_DELTA_POLL_PASSWORD=token();f.paper.env.TA_SPOT_ADMISSION_PASSWORD=token();
 assert.deepEqual(attestSplitConfiguration(f).services[2].databaseRoles.slice(-2),["ta_paper_poll","ta_paper_spot_admission"]);
 f.paper.env.TA_DELTA_POLL_PASSWORD=f.paper.env.TA_SPOT_ADMISSION_PASSWORD;
 assert.throws(()=>attestSplitConfiguration(f),{code:"shared_secret"});
 reject(f=>{f.paper.env.TA_DELTA_POLL_PASSWORD=token()},"invalid_configuration");
});
test("unknown fields, accessor and ambient object are not reflected or traversed",()=>{
 const sentinel=token();
 reject(f=>{f.api.env[sentinel]=sentinel},"unknown_field");
 reject(f=>{Object.defineProperty(f.api.env,"TA_WORKSPACE_SECRET_KEY",{enumerable:true,get(){throw Error(sentinel)}})},"invalid_shape");
 reject(f=>{f.api.env=Object.create(f.api.env)},"invalid_shape");
 reject(f=>{f.api.extra=sentinel},"invalid_shape");
});

test("API and PAPER paired read/producer capability flags are explicit and equal",()=>{
 for(const key of pairedFlags){
  reject(f=>{delete f.api.env[key]},"missing_field");
  reject(f=>{delete f.paper.env[key]},"missing_field");
  reject(f=>{f.api.env[key]="1"},"invalid_configuration");
  reject(f=>{f.paper.env[key]="1"},"invalid_configuration");
  reject(f=>{f.api.env[key]=f.paper.env[key]="true"},"invalid_configuration");
  reject(f=>{f.kernel.env[key]="0"},"unknown_field");
  const f=fixture();f.api.env[key]=f.paper.env[key]="1";
  if(key==="TA_MARKET_PICKS"||key==="TA_INTELLIGENCE_PICKS")f.paper.env.TA_DELTA_POLL_PASSWORD=token();
  if(key==="TA_ONCHAIN_SPOT_PICKS")f.paper.env.TA_SPOT_ADMISSION_PASSWORD=token();
  const result=attestSplitConfiguration(f);
  assert.ok(!result.services[1].databaseRoles.some(x=>x==="ta_paper_poll"||x==="ta_paper_spot_admission"));
 }
});
