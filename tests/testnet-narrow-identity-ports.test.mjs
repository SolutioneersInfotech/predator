import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID,randomBytes,createHash} from "node:crypto";
import {createTestnetScopeAuthority,createTestnetRetirementAttester} from "../src/testnet/narrowIdentityPorts.ts";
const authorityPassword="a".repeat(64),attestationPassword="b".repeat(64),env={B03_HOST:"127.0.0.1",B03_PORT:"5432",TA_TESTNET_AUTHORITY_PASSWORD:authorityPassword,TA_TESTNET_ATTESTATION_PASSWORD:attestationPassword};
const session={tenantId:randomUUID(),userId:randomUUID(),sessionRevision:"1",expiresAt:new Date(Date.now()+60000).toISOString(),csrfToken:randomBytes(32).toString("base64url"),permissions:["account.read","bot.manage","audit.read"]};
const token=randomBytes(32).toString("base64url"),scope={tenantId:session.tenantId,memberId:session.userId};
const proof={scope,id:randomUUID(),request:randomUUID(),confirmation:"delete",revision:"1",generation:"1",verifiedAt:new Date().toISOString(),localDigest:"a".repeat(64)};
function mock(kind){
 const calls=[];let ready=true,result=[{ok:true}],error=false,closed=0;
 return {calls,make:o=>{assert.equal(o.host,"127.0.0.1");assert.equal(o.database,"ta_paper");assert.equal(o.user,"ta_paper_testnet_"+kind);assert.equal(o.password,kind==="authority"?authorityPassword:attestationPassword);
  return {on(){},end:async()=>{closed++;},query:async(sql,args)=>{calls.push({sql,args});if(error)throw Error("private error");return {rows:sql.includes(" as ready")?[{ready}]:result};}};
 },setReady:v=>ready=v,setResult:v=>result=v,fail:()=>error=true,closed:()=>closed};
}
test("fixed separate credentials and no raw error/fallback",async()=>{
 for(const [factory,key] of [[createTestnetScopeAuthority,"TA_TESTNET_AUTHORITY_PASSWORD"],[createTestnetRetirementAttester,"TA_TESTNET_ATTESTATION_PASSWORD"]]){
  for(const e of [{...env,[key]:undefined},{...env,B03_HOST:"localhost"},{...env,B03_PORT:"65536"},{...env,B10_OPERATOR_PASSWORD:env[key]},{...env,[key]:"short"}])await assert.rejects(factory(e,()=>assert.fail("must not connect")),/configuration required/);
 }
 const f=mock("authority");f.setReady(false);await assert.rejects(createTestnetScopeAuthority(env,f.make),/unavailable/);assert.equal(f.closed(),1);
});
test("worker predicate no enumeration, fresh proof per call, malformed denied",async()=>{
 const f=mock("authority"),p=await createTestnetScopeAuthority(env,f.make);
 assert.equal(await p.allowed(scope),true);assert.deepEqual(f.calls.at(-1),{sql:"select ta_testnet.execution_scope_allowed($1,$2) as ok",args:[scope.tenantId,scope.memberId]});
 const n=f.calls.length;assert.equal(await p.allowed({tenantId:null,memberId:scope.memberId}),false);assert.equal(f.calls.length,n);
 f.setReady(false);await assert.rejects(p.allowed(scope),/unavailable/);f.setReady(true);f.setResult([{ok:"true"}]);await assert.rejects(p.allowed(scope),/unavailable/);f.setResult([{ok:false}]);assert.equal(await p.allowed(scope),false);
 f.fail();await assert.rejects(p.allowed(scope),/unavailable/);await p.close();await p.close();assert.equal(f.closed(),1);await assert.rejects(p.allowed(scope),/unavailable/);
});
test("witness only inside authenticated callback; no raw token, one use, no reuse or cross-scope",async()=>{
 const f=mock("attestation"),p=await createTestnetRetirementAttester(env,f.make);
 let held=false,escaped;
 const auth={withSession:async(t,s,w)=>{assert.equal(t,token);assert.equal(s,session);held=true;try{return await w();}finally{held=false;}}};
 await p.withWitness(auth,token,session,async w=>{assert.ok(held);escaped=w;await w("99",proof);await assert.rejects(w("99",proof),/denied/);});
 const last=f.calls.at(-1);assert.match(last.sql,/attest_retirement\(\$1::xid8/);assert.deepEqual(last.args[1],createHash("sha256").update(token).digest());assert.ok(!JSON.stringify(last).includes(token));assert.equal(held,false);
 const n=f.calls.length;await assert.rejects(escaped("99",proof),/denied/);assert.equal(f.calls.length,n);
 await assert.rejects(p.withWitness(auth,token,session,w=>w("99",{...proof,scope:{...scope,memberId:randomUUID()}})),/denied/);assert.equal(f.calls.length,n);
 const denied={withSession:async()=>{throw Error("unauthorized");}};await assert.rejects(p.withWitness(denied,token,session,()=>assert.fail("must not witness")),/unauthorized/);
 f.setReady(false);await assert.rejects(p.withWitness(auth,token,session,w=>w("99",proof)),/denied/);await p.close();
});
