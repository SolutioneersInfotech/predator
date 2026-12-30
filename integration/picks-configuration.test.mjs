import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID,randomBytes} from "node:crypto";
import {execFileSync} from "node:child_process";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {admin} from "../db/scripts/admin.mjs";
import {identityDirectory} from "../src/runtime/directory.ts";
import {applyProfiles,mergeBindings,permissionsForIdentity} from "../src/runtime/config.ts";
import {createSessionAuthority} from "../src/session/authority.ts";
import {createFuturesStore} from "../src/derivatives/store.ts";
import {job} from "../tests/fixtures/market-window.mjs";
import express from "express";
import {once} from "node:events";
import {sessionRouter} from "../src/session/router.ts";
import {picksRouter} from "../src/picks/router.ts";
import {bindSessionAccounts} from "../src/demo/profile.ts";

test("approved profiles, operator preview, no self grant, session refresh and scoped scanner lifecycle",async t=>{
 const issuer="https://"+randomUUID()+".invalid",profile="picks-"+randomUUID().slice(0,8),env={...process.env,TA_IDENTITY_STORE:"database",
 B15_PAPER_ONBOARDING_PASSWORD:randomBytes(32).toString("hex"),B15_BACKTEST_ONBOARDING_PASSWORD:randomBytes(32).toString("hex")};
 execFileSync(process.execPath,["db/scripts/provision-onboarding.mjs"],{env,stdio:"pipe"});
 const directory=identityDirectory(env),paper=await admin("ta_paper"),backtest=await admin("ta_backtest"),store=createFuturesStore("PAPER",env);
 const authority=createSessionAuthority(env,false,[],{allowFixture:false,namedWorkspaces:true,permissions:async r=>permissionsForIdentity(applyProfiles(mergeBindings([],await directory.list(r.issuer,r.subject),await directory.memberships(r.issuer,r.subject)),await directory.profileGrants(r.tenant_id,r.user_id)),r)});
 t.after(()=>Promise.all([directory.close(),paper.end(),backtest.end(),store.close(),authority.close()]));
 for(const db of [paper,backtest])await db.query("insert into ta.onboarding_policy values($1,true,clock_timestamp()+interval '1 hour',5,'synthetic-paper-v1')",[issuer]);
 const a=await directory.enroll(issuer,randomUUID()),other=await directory.enroll(issuer,randomUUID());
 const session=await authority.issue(a.issuer,a.subject,a.tenantId);
 const foreignSession=await authority.issue(other.issuer,other.subject,other.tenantId);
 const origin="https://picks.invalid",app=express(),extension=express.Router(),picks=picksRouter({...env,TA_MARKET_PICKS:"0",TA_SYNTHETIC_PICKS:"0"},authority,directory);
 extension.use(async(_req,res,next)=>{const q=res.locals.session;const b=[...await directory.list(),...await directory.memberships()].find(x=>x.memberId===q.userId&&x.tenantId===q.tenantId);if(!b)return res.sendStatus(403);bindSessionAccounts(q,b.accounts);next();});
 extension.use("/expert-picks",picks.router);
 app.use("/api/v1",sessionRouter(origin,authority,{revoke(){}},undefined,extension));
 const server=app.listen(0,"127.0.0.1");await once(server,"listening");
 t.after(async()=>{server.close();await picks.close();});
 const request=(auth,path,body,csrf=auth.session.csrfToken)=>fetch("http://127.0.0.1:"+server.address().port+"/api/v1/expert-picks"+path,{
   method:body?"POST":"GET",body:body?JSON.stringify(body):undefined,headers:{origin,"Content-Type":"application/json","X-CSRF-Token":csrf,cookie:"__Host-ta_session="+auth.token}});
 assert.equal((await request(session,"/settings")).status,403);

 assert.ok(session.session.permissions.includes("bot.manage"));assert.ok(!session.session.permissions.includes("picks.read"));
 // Default shared discovery needs neither permission onboarding, private
 // scanner flag nor broker setup. Two active identities get identical
 // immutable synthetic data and cannot target another workspace.
 const discovery=async who=>{const res=await request(who,"/discovery");assert.equal(res.status,200);return res.json();};
 const counts=async()=>Promise.all(["pick_fact","pick_notice","lab_pick_replay","market_scan","outbox","posting"].map(async table=>
  (await paper.query("select count(*)::int n from ta."+table+" where tenant_id=$1",[a.tenantId])).rows[0].n));
 const initialFacts=await counts();
 const shared=await discovery(session);
 assert.equal(shared.origin,"SIMULATED");assert.equal(shared.environment,"LAB");assert.equal(shared.evaluation,"COMPLETE");
 assert.ok(shared.items.length&&shared.items.every(p=>p.previewAuthority==="NONE"));
 assert.deepEqual(await discovery(foreignSession),shared);
 assert.equal((await request(session,"/discovery?tenantId="+other.tenantId)).status,422);
 assert.equal((await request(session,"/discovery",undefined,"bad-csrf")).status,403);
 assert.equal((await request(session,"/discovery",{action:"publish"})).status,405);
 const anonymous=await fetch("http://127.0.0.1:"+server.address().port+"/api/v1/expert-picks/discovery");
 assert.equal(anonymous.status,401);
 for(const path of ["","/lab","/market-data","/settings"])assert.equal((await request(session,path)).status,403);
 assert.deepEqual(await counts(),initialFacts);
 await paper.query("insert into ta.workspace_permission_profile values($1,array['picks.read','research.read','strategy.read','notifications.manageOwn','research.run'],true)",[profile]);
 const scope={tenantId:a.tenantId,memberId:a.memberId,accountId:a.accounts.PAPER};
 const foreign={tenantId:other.tenantId,memberId:other.memberId,accountId:other.accounts.PAPER};
 const op=(action,tenant=a.tenantId,member=a.memberId)=>paper.query("select ta.workspace_profile_apply($1,null,$2,$3,$4) as value",[tenant,member,profile,action]).then(r=>r.rows[0].value);
 assert.equal((await op("preview")).assigned,false);
 assert.equal((await paper.query("select count(*)::int n from ta.workspace_permission_audit where profile_id=$1",[profile])).rows[0].n,0);
 await assert.rejects(directory.profileControl(a.tenantId,a.memberId,"assign",{memberId:a.memberId,profileId:profile}));
 await assert.rejects(op("assign",a.tenantId,other.memberId));
 await paper.query("insert into ta.workspace_permission_admin values($1,$2,$3,now()+interval '1 hour')",[a.tenantId,a.memberId,profile]);
 assert.equal((await directory.profileControl(a.tenantId,a.memberId,"status")).profiles.length,1);
 await assert.rejects(directory.profileControl(a.tenantId,a.memberId,"assign",{memberId:a.memberId,profileId:profile}));
 await assert.rejects(directory.profileControl(a.tenantId,a.memberId,"assign",{memberId:other.memberId,profileId:profile}));
 assert.equal((await op("assign")).changed,true);
 assert.equal((await op("assign")).changed,false);
 const noRights=await request(session,"/settings");assert.equal(noRights.status,200);assert.deepEqual(await noRights.json(),{featureEnabled:false,reason:"no_approved_rights",scans:[]});
 assert.equal((await request(session,"/settings",undefined,"invalid")).status,403);
 assert.equal((await request(foreignSession,"/settings")).status,403);
 assert.equal((await request(session,"/permissions",{action:"assign",memberId:a.memberId,profileId:profile})).status,403);
 const refreshed=await authority.read(session.token);assert.ok(refreshed.permissions.includes("picks.read"));assert.ok(refreshed.permissions.includes("bot.manage"));
 assert.equal(await authority.authorize(session.token,{tenantId:a.tenantId,mode:"PAPER",accountId:a.accounts.PAPER}),true);
 assert.equal(await authority.authorize(session.token,{tenantId:a.tenantId,mode:"BACKTEST",accountId:a.accounts.BACKTEST}),true);
 assert.equal(await authority.authorize(session.token,{tenantId:other.tenantId,mode:"BACKTEST",accountId:other.accounts.BACKTEST}),false);
 const tmp=mkdtempSync(join(tmpdir(),"picks-profile-"));
 t.after(()=>rmSync(tmp,{recursive:true,force:true}));
 const manifest=join(tmp,"profile.json"),cliProfile=profile+"-cli";
 writeFileSync(manifest,JSON.stringify({action:"assign",tenantId:a.tenantId,memberId:a.memberId,profileId:cliProfile,permissions:["research.read"]}));
 const cliEnv={...env,TA_PICKS_PROFILE_FILE:manifest,TA_PICKS_PROFILE_APPROVAL:""};
 const cli=(...args)=>JSON.parse(execFileSync(process.execPath,["db/scripts/configure-picks-profile.mjs",...args],{env:cliEnv,encoding:"utf8"}));
 const preview=()=>{const result=cli();cliEnv.TA_PICKS_PROFILE_APPROVAL=result.approvalDigest;return result;};
 assert.equal(preview().dryRun,true);assert.equal((await paper.query("select count(*)::int n from ta.workspace_permission_profile where id=$1",[cliProfile])).rows[0].n,0);
 assert.equal(cli("--apply").result.changed,true);assert.equal(cli("--apply").result.changed,false);
 // Disable definition without removing its latent assignment. Assignment
 // preview remains denied, but revoke preview is read-only and exact.
 await paper.query("update ta.workspace_permission_profile set enabled=false where id=$1",[cliProfile]);
 assert.throws(()=>cli());
 const auditCount=async()=> (await paper.query("select count(*)::int n from ta.workspace_permission_audit where profile_id=$1",[cliProfile])).rows[0].n;
 const priorAudit=await auditCount();
 writeFileSync(manifest,JSON.stringify({action:"revoke",tenantId:a.tenantId,memberId:a.memberId,profileId:cliProfile,permissions:["research.read"]}));
 assert.throws(()=>cli("--apply"));
 const revokePreview=preview();assert.equal(revokePreview.result.assigned,true);assert.equal(revokePreview.result.changed,false);assert.equal(revokePreview.result.dryRun,true);
 assert.equal(await auditCount(),priorAudit);
 assert.equal((await paper.query("select count(*)::int n from ta.workspace_permission_assignment where profile_id=$1",[cliProfile])).rows[0].n,1);
 assert.equal(cli("--apply").result.changed,true);assert.equal(cli("--apply").result.changed,false);
 assert.equal(await auditCount(),priorAudit+1);
 assert.equal(preview().result.assigned,false);
 await paper.query("update ta.workspace_permission_profile set enabled=true where id=$1",[cliProfile]);
 const expiresAt=new Date(Date.now()+3600000).toISOString();
 writeFileSync(manifest,JSON.stringify({action:"appoint-admin",tenantId:a.tenantId,memberId:a.memberId,profileId:cliProfile,permissions:["research.read"],expiresAt}));
 preview();cli("--apply");cli("--apply");
 assert.equal((await paper.query("select count(*)::int n from ta.workspace_permission_operator_audit where profile_id=$1 and action='appointed-admin'",[cliProfile])).rows[0].n,1);
 assert.deepEqual(await directory.profileGrants(other.tenantId,other.memberId),[]);
 // Invited guest capabilities must not advertise unsupported picks/notifications.
 const invite=randomBytes(32).toString("hex");
 await directory.control(a.tenantId,a.memberId,"invite",{role:"analyst",digest:invite});
 const pending=await directory.control(other.tenantId,other.memberId,"join",{digest:invite});
 await directory.activate(pending);
 const guest=(await directory.memberships(other.issuer,other.subject,a.tenantId))[0];
 const guestInput={memberId:guest.memberId,profileId:profile};
 for(const action of ["preview","assign","revoke"]){
  assert.equal((await request(session,"/permissions",{action,...guestInput})).status,403);
  await assert.rejects(directory.profileControl(a.tenantId,a.memberId,action,guestInput));
  await assert.rejects(op(action,a.tenantId,guest.memberId));
 }
 const guestSession=await authority.issue(other.issuer,other.subject,a.tenantId);
 assert.equal(guestSession.session.permissions.includes("picks.read"),false);
 assert.equal(guestSession.session.permissions.includes("notifications.manageOwn"),false);
 assert.equal(guestSession.session.permissions.includes("research.run"),false);
 assert.equal(guestSession.session.permissions.includes("bot.manage"),false);
 assert.ok(guestSession.session.permissions.includes("research.read"));
 assert.deepEqual(await discovery(guestSession),shared);
 assert.deepEqual(await directory.profileGrants(a.tenantId,guest.memberId),[]);
 writeFileSync(manifest,JSON.stringify({action:"assign",tenantId:a.tenantId,memberId:guest.memberId,profileId:cliProfile,permissions:["research.read"]}));
 assert.throws(()=>cli());
 assert.equal((await request(guestSession,"/settings")).status,403);
 await assert.rejects(store.marketSettings({tenantId:a.tenantId,memberId:guest.memberId,accountId:guest.accounts.PAPER},"list"));
 await directory.control(a.tenantId,a.memberId,"role",{id:guest.memberId,role:"viewer"});
 assert.equal((await authority.read(guestSession.token)).permissions.includes("research.read"),false);
 assert.deepEqual(await discovery(guestSession),shared);
 await directory.control(a.tenantId,a.memberId,"role",{id:guest.memberId,role:"analyst"});
 assert.equal((await authority.read(guestSession.token)).permissions.includes("picks.read"),false);
 assert.deepEqual(await discovery(guestSession),shared);
 await directory.control(a.tenantId,a.memberId,"remove",{id:guest.memberId});
 assert.ok([401,403].includes((await request(guestSession,"/discovery")).status));
 assert.deepEqual(await discovery(foreignSession),shared);
 const scan=randomUUID();
 await paper.query("insert into ta.market_scan(id,tenant_id,member_id,account_id,terms,valid_from,valid_until) values($1,$2,$3,$4,$5,now()-interval '1 minute',now()+interval '1 hour')",[scan,a.tenantId,a.memberId,a.accounts.PAPER,job.terms]);
 assert.equal((await store.marketSettings(scope,"list"))[0].state,"disabled");
 const settings=await request(session,"/settings");assert.equal(settings.status,200);assert.equal((await settings.json()).scans[0].state,"disabled");
 assert.equal((await request(session,"/settings",{action:"enable",scanIds:[scan]})).status,409);
 assert.equal((await request(session,"/settings",{action:"pause",scanIds:[scan],tenantId:other.tenantId})).status,422);

 assert.deepEqual(await store.marketPicks(scope,"claim"),{});
 await assert.rejects(store.marketSettings(foreign,"enable",{scanIds:[scan]}));
 await assert.rejects(store.marketSettings(scope,"enable",{scanIds:[scan,randomUUID()]}));
 assert.equal((await store.marketSettings(scope,"list"))[0].state,"disabled");
 assert.equal((await store.marketSettings(scope,"enable",{scanIds:[scan]}))[0].state,"enabled");
 const lease=await store.marketPicks(scope,"claim");assert.equal(lease.id,scan);
 const paused=await store.marketSettings(scope,"pause",{scanIds:[scan]});assert.equal(paused[0].state,"paused");assert.ok(paused[0].lastAttempt);
 await assert.rejects(store.marketPicks(scope,"valid",{id:scan,lease:lease.lease}));
 assert.deepEqual(await store.marketPicks(scope,"read",{view:"current"}),{scans:[],items:[],chart:null});
 await store.marketSettings(scope,"enable",{scanIds:[scan]});
 const again=await store.marketPicks(scope,"claim");assert.equal(again.id,scan);
 assert.equal((await op("revoke")).changed,true);
 await assert.rejects(store.marketPicks(scope,"valid",{id:scan,lease:again.lease}));
 assert.equal((await authority.read(session.token)).permissions.includes("picks.read"),false);
 assert.deepEqual(await discovery(session),shared);
 assert.equal((await request(session,"/lab")).status,403);
 await assert.rejects(authority.withSession(session.token,refreshed,async()=>true));
 // Explicit issuer policy is only for new enrollment after its valid_from.
 writeFileSync(manifest,JSON.stringify({action:"onboarding",issuer,profileId:cliProfile,permissions:["research.read"],expiresAt}));
 preview();cli("--apply");cli("--apply");
 assert.equal((await paper.query("select count(*)::int n from ta.workspace_permission_operator_audit where profile_id=$1 and action='approved-onboarding'",[cliProfile])).rows[0].n,1);
 await paper.query("update ta.workspace_permission_onboarding set profile_id=$2,valid_from=clock_timestamp() where issuer=$1",[issuer,profile]);
 const onboarded=await directory.enroll(issuer,randomUUID());
 assert.equal((await directory.profileGrants(onboarded.tenantId,onboarded.memberId))[0].permissions.includes("picks.read"),true);
 assert.deepEqual(await directory.profileGrants(other.tenantId,other.memberId),[]);
 // An expired session cannot read even the shared discovery endpoint; no
 // unrelated user is affected and no session grant was changed.
 const expiring=await authority.issue(other.issuer,other.subject,other.tenantId);
 const {createHash}=await import("node:crypto");
 await paper.query("update ta.web_session set idle_until=clock_timestamp()-interval '1 second' where token_hash=$1",[createHash("sha256").update(expiring.token).digest()]);
 assert.equal((await request(expiring,"/discovery")).status,401);
 assert.deepEqual(await discovery(foreignSession),shared);
});
