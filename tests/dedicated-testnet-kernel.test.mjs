import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createDedicatedTestnetKernelPool,validateDedicatedKernelCredentialEnvironment,validateDedicatedTestnetKernelPool,dedicatedKernelPrivilegeFacts} from "../src/testnet/dedicatedKernelStorage.ts";
import {createDedicatedStableTestnetKernel} from "../src/runtime/dedicatedStableTestnetKernel.ts";
const env={B03_HOST:"127.0.0.1",B03_PORT:"5432",TA_PROFILE:"gcp-loopback",TA_RUNTIME:"postgres",TA_IDENTITY_STORE:"database",
 TA_EXECUTION_MODE:"PAPER",TA_TESTNET_ARMED:"0",TA_TESTNET_KERNEL_PASSWORD:"K".repeat(32),
 TA_TESTNET_AUTHORITY_PASSWORD:"A".repeat(32),TA_TESTNET_SECRET_KEY:"V".repeat(32)};

test("dedicated kernel accepts only fixed execution credentials; no broad or shared role aliases",async()=>{
 assert.doesNotThrow(()=>validateDedicatedKernelCredentialEnvironment(env));
 for(const changes of [{B10_OPERATOR_PASSWORD:"O".repeat(32)},{B04_PAPER_PASSWORD:"B".repeat(32)},
  {TA_TESTNET_ATTESTATION_PASSWORD:"T".repeat(32)},{TA_API_PAPER_IDENTITY_PASSWORD:"I".repeat(32)},
  {B03_ADMIN_PASSWORD:"Q".repeat(32)},{DATABASE_URL:"unknown"},{REDIS_URL:"unknown"},{TA_BINDINGS:"[]"},
  {TA_TESTNET_AUTHORITY_PASSWORD:env.TA_TESTNET_KERNEL_PASSWORD},{TA_TESTNET_SECRET_KEY:env.TA_TESTNET_AUTHORITY_PASSWORD},
  {TA_TESTNET_KERNEL_PASSWORD:"short"},{TA_TESTNET_AUTHORITY_PASSWORD:undefined},{TA_TESTNET_SECRET_KEY:"x\n"+"Q".repeat(40)},
  {B03_HOST:"localhost"},{B03_PORT:"65536"},{B03_PORT:"05432"},{TA_IDENTITY_STORE:"memory"},{TA_EXECUTION_MODE:"LIVE"}]){
  assert.throws(()=>createDedicatedTestnetKernelPool({...env,...changes}),{message:"Dedicated TESTNET kernel storage configuration required"});
 }
 const pool=createDedicatedTestnetKernelPool(env);
 try{
  assert.equal(pool.options.user,"ta_paper_testnet_kernel");assert.equal(pool.options.host,"127.0.0.1");
  assert.equal(pool.options.database,"ta_paper");assert.equal(pool.options.ssl,false);
  assert.match(pool.options.options,/search_path=pg_catalog/);
 }finally{await pool.end();}
});

test("dedicated readiness exact manifest, explicit result and fixed sanitized error",async()=>{
 const m=JSON.parse(readFileSync(new URL("../docs/runtime/fixtures/b29-kernel-privileges.json",import.meta.url)));
 const expected=[];
 for(const [n,ps] of Object.entries(m.kernel.tables))for(const p of ps)expected.push("table:ta_testnet."+n+":"+p);
 for(const [n,ps] of Object.entries(m.kernel.columns))for(const p of ps)expected.push("column:ta_testnet."+n+":"+p);
 for(const n of m.kernel.sequences)expected.push("sequence:ta_testnet."+n+":USAGE");
 for(const n of m.kernel.functions)expected.push("function:ta_testnet."+n+":EXECUTE");
 for(const n of m.publicTaFunctions)expected.push("function:ta."+n+":EXECUTE");
 assert.deepEqual(dedicatedKernelPrivilegeFacts,expected.sort());assert.ok(Object.isFrozen(dedicatedKernelPrivilegeFacts));
 await validateDedicatedTestnetKernelPool({query:async(sql,args)=>{
   assert.match(sql,/current_user=\$1 and session_user=\$1/);
   assert.deepEqual(args,["ta_paper_testnet_kernel",expected]);return {rows:[{ready:true}]};
 }});
 for(const response of [{rows:[]},{rows:[{ready:"t"}]},{rows:[{ready:true},{ready:true}]},{rows:[{ready:false}]}])
   await assert.rejects(validateDedicatedTestnetKernelPool({query:async()=>response}),{message:"Dedicated TESTNET kernel storage unavailable"});
 await assert.rejects(validateDedicatedTestnetKernelPool({query:async()=>{throw Error("not-for-reporting");}}),{message:"Dedicated TESTNET kernel storage unavailable"});
});

test("dedicated composition without physical owner or with broad credentials never opens transport",async()=>{
 const lost=new AbortController(),shutdown=new AbortController();lost.abort();
 let gets=0;
 const transport=async()=>{gets++;assert.fail("no transport");};
 const noOwner=createDedicatedStableTestnetKernel({env,ownerLost:lost.signal,shutdown:shutdown.signal,transport});
 await assert.rejects(noOwner.start(),/unavailable/);assert.equal(noOwner.state,"closed");
 const owner=new AbortController();
 const invalid=createDedicatedStableTestnetKernel({env:{...env,B04_PAPER_PASSWORD:"Z".repeat(32)},ownerLost:owner.signal,shutdown:shutdown.signal,transport});
 await assert.rejects(invalid.start(),/unavailable/);assert.equal(invalid.state,"closed");
 await assert.rejects(invalid.start(),/already started or closed/);assert.equal(gets,0);
});
