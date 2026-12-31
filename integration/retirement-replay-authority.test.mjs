import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID,createHash} from "node:crypto";
import {admin} from "../db/scripts/admin.mjs";
import {createSessionAuthority} from "../src/session/authority.ts";
import {createPostgresTestnetStore,createTestnetPool,TestnetCommandConflict} from "../src/testnet/store.ts";
import {createTestnetControlService} from "../src/testnet/service.ts";
import {canonical} from "../src/backtest/manifest.ts";

test("retirement historical receipt and conflict recheck current authority inside fence without venue or mutation",async t=>{
 const db=await admin("ta_paper"),auth=createSessionAuthority(process.env,false,["bot.manage","audit.read"]),
   restricted=createSessionAuthority(process.env),store=createPostgresTestnetStore(createTestnetPool(process.env));
 let providerCalls=0;
 const service=createTestnetControlService({TA_TESTNET_ARMED:"1",TA_TESTNET_SECRET_KEY:randomUUID()},store,async()=>{
   providerCalls++;throw Error("forbidden fixture provider access");
 });
 t.after(()=>Promise.all([db.end(),auth.close(),restricted.close(),store.close(),service.close()]));
 const scope={tenantId:randomUUID(),memberId:randomUUID()},other={tenantId:randomUUID(),memberId:randomUUID()},subject=randomUUID();
 for(const s of [scope,other]){
   await db.query("insert into ta.tenant values($1,'active')",[s.tenantId]);
   await db.query("insert into ta.member values($1,$2,'fixture',$3,'active')",[s.tenantId,s.memberId,subject]);
 }
 const issue=()=>auth.issue("fixture",subject,scope.tenantId);
 const issued=await issue(),foreign=await auth.issue("fixture",subject,other.tenantId);
 const input={id:randomUUID(),revision:"1",generation:"1",confirmation:"archive"},key=randomUUID(),response={id:input.id,disposition:"archive"};
 const otherInput={...input,id:randomUUID()},otherResponse={id:otherInput.id,disposition:"archive"};
 const fingerprint=(s,i)=>createHash("sha256").update(canonical({action:"archive",input:i,scope:s,version:"retire.1"})).digest("hex");
 const seed=async(s,k,fp,r)=>db.query("insert into ta_testnet.command_receipt(tenant_id,member_id,request_key,fingerprint,response) values($1,$2,$3,$4,$5)",
   [s.tenantId,s.memberId,k,fp,r]);
 // Synthetic historical receipts: no bot/provider exists, so any fallthrough
 // into retirement prepare would fail, not silently succeed.
 await seed(scope,key,fingerprint(scope,input),response);
 await seed(other,key,fingerprint(other,otherInput),otherResponse);
 const fence=(who,work)=>auth.withSession(who.token,who.session,work);
 const apply=(s,i,k,who)=>service.retirement.apply(s,"archive",i,k,work=>fence(who,work));
 assert.deepEqual(await apply(scope,input,key,issued),response);
 assert.deepEqual(await apply(other,otherInput,key,foreign),otherResponse);
 await assert.rejects(apply(scope,{...input,revision:"2"},key,issued),TestnetCommandConflict);
 let reached=0;
 const revokeDuringFence=async(who,changed=false)=>{
   const observed=await auth.readPassive(who.token);assert.ok(observed);
   return service.retirement.apply(scope,"archive",changed?{...input,revision:"2"}:input,key,async work=>{
     reached++;await auth.revoke(who.token,who.session.csrfToken);
     return auth.withSession(who.token,observed,work);
   });
 };
 await assert.rejects(revokeDuringFence(await issue()),/unauthorized/);
 await assert.rejects(revokeDuringFence(await issue(),true),/unauthorized/);
 assert.equal(reached,2,"fast replay and conflict must both reach the actual fence");
 await assert.rejects(service.retirement.apply(scope,"archive",input,key,
   work=>restricted.withSession(issued.token,issued.session,work)),/unauthorized/);
 assert.equal(providerCalls,0);
 // Mutation/disappearance between optimistic lookup and fence: re-read
 // exact receipt under authority. Never call the unprepared action.
 for(const mode of ["changed-response","changed-fingerprint","missing","null-response"]){
   const k=randomUUID(),fp=fingerprint(scope,input);
   await seed(scope,k,fp,response);
   await assert.rejects(service.retirement.apply(scope,"archive",input,k,async work=>{
     const params=[scope.tenantId,scope.memberId,k];
     const where=" where tenant_id=$1 and member_id=$2 and request_key=$3";
     if(mode==="changed-response")await db.query("update ta_testnet.command_receipt set response=$4"+where,[...params,{...response,id:randomUUID()}]);
     if(mode==="changed-fingerprint")await db.query("update ta_testnet.command_receipt set fingerprint=$4"+where,[...params,"a".repeat(64)]);
     if(mode==="missing")await db.query("delete from ta_testnet.command_receipt"+where,params);
     if(mode==="null-response")await db.query("update ta_testnet.command_receipt set response=null"+where,params);
     return fence(issued,work);
   }),TestnetCommandConflict,mode);
 }
 // PostgreSQL can store JSONB integers beyond JS safe precision. Two
 // distinct raw receipts must not look equal after JS round-tripping.
 const precision=randomUUID();
 await db.query("insert into ta_testnet.command_receipt(tenant_id,member_id,request_key,fingerprint,response) values($1,$2,$3,'precision',$4::jsonb)",
   [scope.tenantId,scope.memberId,precision,'{"v":9007199254740993}']);
 await assert.rejects(store.withCommand(scope,precision,"precision",async()=>assert.fail("precision replay mutation"),
   async()=>assert.fail("precision replay prepared"),async work=>{
     await db.query("update ta_testnet.command_receipt set response=$4::jsonb where tenant_id=$1 and member_id=$2 and request_key=$3",
       [scope.tenantId,scope.memberId,precision,'{"v":9007199254740992}']);
     return fence(issued,work);
   }),TestnetCommandConflict);
 // Fresh prepare still runs before local authority fence; same-key replay
 // never prepares or mutates again. The no-fence legacy path is unchanged.
 let prepared=0,mutated=0,inside=false;
 const fresh=randomUUID(),prepare=async()=>{assert.equal(inside,false);prepared++;};
 const action=async()=>{assert.equal(inside,true);mutated++;return response;};
 const scopedFence=work=>auth.withSession(issued.token,issued.session,async()=>{
   assert.equal(inside,false);inside=true;try{return await work();}finally{inside=false;}
 });
 assert.deepEqual(await store.withCommand(scope,fresh,"fresh",action,prepare,scopedFence),response);
 assert.deepEqual(await store.withCommand(scope,fresh,"fresh",action,prepare,scopedFence),response);
 assert.equal(prepared,1);assert.equal(mutated,1);
 const incomplete=randomUUID();await seed(scope,incomplete,"incomplete",null);
 assert.deepEqual(await store.withCommand(scope,incomplete,"incomplete",action,prepare,scopedFence),response);
 assert.equal(prepared,2);assert.equal(mutated,2);
 assert.deepEqual(await store.withCommand(scope,key,fingerprint(scope,input),async()=>assert.fail("legacy replay mutated"),
   async()=>assert.fail("legacy replay prepared")),response);
 assert.equal(providerCalls,0);
});
