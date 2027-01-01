// Offline exact role inventory only. Not a migration, SQL generator, login
// password installer, or authority to apply any grant. Derived from the
// same scoped readiness contracts exercised by the disposable PG fixtures.
import {createHash} from "node:crypto";
import {splitPaperFlags,type SplitPaperFlags} from "./splitConfigAttestation.js";
import {stagedApiIdentityRoles} from "./stagedApiIdentity.js";
import {apiDataReadWrappers,apiDataWrapperOwner,stagedApiDataRoles} from "./stagedApiDataPorts.js";
import {stagedPaperResearchRoles} from "./stagedPaperResearchPorts.js";
import {stagedContinuousWorkerRole} from "./stagedPaperContinuousPorts.js";
import {continuousWorkerOwner,continuousWorkerTargets,continuousWorkerWrappers} from "./stagedPaperContinuousSql.js";
import {dedicatedKernelPrivilegeFacts} from "../testnet/dedicatedKernelStorage.js";
import {executionAuthorityBody,retirementAttestationBody} from "../testnet/narrowIdentityPorts.js";
import {kernelSessionRole,kernelSessionPassword,kernelSessionDefiner,kernelSessionFunction,kernelSessionColumns,kernelSessionBody} from "./stagedKernelSessionAuthority.js";
const unavailable=()=>Error("Split role provisioning plan unavailable");
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
const checkName=(s:string)=>/^[a-z_][a-z0-9_]*$/.test(s);
type Facts={group:"kernel"|"api"|"paper";database:string;role:string;key:string;schema:string;grantFacts:readonly string[];qualification:"fixture_contract"|"unimplemented"};
const role=(group:Facts["group"],database:string,name:string,key:string,schema:string,facts:readonly string[],qualification:Facts["qualification"]="fixture_contract"):Facts=>{
 if(!checkName(name)||!["ta_paper","ta_backtest"].includes(database)||!/^TA_[A-Z0-9_]+_PASSWORD$/.test(key)||new Set(facts).size!==facts.length)throw unavailable();
 return Object.freeze({group,database,role:name,key,schema,grantFacts:Object.freeze([...facts].sort()),qualification});
};
const exec=(s:string)=>"function:"+s+":EXECUTE";
const read=(s:string)=>"table:ta."+s+":SELECT";
export function buildSplitRoleProvisioningPlan(input:unknown){
 if(!input||typeof input!=="object"||Array.isArray(input))throw unavailable();
 const d=Object.getOwnPropertyDescriptors(input);
 if(Reflect.ownKeys(d).length!==splitPaperFlags.length||splitPaperFlags.some(k=>!Object.hasOwn(d,k)||!("value" in d[k]!)||!["0","1"].includes(d[k]!.value)))throw unavailable();
 const flags=Object.freeze(Object.fromEntries(splitPaperFlags.map(k=>[k,d[k]!.value]))) as SplitPaperFlags;
 const kernel=role("kernel","ta_paper","ta_paper_testnet_kernel","TA_TESTNET_KERNEL_PASSWORD","ta_testnet",
  dedicatedKernelPrivilegeFacts.filter(v=>!v.startsWith("function:ta.")));
 const roles:Facts[]=[kernel,
  role("kernel","ta_paper","ta_paper_testnet_authority","TA_TESTNET_AUTHORITY_PASSWORD","ta_testnet",[exec("ta_testnet.execution_scope_allowed(uuid,uuid)")]),
  role("kernel","ta_paper","ta_paper_testnet_attestation","TA_TESTNET_ATTESTATION_PASSWORD","ta_testnet",[exec("ta_testnet.attest_retirement(xid8,bytea,bigint,jsonb)")]),
  role("kernel","ta_paper",kernelSessionRole,kernelSessionPassword,"ta_testnet",[exec("ta_testnet."+kernelSessionFunction)])];
 for(const s of Object.values(stagedApiIdentityRoles))roles.push(role("api",s.database,s.role,s.key,"ta",
  [...s.functions.map(exec),...(s.sessionTable?["SELECT","INSERT","UPDATE","DELETE"].map(v=>"table:ta.web_session:"+v):[])]));
 for(const s of Object.values(stagedApiDataRoles))roles.push(role("api",s.database,s.role,s.key,"ta",
  [...s.functions.map(exec),...s.tables.map(read),...s.columns.flatMap(c=>c.columns.map(k=>"column:ta."+c.table+"."+k+":SELECT"))]));
 const research=stagedPaperResearchRoles(flags),linear=stagedContinuousWorkerRole(flags);
 for(const s of [research.identity,linear])roles.push(role("paper",s.database,s.role,s.key,"ta",[...s.functions.map(exec),...s.tables.map(read)]));
 // These roles are declared in the split profile, but corresponding runtime
 // ports and exact grants have not been qualified. No invented ACLs.
 for(const [db,name,key] of [
  ["ta_backtest","ta_backtest_worker_linear","TA_PAPER_BACKTEST_LINEAR_PASSWORD"],
  ["ta_backtest","ta_backtest_worker_replay","TA_PAPER_BACKTEST_REPLAY_PASSWORD"],
  ["ta_paper","ta_paper_worker_operator","TA_PAPER_OPERATOR_PASSWORD"],
  ["ta_paper","ta_paper_worker_forward","TA_PAPER_FORWARD_PASSWORD"]])
  roles.push(role("paper",db!,name!,key!,"ta",[],"unimplemented"));
 if(flags.TA_MARKET_PICKS==="1"||flags.TA_INTELLIGENCE_PICKS==="1")
  roles.push(role("paper","ta_paper","ta_paper_poll","TA_DELTA_POLL_PASSWORD","ta_testnet",[exec("ta_testnet.admit_poll(integer)")]));
 if(flags.TA_ONCHAIN_SPOT_PICKS==="1")
  roles.push(role("paper","ta_paper","ta_paper_spot_admission","TA_SPOT_ADMISSION_PASSWORD","ta_testnet",[exec("ta_testnet.spot_admission_open()")]));
 if(new Set(roles.map(r=>r.role)).size!==roles.length||new Set(roles.map(r=>r.key)).size!==roles.length)throw unavailable();
 const definer=(owner:string,functions:readonly {signature:string;body:string}[],targets:readonly string[])=>Object.freeze({
  owner,login:false,functions:Object.freeze(functions.map(f=>Object.freeze({signature:f.signature,sourceDigest:sha(f.body)}))),targets:Object.freeze([...targets])});
 const definerPlans=[
  definer("ta_paper_testnet_authority_definer",[{signature:"ta_testnet.execution_scope_allowed(uuid,uuid)",body:executionAuthorityBody}],["ta.runtime_bindings(text,text,uuid,uuid)"]),
  definer("ta_paper_testnet_attestation_definer",[{signature:"ta_testnet.attest_retirement(xid8,bytea,bigint,jsonb)",body:retirementAttestationBody}],["ta.runtime_bindings(text,text,uuid,uuid)"]),
  definer(kernelSessionDefiner,[{signature:"ta_testnet."+kernelSessionFunction,body:kernelSessionBody}],Object.keys(kernelSessionColumns).map(t=>"ta."+t+":exact_column_and_lock_policy")),
  definer(apiDataWrapperOwner,apiDataReadWrappers,apiDataReadWrappers.map(w=>w.target)),
  definer(continuousWorkerOwner,continuousWorkerWrappers,continuousWorkerTargets)
 ];
 // PUBLIC effective facts (unreachable without schema usage) are not direct
 // grants to be copied from the kernel readiness inventory.
 return Object.freeze({revision:"b29-split-role-plan.1",status:"offline_only",activation:"FORBIDDEN",
  flags,roles:Object.freeze(roles),definerPlans:Object.freeze(definerPlans),
  conditionalDefiners:Object.freeze(roles.filter(r=>r.role==="ta_paper_poll"||r.role==="ta_paper_spot_admission").map(r=>r.role+"_definer")),
  kernelExpectedPublicFacts:Object.freeze(dedicatedKernelPrivilegeFacts.filter(v=>v.startsWith("function:ta."))),
  loginInitially:false,actualEffectivePrivileges:"unverified",
  blockers:Object.freeze(["unimplemented_worker_ports","actual_role_and_definer_install","protected_host_and_key_adoption","effective_acl_readiness_and_runtime_acceptance"])});
}
