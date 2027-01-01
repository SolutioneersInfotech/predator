import test from "node:test";
import assert from "node:assert/strict";
import {createDedicatedSpotAdmission} from "../src/testnet/spotAdmission.ts";
const password="fixture-spot-admission-password-"+"a".repeat(32);
const env={B03_HOST:"127.0.0.1",B03_PORT:"5432",TA_SPOT_ADMISSION_PASSWORD:password};
function fixture(ready=true){
 const calls=[];let ended=0,result=[{allowed:true}],boom=false,pending;
 const pool={on:(e,fn)=>{assert.equal(e,"error");assert.equal(typeof fn,"function");},end:async()=>{ended++;},
   query:async(sql,args)=>{calls.push([sql,args]);if(calls.length===1)return {rows:[{ready}]};if(boom)throw Error("private fixture error");if(pending)await pending;return {rows:result};}};
 return {calls,ended:()=>ended,make:opts=>{assert.deepEqual(opts,{host:"127.0.0.1",port:5432,database:"ta_paper",user:"ta_paper_spot_admission",
   password,ssl:false,max:2,connectionTimeoutMillis:3000,query_timeout:5000,
   options:"-c search_path=pg_catalog -c statement_timeout=5s -c default_transaction_read_only=on"});return pool;},
 result:r=>result=r,boom:()=>boom=true,hold:p=>pending=p};
}
test("distinct fixed loopback read-only connection; no fallback to existing operator or poll credential",async()=>{
 for(const input of [{...env,TA_SPOT_ADMISSION_PASSWORD:undefined,TA_DELTA_POLL_PASSWORD:password},
  {...env,TA_DELTA_POLL_PASSWORD:password},{...env,B10_OPERATOR_PASSWORD:password},{...env,TA_WORKSPACE_SECRET_KEY:password},
  {...env,B03_HOST:"localhost"},{...env,B03_HOST:"remote.invalid"},{...env,B03_PORT:"0"},{...env,B03_PORT:"65536"},
  {...env,TA_SPOT_ADMISSION_PASSWORD:"short"},{...env,TA_SPOT_ADMISSION_PASSWORD:password+"\n"}]){
  await assert.rejects(createDedicatedSpotAdmission(input,()=>assert.fail("must not construct pool")),/configuration required/);
 }
});
test("readiness failure closes pool, gives no private exception",async()=>{
 const f=fixture(false);await assert.rejects(createDedicatedSpotAdmission(env,f.make),/Dedicated spot admission unavailable/);assert.equal(f.ended(),1);
 await assert.rejects(createDedicatedSpotAdmission(env,()=>{throw Error("private credential");}),e=>e.message==="Dedicated spot admission unavailable");
});
test("every gate observation rechecks exact readiness and fixed zero-argument ABI, malformed/error/close denies",async()=>{
 const f=fixture(),gate=await createDedicatedSpotAdmission(env,f.make);
 assert.deepEqual(Object.keys(gate).sort(),["close","open"]);assert.ok(Object.isFrozen(gate));
 assert.equal(await gate.open(),true);
 assert.deepEqual(f.calls[1][1],["ta_paper_spot_admission","ta_paper_spot_admission_definer"]);
 assert.ok(f.calls[1][0].includes(f.calls[0][0]));
 assert.match(f.calls[1][0],/then ta_testnet\.spot_admission_open\(\) else false end as allowed/);
 for(const bad of [[],[{allowed:false}],[{allowed:"true"}],[{allowed:true},{allowed:true}],[{}]]){
  f.result(bad);assert.equal(await gate.open(),false);
 }
 f.result([{allowed:true}]);let done;f.hold(new Promise(r=>done=r));const pending=gate.open();
 await Promise.all([gate.close(),gate.close()]);done();assert.equal(await pending,false);
 assert.equal(f.ended(),1);const before=f.calls.length;assert.equal(await gate.open(),false);assert.equal(f.calls.length,before);
 const ff=fixture(),other=await createDedicatedSpotAdmission(env,ff.make);ff.boom();const count=ff.calls.length;
 assert.equal(await other.open(),false);assert.equal(ff.calls.length,count+1);await other.close();
});
