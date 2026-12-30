// Explicit operator-only configuration. No application role can execute the
// privileged assignment function. Preview never starts a write transaction.
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {admin} from "./admin.mjs";
const allowed=["picks.read","research.read","research.run","strategy.read","notifications.manageOwn"];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sorted=v=>[...v].sort();
function exact(v,keys){return !!v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join()===sorted(keys).join();}
async function main(){
 const raw=await readFile(process.env.TA_PICKS_PROFILE_FILE);
 const approvalDigest=createHash("sha256").update(raw).digest("hex");
 const p=JSON.parse(raw.toString("utf8").replace(/^\uFEFF/,""));
 const common=["action","profileId","permissions"];
 if(!["assign","revoke","appoint-admin","onboarding"].includes(p?.action)||
   !exact(p,[...common,...(p.action==="onboarding"?["issuer","expiresAt"]:p.action==="appoint-admin"?["tenantId","memberId","expiresAt"]:["tenantId","memberId"])])||
   typeof p.profileId!=="string"||!/^[a-z0-9-]{1,40}$/.test(p.profileId)||!Array.isArray(p.permissions)||!p.permissions.length||
   p.permissions.length>allowed.length||new Set(p.permissions).size!==p.permissions.length||p.permissions.some(x=>!allowed.includes(x)))throw Error("invalid manifest");
 if(p.action==="onboarding"){
  const url=new URL(p.issuer);if(url.protocol!=="https:"||url.href.replace(/\/$/,"")!==p.issuer||url.username||url.password||url.search||url.hash)throw Error("invalid issuer");
 }else if(!uuid.test(p.tenantId)||!uuid.test(p.memberId))throw Error("invalid target");
 if(["onboarding","appoint-admin"].includes(p.action)){
  const expiry=Date.parse(p.expiresAt);
  if(!Number.isFinite(expiry)||expiry<=Date.now()||expiry>Date.now()+30*86400000)throw Error("invalid expiration");
 }
 const apply=process.argv.includes("--apply");
 if(process.argv.slice(2).some(x=>x!=="--apply"))throw Error("invalid argument");
 if(apply&&process.env.TA_PICKS_PROFILE_APPROVAL!==approvalDigest)throw Error("operator approval required");
 const db=await admin("ta_paper");
 try{
  if(apply)await db.query("begin");
  const def=(await db.query("select * from ta.workspace_permission_profile where id=$1"+(apply?" for update":""),[p.profileId])).rows[0];
  if(def&&(JSON.stringify(sorted(def.permissions))!==JSON.stringify(sorted(p.permissions))||!def.enabled&&p.action!=="revoke"))throw Error("profile conflict");
  if(!def&&p.action==="revoke")throw Error("profile missing");
  if(p.action==="onboarding"){
   const policy=(await db.query("select issuer from ta.onboarding_policy where issuer=$1",[p.issuer])).rows[0];if(!policy)throw Error("issuer policy missing");
  }else{
   const role=(await db.query("select ta.workspace_role($1,$2) as role",[p.tenantId,p.memberId])).rows[0].role;
   const active=(await db.query("select exists(select from ta.runtime_bindings(NULL,NULL,$1,$2) where state='ready') as primary_member,exists(select from ta.workspace_memberships(NULL,NULL,$1,$2) where state='ready') as guest",[p.tenantId,p.memberId])).rows[0];
   if(p.action==="appoint-admin"?(!active.primary_member&&!active.guest):!active.primary_member)throw Error("target unavailable");
   if(p.action==="appoint-admin"&&!["owner","admin"].includes(role))throw Error("administrator denied");
  }
  let result;
  if(apply&&!def){
   await db.query("insert into ta.workspace_permission_profile values($1,$2,true)",[p.profileId,p.permissions]);
   await db.query("insert into ta.workspace_permission_operator_audit(profile_id,action) values($1,'defined')",[p.profileId]);
  }
  if(p.action==="assign"||p.action==="revoke"){
   if(def||apply)result=(await db.query("select ta.workspace_profile_apply($1,NULL,$2,$3,$4) as value",[p.tenantId,p.memberId,p.profileId,apply?p.action:p.action==="revoke"?"preview-revoke":"preview"])).rows[0].value;
   else result={tenantId:p.tenantId,memberId:p.memberId,profileId:p.profileId,permissions:p.permissions,assigned:false,changed:false,dryRun:true};
  }else if(apply&&p.action==="appoint-admin"){
   const changed=await db.query("insert into ta.workspace_permission_admin as current values($1,$2,$3,$4) on conflict(tenant_id,member_id,profile_id) do update set expires_at=excluded.expires_at where current.expires_at is distinct from excluded.expires_at",[p.tenantId,p.memberId,p.profileId,p.expiresAt]);
   if(changed.rowCount)await db.query("insert into ta.workspace_permission_operator_audit(profile_id,action,tenant_id,member_id,expires_at) values($1,'appointed-admin',$2,$3,$4)",[p.profileId,p.tenantId,p.memberId,p.expiresAt]);
  }else if(apply&&p.action==="onboarding"){
   // Do not reset valid_from or backdate an existing explicit policy on retry.
   const changed=await db.query("insert into ta.workspace_permission_onboarding as current(issuer,profile_id,expires_at) values($1,$2,$3) on conflict(issuer) do update set profile_id=excluded.profile_id,valid_from=case when current.profile_id=excluded.profile_id then current.valid_from else clock_timestamp() end,expires_at=excluded.expires_at where (current.profile_id,current.expires_at) is distinct from (excluded.profile_id,excluded.expires_at)",[p.issuer,p.profileId,p.expiresAt]);
   if(changed.rowCount)await db.query("insert into ta.workspace_permission_operator_audit(profile_id,action,issuer,expires_at) values($1,'approved-onboarding',$2,$3)",[p.profileId,p.issuer,p.expiresAt]);
  }
  if(apply)await db.query("commit");
  console.log(JSON.stringify({action:p.action,dryRun:!apply,approvalDigest,newProfile:!def,profileId:p.profileId,permissions:p.permissions,
   ...(p.action==="onboarding"?{issuer:p.issuer}:{tenantId:p.tenantId,memberId:p.memberId}),...(p.expiresAt?{expiresAt:p.expiresAt}:{}),...(result?{result}:{})}));
 }catch(e){if(apply)await db.query("rollback");throw e;}finally{await db.end();}
}
main().catch(()=>{console.error("Picks profile configuration rejected; verify exact operator manifest and authority.");process.exitCode=1;});
