import test from "node:test";
import assert from "node:assert/strict";
import {randomBytes,randomUUID,createHash} from "node:crypto";
import express from "express";
import {sessionRouter} from "../src/session/router.ts";
import {LOGIN_ATTEMPT_TTL_MS} from "../src/session/login.ts";
import {validateContract} from "../src/contracts/validation.ts";

test("issuer handoff, session cookies, same-origin scope controls and rotation",async t=>{
    const origin="https://workspace.invalid", tenantId=randomUUID(), wallet=randomUUID(), other=randomUUID();
    let token, session, issueCount=0, revoked, requestedWallet, exchanges=0;
    function mint(revision) {
        token=randomBytes(32).toString("base64url");
        session={tenantId,userId:randomUUID(),expiresAt:new Date(Date.now()+60000).toISOString(),
            csrfToken:randomUUID(),sessionRevision:revision,permissions:["catalog.read","account.read"]};
        return {token,session};
    }
    const auth={
        issue:async(i,s,t)=>{assert.deepEqual([i,s,t],["fixture","member",tenantId]);issueCount++;return mint("1");},
        read:async value=>value===token?session:null,
        switchTenant:async()=>mint("2"),revoke:async()=>{token=undefined;},
        authorize:async(_,scope)=>scope.accountId===wallet && scope.tenantId===tenantId && scope.mode==="PAPER",
        capabilities:async(_,mode,id)=>{requestedWallet=id;return {items:[]};}
    };
    let authorization;
    const issuer={authorizationEndpoint:"https://issuer.invalid/authorize",clientId:"fixture",exchange:async input=>{
        exchanges++;
        assert.equal(createHash("sha256").update(input.verifier).digest("base64url"),authorization.searchParams.get("code_challenge"));
        assert.equal(input.nonce,authorization.searchParams.get("nonce"));
        assert.equal(input.redirectUri,origin+"/api/v1/auth/callback");
        return {issuer:"fixture",subject:"member",tenantId};
    }};
    const app=express();
    app.use("/api/v1",sessionRouter(origin,auth,{revoke:k=>{revoked=k;}},issuer));
    const server=await new Promise(resolve=>{const srv=app.listen(0,"127.0.0.1",()=>resolve(srv));});
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    const request=(path,init={})=>fetch("http://127.0.0.1:"+server.address().port+"/api/v1"+path,{redirect:"manual",...init});
    const events=[];
    t.mock.method(console,'error',line=>events.push(JSON.parse(line)));
    const begin=await request("/auth/login");
    assert.equal(begin.status,303);
    authorization=new URL(begin.headers.get("Location"));
    assert.equal(authorization.searchParams.has("prompt"),false);
    const browser=begin.headers.getSetCookie()[0].split(";")[0];
    const callback="/auth/callback?code=fixture&state="+authorization.searchParams.get("state");
    const missing=await request(callback);
    assert.equal(missing.status,400);
    const problem=await missing.json();
    assert.equal(problem.code,'invalid_login');
    assert.deepEqual(events.pop(),{event:'oidc_callback',correlationId:problem.correlationId,reason:'login_cookie_missing'});
    const finish=await request(callback,{headers:{cookie:browser}});
    assert.equal(finish.status,303);
    const setCookie=finish.headers.getSetCookie().find(v=>v.startsWith("__Host-ta_session="));
    for(const attr of ["Secure","HttpOnly","Path=/","SameSite=Lax"])assert.ok(setCookie.includes(attr));
    const cookie=setCookie.split(";")[0];
    assert.equal((await request(callback,{headers:{cookie:browser}})).status,400);
    assert.deepEqual(events.map(e=>e.reason),['session_created','pending_missing']);
    assert.deepEqual([exchanges,issueCount],[1,1]);
    const read=await request("/session",{headers:{cookie}});
    assert.equal(read.headers.get("cache-control"),"no-store");
    assert.ok(validateContract("Session",await read.json()));
    const post=(path,headers)=>request(path,{method:"POST",headers:{cookie,origin,"content-type":"application/json",...headers},body:"{}"});
    for(const headers of [{},{"X-CSRF-Token":session.csrfToken,origin:"https://other.invalid"}]){
        const denied=await post("/session/revoke",headers);
        assert.equal(denied.status,403);
        assert.ok(validateContract("Problem",await denied.json()));
    }
    assert.equal((await request("/modes/PAPER/capabilities?accountId="+wallet,{headers:{cookie}})).status,200);
    assert.equal(requestedWallet,wallet);
    assert.equal((await request("/modes/PAPER/capabilities?accountId="+other,{headers:{cookie}})).status,404);
    assert.equal((await request("/modes/LIVE/accounts",{headers:{cookie}})).status,403);
    const previous=token;
    const renewed=await post("/session/renew",{"X-CSRF-Token":session.csrfToken});
    assert.equal(renewed.status,200);assert.equal(revoked,previous);
    assert.equal((await request("/session",{headers:{cookie}})).status,401);
    const renewedCookie=renewed.headers.getSetCookie()[0].split(";")[0];
    assert.equal((await post("/session/revoke",{cookie:renewedCookie,"X-CSRF-Token":session.csrfToken})).status,204);
    assert.equal((await request("/session",{headers:{cookie:renewedCookie}})).status,401);
    const manual=await request("/auth/login?prompt=login");
    assert.equal(manual.status,303);
    assert.equal(new URL(manual.headers.get("Location")).searchParams.get("prompt"),"login");
    const untrusted=await request("/auth/login?prompt=none");
    assert.equal(new URL(untrusted.headers.get("Location")).searchParams.has("prompt"),false);
});

test("both compositions block unsupported private routes before downstream handlers",async t=>{
    const {quarantinePrivateRoutes}=await import("../src/session/quarantine.ts");
    for(const enabled of [false,true]) {
        const app=express();
        quarantinePrivateRoutes(app,enabled);
        app.use((_req,res)=>res.sendStatus(200));
        const server=await new Promise(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));});
        t.after(()=>new Promise(resolve=>server.close(resolve)));
        const base="http://127.0.0.1:"+server.address().port;
        for(const path of ["/api/delta/sync-delta-products","/api/bots/id/trades","/api/user/sync","/api/platform-metrics","/api/history/fills"]){
            assert.equal((await fetch(base+path)).status,403);
        }
        assert.equal((await fetch(base+"/api/test/delta-products")).status,200);
        if(!enabled)assert.ok(validateContract("Problem",await (await fetch(base+"/api/v1/session")).json()));
    }
});

test('callback state, expiry, enrollment and session failures stay private',async t=>{
 const events=[];
 t.mock.method(console,'error',line=>events.push(JSON.parse(line)));
 const {loginStage}=await import('../src/session/loginDiagnostics.ts');
 let stage;
 const reject=()=>{throw Error('private');};
 const issuer={authorizationEndpoint:'https://example.org/login',clientId:'fixture',async exchange(){
  if(stage==='identity_enrollment'){loginStage(stage);reject();}
  return {issuer:'private',subject:'private',tenantId:'private'};
 }};
 const app=express();
 app.use(sessionRouter('https://workspace.invalid',{issue:reject},{},issuer));
 const server=app.listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 t.after(()=>server.close());
 const base='http://127.0.0.1:'+server.address().port;
 const now=Date.now;
 let offset=0;
 t.mock.method(Date,'now',()=>now()+offset);
 for(stage of ['state_mismatch','pending_expired','identity_enrollment','session_creation']){
  const begin=await fetch(base+'/auth/login',{redirect:'manual'});
  const cookie=begin.headers.getSetCookie()[0].split(';')[0];
  const state=new URL(begin.headers.get('location')).searchParams.get('state');
  if(stage==='pending_expired')offset+=LOGIN_ATTEMPT_TTL_MS+1000;
  const res=await fetch(base+'/auth/callback?code=private&state='+(stage==='state_mismatch'?'wrong':state),{headers:{cookie}});
  assert.equal(res.status,stage==='session_creation'?503:400);
  assert.deepEqual(events.pop(),{event:'oidc_callback',correlationId:res.headers.get('x-correlation-id'),reason:stage});
  assert.doesNotMatch(await res.text(),/private/);
 }
});

test('browser login errors offer a fresh interactive sign-in without exposing callback values',async t=>{
 const events=[];
 t.mock.method(console,'error',line=>events.push(JSON.parse(line)));
 let exchanges=0;
 const issuer={authorizationEndpoint:'https://issuer.invalid/authorize',clientId:'fixture',async exchange(){
  exchanges++;return {issuer:'fixture',subject:'member',tenantId:'tenant'};
 }};
 const app=express();app.use('/api/v1',sessionRouter('https://workspace.invalid',{issue:async()=>({token:'fixture'})},{},issuer));
 const server=await new Promise(resolve=>{const srv=app.listen(0,'127.0.0.1',()=>resolve(srv));});
 t.after(()=>server.close());
 const base='http://127.0.0.1:'+server.address().port+'/api/v1';
 const browser=await fetch(base+'/auth/callback?code=private&state=private',{headers:{accept:'text/html,application/xhtml+xml'}});
 assert.equal(browser.status,400);
 assert.match(browser.headers.get('content-type'),/text\/html/);
 assert.match(browser.headers.get('content-security-policy'),/default-src 'none'/);
 assert.equal(browser.headers.get('cache-control'),'no-store');
 assert.equal(browser.headers.get('referrer-policy'),'no-referrer');
 const html=await browser.text();
 assert.match(html,/href="\/api\/v1\/auth\/login\?prompt=login"/);
 assert.match(html,/Sign in again/);
 assert.doesNotMatch(html,/private|<script|http-equiv=.*refresh/);
 assert.match(html,new RegExp(browser.headers.get('x-correlation-id')));
 assert.deepEqual(events.pop(),{event:'oidc_callback',correlationId:browser.headers.get('x-correlation-id'),reason:'login_cookie_missing'});
 for(const accept of ['application/json;q=1,text/html;q=0.1','text/html;q=0,application/json;q=1']){
  const api=await fetch(base+'/auth/callback?code=private&state=private',{headers:{accept}});
  assert.equal(api.status,400);
  assert.match(api.headers.get('content-type'),/application\/json/);
  assert.ok(validateContract('Problem',await api.json()));
  assert.equal(events.pop().reason,'login_cookie_missing');
 }
 const now=Date.now;let offset=0;t.mock.method(Date,'now',()=>now()+offset);
 const begin=await fetch(base+'/auth/login?prompt=login',{redirect:'manual'});
 assert.equal(begin.status,303);
 assert.match(begin.headers.getSetCookie()[0],/Max-Age=900/);
 const cookie=begin.headers.getSetCookie()[0].split(';')[0];
 const state=new URL(begin.headers.get('location')).searchParams.get('state');
 offset=6*60*1000;
 const finish=await fetch(base+'/auth/callback?code=fixture&state='+state,{redirect:'manual',headers:{cookie}});
 assert.equal(finish.status,303);assert.equal(exchanges,1);
 assert.equal((await fetch(base+'/auth/callback?code=fixture&state='+state,{redirect:'manual',headers:{cookie}})).status,400);
 assert.equal(exchanges,1);
});

test('stale and malformed state cannot consume current browser attempt; exact callbacks remain one-use',async t=>{
 const events=[];t.mock.method(console,'error',line=>events.push(JSON.parse(line)));
 let exchanges=0,issues=0;
 const origin='https://workspace.invalid';
 const issuer={authorizationEndpoint:'https://issuer.invalid/authorize',clientId:'fixture',async exchange(){
  exchanges++;await new Promise(resolve=>setImmediate(resolve));return {issuer:'fixture',subject:'member',tenantId:'tenant'};
 }};
 const authority={issue:async()=>{issues++;return {token:'fixture'};}};
 const app=express();
 let router=sessionRouter(origin,authority,{},issuer);
 app.use('/api/v1',(req,res,next)=>router(req,res,next));
 const server=await new Promise(resolve=>{const srv=app.listen(0,'127.0.0.1',()=>resolve(srv));});
 t.after(()=>server.close());
 const request=(path,cookie)=>fetch('http://127.0.0.1:'+server.address().port+'/api/v1'+path,{redirect:'manual',headers:cookie?{cookie}:{}});
 const begin=async()=>{const r=await request('/auth/login');assert.equal(r.status,303);
  return {cookie:r.headers.getSetCookie()[0].split(';')[0],state:new URL(r.headers.get('location')).searchParams.get('state')};
 };
 const callback=(state,code='fixture')=>'/auth/callback?code='+code+'&state='+state;
 const stale=await begin(),current=await begin();
 const wrong=await request(callback(stale.state),current.cookie);
 assert.equal(wrong.status,400);assert.deepEqual(wrong.headers.getSetCookie(),[]);
 assert.equal(events.at(-1).reason,'state_mismatch');
 const missing=await request(callback(current.state));assert.equal(missing.status,400);
 assert.deepEqual(missing.headers.getSetCookie(),[]);assert.equal(events.at(-1).reason,'login_cookie_missing');
 const duplicate=await request(callback(current.state)+'&state=wrong',current.cookie);
 assert.equal(duplicate.status,400);assert.deepEqual(duplicate.headers.getSetCookie(),[]);
 assert.deepEqual([exchanges,issues],[0,0]);
 const racing=await Promise.all([request(callback(current.state),current.cookie),request(callback(current.state),current.cookie)]);
 assert.deepEqual(racing.map(r=>r.status).sort(),[303,400]);
 const success=racing.find(r=>r.status===303),replay=racing.find(r=>r.status===400);
 assert.ok(success.headers.getSetCookie().some(c=>c.startsWith('__Host-ta_login=;')));
 assert.ok(success.headers.getSetCookie().some(c=>c.startsWith('__Host-ta_session=')));
 assert.deepEqual(replay.headers.getSetCookie(),[]);assert.deepEqual([exchanges,issues],[1,1]);
 // Accepted state, malformed code: consume exact attempt before exchange.
 const malformed=await begin();
 const malformedResult=await request(callback(malformed.state,''),malformed.cookie);
 assert.equal(malformedResult.status,400);assert.ok(malformedResult.headers.getSetCookie().some(c=>c.startsWith('__Host-ta_login=;')));
 assert.equal((await request(callback(malformed.state),malformed.cookie)).status,400);assert.deepEqual([exchanges,issues],[1,1]);
 // Process-local pending state is lost on restart, but a fresh attempt works;
 // a late prior callback cannot clear the fresh attempt's cookie or consume it.
 const interrupted=await begin();router=sessionRouter(origin,authority,{},issuer);
 const fresh=await begin();
 const interruptedResult=await request(callback(interrupted.state),interrupted.cookie);
 assert.equal(interruptedResult.status,400);assert.deepEqual(interruptedResult.headers.getSetCookie(),[]);
 const late=await request(callback(interrupted.state),fresh.cookie);
 assert.equal(late.status,400);assert.deepEqual(late.headers.getSetCookie(),[]);
 assert.equal((await request(callback(fresh.state),fresh.cookie)).status,303);
 assert.deepEqual([exchanges,issues],[2,2]);
});

test('verified identity enrollment failure gives actionable browser feedback without private details',async t=>{
 const events=[];t.mock.method(console,'error',line=>events.push(JSON.parse(line)));
 const {loginStage}=await import('../src/session/loginDiagnostics.ts');
 let exchanges=0,issued=0;
 const issuer={authorizationEndpoint:'https://issuer.invalid/authorize',clientId:'fixture',async exchange(){
  exchanges++;
  loginStage('identity_enrollment');
  throw Error('private-subject private-policy private-database-error');
 }};
 const app=express();app.use('/api/v1',sessionRouter('https://workspace.invalid',{issue:async()=>{issued++;throw Error('must not issue');}},{},issuer));
 const server=await new Promise(resolve=>{const srv=app.listen(0,'127.0.0.1',()=>resolve(srv));});
 t.after(()=>server.close());
 const base='http://127.0.0.1:'+server.address().port+'/api/v1';
 const request=async(accept)=>{
  const begin=await fetch(base+'/auth/login',{redirect:'manual'});
  const cookie=begin.headers.getSetCookie()[0].split(';')[0],state=new URL(begin.headers.get('location')).searchParams.get('state');
  return fetch(base+'/auth/callback?code=private-code&state='+state,{redirect:'manual',headers:{accept,cookie}});
 };
 const html=await request('text/html,application/xhtml+xml');
 assert.equal(html.status,400);
 assert.equal(html.headers.get('cache-control'),'no-store');assert.equal(html.headers.get('referrer-policy'),'no-referrer');
 assert.ok(!html.headers.getSetCookie().some(x=>x.startsWith('__Host-ta_session=')));
 const page=await html.text();
 assert.match(page,/Workspace setup unavailable/);
 assert.match(page,/We verified your sign-in/);
 assert.match(page,/Contact your administrator with the reference below/);
 assert.match(page,new RegExp(html.headers.get('x-correlation-id')));
 assert.match(page,/href="\/api\/v1\/auth\/login\?prompt=login"/);
 assert.doesNotMatch(page,/private-|quota|identity_enrollment|postgres|<script|http-equiv=.*refresh/i);
 assert.deepEqual(events.pop(),{event:'oidc_callback',correlationId:html.headers.get('x-correlation-id'),reason:'identity_enrollment'});
 const json=await request('application/json');
 assert.equal(json.status,400);const problem=await json.json();assert.ok(validateContract('Problem',problem));
 assert.equal(problem.code,'invalid_login');assert.doesNotMatch(JSON.stringify(problem),/private-|identity_enrollment/);
 const forged=await fetch(base+'/auth/callback?error=identity_enrollment&state=forged',{headers:{accept:'text/html'}});
 assert.equal(forged.status,400);const fallback=await forged.text();
 assert.match(fallback,/Let's try signing in again/);assert.doesNotMatch(fallback,/We verified your sign-in/);
 assert.deepEqual([exchanges,issued],[2,0]);
});

for(const phase of ["pending","exchange","issue"])test("explicit logout cancels exact earlier callback during "+phase,async t=>{
 const origin="https://workspace.invalid",tenantId=randomUUID(),userId=randomUUID();
 const sessions=new Map();let issues=0,exchanges=0;
 const mint=()=>{
  const token=randomBytes(32).toString("base64url");
  const session={tenantId,userId,expiresAt:new Date(Date.now()+60000).toISOString(),csrfToken:randomUUID(),sessionRevision:"1",permissions:["catalog.read","account.read"]};
  sessions.set(token,session);return {token,session};
 };
 const old=mint(), revocations=[];let held=false;
 let enter,release;const entered=new Promise(r=>enter=r),resume=new Promise(r=>release=r);
 async function checkpoint(where){if(phase===where&&!held){held=true;enter();await resume;}}
 const authority={
  read:async token=>sessions.get(token)??null,
  issue:async()=>{issues++;const result=mint();await checkpoint("issue");return result;},
  revoke:async(token,csrf)=>{assert.equal(sessions.get(token)?.csrfToken,csrf);revocations.push(token);sessions.delete(token);}
 };
 const issuer={authorizationEndpoint:"https://issuer.invalid/authorize",clientId:"fixture",async exchange(){
  exchanges++;await checkpoint("exchange");return {issuer:"fixture",subject:"member",tenantId};
 }};
 const app=express();app.use("/api/v1",sessionRouter(origin,authority,{revoke(){}},issuer));
 const server=await new Promise(resolve=>{const srv=app.listen(0,"127.0.0.1",()=>resolve(srv));});
 t.after(()=>{release();server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
 const call=(path,init={})=>fetch("http://127.0.0.1:"+server.address().port+"/api/v1"+path,{redirect:"manual",signal:AbortSignal.timeout(8000),...init});
 const begin=async()=>{const r=await call("/auth/login");assert.equal(r.status,303);
  return {cookie:r.headers.getSetCookie()[0].split(";")[0],path:"/auth/callback?code=fixture&state="+new URL(r.headers.get("location")).searchParams.get("state")};
 };
 const attempt=await begin(), unrelated=await begin();
 let waiting;
 if(phase!=="pending"){
  waiting=call(attempt.path,{headers:{cookie:attempt.cookie}});
  await Promise.race([entered,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error("callback did not reach checkpoint")),4000);timer.unref();})]);
 }
 const signedOut=await call("/session/revoke",{method:"POST",headers:{cookie:"__Host-ta_session="+old.token+"; "+attempt.cookie,origin,"content-type":"application/json","x-csrf-token":old.session.csrfToken},body:"{}"});
 assert.equal(signedOut.status,204);assert.ok(signedOut.headers.getSetCookie().some(c=>c.startsWith("__Host-ta_login=;")));
 release();
 const canceled=await (waiting??call(attempt.path,{headers:{cookie:attempt.cookie}}));
 assert.equal(canceled.status,400);assert.ok(!canceled.headers.getSetCookie().some(c=>c.startsWith("__Host-ta_session=")));
 assert.equal((await call(attempt.path,{headers:{cookie:attempt.cookie}})).status,400);
 assert.equal((await call("/session",{headers:{cookie:"__Host-ta_session="+old.token}})).status,401);
 assert.equal(sessions.size,0);assert.equal(revocations.length,phase==="issue"?2:1);
 assert.equal(issues,phase==="issue"?1:0);assert.equal(exchanges,phase==="pending"?0:1);
 const fresh=await call(unrelated.path,{headers:{cookie:unrelated.cookie}});
 assert.equal(fresh.status,303);assert.ok(fresh.headers.getSetCookie().some(c=>c.startsWith("__Host-ta_session=")));
 assert.equal(sessions.size,1);
});
