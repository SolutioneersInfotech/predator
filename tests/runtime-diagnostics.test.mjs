import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {configuration,credentialNames,parseBindings} from "../src/runtime/config.ts";
import {diagnosticFor,RuntimeDiagnosticError} from "../src/runtime/diagnostics.ts";
import {environmentForChildren,loadLocalEnvironment,repairProtectedEnvironment,serializeLocalEnvironment,writeNewProtectedEnvironment} from "../scripts/local-env.mjs";

const id="10000000-0000-4000-8000-000000000001";
const binding={issuer:"https://issuer.example",subject:"opaque-verified-subject",tenantId:id,memberId:id,
 accounts:{PAPER:id,BACKTEST:id},permissions:[]};
const valid={...Object.fromEntries(credentialNames.map(key=>[key,"p".repeat(40)])),B03_HOST:"127.0.0.1",B03_PORT:"5432",
 PORT:"3000",TA_ORIGIN:"http://127.0.0.1:3000",TA_BINDINGS:JSON.stringify([binding])};

test("configuration diagnostics name missing runtime fields without echoing values",()=>{
 assert.throws(()=>configuration({}),error=>error instanceof RuntimeDiagnosticError&&error.code==="CONFIGURATION_MISSING"&&/B03_HOST=127.0.0.1/.test(error.action));
 assert.throws(()=>configuration({...valid,B04_PAPER_PASSWORD:"short"}),error=>error.code==="CONFIGURATION_MISSING"&&/B04_PAPER_PASSWORD/.test(error.action)&&!error.action.includes("short"));
 assert.throws(()=>configuration({...valid,TA_BINDINGS:undefined}),error=>error.code==="IDENTITY_BINDINGS_MISSING");
});

test("binding diagnostics reject fixture identities and malformed exact-sub manifests",()=>{
 assert.throws(()=>parseBindings("{"),error=>error.code==="IDENTITY_BINDINGS_INVALID");
 assert.throws(()=>parseBindings(JSON.stringify([{...binding,issuer:"fixture"}])),error=>error.code==="IDENTITY_BINDINGS_INVALID");
 assert.throws(()=>parseBindings(JSON.stringify([binding,{...binding,subject:"different-subject"}])),error=>error.code==="IDENTITY_BINDINGS_INVALID");
});

test("startup failure classification exposes only safe category and next step",()=>{
 const role=diagnosticFor(Object.assign(Error("password=sensitive"),{code:"28P01"}),"database");
 assert.equal(role.code,"DATABASE_ROLE_CREDENTIALS_INVALID");
 assert.ok(!JSON.stringify(role).includes("sensitive"));
 assert.equal(diagnosticFor(Object.assign(Error("private host"),{code:"ECONNREFUSED"}),"database").code,"DATABASE_UNREACHABLE");
 assert.equal(diagnosticFor(Object.assign(Error("missing function"),{code:"42883"}),"database").code,"DATABASE_MIGRATIONS_MISSING");
 assert.equal(diagnosticFor(Error("issuer response contains secrets"),"oidc").code,"OIDC_DISCOVERY_FAILED");
});

test("developer child environments exclude administrator and unrelated credentials",()=>{
 const source={B03_ADMIN_PASSWORD:"do-not-pass",B03_PAPER_PASSWORD:"also-do-not-pass",MASTER_KEY:"legacy-secret",
  DELTA_TESTNET_API_SECRET:"broker-secret",TA_OIDC_CLIENT_SECRET:"oidc-secret",B15_PAPER_ONBOARDING_PASSWORD:"onboarding-paper",B15_BACKTEST_ONBOARDING_PASSWORD:"onboarding-backtest",B04_PAPER_PASSWORD:"runtime-role",
  B04_BACKTEST_PASSWORD:"runtime-role-2",B09_BACKTEST_PASSWORD:"runtime-role-3",B10_OPERATOR_PASSWORD:"runtime-role-4",
  B10_FORWARD_PASSWORD:"runtime-role-5",B12_LINEAR_PAPER_PASSWORD:"runtime-role-6",B12_LINEAR_BACKTEST_PASSWORD:"runtime-role-7",
  B03_HOST:"127.0.0.1",B03_PORT:"55439",TA_BINDINGS:"[]",TA_OIDC_CLIENT_ID:"registered-id"};
 const saved={};for(const [k,v] of Object.entries(source)){saved[k]=process.env[k];process.env[k]=v;}
 try{
  const api=environmentForChildren({TA_RUNTIME:"postgres",...source});
  const worker=environmentForChildren({TA_RUNTIME:"postgres",...source},{worker:true});
  for(const secret of ["do-not-pass","also-do-not-pass","legacy-secret","broker-secret"]){assert.ok(!JSON.stringify(api).includes(secret));assert.ok(!JSON.stringify(worker).includes(secret));}
  assert.equal(api.B04_PAPER_PASSWORD,"runtime-role");assert.equal(api.B15_PAPER_ONBOARDING_PASSWORD,"onboarding-paper");assert.equal(api.B15_BACKTEST_ONBOARDING_PASSWORD,"onboarding-backtest");assert.equal(worker.B15_PAPER_ONBOARDING_PASSWORD,undefined);assert.equal(api.TA_OIDC_CLIENT_SECRET,"oidc-secret");
  assert.equal(worker.B04_PAPER_PASSWORD,"runtime-role");assert.equal(worker.TA_OIDC_CLIENT_SECRET,undefined);
 }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});

test("JSON-valued environment variables survive dotenv serialization and child environment precedence",async()=>{
 const json=JSON.stringify([{...binding,subject:"opaque 'quoted' # sub \\\\path"}]);
 const directory=await mkdtemp(join(tmpdir(),"tradeastra-json-")),path=join(directory,"developer.env");
 try{
  await writeNewProtectedEnvironment(path,serializeLocalEnvironment({TA_BINDINGS:json,TA_OIDC_CLIENT_SECRET:"client 'secret' # \\\\n"}));
  const loaded=await loadLocalEnvironment(path);
  assert.deepEqual(JSON.parse(loaded.TA_BINDINGS),JSON.parse(json));
  assert.equal(loaded.TA_OIDC_CLIENT_SECRET,"client 'secret' # \\\\n");
  const child=environmentForChildren({TA_BINDINGS:loaded.TA_BINDINGS},{worker:true});
  assert.equal(child.TA_BINDINGS,loaded.TA_BINDINGS);
 }finally{await rm(directory,{recursive:true,force:true});}
});

test("legacy Windows setup file repairs and reloads every protected value without identity churn",async()=>{
 const values={TA_BINDINGS:JSON.stringify([{...binding,subject:"opaque 'quoted' # sub \\\\nvalue"}]),
  TA_OIDC_CLIENT_SECRET:"registered 'client' secret # \\\\nvalue",B04_PAPER_PASSWORD:"existing-role-credential"};
 const legacy=Object.entries(values).map(([key,value])=>key+"="+JSON.stringify(value)).join("\r\n")+"\r\n";
 const directory=await mkdtemp(join(tmpdir(),"tradeastra-protected-reload-")),path=join(directory,"developer.env");
 try{
  await writeFile(path,legacy,{encoding:"utf8"});
  const loaded=await loadLocalEnvironment(path);
  assert.deepEqual(loaded,values);
  await repairProtectedEnvironment(path,loaded);
  const reloaded=await loadLocalEnvironment(path);
  assert.deepEqual(reloaded,values);
  assert.ok((await readFile(path,"utf8")).includes("TA_BINDINGS='") );
 }finally{await rm(directory,{recursive:true,force:true});}
});

test("developer startup resumes only the configured existing Compose service",async()=>{
 const {resumeLocalDatabase}=await import("../scripts/local-postgres.mjs");
 const values={...valid,TA_LOCAL_POSTGRES_PROFILE:"container",B03_ADMIN_PASSWORD:"local-test"};
 let probes=0;
 let calls=0;
 await resumeLocalDatabase(values,(file,args,options)=>{
  calls++;
  assert.equal(file,"docker");
  assert.ok(args.includes("start"));
  assert.ok(!args.some(arg=>["up","down","rm"].includes(arg)));
  assert.equal(options.stdio,"ignore");
  return {status:0};
 },async()=>++probes===2);
 assert.equal(calls,1);
 await assert.rejects(resumeLocalDatabase({...values,TA_LOCAL_POSTGRES_PROFILE:"existing"},()=>{
  assert.fail("An external instance must be started by its owner");
 },async()=>false),/LOCAL_DATABASE_UNREACHABLE/);
});

test("Portable EVM Keccak-256 prospective pool identity on Windows and Linux",async()=>{
 const {canonicalBasePool}=await import("../src/marketData/onchain/prospectivePool.ts");
 const {keccak_256}=await import("@noble/hashes/sha3.js");
 assert.equal(Buffer.from(keccak_256(new Uint8Array())).toString("hex"),"c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
 assert.equal(Buffer.from(keccak_256(Buffer.from("abc"))).toString("hex"),"4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45");
 assert.equal(canonicalBasePool(),"0xd0b53d9277642d899df5c87a3966a349a798f224");
});
