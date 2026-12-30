import {test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID,randomBytes} from "node:crypto";
import {execFileSync} from "node:child_process";
import {admin} from "../db/scripts/admin.mjs";
import {identityDirectory} from "../src/runtime/directory.ts";
import {applyProfiles,mergeBindings,permissionsForIdentity} from "../src/runtime/config.ts";
import {createSessionAuthority} from "../src/session/authority.ts";
import {createFuturesStore} from "../src/derivatives/store.ts";
import {labCuts,evaluateLab,labDataAt} from "../src/picks/labSource.ts";
import {labScanner} from "../src/picks/labScanner.ts";
import express from "express";
import {once} from "node:events";
import {sessionRouter} from "../src/session/router.ts";
import {picksRouter} from "../src/picks/router.ts";
import {bindSessionAccounts} from "../src/demo/profile.ts";

test("autonomous LAB replay is causal, restart-safe, scoped and independent of manual facts, alerts and brokers",{timeout:120000},async t=>{
 const issuer="https://"+randomUUID()+".invalid",profile="lab-"+randomUUID().slice(0,8),env={...process.env,TA_IDENTITY_STORE:"database",TA_SYNTHETIC_PICKS:"1",TA_MARKET_PICKS:"0",
  B15_PAPER_ONBOARDING_PASSWORD:randomBytes(32).toString("hex"),B15_BACKTEST_ONBOARDING_PASSWORD:randomBytes(32).toString("hex")};
 execFileSync(process.execPath,["db/scripts/provision-onboarding.mjs"],{env,stdio:"pipe"});
 const directory=identityDirectory(env),paper=await admin("ta_paper"),backtest=await admin("ta_backtest"),store=createFuturesStore("PAPER",env),restarted=createFuturesStore("PAPER",env);
 const bindings=async(t,u)=>applyProfiles(mergeBindings([],await directory.list(undefined,undefined,t,u)),await directory.profileGrants(t,u));
 const authority=createSessionAuthority(env,false,[],{allowFixture:false,namedWorkspaces:true,permissions:async r=>permissionsForIdentity(await bindings(r.tenant_id,r.user_id),r)});
 t.after(()=>Promise.all([directory.close(),paper.end(),backtest.end(),store.close(),restarted.close(),authority.close()]));
 for(const db of [paper,backtest])await db.query("insert into ta.onboarding_policy values($1,true,clock_timestamp()+interval '1 hour',5,'synthetic-paper-v1')",[issuer]);
 const a=await directory.enroll(issuer,randomUUID()),b=await directory.enroll(issuer,randomUUID());
 const scope={tenantId:a.tenantId,memberId:a.memberId,accountId:a.accounts.PAPER},other={tenantId:b.tenantId,memberId:b.memberId,accountId:b.accounts.PAPER};
 const session=await authority.issue(a.issuer,a.subject,a.tenantId),foreign=await authority.issue(b.issuer,b.subject,b.tenantId);
 const origin="https://lab.invalid",app=express(),ext=express.Router(),picks=picksRouter(env,authority,directory);
 ext.use((_req,res,next)=>{const x=[a,b].find(x=>x.tenantId===res.locals.session.tenantId&&x.memberId===res.locals.session.userId);if(!x)return res.sendStatus(403);bindSessionAccounts(res.locals.session,x.accounts);next();});
 ext.use("/expert-picks",picks.router);app.use("/api/v1",sessionRouter(origin,authority,{revoke(){}},undefined,ext));
 const server=app.listen(0,"127.0.0.1");await once(server,"listening");t.after(async()=>{server.close();await picks.close();});
 const request=(s,path="/lab",csrf=s.session.csrfToken,method="GET")=>fetch("http://127.0.0.1:"+server.address().port+"/api/v1/expert-picks"+path,{method,headers:{origin,"X-CSRF-Token":csrf,cookie:"__Host-ta_session="+s.token}});
 const board=async()=>{const r=await request(session);assert.equal(r.status,200);return r.json();};
 assert.equal((await request(session)).status,403);await assert.rejects(store.labReplay(scope,"claim"),{code:"42501"});
 await paper.query("insert into ta.workspace_permission_profile values($1,array['picks.read'],true)",[profile]);
 const grant=(action,t=a.tenantId,u=a.memberId)=>paper.query("select ta.workspace_profile_apply($1,null,$2,$3,$4)",[t,u,profile,action]);
 await grant("assign");assert.ok(!(await authority.read(session.token)).permissions.includes("notifications.manageOwn"));
 assert.equal((await request(session,"/lab","bad")).status,403);assert.equal((await request(foreign)).status,403);
 assert.equal((await request(session,"/lab?tenantId="+b.tenantId)).status,422);
 assert.equal((await request(session,"/lab",session.session.csrfToken,"POST")).status,405);
 assert.equal((await board()).health,"warming");
 const finalPlans=evaluateLab(230);await store.picks(scope,"publish",finalPlans);
 const count=async table=>(await paper.query(`select count(*)::int n from ta.${table} where tenant_id=$1 and account_id=$2`,[scope.tenantId,scope.accountId])).rows[0].n;
 const baseline=await Promise.all([count("pick_fact"),count("pick_notice"),count("outbox"),count("posting")]);
 const claims=await Promise.all([store.labReplay(scope,"claim"),restarted.labReplay(scope,"claim")]);
 assert.equal(claims.filter(c=>c.lease).length,1);const first=claims.find(c=>c.lease);assert.equal(first.nextCut,61);
 const due=()=>paper.query("update ta.lab_pick_replay set due=clock_timestamp()-interval '1 second' where tenant_id=$1 and member_id=$2 and account_id=$3",[scope.tenantId,scope.memberId,scope.accountId]);
 await paper.query("update ta.lab_pick_replay set lease_until=clock_timestamp()-interval '1 second' where tenant_id=$1 and member_id=$2 and account_id=$3",[scope.tenantId,scope.memberId,scope.accountId]);
 assert.equal((await board()).health,"degraded");const replacement=await restarted.labReplay(scope,"claim");assert.notEqual(first.lease,replacement.lease);
 await assert.rejects(store.labReplay(scope,"commit",{lease:first.lease,cut:61,plans:evaluateLab(61)}),{code:"42501"});
 await assert.rejects(restarted.labReplay(scope,"commit",{lease:replacement.lease,cut:61,plans:finalPlans}));
 await restarted.labReplay(scope,"fail",{lease:replacement.lease});assert.equal((await board()).health,"degraded");assert.equal((await board()).cut,null);
 const stop=new AbortController(),authorized=async s=>(await bindings(s.tenantId,s.memberId)).some(x=>x.accounts.PAPER===s.accountId&&x.permissions.includes("picks.read"));
 const scanner=labScanner(env,stop.signal,authorized,async cut=>evaluateLab(cut));
 t.after(()=>scanner.close());
 for(const cut of labCuts){
  await due();await scanner.poll([scope]);const state=await board();assert.equal(state.cut,cut);assert.equal(state.origin,"SIMULATED");assert.equal(state.environment,"LAB");
  assert.equal(state.dataAsOf,new Date(labDataAt(cut)).toISOString());assert.ok(Date.parse(state.lastSuccess)>labDataAt(cut));
  const persisted=await store.labReplay(scope,"read");assert.ok(persisted.plans.every(p=>Date.parse(p.effectiveAt)<=labDataAt(cut)&&p.revisions.every(r=>Date.parse(r.at)<=labDataAt(cut))));
  assert.ok(state.items.every(p=>p.status==="ACTIVE"));
  const history=await request(session,"/lab?view=history");assert.equal(history.status,200);assert.ok((await history.json()).items.every(p=>p.status!=="ACTIVE"));
  if(cut===61){await grant("assign",b.tenantId,b.memberId);assert.equal((await request(foreign)).status,200);assert.equal((await (await request(foreign)).json()).cut,null);}
  if(cut===91){
   // The next otherwise-valid synthetic checkpoint cannot rewrite a previously committed plan.
   assert.ok(persisted.plans.length);await due();const lease=await store.labReplay(scope,"claim");
   const changed=evaluateLab(110),existing=changed.find(p=>p.pickId===persisted.plans[0].pickId);
   assert.ok(existing);existing.manifestHash="a".repeat(64);
   await assert.rejects(store.labReplay(scope,"commit",{lease:lease.lease,cut:110,plans:changed}));
   await store.labReplay(scope,"fail",{lease:lease.lease});assert.equal((await board()).cut,91);
  }
 }
 assert.equal((await board()).health,"complete");await due();assert.deepEqual(await store.labReplay(scope,"claim"),{complete:true});
 env.TA_SYNTHETIC_PICKS="0";const disabled=await board();assert.equal(disabled.health,"disabled");assert.equal(disabled.dataAsOf,null);assert.deepEqual(disabled.items,[]);
 env.TA_SYNTHETIC_PICKS="1";assert.equal((await board()).health,"complete");
 assert.deepEqual(await Promise.all([count("pick_fact"),count("pick_notice"),count("outbox"),count("posting")]),baseline);
 assert.equal((await paper.query("select count(*)::int n from ta.market_scan where tenant_id=$1",[scope.tenantId])).rows[0].n,0);
 const foreignClaim=await store.labReplay(other,"claim");await grant("revoke",b.tenantId,b.memberId);
 await assert.rejects(store.labReplay(other,"commit",{lease:foreignClaim.lease,cut:61,plans:evaluateLab(61)}),{code:"42501"});
 await grant("revoke");assert.equal((await request(session)).status,403);
 stop.abort();
});
