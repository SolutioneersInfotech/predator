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
import {selfProfile} from "../src/runtime/selfProfile.ts";
import {brokerConnections} from "../src/brokers/upstox/router.ts";

test("workspace link admission, member revocation, protected storage and Upstox ownership",async t=>{
 const origin="https://terminal.invalid",issuer="https://"+randomUUID()+".invalid";
 const generate=()=>randomBytes(32).toString("hex");
 const env={...process.env,B15_PAPER_ONBOARDING_PASSWORD:generate(),B15_BACKTEST_ONBOARDING_PASSWORD:generate()};
 execFileSync(process.execPath,["db/scripts/provision-onboarding.mjs"],{env,stdio:"pipe"});
 const d=identityDirectory(env),paper=await admin("ta_paper"),bt=await admin("ta_backtest");
 const auth=createSessionAuthority(env,true,[],{allowFixture:false,namedWorkspaces:true,permissions:async r=>permissionsForIdentity(
  [...await d.list(r.issuer,r.subject),...await d.memberships(r.issuer,r.subject)],r)});
 t.after(async()=>{await auth.close();await d.close();await paper.end();await bt.end()});
 for(const c of [paper,bt])await c.query("insert into ta.onboarding_policy values($1,true,now()+interval '1 hour',4,'synthetic-paper-v1')",[issuer]);
 async function user(){
  const sub=randomUUID(),b=await d.enroll(issuer,sub);
  return {...await auth.issue(issuer,sub,b.tenantId),subject:sub};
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
 extension.use("/profile",selfProfile(d,auth));
 extension.use("/broker-connections",broker.router);
 app.use("/api/v1",sessionRouter(origin,auth,{revoke(){}},undefined,extension));
 const server=app.listen(0,"127.0.0.1");
 t.after(()=>{broker.close();server.close()});await once(server,"listening");
 const root="http://127.0.0.1:"+server.address().port+"/api/v1";
 const request=(user,body,path="/workspace-access",csrf=user.session.csrfToken,extra="")=>fetch(root+path,{
   method:body?"POST":"GET",redirect:"manual",body:JSON.stringify(body),
   headers:{origin,"Content-Type":"application/json","X-CSRF-Token":csrf,cookie:"__Host-ta_session="+user.token+extra}});
 const ok=async(...args)=>{const res=await request(...args);assert.equal(res.status,200);return res.json()};
 assert.equal((await ok(a,undefined,"/profile")).displayName,null);
 assert.equal((await ok(c,undefined,"/profile")).displayName,null);
 for(const bad of ["", " ", " Edge ", "x".repeat(81), "Line\nBreak", "Invisible\u202e", 3, {}])
  assert.equal((await request(a,{displayName:bad},"/profile")).status,422);
 assert.equal((await request(a,{displayName:"Alice",tenantId:c.session.tenantId},"/profile")).status,422);
 assert.equal((await request(a,undefined,"/profile?member="+c.session.userId)).status,422);
 assert.equal((await request(a,{displayName:"Alice"},"/profile","bad")).status,403);
 assert.equal((await request({...a,token:""},undefined,"/profile")).status,401);
 const response=await request(a,{displayName:"Alice 🚀"},"/profile");
 assert.equal(response.status,200);assert.match(response.headers.get("cache-control"),/no-store/);
 assert.deepEqual(await response.json(),{displayName:"Alice 🚀"});
 assert.equal((await ok(c,undefined,"/profile")).displayName,null);
 assert.equal((await ok(a,undefined,"/profile")).displayName,"Alice 🚀");
 assert.ok(!JSON.stringify(await ok(a,undefined,"/session")).includes("Alice"));
 assert.ok(!JSON.stringify(await ok(a)).includes("Alice"));
 const old=await auth.issue(issuer,c.subject,c.session.tenantId);
 assert.deepEqual(await ok(old,{displayName:"Charlie"},"/profile"),{displayName:"Charlie"});
 await auth.revoke(old.token,old.session.csrfToken);
 assert.equal((await request(old,undefined,"/profile")).status,401);
 const fresh=await auth.issue(issuer,c.subject,c.session.tenantId);
 assert.equal((await ok(fresh,undefined,"/profile")).displayName,"Charlie");
 assert.deepEqual(await ok(fresh,{displayName:null},"/profile"),{displayName:null});
 assert.equal((await ok(c,undefined,"/profile")).displayName,null);
 await assert.rejects(paper.query("select ta.self_display_name($1,$2,false,null)",[a.session.tenantId,c.session.userId]),{code:"42501"});
 assert.equal((await ok(a)).role,"owner");
 assert.equal((await ok(a)).canRenameWorkspace,true);
 const label=(await ok(a,undefined,"/tenants")).items[0];
 assert.equal(label.displayName,"Workspace "+a.session.tenantId);
 for(const name of ["", "   ", " Edge ", "x".repeat(81), "Line\nBreak", "Invisible\u202e"])assert.equal((await request(a,{action:"rename",name})).status,422);
 assert.equal((await request(a,{action:"rename",name:"Home desk",tenantId:c.session.tenantId})).status,422);
 assert.equal((await request(a,{action:"rename",name:"Home desk"},undefined,"bad")).status,403);
 await ok(a,{action:"rename",name:"Home desk"});
 await ok(a,{action:"rename",name:"Home desk"});
 assert.equal((await ok(a,undefined,"/tenants")).items[0].displayName,"Home desk");
 assert.equal((await ok(c,undefined,"/tenants")).items[0].displayName,"Workspace "+c.session.tenantId);
 assert.equal((await paper.query("select count(*)::int as n from ta.workspace_audit where tenant_id=$1 and action='renamed'",[a.session.tenantId])).rows[0].n,1);
 await assert.rejects(paper.query("select ta.workspace_rename($1,$2,$3)",[a.session.tenantId,c.session.userId,"Cross-tenant"]),{code:"42501"});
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
 assert.equal((await ok(guest,undefined,"/profile")).displayName,null);
 assert.deepEqual(await ok(guest,{displayName:"Beth"},"/profile"),{displayName:"Beth"});
 const homeSession=await auth.issue(issuer,b.subject,b.session.tenantId);
 assert.equal((await ok(homeSession,undefined,"/profile")).displayName,"Beth");
 assert.equal((await ok(a,undefined,"/profile")).displayName,"Alice 🚀");
 assert.ok(!JSON.stringify(await ok(a)).includes("Beth"));
 assert.equal((await ok(guest)).canRenameWorkspace,false);
 assert.equal((await ok(guest,undefined,"/tenants")).items.find(t=>t.tenantId===a.session.tenantId).displayName,"Home desk");
 assert.equal((await request(guest,{action:"rename",name:"Guest overwrite"})).status,403);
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
 assert.equal((await ok(guest)).canRenameWorkspace,false);
 assert.equal((await request(guest,{action:"rename",name:"Admin overwrite"})).status,403);
 assert.equal((await ok(a,undefined,"/tenants")).items[0].displayName,"Home desk");
 assert.ok(!guest.session.permissions.includes("bot.manage"));
 assert.equal((await request(guest,{action:"remove",id:a.session.userId})).status,403);
 // Hold the guest identity fence, prove a raw mutation fails NOWAIT,
 // then start two owner revocation retries. Neither may consume the
 // directory capacity needed by the guest's load and confirmation.
 let removals,settled=0;
 await auth.withSession(guest.token,guest.session,async()=>{
   await assert.rejects(paper.query("select ta.workspace_control($1,$2,'remove',$3)",
     [a.session.tenantId,a.session.userId,{id}]),{code:"55P03"});
   removals=Promise.allSettled([1,2].map(()=>d.control(a.session.tenantId,a.session.userId,"remove",{id})
     .finally(()=>{settled++;})));
   const personal=(await access.load(guest.session)).get(sandbox.environment);
   assert.ok(personal);
   assert.equal(await access.current(guest.session,sandbox.environment,personal.revision),true);
   await access.confirm(guest.session,sandbox.environment,personal);
   assert.equal(settled,0);
 });
 const results=await removals;
 assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
 assert.equal(results.find(r=>r.status==="rejected").reason.code,"42501");
 assert.equal((await d.memberships(undefined,undefined,a.session.tenantId,id)).length,0);
 assert.ok([401,403].includes((await request(guest)).status));
 assert.ok([401,403].includes((await request(guest,undefined,"/profile")).status));
 assert.ok([401,403].includes((await request(guest,{displayName:"Revoked"},"/profile")).status));
 assert.equal((await ok(homeSession,undefined,"/profile")).displayName,"Beth");
});
