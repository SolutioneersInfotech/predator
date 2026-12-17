import {test} from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {admin} from '../db/scripts/admin.mjs';import {createSessionAuthority} from '../src/session/authority.ts';
import {permissionsForIdentity,validateStorage} from '../src/runtime/config.ts';
test('isolated non-fixture admission rejects unbound issuance, reads, authorization, renewal and tenant switches',async t=>{
 const issuer='isolated-normal',subject=randomUUID(),memberId=randomUUID(),tenantId=randomUUID(),otherTenant=randomUUID(),accountId=randomUUID();
 const binding={issuer,subject,memberId,tenantId,accounts:{PAPER:accountId,BACKTEST:accountId},permissions:['bot.manage']};const bindings=[binding];
 for(const mode of ['paper','backtest']){const db=await admin('ta_'+mode);try{for(const org of [tenantId,otherTenant]){
 await db.query("insert into ta.tenant values($1,'active')",[org]);await db.query("insert into ta.member values($1,$2,$3,$4,'active')",[org,memberId,issuer,subject]);
 await db.query("insert into ta.account(tenant_id,account_id,mode,provider_id,identity_fingerprint,position_mode,base_ccy,state) values($1,$2,$3,'fixture',encode(sha256($1::uuid::text::bytea),'hex'),'netted','USD','ready')",[org,accountId,mode.toUpperCase()]);
 await db.query('insert into ta.account_grant values($1,$2,$3)',[org,accountId,memberId]);await db.query('insert into ta.b11_anchor values($1,$2,$3)',[org,accountId,memberId]);
 }}finally{await db.end();}}
 const raw=createSessionAuthority(process.env),auth=createSessionAuthority(process.env,false,[],{allowFixture:false,permissions:r=>permissionsForIdentity(bindings,r)});t.after(()=>Promise.all([raw.close(),auth.close()]));
 await validateStorage(process.env,bindings);
 const bound=await auth.issue(issuer,subject,tenantId),unbound=await raw.issue(issuer,subject,otherTenant);
 await assert.rejects(auth.issue(issuer,subject,otherTenant));
 for(const f of [()=>auth.read(unbound.token),()=>auth.readPassive(unbound.token),()=>auth.switchTenant(unbound.token,otherTenant,unbound.session.csrfToken),()=>auth.switchTenant(bound.token,otherTenant,bound.session.csrfToken)])await assert.rejects(f);
 assert.equal(await auth.authorize(unbound.token,{tenantId:otherTenant,accountId,mode:'PAPER'}),false);
 assert.ok(await auth.read(bound.token));
 bindings.length=0;
 for(const f of [()=>auth.read(bound.token),()=>auth.readPassive(bound.token),()=>auth.switchTenant(bound.token,tenantId,bound.session.csrfToken),()=>auth.withSession(bound.token,bound.session,async()=>assert.fail('must not execute'))])await assert.rejects(f);
 assert.equal(await auth.authorize(bound.token,{tenantId,accountId,mode:'PAPER'}),false);
 for(const key of ['issuer','subject','tenant_id','user_id']){const r={issuer,subject,tenant_id:tenantId,user_id:memberId};r[key]=randomUUID();assert.throws(()=>permissionsForIdentity([binding],r));}
 const db=await admin('ta_paper');try{await db.query('delete from ta.b11_anchor where tenant_id=$1',[tenantId]);await assert.rejects(validateStorage(process.env,[binding]));await db.query('insert into ta.b11_anchor values($1,$2,$3)',[tenantId,accountId,memberId]);await db.query('delete from ta.account_grant where tenant_id=$1 and user_id=$2',[tenantId,memberId]);await assert.rejects(validateStorage(process.env,[binding]));}finally{await db.end();}
});
