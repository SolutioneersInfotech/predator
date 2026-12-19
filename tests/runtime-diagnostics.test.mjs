import assert from "node:assert/strict";
import {test} from "node:test";
import {configuration,credentialNames,parseBindings} from "../src/runtime/config.ts";
import {diagnosticFor,RuntimeDiagnosticError} from "../src/runtime/diagnostics.ts";
import {environmentForChildren} from "../scripts/local-env.mjs";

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
  DELTA_TESTNET_API_SECRET:"broker-secret",TA_OIDC_CLIENT_SECRET:"oidc-secret",B04_PAPER_PASSWORD:"runtime-role",
  B04_BACKTEST_PASSWORD:"runtime-role-2",B09_BACKTEST_PASSWORD:"runtime-role-3",B10_OPERATOR_PASSWORD:"runtime-role-4",
  B10_FORWARD_PASSWORD:"runtime-role-5",B12_LINEAR_PAPER_PASSWORD:"runtime-role-6",B12_LINEAR_BACKTEST_PASSWORD:"runtime-role-7",
  B03_HOST:"127.0.0.1",B03_PORT:"55439",TA_BINDINGS:"[]",TA_OIDC_CLIENT_ID:"registered-id"};
 const saved={};for(const [k,v] of Object.entries(source)){saved[k]=process.env[k];process.env[k]=v;}
 try{
  const api=environmentForChildren({TA_RUNTIME:"postgres",...source});
  const worker=environmentForChildren({TA_RUNTIME:"postgres",...source},{worker:true});
  for(const secret of ["do-not-pass","also-do-not-pass","legacy-secret","broker-secret"]){assert.ok(!JSON.stringify(api).includes(secret));assert.ok(!JSON.stringify(worker).includes(secret));}
  assert.equal(api.B04_PAPER_PASSWORD,"runtime-role");assert.equal(api.TA_OIDC_CLIENT_SECRET,"oidc-secret");
  assert.equal(worker.B04_PAPER_PASSWORD,"runtime-role");assert.equal(worker.TA_OIDC_CLIENT_SECRET,undefined);
 }finally{for(const [k,v] of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
