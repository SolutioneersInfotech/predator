import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {createStagedApiIdentityPorts,stagedApiIdentityRoles} from "../src/runtime/stagedApiIdentity.ts";
const pw=()=>randomBytes(32).toString("hex");
const env=()=>({B03_HOST:"127.0.0.1",B03_PORT:"55439",TA_IDENTITY_STORE:"database",...Object.fromEntries(Object.values(stagedApiIdentityRoles).map(s=>[s.key,pw()]))});
function mock(){
 let ready=true;const options=[],queries=[],closed=[];
 const make=opts=>{options.push(opts);return {on:()=>{},end:async()=>closed.push(opts.user),
  query:async(sql,args)=>{queries.push({user:opts.user,sql,args});
   if(sql.includes("with role as"))return {rows:[{ready}]};
   assert.equal(sql,"select * from ta.runtime_bindings($1,$2,$3,$4)");return {rows:[]};}};};
 return {make,options,queries,closed,setReady:v=>{ready=v;}};
}
test("fixed separate API identity/onboarding role manifest, dedicated directory lanes, exact readiness no alias fallback",async()=>{
 const f=mock(),config=env(),ports=await createStagedApiIdentityPorts(config,f.make);
 const roles=Object.values(stagedApiIdentityRoles);
 assert.deepEqual(new Set(f.options.map(x=>x.user)),new Set(roles.map(s=>s.role)));
 for(const opts of f.options){
   const spec=roles.find(s=>s.role===opts.user);assert.ok(spec);assert.equal(opts.database,spec.database);assert.equal(opts.password,config[spec.key]);assert.equal(opts.host,"127.0.0.1");assert.equal(opts.ssl,false);
 }
 for(const s of roles){
   const query=f.queries.find(q=>q.user===s.role&&q.sql.includes("with role as"));
   assert.deepEqual(query.args,[s.role,s.database,s.functions,s.sessionTable]);
 }
 assert.deepEqual(await ports.directory.list(),[]);
 assert.equal(f.queries.at(-1).user,"ta_paper_api_identity");
 f.setReady("true");const before=f.queries.length;await assert.rejects(ports.directory.list(),/unavailable/);
 assert.equal(f.queries.length,before+1);assert.ok(f.queries.at(-1).sql.includes("with role as"));
 f.setReady(true);assert.equal(await ports.verify(),true);
 await ports.close();assert.equal(f.closed.length,f.options.length);
 await ports.auth.close();await ports.directory.close();assert.equal(f.closed.length,f.options.length);
});
test("API identity configuration rejects old/foreign credentials before opening any pool",async()=>{
 const f=mock();
 for(const extra of [{B04_PAPER_PASSWORD:pw()},{B15_PAPER_ONBOARDING_PASSWORD:pw()},{B10_OPERATOR_PASSWORD:pw()},{TA_TESTNET_SECRET_KEY:pw()},{TA_TESTNET_SESSION_PASSWORD:pw()},{B03_HOST:"external.invalid"},{B03_PORT:"65536"},{TA_IDENTITY_STORE:"legacy"},{TA_API_PAPER_IDENTITY_PASSWORD:"short"}])
  await assert.rejects(createStagedApiIdentityPorts({...env(),...extra},f.make),/configuration/);
 const reused=env();reused.TA_API_PAPER_ONBOARDING_PASSWORD=reused.TA_API_PAPER_IDENTITY_PASSWORD;
 await assert.rejects(createStagedApiIdentityPorts(reused,f.make),/configuration/);
 assert.equal(f.options.length,0);
 for(const malformed of [false,"true",1,null]){
  f.setReady(malformed);await assert.rejects(createStagedApiIdentityPorts(env(),f.make),/unavailable/);
 }
 assert.equal(f.closed.length,f.options.length);
});
