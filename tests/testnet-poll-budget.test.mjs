import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createDedicatedPollBudget} from "../src/testnet/pollBudget.ts";
const password="fixture-dedicated-poll-secret-"+"x".repeat(32);
const env={B03_HOST:"127.0.0.1",B03_PORT:"5432",TA_DELTA_POLL_PASSWORD:password};
function fixture(ready=true){
 const calls=[];let ended=0,result=[{allowed:true}],boom=false;
 const pool={on:(event,fn)=>{assert.equal(event,"error");assert.equal(typeof fn,"function");},end:async()=>{ended++;},
   query:async(sql,args)=>{calls.push([sql,args]);if(calls.length===1)return {rows:[{ready}]};if(boom)throw Error("private fixture failure");return {rows:result};}};
 return {calls,ended:()=>ended,make:options=>{assert.deepEqual(options,{host:"127.0.0.1",port:5432,database:"ta_paper",
   user:"ta_paper_poll",password,ssl:false,max:2,connectionTimeoutMillis:3000,query_timeout:5000,
   options:"-c search_path=pg_catalog -c statement_timeout=5s"});return pool;},result:v=>result=v,boom:()=>boom=true};
}
test("dedicated poll configuration cannot use old operator/key, ambient endpoint or malformed credential",async()=>{
 for(const config of [{...env,TA_DELTA_POLL_PASSWORD:undefined,B10_OPERATOR_PASSWORD:password},
   {...env,B10_OPERATOR_PASSWORD:password},{...env,TA_TESTNET_SECRET_KEY:password},{...env,TA_WORKSPACE_SECRET_KEY:password},
   {...env,B04_PAPER_PASSWORD:password},{...env,B03_HOST:"localhost"},{...env,B03_HOST:"remote.invalid"},
   {...env,B03_PORT:"65536"},{...env,B03_PORT:"5432.0"},{...env,B03_PORT:"0"},
   {...env,TA_DELTA_POLL_PASSWORD:"short"},{...env,TA_DELTA_POLL_PASSWORD:password+"\n"}]){
   await assert.rejects(createDedicatedPollBudget(config,()=>assert.fail("must not construct pool")),/configuration required/);
 }
});
test("unready dedicated role and construction failure fail closed, close pool, no raw error",async()=>{
 const f=fixture(false);
 await assert.rejects(createDedicatedPollBudget(env,f.make),/Dedicated poll quota unavailable/);
 assert.equal(f.ended(),1);
 await assert.rejects(createDedicatedPollBudget(env,()=>{throw Error("private credential");}),e=>e.message==="Dedicated poll quota unavailable");
});
test("exact fixed poll ABI only, no arbitrary priority or retry; malformed/failed result denied and close idempotent",async()=>{
 const f=fixture(),budget=await createDedicatedPollBudget(env,f.make);
 assert.deepEqual(Object.keys(budget).sort(),["admit","close"]);assert.equal(Object.isFrozen(budget),true);
 assert.deepEqual(f.calls[0][1],["ta_paper_poll","ta_paper_poll_definer"]);
 for(const v of [-1,86401,1.5,NaN,Infinity,"0",null,undefined,"emergency"])assert.equal(await budget.admit(v),false);
 assert.equal(f.calls.length,1);
 assert.equal(await budget.admit(0),true);
 assert.deepEqual(f.calls.at(-1),["select ta_testnet.admit_poll($1) as allowed",[0]]);
 f.result([{allowed:false}]);assert.equal(await budget.admit(86400),false);
 for(const malformed of [[],[{allowed:"true"}],[{allowed:true},{allowed:true}],[{}]]){
   f.result(malformed);assert.equal(await budget.admit(0),false);
 }
 f.boom();const before=f.calls.length;assert.equal(await budget.admit(0),false);assert.equal(f.calls.length,before+1);
 await Promise.all([budget.close(),budget.close()]);assert.equal(f.ended(),1);
 assert.equal(await budget.admit(0),false);assert.equal(f.calls.length,before+1);
});
test("staged migration is PAPER-only inert ABI, no role creation or grants",()=>{
 const migration=readFileSync(new URL("../db/derivative-migrations/047-testnet-poll-port.sql",import.meta.url),"utf8");
 const sql=migration.replace(/^--.*$/gm,"");
 assert.match(sql,/current_database\(\)<>'ta_paper'/);
 assert.match(sql,/SECURITY INVOKER/);
 assert.match(sql,/select ta_testnet\.admit_request\('poll',cooldown\)/);
 assert.match(sql,/REVOKE ALL ON FUNCTION ta_testnet\.admit_poll\(integer\) FROM PUBLIC/);
 assert.doesNotMatch(sql,/\b(?:CREATE|ALTER)\s+ROLE\b|\bGRANT\b|SECURITY DEFINER/i);
});
