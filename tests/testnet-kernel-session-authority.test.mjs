import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes,randomUUID,createHash} from "node:crypto";
import {createKernelSessionAuthority,kernelSessionRole,kernelSessionDefiner,kernelSessionPassword,kernelSessionBody,kernelSessionFunction} from "../src/runtime/stagedKernelSessionAuthority.ts";
const token=randomBytes(32).toString("base64url"),password=randomBytes(32).toString("hex");
const env={B03_HOST:"127.0.0.1",B03_PORT:"55439",[kernelSessionPassword]:password};
const projection={tenantId:randomUUID(),userId:randomUUID(),sessionRevision:"1",expiresAt:new Date(Date.now()+60000).toISOString(),paperAccountId:randomUUID()};
function mock(){
 let row=projection,ready=true,options,closed=false;const calls=[];
 const query=async(sql,args)=>{
  calls.push({sql,args});
  if(sql.includes("with roles as"))return {rows:[{ready}]};
  if(sql==="select ta_testnet.kernel_session_current($1,$2) as current")return {rows:[{current:row}]};
  assert.ok(["begin","commit","rollback"].includes(sql),sql);return {rows:[]};
 };
 const client={query,release:()=>{}},pool={query,connect:async()=>client,on:()=>{},end:async()=>{closed=true;}};
 return {make:opts=>{options=opts;return pool;},calls,options:()=>options,setRow:v=>{row=v;},setReady:v=>{ready=v;},closed:()=>closed};
}

test("dedicated kernel session pool, token digest only, current exact projection and post-work fence",async()=>{
 const f=mock(),authority=await createKernelSessionAuthority(env,f.make);
 const opts=f.options();assert.equal(opts.user,kernelSessionRole);assert.equal(opts.database,"ta_paper");assert.equal(opts.host,"127.0.0.1");
 assert.equal(opts.max,4);assert.equal(opts.ssl,false);
 const readiness=f.calls[0];assert.deepEqual(readiness.args.slice(0,4),[kernelSessionRole,kernelSessionDefiner,kernelSessionFunction,"v"]);assert.equal(readiness.args[5],kernelSessionBody);
 const count=f.calls.length;assert.equal(await authority.readPassive("bad-token"),null);assert.equal(f.calls.length,count);
 const session=await authority.readPassive(token);
 assert.deepEqual(session,{tenantId:projection.tenantId,userId:projection.userId,sessionRevision:"1",expiresAt:projection.expiresAt,csrfToken:createHash("sha256").update("csrf-v1:"+token).digest("base64url"),permissions:["account.read","stream.read","bot.manage","audit.read"]});
 assert.equal(await authority.canonicalPaperAnchor(session,token),projection.paperAccountId);
 assert.equal(await authority.canonicalPaperAnchor({...session,userId:randomUUID()},token),null);
 assert.equal(await authority.authorize(token,{tenantId:projection.tenantId,mode:"PAPER",accountId:projection.paperAccountId}),true);
 assert.equal(await authority.authorize(token,{tenantId:projection.tenantId,mode:"PAPER",accountId:randomUUID()}),false);
 let calls=0;
 await assert.rejects(authority.withSession(token,{...session,permissions:["account.read","account.read","account.read","account.read"]},async()=>{calls++;}),/unauthorized/);
 assert.equal(calls,0);
 const start=f.calls.length;
 assert.equal(await authority.withSession(token,session,async()=>{calls++;return "result";},projection.paperAccountId),"result");
 assert.deepEqual(f.calls.slice(start).filter(c=>c.sql==="select ta_testnet.kernel_session_current($1,$2) as current").map(c=>c.args[1]),[true,true]);
 await assert.rejects(authority.withSession(token,session,async()=>{calls++;f.setRow(null);return "must not disclose";}),/unavailable/);
 assert.equal(calls,2);assert.equal(f.calls.at(-1).sql,"rollback");
 assert.equal(await authority.readPassive(token),null);
 for(const c of f.calls.filter(c=>c.sql==="select ta_testnet.kernel_session_current($1,$2) as current")){
  assert.deepEqual(c.args[0],createHash("sha256").update(token).digest());assert.equal(typeof c.args[1],"boolean");
 }
 assert.ok(!JSON.stringify(f.calls).includes(token));
 f.setRow(projection);f.setReady(false);await assert.rejects(authority.readPassive(token),/unavailable/);
 await authority.close();assert.equal(f.closed(),true);
});

test("invalid/aliased dedicated role config and malformed projection fail closed, never verified denial",async()=>{
 const f=mock();
 for(const extra of [{B03_HOST:"external.invalid"},{B03_PORT:"65536"},{B04_PAPER_PASSWORD:password},{TA_TESTNET_SECRET_KEY:password},{[kernelSessionPassword]:"short"}])
   await assert.rejects(createKernelSessionAuthority({...env,...extra},f.make),/configuration/);
 for(const malformed of [false,"true",1,null]){f.setReady(malformed);await assert.rejects(createKernelSessionAuthority(env,f.make),/unavailable/);}
 f.setReady(true);const authority=await createKernelSessionAuthority(env,f.make);
 for(const row of [{...projection,issuer:"hidden"}, {...projection,sessionRevision:"01"}, {...projection,paperAccountId:"invalid"}, {...projection,expiresAt:"bad"}]){
  f.setRow(row);await assert.rejects(authority.readPassive(token),/unavailable/);
 }
 f.setRow({...projection,expiresAt:new Date(Date.now()-1000).toISOString()});assert.equal(await authority.readPassive(token),null);
 await authority.close();
});
