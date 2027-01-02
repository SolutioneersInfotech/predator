// Install-only approval binding. No DB, host, provider or activation actions.
import {createHash} from "node:crypto";
import {attestSplitConfiguration,validateSplitPaperProfile,type SplitConfigAttestation} from "./splitConfigAttestation.js";
import {buildStagedSplitRolePlan,stagedSplitRolePlanDigest} from "./stagedSplitRolePlan.js";
const fail=()=>{throw Error("Protected role install approval unavailable");};
const require=(v:unknown)=>{if(!v)fail();};
type Profile={uid:number;env:NodeJS.ProcessEnv};
type Profiles={kernel:Profile;api:Profile;paper:Profile};
const roleFiles=["api-a.profile.json","api-a.selection-unbound.json","api.preflight.json","kernel.preflight.json","kernel.profile.json","kernel.selection-unbound.json","paper.preflight.json","paper.profile-template.json","paper.selection-unbound.json"].sort();
const keys="approvedCaps archiveDigest artifactDigest clusterFingerprint dispatcherDigest expiresAtMs helpers identities issuedAtMs kernelSelectorTemplateDigest legacyExit legacyHelperDigest legacyRelease receiverDigest release revision roleBundleDigest roleFiles roleInstallerDigest rolePlanDigest schema scope setupApprovalDigest setupHelperDigest supervisorDigest supervisorFragmentDigest unitFragments".split(" ").sort();
const hex=(v:unknown,n:number):v is string=>typeof v==="string"&&v.length===n&&/^[a-f0-9]+$/.test(v);
function canonicalValue(v:unknown):unknown{
 if(Array.isArray(v))return v.map(canonicalValue);
 if(v!==null&&typeof v==="object"){
  require(Object.getPrototypeOf(v)===Object.prototype);
  const d=Object.getOwnPropertyDescriptors(v);require(Reflect.ownKeys(d).every(k=>typeof k==="string"&&"value" in d[k as string]!&&d[k as string]!.enumerable));
  return Object.fromEntries(Object.keys(d).sort().map(k=>[k,canonicalValue(d[k]!.value)]));
 }
 return v;
}
export const canonicalSplitSetup=(v:unknown)=>JSON.stringify(canonicalValue(v));
export const splitSetupDigest=(v:unknown)=>createHash("sha256").update(canonicalSplitSetup(v),"utf8").digest("hex");
export type SchemaEntry={version:number;name:string;digest:string};
export function protectedSplitClusterFingerprint(systemIdentifier:string,databases:{ta_backtest:SchemaEntry[];ta_paper:SchemaEntry[]}):string{
 require(typeof systemIdentifier==="string"&&/^\d{1,30}$/.test(systemIdentifier));
 for(const rows of Object.values(databases)){
  require(Array.isArray(rows)&&rows.length===51&&rows[50]?.name==="051-strategy-history.sql");
  require(rows.every((r,i)=>r&&Object.keys(r).sort().join(",")==="digest,name,version"&&r.version===i+1&&typeof r.name==="string"&&/^\d{3}-[a-z0-9-]+\.sql$/.test(r.name)&&hex(r.digest,64)));
 }
 require(canonicalSplitSetup(databases.ta_backtest)===canonicalSplitSetup(databases.ta_paper));
 return splitSetupDigest({systemIdentifier,databases});
}
export function bindProtectedSplitRoleInstall(approval:unknown,profileBytes:Readonly<Record<string,Uint8Array>>,observedClusterFingerprint:string,now:number){
 require(approval&&typeof approval==="object"&&Object.getPrototypeOf(approval)===Object.prototype);
 const a=canonicalValue(approval) as Record<string,unknown>;
 require(Object.keys(a).sort().join(" ")===keys.join(" ")&&a.revision==="b29-protected-split-setup.1"&&a.scope==="protected_split_setup.1"&&a.schema==="051-strategy-history.sql");
 for(const k of ["release","legacyRelease"])require(hex(a[k],40));
 for(const k of ["archiveDigest","artifactDigest","clusterFingerprint","dispatcherDigest","kernelSelectorTemplateDigest","legacyHelperDigest","receiverDigest","roleBundleDigest","roleInstallerDigest","rolePlanDigest","setupApprovalDigest","setupHelperDigest","supervisorDigest","supervisorFragmentDigest"])require(hex(a[k],64));
 require(a.clusterFingerprint===observedClusterFingerprint&&hex(a.approvedCaps,16)&&a.release!==a.legacyRelease);
 require(typeof now==="number"&&Number.isSafeInteger(now)&&Number.isSafeInteger(a.issuedAtMs)&&Number.isSafeInteger(a.expiresAtMs)&&Number(a.issuedAtMs)<=now&&now<Number(a.expiresAtMs)&&Number(a.expiresAtMs)-Number(a.issuedAtMs)<=1800000);
 require(Object.keys(profileBytes).sort().join(" ")===roleFiles.join(" "));
 const hashes=Object.fromEntries(roleFiles.map(k=>{const v=profileBytes[k];require(v instanceof Uint8Array&&v.length>1&&v.length<=262144);return [k,createHash("sha256").update(v!).digest("hex")];}));
 require(canonicalSplitSetup(hashes)===canonicalSplitSetup(a.roleFiles)&&splitSetupDigest(hashes)===a.roleBundleDigest&&hashes["kernel.selection-unbound.json"]===a.kernelSelectorTemplateDigest);
 const decode=(k:string)=>{const raw=new TextDecoder("utf-8",{fatal:true}).decode(profileBytes[k]!);const v=JSON.parse(raw);require(canonicalSplitSetup(v)===raw);return v;};
 const roles=["kernel","api","paper"] as const,profiles={} as Profiles,expectations={} as Record<typeof roles[number],SplitConfigAttestation>;
 const ids=a.identities as Record<string,unknown>;
 require(ids&&Object.keys(ids).sort().join(",")==="apiUid,kernelUid,paperGid,paperUid,socketGid"&&[ids.kernelUid,ids.apiUid,ids.paperUid,ids.socketGid,ids.paperGid].every(v=>Number.isSafeInteger(v)&&Number(v)>=1000)&&new Set([ids.kernelUid,ids.apiUid,ids.paperUid]).size===3&&ids.paperGid!==ids.socketGid);
 for(const role of roles){const x=decode(role+".preflight.json");require(Object.keys(x).sort().join(",")==="expected,gid,profile,release,revision,role"&&x.revision==="b29-installed-role-preflight.1"&&x.role===role&&x.release===a.release&&x.gid===(role==="paper"?ids.paperGid:ids.socketGid)&&x.profile?.uid===ids[role+"Uid"]);profiles[role]=x.profile;expectations[role]=x.expected;}
 const expected=attestSplitConfiguration(profiles);for(const role of roles)require(canonicalSplitSetup(expectations[role])===canonicalSplitSetup(expected));
 const flags=validateSplitPaperProfile(profiles.paper,expected).flags,plan=buildStagedSplitRolePlan(flags);
 require(stagedSplitRolePlanDigest(flags)===a.rolePlanDigest);
 // This is still only a non-operational binding. The protected root wrapper
 // separately proves artifacts, lock, target, role ACLs and one-time receipt.
 return Object.freeze({revision:"b29-role-install-binding.1",activation:"FORBIDDEN",setupManifestDigest:splitSetupDigest(a),setupApprovalDigest:a.setupApprovalDigest,release:a.release,schema:a.schema,clusterFingerprint:a.clusterFingerprint,rolePlanDigest:a.rolePlanDigest,roleBundleDigest:a.roleBundleDigest,loginCount:plan.credentials.length,roleCount:plan.roles.length});
}
