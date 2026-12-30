import {test} from "node:test";
import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import {execFileSync} from "node:child_process";
import {once} from "node:events";
import express from "express";
import {admin} from "../db/scripts/admin.mjs";
import {identityDirectory} from "../src/runtime/directory.ts";
import {permissionsForIdentity} from "../src/runtime/config.ts";
import {createSessionAuthority} from "../src/session/authority.ts";
import {sessionRouter} from "../src/session/router.ts";
import {workspaceAccess,pendingInvitation} from "../src/runtime/workspaceAccess.ts";
import {brokerConnections} from "../src/brokers/upstox/router.ts";

test("workspace link admission, member revocation, protected storage and Upstox ownership",async t=>{
 const origin="https://terminal.invalid",issuer="https://"+randomUUID()+".invalid";
 const generate=()=>randomBytes(32).toString("hex");
 const env={...process.env,B15_PAPER_ONBOARDING_PASSWORD:generate(),B15_BACKTEST_ONBOARDING_PASSWORD:generate()};
 execFileSync(process.execPath,["db/scripts/provision-onboarding.mjs"],{env,stdio:"pipe"});
 const d=identityDirectory(env),paper=await admin("ta_paper"),bt=await admin("ta_backtest");
 const auth=createSessionAuthority(env,true,[],{allowFixture:false,permissions:async r=>permissionsForIdentity(
  [...await d.list(r.issuer,r.subject),...await d.memberships(r.issuer,r.subject)],r)});
 t.after(async()=>{await auth.close();await d.close();await paper.end();await bt.end()});
 for(const c of [paper,bt])await c.query("insert into ta.onboarding_policy values($1,true,now()+interval '1 hour',4,'synthetic-paper-v1')",[issuer]);
 async function user(){
  const sub=randomUUID(),b=await d.enroll(issuer,sub);
  return auth.issue(issuer,sub,b.tenantId);
 }
 const a=await user(),b=await user(),c=await user();
 const key=generate(),access=workspaceAccess(d,auth,key);
 let owner="PERSONAL1";
 const broker=brokerConnections({},origin,auth,async(input,init)=>{
  const url=new URL(input);
  if(url.origin==="https://sandbox.dhan.co"){
   assert.equal(url.pathname,"/v2/fundlimit");
   assert.equal(init.method,"GET");
   return Response.json({dhanClientId:"123456"});
  }
  assert.equal(url.origin,"https://api.upstox.com");
  if(url.pathname==="/v2/login/authorization/token")return Response.json({user_id:owner,access_token:generate()});
  assert.equal(init.method,"GET");assert.equal(url.pathname,"/v2/user/profile");
  return Response.json({status:"success",data:{broker:"UPSTOX",user_id:owner,is_active:true}});
 },Date.now,undefined,access);
 const app=express(),extension=express.Router();
 app.post("/api/v1/workspace-invitation",...pendingInvitation(origin));
 app.get(broker.callback,broker.finish);
 extension.use("/workspace-access",access.router);
 extension.use("/broker-connections",broker.router);
 app.use("/api/v1",sessionRouter(origin,auth,{revoke(){}},undefined,extension));
 const server=app.listen(0,"127.0.0.1");
 t.after(()=>{broker.close();server.close()});await once(server,"listening");
 const root="http://127.0.0.1:"+server.address().port+"/api/v1";
 const request=(user,body,path="/workspace-access",csrf=user.session.csrfToken,extra="")=>fetch(root+path,{
   method:body?"POST":"GET",redirect:"manual",body:JSON.stringify(body),
   headers:{origin,"Content-Type":"application/json","X-CSRF-Token":csrf,cookie:"__Host-ta_session="+user.token+extra}});
 const ok=async(...args)=>{const res=await request(...args);assert.equal(res.status,200);return res.json()};
 assert.equal((await ok(a)).role,"owner");
 assert.equal((await request(a,{action:"invite",role:"viewer"},undefined,"bad")).status,403);
 assert.equal((await request(a,{action:"invite",role:"admin"})).status,422);
 const cancelled=await ok(a,{action:"invite",role:"analyst"});
 await ok(a,{action:"cancel",id:(await ok(a)).invitations[0].id});
 assert.equal((await request(c,{action:"join",token:cancelled.token})).status,403);
 const {token}=await ok(a,{action:"invite",role:"viewer"});
 const cookie=(await request(b,{token},"/workspace-invitation")).headers.get("set-cookie");
 assert.match(cookie,/HttpOnly.*Secure.*SameSite=Lax/);
 const joined=await ok(b,{action:"join",token:null},undefined,undefined,"; "+cookie.split(";")[0]);
 assert.equal(joined.tenantId,a.session.tenantId);
 assert.equal((await request(c,{action:"join",token})).status,403);
 const guest=await auth.switchTenant(b.token,joined.tenantId,b.session.csrfToken);
 assert.equal((await ok(guest)).role,"viewer");
 assert.equal((await request(guest,{action:"invite",role:"viewer"})).status,403);
 const id=guest.session.userId;
 assert.equal((await request(c,{action:"role",id,role:"admin"})).status,403);
 const secret=generate(),environment="upstox-read";
 const data={action:"save",previous:null,accountId:owner,clientId:"test-client",secret,environment,expires:Date.now()+3600000,consent:true};
 assert.equal((await request(guest,data)).status,403);
 await ok(a,{action:"role",id,role:"analyst"});
 assert.equal((await ok(guest)).role,"analyst");
 assert.equal((await request(a,{...data,environment:"LIVE"})).status,422);
 await ok(a,data);
 assert.equal((await request(a,data)).status,409);
 assert.equal((await request(c,data)).status,409);
 const info=await ok(a);
 assert.equal(info.saved.length,1);
 assert.equal((await ok(c)).saved.length,0);
 const stored=await d.control(a.session.tenantId,a.session.userId,"load",{});
 assert.ok(!JSON.stringify([info,stored]).includes(secret));
 assert.equal((await workspaceAccess(d,auth,key).load(a.session)).get(environment).accountId,owner);
 await assert.rejects(workspaceAccess(d,auth,generate()).load(a.session));
 const connect=async(user)=>{
  const {authorizationUrl}=await ok(user,{environment},"/broker-connections/upstox/connect");
  const state=new URL(authorizationUrl).searchParams.get("state");
  assert.ok(state);assert.ok(!authorizationUrl.includes(secret));
  return request(user,undefined,"/broker-connections/upstox/callback?code=fixture&state="+state);
 };
 owner="OTHER";assert.equal((await connect(a)).status,403);
 owner=data.accountId;assert.equal((await connect(a)).status,303);
 await ok(c,{...data,secret:generate()});
 assert.equal((await connect(c)).status,403);
 await ok(a,{action:"forget",previous:info.saved[0].revision,environment});
 assert.equal((await request(a,{environment},"/broker-connections/upstox/connect")).status,403);
 const sandbox={action:"save",previous:null,environment:"dhan-sandbox",token:generate(),
    expires:Date.now()+3600000,accountId:"123456",consent:true};
 await ok(guest,sandbox);
 assert.equal((await request(guest,{...sandbox,environment:"dhan-read"})).status,409);
 assert.equal((await request(guest,{environment:sandbox.environment},"/broker-connections/dhan-sandbox/connect")).status,204);
 const profiles=(await ok(guest,undefined,"/broker-connections")).items;
 assert.equal(profiles.find(p=>p.environment==="dhan-sandbox").connection,"connected");
 assert.equal(profiles.find(p=>p.environment==="dhan-read").connection,"unavailable");
 assert.equal((await ok(a)).saved.length,0);
 await ok(a,{action:"role",id,role:"admin"});
 assert.equal((await ok(guest)).role,"admin");
 assert.ok(!guest.session.permissions.includes("bot.manage"));
 assert.equal((await request(guest,{action:"remove",id:a.session.userId})).status,403);
 // Reproduce a guest session holding the identity fence while an owner
 // revokes the guest on a separate directory connection. A concurrent load
 // and confirmation must complete, then the queued revocation must succeed.
 let removal;
 await auth.withSession(guest.token,guest.session,async()=>{
   removal=d.control(a.session.tenantId,a.session.userId,"remove",{id});
   // Wait for the owner transaction to actually block on the guest row,
   // rather than relying on a timing-sensitive sleep.
   const deadline=Date.now()+3000;
   let waiting=false;
   while(Date.now()<deadline){
     const {rows:[row]}=await paper.query(`select exists(select 1 from pg_stat_activity
       where usename='ta_paper_onboarding' and wait_event_type='Lock'
         and query like 'select ta.workspace_control%') as waiting`);
     if(row.waiting){waiting=true;break;}
     await new Promise(r=>setTimeout(r,20));
   }
   assert.equal(waiting,true);
   const personal=(await access.load(guest.session)).get(sandbox.environment);
   assert.ok(personal);
   assert.equal(await access.current(guest.session,sandbox.environment,personal.revision),true);
   await access.confirm(guest.session,sandbox.environment,personal);
 });
 await removal;

 assert.equal((await d.memberships(undefined,undefined,a.session.tenantId,id)).length,0);
 assert.ok([401,403].includes((await request(guest)).status));
});
