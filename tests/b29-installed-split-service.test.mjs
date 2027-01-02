import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {spawnSync} from "node:child_process";
import {existsSync} from "node:fs";
import {attestSplitConfiguration} from "../src/runtime/splitConfigAttestation.ts";
import {validateInstalledApiNewsProfile} from "../src/runtime/installedApiNewsProfile.ts";
import {decodeInstalledSplitProfile} from "../src/runtime/installedSplitService.ts";
const token=()=>randomBytes(32).toString("hex");
const common={TA_PROFILE:"gcp-loopback",TA_RUNTIME:"postgres",B03_HOST:"127.0.0.1",B03_PORT:"5432",TA_IDENTITY_STORE:"database",TA_EXECUTION_MODE:"PAPER"};
const flags=Object.fromEntries(["TA_MARKET_PICKS","TA_INTELLIGENCE_PICKS","TA_ONCHAIN_SPOT_PICKS","TA_SYNTHETIC_PICKS","TA_STRATEGY_SIMULATION"].map(k=>[k,"0"]));
const profiles=()=>({
 kernel:{uid:2101,env:{...common,TA_TESTNET_ARMED:"0",TA_TESTNET_SECRET_KEY:token(),TA_TESTNET_KERNEL_PASSWORD:token(),TA_TESTNET_AUTHORITY_PASSWORD:token(),TA_TESTNET_ATTESTATION_PASSWORD:token(),TA_TESTNET_SESSION_PASSWORD:token()}},
 api:{uid:2102,env:{...common,...flags,PORT:"3000",TA_ORIGIN:"https://tradeastra.solutioneers.in",TA_OIDC_ISSUER:"https://auth.solutioneers.in",TA_OIDC_CLIENT_ID:"fixture",TA_OIDC_CLIENT_AUTH_METHOD:"none",TA_WORKSPACE_SECRET_KEY:token(),
  TA_DELTA_INDIA_PRODUCTION_READ:"0",TA_GROWW_PRODUCTION_READ:"0",TA_BREEZE_PRODUCTION_READ:"0",
  ...Object.fromEntries(["PAPER_IDENTITY","BACKTEST_IDENTITY","PAPER_ONBOARDING","BACKTEST_ONBOARDING","PAPER_LINEAR","BACKTEST_LINEAR","BACKTEST_REPLAY","PAPER_OPERATOR"].map(k=>["TA_API_"+k+"_PASSWORD",token()]))}},
 paper:{uid:2105,env:{...common,...flags,TA_PAPER_AUTHORITY_PASSWORD:token(),TA_PAPER_LINEAR_PASSWORD:token()}}
});
function canonical(v){if(Array.isArray(v))return v.map(canonical);if(v&&typeof v==="object")return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])]));return v;}
const wire=v=>JSON.stringify(canonical(v));
function profileFixture(){
 const f=profiles(),expected=attestSplitConfiguration(f),release="a".repeat(40),closureDigest="b".repeat(64);
 const base={revision:"b29-installed-role-envelope.1",release,closureDigest,socketGid:2103,expected};
 const paper={...base,slot:"paper",gid:2104,profile:f.paper,kernelOwner:{release,closureDigest,kernelPid:12,kernelStartTime:"3",lockDev:"4",lockInode:"5",paperUid:2105,paperGid:2104}};
 return {f,base,paper};
}
function news(){
 return {revision:"b29-api-news-profile.1",env:{TA_INTELLIGENCE_ENTITLEMENTS:JSON.stringify([{tenantId:"fixture-tenant",provider:"delta-india",environment:"india-testnet",assetClasses:["crypto"],frames:["5m"],expiresAt:Date.now()+60000,analysis:true,display:true,retention:false,newsDisplay:true,aiProcessing:true,aiProviders:["gemini"]}]),
  GEMINI_API_KEY:token(),TA_INTELLIGENCE_AI_PER_HOUR:"3",TA_NEWS_DISCOVERY_PROVIDER:"gemini",TA_NEWS_ANALYSIS_PROVIDER:"gemini",TA_NEWS_DISCOVERY_MODEL:"gemini-flash-latest",
  TA_NEWS_ANALYSIS_MODEL:"gemini-flash-latest",TA_NEWS_GEMINI_DISPLAY:"google-search-v2",TA_NEWS_WEIGHTS:"10,3,2,1",TA_NEWS_FALLBACK:"none"}};
}
test("installed paper envelope is exact scoped profile without peer or API news",()=>{
 const {f,paper}=profileFixture(),value=decodeInstalledSplitProfile(wire(paper),"paper");
 assert.equal(value.identity.role,"paper");assert.deepEqual(value.profile.env,f.paper.env);assert.deepEqual(value.kernelOwner,paper.kernelOwner);
 assert.equal(value.peer,undefined);assert.equal(value.newsProfile,undefined);
 for(const key of Object.keys(f.api.env).filter(k=>k.includes("PASSWORD")||k.includes("SECRET")))assert.equal(JSON.stringify(value).includes(f.api.env[key]),false);
 for(const key of Object.keys(f.kernel.env).filter(k=>k.includes("PASSWORD")||k.includes("SECRET")))assert.equal(JSON.stringify(value).includes(f.kernel.env[key]),false);
});
test("installed role envelope rejects wrong role/owner, extra API news and noncanonical duplicate",()=>{
 const {f,base,paper}=profileFixture();
 const rejects=[
  {...paper,newsProfile:news()},
  {...paper,slot:"kernel"},
  {...paper,gid:2103},
  {...paper,kernelOwner:{...paper.kernelOwner,paperUid:2102}},
  {...paper,kernelOwner:{...paper.kernelOwner,release:"c".repeat(40)}},
  {...paper,profile:{...paper.profile,env:{...paper.profile.env,TA_TESTNET_SECRET_KEY:token()}}},
  {...paper,profile:f.api}
 ];
 for(const v of rejects)assert.throws(()=>decodeInstalledSplitProfile(wire(v),"paper"),/Installed split role unavailable/);
 assert.throws(()=>decodeInstalledSplitProfile(wire({...base,slot:"kernel",gid:2103,profile:f.kernel,peer:{},newsProfile:news()}),"kernel"),/Installed split role unavailable/);
 assert.throws(()=>decodeInstalledSplitProfile('{"slot":"paper",'+wire(paper).slice(1),"paper"),/Installed split role unavailable/);
 assert.throws(()=>decodeInstalledSplitProfile(wire(paper),"api-a"),/Installed split role unavailable/);
});
test("API-only news profile forwards only reviewed exact fields and existing rights",()=>{
 const f=profiles(),input=news(),selected=validateInstalledApiNewsProfile(input,f.api.env);
 assert.deepEqual(selected,input.env);assert.ok(Object.isFrozen(selected));
 for(const key of Object.keys(f.api.env))assert.equal(selected[key],undefined);
 const expired=news();expired.env.TA_INTELLIGENCE_ENTITLEMENTS=JSON.stringify([{...JSON.parse(expired.env.TA_INTELLIGENCE_ENTITLEMENTS)[0],expiresAt:1}]);
 assert.equal(JSON.parse(validateInstalledApiNewsProfile(expired,f.api.env).TA_INTELLIGENCE_ENTITLEMENTS)[0].expiresAt,1);
});
test("invalid scope, privilege, wildcard, extra providers/keys and budget are denied",()=>{
 const f=profiles();
 const invalid=[
  x=>{x.revision="old";},
  x=>{x.env.GEMINI_API_KEY=f.api.env.TA_WORKSPACE_SECRET_KEY;},
  x=>{x.env.NEWSAPI_KEY=token();},
  x=>{x.env.TA_TESTNET_SECRET_KEY=token();},
  x=>{x.env.TA_INTELLIGENCE_GRANTS="[]";},
  x=>{x.env.TA_NEWS_GEMINI_LICENSE="ranked-feed-v1";},
  x=>{x.env.TA_INTELLIGENCE_AI_PER_HOUR="Infinity";},
  x=>{x.env.TA_INTELLIGENCE_AI_PER_HOUR="-1";},
  x=>{x.env.TA_NEWS_GEMINI_DISPLAY="unknown";},
  x=>{x.env.TA_NEWS_WEIGHTS="1,3,2,1";},
  x=>{delete x.env.TA_NEWS_FALLBACK;},
  x=>{x.env.TA_INTELLIGENCE_ENTITLEMENTS=JSON.stringify([{...JSON.parse(x.env.TA_INTELLIGENCE_ENTITLEMENTS)[0],tenantId:"*"}]);},
 ];
 for(const mutate of invalid){const v=news();mutate(v);assert.throws(()=>validateInstalledApiNewsProfile(v,f.api.env),/Installed API news profile unavailable/);}
 const v=news(),changed=profiles();changed.paper.env.GEMINI_API_KEY=v.env.GEMINI_API_KEY;
 assert.throws(()=>attestSplitConfiguration(changed),/Split configuration rejected/);
});
test("actual standalone installed entrypoint refuses unprotected launch without FD9 before runtime",()=>{
 // Mandatory normal build precedes this actual standalone executable test.
 // A killed/timed-out child is not proof of denial.
 assert.ok(existsSync("dist/runtime/installedSplitService.js"),"Run the normal npm run build before the installed executable acceptance test");
 const result=spawnSync(process.execPath,["--max-old-space-size=160","--v8-pool-size=2","dist/runtime/installedSplitService.js","api-a"],{env:{PATH:process.env.PATH??"",UV_THREADPOOL_SIZE:"2"},encoding:"utf8",timeout:10000});
 assert.equal(result.error?.code,undefined,"Standalone child spawn failure");
 assert.equal(result.signal,null,"Standalone child was terminated instead of refusing");
 assert.equal(result.status,1);assert.equal(result.stdout.trim(),"");assert.equal(result.stderr.trim(),"tradeastra_split_role_unavailable");
});
