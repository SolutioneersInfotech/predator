// Disposable PG fixture provisioning ONLY. No production role or password
// access; reuse the exact audited fixture manifests/definer bodies.
import assert from "node:assert/strict";
import {readFileSync,existsSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {verifier} from "../../db/scripts/admin.mjs";
import {kernelSessionRole,kernelSessionDefiner,kernelSessionFunction,kernelSessionBody,kernelSessionColumns} from "../../src/runtime/stagedKernelSessionAuthority.ts";
import {retirementAttestationBody,executionAuthorityBody} from "../../src/testnet/narrowIdentityPorts.ts";
import {stagedPaperResearchRoles} from "../../src/runtime/stagedPaperResearchPorts.ts";
import {stagedContinuousWorkerRole} from "../../src/runtime/stagedPaperContinuousPorts.ts";
import {continuousWorkerOwner,continuousWorkerTargets,continuousWorkerWrappers} from "../../src/runtime/stagedPaperContinuousSql.ts";
import {attestSplitConfiguration,validateSplitKernelProfile,validateSplitPaperProfile} from "../../src/runtime/splitConfigAttestation.ts";
const login=(role,password)=>`create role ${role} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(password)}';`;
const definer=role=>`create role ${role} nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication;`;
export async function installCombinedFixtureRoles(db,root,data,profiles){
 assert.equal(process.env.B29_PG_ROLE_DISPOSABLE,"1");assert.ok(existsSync("/.dockerenv"));assert.notEqual(process.getuid(),0);
 assert.deepEqual(readdirSync("/sys/class/net"),["lo"]);assert.equal((await db.query("show data_directory")).rows[0].data_directory,data);
 const attestation=attestSplitConfiguration(profiles),kernel=validateSplitKernelProfile(profiles.kernel,attestation).env;
 const paper=validateSplitPaperProfile(profiles.paper,attestation),flags=paper.flags;
 assert.ok(Object.values(flags).every(x=>x==="0"));assert.equal(kernel.TA_TESTNET_ARMED,"0");
 const kr="ta_paper_testnet_kernel";
 const manifest=JSON.parse(readFileSync(join(root,"docs/runtime/fixtures/b29-kernel-privileges.json"),"utf8")).kernel;
 await db.query(`${login(kr,kernel.TA_TESTNET_KERNEL_PASSWORD)}grant connect on database ta_paper to ${kr};grant usage on schema ta_testnet to ${kr}`);
 for(const [t,p] of Object.entries(manifest.tables))await db.query("grant "+p.join(",")+" on ta_testnet."+t+" to "+kr);
 for(const [f,p] of Object.entries(manifest.columns)){const [t,c]=f.split(".");for(const v of p)await db.query("grant "+v+"("+c+") on ta_testnet."+t+" to "+kr);}
 for(const f of manifest.functions)await db.query("grant execute on function ta_testnet."+f+" to "+kr);
 for(const sq of manifest.sequences)await db.query("grant usage on sequence ta_testnet."+sq+" to "+kr);
 const role=kernelSessionRole,owner=kernelSessionDefiner;
 await db.query(`${login(role,kernel.TA_TESTNET_SESSION_PASSWORD)}${definer(owner)}
 grant connect on database ta_paper to ${role};grant usage on schema ta_testnet to ${role},${owner};grant usage on schema ta to ${owner};
 alter default privileges for role ${owner} revoke execute on functions from public;grant create on schema ta_testnet to ${owner};`);
 for(const [table,spec] of Object.entries(kernelSessionColumns)){
  await db.query(`grant select(${spec.select.join(",")}),update(${spec.lock}) on ta.${table} to ${owner}`);
  if(spec.rls)await db.query(`create policy b29_session_read on ta.${table} for select to ${owner} using(true);
   create policy b29_session_lock on ta.${table} for update to ${owner} using(true) with check(false);
   create policy b29_session_no_write on ta.${table} as restrictive for update to ${owner} using(true) with check(false)`);
 }
 await db.query(`create function ta_testnet.kernel_session_current(token_digest bytea,hold_rows boolean) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $body$${kernelSessionBody}$body$;
 revoke all on function ta_testnet.${kernelSessionFunction} from public;alter function ta_testnet.${kernelSessionFunction} owner to ${owner};
 revoke create on schema ta_testnet from ${owner};grant execute on function ta_testnet.${kernelSessionFunction} to ${role}`);
 const ar="ta_paper_testnet_attestation",ao=ar+"_definer";
 await db.query(`${login(ar,kernel.TA_TESTNET_ATTESTATION_PASSWORD)}${definer(ao)}
 grant connect on database ta_paper to ${ar};grant usage on schema ta_testnet to ${ar},${ao};grant usage on schema ta to ${ao};
 grant execute on function ta.runtime_bindings(text,text,uuid,uuid) to ${ao};
 grant select(token_hash,tenant_id,user_id,issuer,subject,revision,expires_at,idle_until) on ta.web_session to ${ao};grant insert(tx,digest) on ta.retirement_attestation to ${ao};
 alter default privileges for role ${ao} revoke execute on functions from public;grant create on schema ta_testnet to ${ao};
 create function ta_testnet.attest_retirement(target_tx xid8,token_digest bytea,session_revision bigint,proof jsonb) returns boolean language sql volatile security definer set search_path=pg_catalog,pg_temp as $body$${retirementAttestationBody}$body$;
 revoke all on function ta_testnet.attest_retirement(xid8,bytea,bigint,jsonb) from public;alter function ta_testnet.attest_retirement(xid8,bytea,bigint,jsonb) owner to ${ao};
 revoke create on schema ta_testnet from ${ao};grant execute on function ta_testnet.attest_retirement(xid8,bytea,bigint,jsonb) to ${ar}`);
 const er="ta_paper_testnet_authority",eo=er+"_definer";
 await db.query(`${login(er,kernel.TA_TESTNET_AUTHORITY_PASSWORD)}${definer(eo)}
 grant connect on database ta_paper to ${er};grant usage on schema ta_testnet to ${er},${eo};grant usage on schema ta to ${eo};
 grant execute on function ta.runtime_bindings(text,text,uuid,uuid) to ${eo};alter default privileges for role ${eo} revoke execute on functions from public;grant create on schema ta_testnet to ${eo};
 create function ta_testnet.execution_scope_allowed(t uuid,u uuid) returns boolean language sql stable security definer set search_path=pg_catalog,pg_temp as $body$${executionAuthorityBody}$body$;
 revoke all on function ta_testnet.execution_scope_allowed(uuid,uuid) from public;alter function ta_testnet.execution_scope_allowed(uuid,uuid) owner to ${eo};
 revoke create on schema ta_testnet from ${eo};grant execute on function ta_testnet.execution_scope_allowed(uuid,uuid) to ${er}`);
 const wr=stagedContinuousWorkerRole(flags),identity=stagedPaperResearchRoles(flags).identity;
 await db.query(`${definer(continuousWorkerOwner)}grant usage on schema ta to ${continuousWorkerOwner};grant execute on function ${continuousWorkerTargets.join(",")} to ${continuousWorkerOwner};
 alter default privileges for role ${continuousWorkerOwner} revoke execute on functions from public;grant create on schema ta to ${continuousWorkerOwner}`);
 for(const w of continuousWorkerWrappers)await db.query(`create function ta.${w.name}(${w.arguments}) returns ${w.returns} language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $body$${w.body}$body$;
 revoke all on function ${w.signature} from public;alter function ${w.signature} owner to ${continuousWorkerOwner}`);
 await db.query(`revoke create on schema ta from ${continuousWorkerOwner};${login(wr.role,paper.env[wr.key])}
 grant connect on database ta_paper to ${wr.role};grant usage on schema ta to ${wr.role};grant select on ta.environment to ${wr.role};grant execute on function ${wr.functions.join(",")} to ${wr.role};
 ${login(identity.role,paper.env[identity.key])}grant connect on database ta_paper to ${identity.role};grant usage on schema ta to ${identity.role};grant execute on function ${identity.functions.join(",")} to ${identity.role}`);
 return attestation;
}
