import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {attestSplitConfiguration,validateSplitApiProfile,validateSplitKernelProfile,SplitConfigError} from "../src/runtime/splitConfigAttestation.ts";

const token=()=>randomBytes(32).toString("hex");
const common=()=>({TA_PROFILE:"gcp-loopback",TA_RUNTIME:"postgres",B03_HOST:"127.0.0.1",B03_PORT:"5432",TA_IDENTITY_STORE:"database",TA_EXECUTION_MODE:"PAPER"});
const pairedFlags=["TA_MARKET_PICKS","TA_INTELLIGENCE_PICKS","TA_ONCHAIN_SPOT_PICKS","TA_SYNTHETIC_PICKS","TA_STRATEGY_SIMULATION"];
const fixture=()=>({
 kernel:{uid:2001,env:{...common(),TA_TESTNET_ARMED:"0",TA_TESTNET_SECRET_KEY:token(),TA_TESTNET_KERNEL_PASSWORD:token(),TA_TESTNET_AUTHORITY_PASSWORD:token(),TA_TESTNET_ATTESTATION_PASSWORD:token(),TA_TESTNET_SESSION_PASSWORD:token()}},
 api:{uid:2002,env:{...common(),PORT:"3000",TA_ORIGIN:"https://tradeastra.solutioneers.in",TA_OIDC_ISSUER:"https://auth.solutioneers.in",TA_OIDC_CLIENT_ID:"fixture-web",TA_OIDC_CLIENT_AUTH_METHOD:"client_secret_basic",
  TA_WORKSPACE_SECRET_KEY:token(),TA_OIDC_CLIENT_SECRET:token(),TA_DELTA_INDIA_PRODUCTION_READ:"0",TA_GROWW_PRODUCTION_READ:"0",TA_BREEZE_PRODUCTION_READ:"0",
  ...Object.fromEntries(pairedFlags.map(k=>[k,"0"])),
  ...Object.fromEntries(["PAPER_IDENTITY","BACKTEST_IDENTITY","PAPER_ONBOARDING","BACKTEST_ONBOARDING","PAPER_LINEAR","BACKTEST_LINEAR","BACKTEST_REPLAY","PAPER_OPERATOR"].map(k=>["TA_API_"+k+"_PASSWORD",token()]))}},
 paper:{uid:2003,env:{...common(),TA_MARKET_PICKS:"0",TA_INTELLIGENCE_PICKS:"0",TA_ONCHAIN_SPOT_PICKS:"0",TA_SYNTHETIC_PICKS:"0",TA_STRATEGY_SIMULATION:"0",
  ...Object.fromEntries(["AUTHORITY","LINEAR"].map(k=>["TA_PAPER_"+k+"_PASSWORD",token()]))}}
});
function reject(mutate,code){
 const f=fixture();mutate(f);
 assert.throws(()=>attestSplitConfiguration(f),e=>e instanceof SplitConfigError&&e.code===code&&e.message==="Split configuration rejected: "+code);
}
test("split configuration only: no secret, digest, health, or ownership claim",()=>{
 const f=fixture(),output=attestSplitConfiguration(f);
 assert.deepEqual(output.testnet,{configured:true,requestedArmed:false,runtimeHealth:"unverified",physicalOwner:"unverified"});
 assert.equal(output.actualPrivileges,"unverified");
 assert.equal(output.revision,"b29-split-config.3");
 assert.deepEqual(output.services[2].databaseRoles,["ta_paper_worker_identity","ta_paper_worker_linear"]);
 assert.deepEqual(output.services[0].databaseRoles,["ta_paper_testnet_kernel","ta_paper_testnet_authority","ta_paper_testnet_attestation","ta_paper_testnet_session"]);
 assert.equal(new Set(output.services.flatMap(x=>x.databaseRoles)).size,output.services.flatMap(x=>x.databaseRoles).length);
 for(const {env} of Object.values(f))for(const [k,v] of Object.entries(env))if(/PASSWORD|SECRET/.test(k))assert.ok(!JSON.stringify(output).includes(v));
 assert.ok(Object.isFrozen(output.services[0].databaseRoles));
 f.kernel.env.TA_TESTNET_ARMED="1";assert.equal(attestSplitConfiguration(f).testnet.requestedArmed,true);
});
test("split rejects inherited or forbidden role/key/configuration and identity alias",()=>{
 for(const service of ["api","paper","kernel"])for(const key of ["B03_ADMIN_PASSWORD","DATABASE_URL","B10_OPERATOR_PASSWORD","B04_PAPER_PASSWORD","TA_BINDINGS","TA_ISSUER_MODULE","NODE_OPTIONS","PGPASSWORD","TA_POSTGRES_CA"])
  reject(f=>{f[service].env[key]=token()},"unknown_field");
 for(const service of ["api","paper"])for(const key of ["TA_TESTNET_SECRET_KEY","TA_TESTNET_KERNEL_PASSWORD","TA_TESTNET_SESSION_PASSWORD","TA_TESTNET_ARMED"])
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
 for(const [service,key] of [["kernel","TA_TESTNET_SECRET_KEY"],["kernel","TA_TESTNET_ATTESTATION_PASSWORD"],["kernel","TA_TESTNET_SESSION_PASSWORD"],["api","TA_WORKSPACE_SECRET_KEY"],["paper","TA_PAPER_AUTHORITY_PASSWORD"],["paper","TA_PAPER_LINEAR_PASSWORD"]])
  reject(f=>{delete f[service].env[key]},"missing_field");
 reject(f=>{f.api.env.TA_WORKSPACE_SECRET_KEY=f.kernel.env.TA_TESTNET_SECRET_KEY},"shared_secret");
 reject(f=>{f.paper.env.TA_PAPER_AUTHORITY_PASSWORD=f.kernel.env.TA_TESTNET_KERNEL_PASSWORD},"shared_secret");
 reject(f=>{f.api.env.TA_API_PAPER_LINEAR_PASSWORD=f.paper.env.TA_PAPER_LINEAR_PASSWORD},"shared_secret");
 reject(f=>{f.api.env.TA_API_PAPER_IDENTITY_PASSWORD=f.kernel.env.TA_TESTNET_SESSION_PASSWORD},"shared_secret");
 reject(f=>{f.kernel.env.TA_TESTNET_SESSION_PASSWORD=f.kernel.env.TA_TESTNET_AUTHORITY_PASSWORD},"shared_secret");
 reject(f=>{f.kernel.env.TA_TESTNET_SESSION_PASSWORD="x".repeat(32)+"!"},"invalid_configuration");
 reject(f=>{f.api.env.TA_OIDC_CLIENT_SECRET=f.kernel.env.TA_TESTNET_SECRET_KEY},"shared_secret");
 reject(f=>{f.api.env.TA_WORKSPACE_SECRET_KEY=" "+token()},"invalid_configuration");
 reject(f=>{f.kernel.env.TA_TESTNET_SECRET_KEY="short"},"invalid_configuration");
 reject(f=>{delete f.api.env.TA_OIDC_CLIENT_SECRET},"missing_field");
 reject(f=>{f.api.env.TA_OIDC_CLIENT_AUTH_METHOD="none"},"invalid_configuration");
 const publicClient=fixture();publicClient.api.env.TA_OIDC_CLIENT_AUTH_METHOD="none";delete publicClient.api.env.TA_OIDC_CLIENT_SECRET;
 assert.equal(attestSplitConfiguration(publicClient).status,"configuration_only");
});
test("all dedicated API data passwords match staged adapter token bounds",()=>{
 const keys=["PAPER_LINEAR","BACKTEST_LINEAR","BACKTEST_REPLAY","PAPER_OPERATOR"].map(k=>"TA_API_"+k+"_PASSWORD");
 for(const key of keys){
  for(const valid of ["Aa0_-".repeat(6)+"Aa","Aa0_-".repeat(51)+"A"]){
   const f=fixture();f.api.env[key]=valid;
   assert.equal(attestSplitConfiguration(f).status,"configuration_only");
  }
  for(const invalid of ["a".repeat(31),"a".repeat(257),"a".repeat(32)+"!","a".repeat(16)+" "+ "a".repeat(16)])
   reject(f=>{f.api.env[key]=invalid},"invalid_configuration");
  reject(f=>{delete f.api.env[key]},"missing_field");
  reject(f=>{f.api.env[key]=f.api.env.TA_API_PAPER_IDENTITY_PASSWORD},"shared_secret");
 }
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

import {createSplitPaperWorker,createSplitPaperWorkerFixture} from "../src/runtime/splitPaperWorker.ts";
import {validateSplitPaperProfile} from "../src/runtime/splitConfigAttestation.ts";
import {noticeAccess,noticeAccessForCapabilities,configuredNoticeProjector} from "../src/picks/notifications.ts";
const sleep=()=>new Promise(r=>setImmediate(r));
const owner={issuer:"issuer",subject:"fixture",tenantId:"tenant",memberId:"member",accounts:{PAPER:"paper",BACKTEST:"backtest"},permissions:["bot.manage","audit.read","picks.read"],state:"ready"};
const scope={tenantId:"tenant",memberId:"member",accountId:"paper"};
function workerFixture(enable=false){
 const f=fixture();if(enable){
 for(const k of pairedFlags)f.api.env[k]=f.paper.env[k]="1";
 f.paper.env.TA_DELTA_POLL_PASSWORD=token();f.paper.env.TA_SPOT_ADMISSION_PASSWORD=token();
 }
 let state="pending",members=[owner],callbacks={},calls=[],waiters=[];
 const shutdown=new AbortController();
 const poll=name=>({poll:()=>calls.push(name),close:()=>calls.push("close:"+name)});
 const factories=enable?{
   market:(_s,a,b)=>{callbacks.market=a;callbacks.budget=b;return poll("market")},
   intelligence:()=>poll("intelligence"),spot:(_s,a)=>{callbacks.spot=a;return poll("spot")},
   spotEvaluation:()=>poll("eval"),lab:(_s,a)=>{callbacks.lab=a;return poll("lab")},
   strategy:()=>({run:async()=>{calls.push("strategy")},close:()=>calls.push("close:strategy")})}: {};
 const p={verify:async()=>true,directory:{list:async(_i,_s,t,m)=>members.filter(b=>!t||b.tenantId===t&&b.memberId===m),profileGrants:async()=>[],close:()=>calls.push("close:directory")},
 runtime:{list:async()=>[{id:"fixture-bot",started:true,state:"paused"}],pass:async(s)=>{assert.deepEqual(s,scope);calls.push("paper");return 1},status:async()=>{throw Error("unexpected")},close:()=>calls.push("close:runtime")},
 notices:{projectNotices:async(_s,access)=>calls.push("notice:"+access.join(",")),close:()=>calls.push("close:notices")},factories};
 const options={profile:f.paper,expected:attestSplitConfiguration(f),shutdown:shutdown.signal,kernelScan:async()=>({firstScan:state,owner:state==="verified"?"verified":"unavailable"}),openPorts:async()=>p,
 makePoll:async()=>({admit:async(n)=>{calls.push("budget:"+n);return true},close:()=>calls.push("close:budget")}),
 makeSpot:async()=>({open:async()=>{calls.push("spotgate");return true},close:()=>calls.push("close:spotgate")}),
 wait:(ms,signal)=>new Promise(resolve=>{if(signal.aborted)return resolve();if(ms===250)waiters.push(resolve);signal.addEventListener("abort",resolve,{once:true})})};
 return {p,options,f,calls,callbacks,shutdown,verify:()=>state="verified",withdraw:()=>state="pending",revoke:()=>members=[],step:async()=>{for(let i=0;!waiters.length&&i<40;i++)await sleep();assert.ok(waiters.length);waiters.shift()();await sleep()}};
}
test("nonfixture PAPER rejects a caller-authorized self-claimed kernel receipt",()=>{
 const a=workerFixture(true);a.verify();
 assert.throws(()=>createSplitPaperWorker(a.options),/Kernel ownership readiness unavailable/);
});
test("worker independently runs PAPER and LAB, gates new market work on exact kernel readiness",async()=>{
 const a=workerFixture(true),w=createSplitPaperWorkerFixture(a.options),run=w.start();
 const rejected=assert.rejects(run,/Split PAPER worker unavailable/);
 await sleep();await sleep();
 assert.ok(a.calls.includes("paper")&&a.calls.includes("lab"));assert.ok(!a.calls.includes("market"));
 assert.equal(await a.callbacks.market(scope),false);assert.equal(await a.callbacks.budget(0),false);
 assert.ok(a.calls.some(x=>x.startsWith("notice:")&&x.includes("testnet")));
 a.verify();await a.step();
 assert.equal(w.status.stage,"scanned");assert.ok(["market","intelligence","spot","eval","strategy"].every(x=>a.calls.includes(x)));
 assert.equal(await a.callbacks.market(scope),true);assert.equal(await a.callbacks.market({...scope,accountId:"foreign"}),false);
 assert.equal(await a.callbacks.budget(0),true);assert.equal(await a.callbacks.spot(),true);
 a.revoke();assert.equal(await a.callbacks.market(scope),false);await a.step();
 assert.equal(a.calls.filter(x=>x==="strategy").length,1);
 a.withdraw();assert.equal(await a.callbacks.budget(0),false);assert.equal(await a.callbacks.budget(12),false);assert.ok(a.calls.includes("budget:12"));
 await a.step();await rejected;assert.equal(w.status.stage,"unavailable");assert.ok(a.calls.includes("close:directory"));
});
test("worker fails closed before dispatch on unverified ports, unexpected factory or unavailable gate",async()=>{
 for(const variant of ["verify","factory","budget","spot"]){
  const a=workerFixture(true);
  if(variant==="verify")a.p.verify=async()=>false;
  if(variant==="factory")a.p.factories.unexpected=()=>{};
  if(variant==="budget")a.options.makePoll=async()=>{throw Error("not ready")};
  if(variant==="spot")a.options.makeSpot=async()=>{throw Error("not ready")};
  const w=createSplitPaperWorkerFixture(a.options);await assert.rejects(w.start(),/Split PAPER worker unavailable/);
  assert.ok(!a.calls.includes("paper"));assert.ok(a.calls.includes("close:directory"));assert.equal(w.status.portsReady,false);
 }
});
test("disabled research flags do not connect dedicated gates",async()=>{
 const a=workerFixture();a.options.makePoll=async()=>{throw Error("unexpected")};a.options.makeSpot=a.options.makePoll;const w=createSplitPaperWorkerFixture(a.options);
 const run=w.start();await sleep();await sleep();assert.ok(a.calls.includes("paper"));
 assert.equal(w.status.runtimeHealth,"unverified");a.shutdown.abort();await run;assert.equal(w.status.stage,"closed");
 assert.throws(()=>validateSplitPaperProfile({...a.f.paper,uid:2100},a.options.expected),{code:"invalid_configuration"});
 assert.throws(()=>validateSplitPaperProfile({...a.f.paper,env:{...a.f.paper.env,TA_TESTNET_SECRET_KEY:token()}},a.options.expected),{code:"unknown_field"});
});
test("configured notices preserve legacy sources with immutable capability and no TESTNET secret",async()=>{
 const grants=owner.permissions,cap={marketPicks:true,testnetConfigured:true},env={TA_MARKET_PICKS:"1",TA_TESTNET_SECRET_KEY:token()};
 assert.deepEqual(noticeAccess(env,grants),noticeAccessForCapabilities(cap,grants));
 let got;const projector=configuredNoticeProjector({projectNotices:async(_s,access)=>{got=access},close:async()=>{}},cap);
 cap.marketPicks=false;cap.testnetConfigured=false;projector.poll([owner]);await projector.close();
 assert.deepEqual(got,["picks","market","paper","testnet"]);
 assert.deepEqual(noticeAccessForCapabilities({marketPicks:true,testnetConfigured:true},["picks.read"]),["picks","market"]);
});


test("API-only profile must match sanitized split attestation without receiving other service secrets",()=>{
 const f=fixture(),a=attestSplitConfiguration(f);
 const selected=validateSplitApiProfile(f.api,a);assert.equal(selected.uid,f.api.uid);
 assert.deepEqual(selected.env,f.api.env);assert.ok(Object.isFrozen(selected.env));
 assert.equal(Object.hasOwn(selected.env,"TA_TESTNET_SECRET_KEY"),false);
 for(const mutate of [
  p=>p.uid++,p=>p.env.B03_PORT="5433",p=>p.env.TA_MARKET_PICKS="1",
  p=>p.env.TA_TESTNET_SECRET_KEY=token(),p=>p.env.TA_API_PAPER_LINEAR_PASSWORD="x".repeat(32)+"!",
  p=>delete p.env.TA_API_BACKTEST_REPLAY_PASSWORD
 ]){const p=structuredClone(f.api);mutate(p);assert.throws(()=>validateSplitApiProfile(p,a),SplitConfigError);}
});


test("removed unused worker keys and old descriptors fail closed; dormant history remains unqualified",()=>{
 const unused=["BACKTEST_LINEAR","BACKTEST_REPLAY","OPERATOR","FORWARD","HISTORY"].map(x=>"TA_PAPER_"+x+"_PASSWORD");
 for(const service of ["kernel","api","paper"])for(const key of unused)reject(f=>{f[service].env[key]=token()},"unknown_field");
 const f=fixture(),a=attestSplitConfiguration(f),old={...a,revision:"b29-split-config.2"};
 for(const [profile,validate] of [[f.paper,validateSplitPaperProfile],[f.api,validateSplitApiProfile]])
  assert.throws(()=>validate(profile,old),{code:"invalid_configuration"});
 const extra=structuredClone(a);extra.services[2].databaseRoles.push("ta_paper_worker_forward");
 assert.throws(()=>validateSplitPaperProfile(f.paper,extra),{code:"invalid_configuration"});
});


test("kernel-only profile matches exact staged attestation and requested arm status",()=>{
 const f=fixture(),a=attestSplitConfiguration(f),k=validateSplitKernelProfile(f.kernel,a);
 assert.equal(k.uid,f.kernel.uid);assert.deepEqual(k.env,f.kernel.env);assert.ok(Object.isFrozen(k.env));
 assert.equal(Object.hasOwn(k.env,"TA_WORKSPACE_SECRET_KEY"),false);
 for(const mutate of [p=>p.uid++,p=>p.env.B03_PORT="5433",p=>p.env.TA_TESTNET_ARMED="1",p=>p.env.TA_WORKSPACE_SECRET_KEY=token(),p=>delete p.env.TA_TESTNET_SESSION_PASSWORD]){
  const p=structuredClone(f.kernel);mutate(p);assert.throws(()=>validateSplitKernelProfile(p,a),SplitConfigError);
 }
 assert.throws(()=>validateSplitKernelProfile(f.kernel,{...a,revision:"b29-split-config.2"}),SplitConfigError);
});
