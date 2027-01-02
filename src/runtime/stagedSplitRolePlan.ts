// Credential-free SQL planning only; no database, provider, service or host
// operation is performed here. A separately approved root installer must
// independently verify exact target schema, collisions, role bundle and
// legacy ACL parity before applying any of these fixed statements.
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {stagedApiIdentityRoles} from "./stagedApiIdentity.js";
import {stagedApiDataRoles,apiDataReadWrappers,apiDataWrapperOwner} from "./stagedApiDataPorts.js";
import {kernelSessionRole,kernelSessionDefiner,kernelSessionFunction,kernelSessionBody,kernelSessionColumns} from "./stagedKernelSessionAuthority.js";
import {retirementAttestationBody,executionAuthorityBody} from "../testnet/narrowIdentityPorts.js";
import {stagedContinuousWorkerRole} from "./stagedPaperContinuousPorts.js";
import {stagedPaperResearchRoles} from "./stagedPaperResearchPorts.js";
import {continuousWorkerOwner,continuousWorkerTargets,continuousWorkerWrappers} from "./stagedPaperContinuousSql.js";
import {splitPaperFlags,type SplitPaperFlags} from "./splitConfigAttestation.js";
type Database="ta_paper"|"ta_backtest";
type Lane="kernel"|"api"|"paper";
type CredentialSlot=Readonly<{role:string;key:string;database:Database;lane:Lane}>;
type NewObject=Readonly<{database:Database;kind:"function"|"policy";name:string}>;
const fail=()=>{throw Error("Split role plan unavailable");};
const require=(v:unknown)=>{if(!v)fail();};
const manifestDigest="07cbb44e16b82e7fa4b27314b4f8f36aa505cef7ec05655ac498fde3fbe865b6";
type Manifest={kernel:{tables:Record<string,string[]>;columns:Record<string,string[]>;functions:string[];sequences:string[]}};
function kernelManifest():Manifest["kernel"]{
 const bytes=readFileSync(new URL("../../docs/runtime/fixtures/b29-kernel-privileges.json",import.meta.url));
 require(createHash("sha256").update(bytes).digest("hex")===manifestDigest);
 return (JSON.parse(bytes.toString("utf8")) as Manifest).kernel;
}
const ident=(s:string)=>{require(/^[a-z_][a-z0-9_]*$/.test(s));return s;};
const sig=(s:string)=>{require(/^(?:ta(?:_testnet)?\.)?[a-z_][a-z0-9_]*\([a-z0-9_.,]*\)$/.test(s));return s;};
const privileges=(v:string[])=>{require(v.length>0&&v.every(x=>["SELECT","INSERT","UPDATE","DELETE"].includes(x)));return v.join(",");};
const noLogin=(role:string)=>"create role "+ident(role)+" nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication";
// Current site has no shared TESTNET poll source. Its fixture modifies the
// existing admit_poll function; that is NOT additive and remains unsupported
// until a distinct compatibility qualification establishes a safe migration.
export function buildStagedSplitRolePlan(flags:SplitPaperFlags){
 require(flags&&typeof flags==="object"&&Object.getPrototypeOf(flags)===Object.prototype&&Reflect.ownKeys(flags).length===splitPaperFlags.length&&
  splitPaperFlags.every(k=>{const d=Object.getOwnPropertyDescriptor(flags,k);return d&&"value" in d&&d.enumerable&&(d.value==="0"||d.value==="1");}));
 require(flags.TA_MARKET_PICKS==="0"&&flags.TA_INTELLIGENCE_PICKS==="0");
 const paper: string[]=[], backtest:string[]=[], roles:string[]=[], credentials:CredentialSlot[]=[], objects:NewObject[]=[];
 const statements=(db:Database)=>db==="ta_paper"?paper:backtest;
 const add=(db:Database,...values:string[])=>statements(db).push(...values);
 const createRole=(role:string)=>{ident(role);require(!roles.includes(role));roles.push(role);};
 const login=(role:string,key:string,db:Database,lane:Lane)=>{createRole(role);require(/^TA_[A-Z_]+_PASSWORD$/.test(key));credentials.push({role,key,database:db,lane});};
 const definer=(role:string)=>createRole(role);
 const grantExec=(db:Database,role:string,fns:readonly string[])=>{if(fns.length)add(db,"grant execute on function "+fns.map(sig).join(",")+" to "+ident(role));};
 const connect=(db:Database,role:string,schema:"ta"|"ta_testnet")=>add(db,"grant connect on database "+db+" to "+ident(role),"grant usage on schema "+schema+" to "+ident(role));
 const defaultDeny=(db:Database,role:string,schema:"ta"|"ta_testnet")=>add(db,
  "alter default privileges for role "+ident(role)+" revoke execute on functions from public",
  "grant create on schema "+schema+" to "+ident(role));
 const newFn=(db:Database,owner:string,signature:string,statement:string)=>{
  sig(signature);objects.push({database:db,kind:"function",name:signature});
  add(db,statement,"revoke all on function "+signature+" from public","alter function "+signature+" owner to "+ident(owner));
 };
 const stopCreate=(db:Database,role:string,schema:"ta"|"ta_testnet")=>add(db,"revoke create on schema "+schema+" from "+ident(role));
 const p:Database="ta_paper";
 const k="ta_paper_testnet_kernel";
 login(k,"TA_TESTNET_KERNEL_PASSWORD",p,"kernel");connect(p,k,"ta_testnet");
 const manifest=kernelManifest();
 for(const [t,ps] of Object.entries(manifest.tables))add(p,"grant "+privileges(ps)+" on ta_testnet."+ident(t)+" to "+k);
 for(const [field,ps] of Object.entries(manifest.columns)){const [t,c,...rest]=field.split(".");require(!rest.length&&t&&c);for(const v of ps)add(p,"grant "+privileges([v])+"("+ident(c!)+") on ta_testnet."+ident(t!)+" to "+k);}
 for(const f of manifest.functions)grantExec(p,k,["ta_testnet."+sig(f)]);
 for(const sq of manifest.sequences)add(p,"grant usage on sequence ta_testnet."+ident(sq)+" to "+k);
 login(kernelSessionRole,"TA_TESTNET_SESSION_PASSWORD",p,"kernel");definer(kernelSessionDefiner);
 connect(p,kernelSessionRole,"ta_testnet");add(p,"grant usage on schema ta_testnet,ta to "+kernelSessionDefiner);defaultDeny(p,kernelSessionDefiner,"ta_testnet");
 for(const [table,spec] of Object.entries(kernelSessionColumns)){
  ident(table);add(p,"grant select("+spec.select.map(ident).join(",")+"),update("+ident(spec.lock)+") on ta."+table+" to "+kernelSessionDefiner);
  if(spec.rls)for(const [policy,suffix] of [
   ["b29_session_read"," for select to "+kernelSessionDefiner+" using(true)"],
   ["b29_session_lock"," for update to "+kernelSessionDefiner+" using(true) with check(false)"],
   ["b29_session_no_write"," as restrictive for update to "+kernelSessionDefiner+" using(true) with check(false)"]
  ]){const name=ident(policy!);objects.push({database:p,kind:"policy",name:"ta."+table+"."+name});add(p,"create policy "+name+" on ta."+table+suffix);}
 }
 newFn(p,kernelSessionDefiner,"ta_testnet."+kernelSessionFunction,
  "create function ta_testnet.kernel_session_current(token_digest bytea,hold_rows boolean) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $body$"+kernelSessionBody+"$body$");
 stopCreate(p,kernelSessionDefiner,"ta_testnet");grantExec(p,kernelSessionRole,["ta_testnet."+kernelSessionFunction]);
 const ar="ta_paper_testnet_attestation",ao=ar+"_definer";
 login(ar,"TA_TESTNET_ATTESTATION_PASSWORD",p,"kernel");definer(ao);connect(p,ar,"ta_testnet");
 add(p,"grant usage on schema ta_testnet,ta to "+ao);grantExec(p,ao,["ta.runtime_bindings(text,text,uuid,uuid)"]);
 add(p,"grant select(token_hash,tenant_id,user_id,issuer,subject,revision,expires_at,idle_until) on ta.web_session to "+ao,"grant insert(tx,digest) on ta.retirement_attestation to "+ao);
 defaultDeny(p,ao,"ta_testnet");newFn(p,ao,"ta_testnet.attest_retirement(xid8,bytea,bigint,jsonb)",
  "create function ta_testnet.attest_retirement(target_tx xid8,token_digest bytea,session_revision bigint,proof jsonb) returns boolean language sql volatile security definer set search_path=pg_catalog,pg_temp as $body$"+retirementAttestationBody+"$body$");
 stopCreate(p,ao,"ta_testnet");grantExec(p,ar,["ta_testnet.attest_retirement(xid8,bytea,bigint,jsonb)"]);
 const er="ta_paper_testnet_authority",eo=er+"_definer";
 login(er,"TA_TESTNET_AUTHORITY_PASSWORD",p,"kernel");definer(eo);connect(p,er,"ta_testnet");
 add(p,"grant usage on schema ta_testnet,ta to "+eo);grantExec(p,eo,["ta.runtime_bindings(text,text,uuid,uuid)"]);
 defaultDeny(p,eo,"ta_testnet");newFn(p,eo,"ta_testnet.execution_scope_allowed(uuid,uuid)",
  "create function ta_testnet.execution_scope_allowed(t uuid,u uuid) returns boolean language sql stable security definer set search_path=pg_catalog,pg_temp as $body$"+executionAuthorityBody+"$body$");
 stopCreate(p,eo,"ta_testnet");grantExec(p,er,["ta_testnet.execution_scope_allowed(uuid,uuid)"]);
 for(const s of Object.values(stagedApiIdentityRoles)){
  const db=s.database as Database;login(s.role,s.key,db,"api");connect(db,s.role,"ta");grantExec(db,s.role,s.functions);
  if(s.sessionTable)add(db,"grant select,insert,update,delete on ta.web_session to "+s.role);
 }
 definer(apiDataWrapperOwner);add(p,"grant usage on schema ta to "+apiDataWrapperOwner);grantExec(p,apiDataWrapperOwner,apiDataReadWrappers.map(w=>w.target));
 defaultDeny(p,apiDataWrapperOwner,"ta");
 for(const w of apiDataReadWrappers)newFn(p,apiDataWrapperOwner,w.signature,
  "create function ta."+ident(w.name)+"(op text,p jsonb) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $body$"+w.body+"$body$");
 stopCreate(p,apiDataWrapperOwner,"ta");
 for(const s of Object.values(stagedApiDataRoles)){
  const db=s.database as Database;login(s.role,s.key,db,"api");connect(db,s.role,"ta");
  if(s.tables.length)add(db,"grant select on "+s.tables.map(t=>"ta."+ident(t)).join(",")+" to "+s.role);
  grantExec(db,s.role,s.functions);
  for(const t of s.columns)add(db,"grant select("+t.columns.map(ident).join(",")+") on ta."+ident(t.table)+" to "+s.role);
 }
 const wr=stagedContinuousWorkerRole(flags),id=stagedPaperResearchRoles(flags).identity;
 definer(continuousWorkerOwner);add(p,"grant usage on schema ta to "+continuousWorkerOwner);grantExec(p,continuousWorkerOwner,continuousWorkerTargets);
 defaultDeny(p,continuousWorkerOwner,"ta");
 for(const w of continuousWorkerWrappers)newFn(p,continuousWorkerOwner,w.signature,
  "create function ta."+ident(w.name)+"("+w.arguments+") returns "+w.returns+" language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $body$"+w.body+"$body$");
 stopCreate(p,continuousWorkerOwner,"ta");
 for(const s of [wr,id]){
  login(s.role,s.key,p,"paper");connect(p,s.role,"ta");grantExec(p,s.role,s.functions);
  for(const t of s.tables)add(p,"grant select on ta."+ident(t)+" to "+s.role);
 }
 if(flags.TA_ONCHAIN_SPOT_PICKS==="1"){
  const sp="ta_paper_spot_admission",so=sp+"_definer";login(sp,"TA_SPOT_ADMISSION_PASSWORD",p,"paper");definer(so);
  connect(p,sp,"ta_testnet");add(p,"grant usage on schema ta_testnet to "+so,"grant select(singleton,attempt_sha) on ta_testnet.release_admission to "+so);
  defaultDeny(p,so,"ta_testnet");newFn(p,so,"ta_testnet.spot_admission_open()",
   "create function ta_testnet.spot_admission_open() returns boolean language sql stable security definer set search_path=pg_catalog,pg_temp as $$select coalesce((select attempt_sha is null from ta_testnet.release_admission where singleton),false)$$");
  stopCreate(p,so,"ta_testnet");grantExec(p,sp,["ta_testnet.spot_admission_open()"]);
 }
 // A future protected installer must reject ANY collision in these lists;
 // keep all new roles NOLOGIN until grants in both DBs have succeeded and a
 // protected, distinct credential bundle is independently qualified.
 require(new Set(credentials.map(c=>c.key)).size===credentials.length);
 require(credentials.length===14+(flags.TA_ONCHAIN_SPOT_PICKS==="1"?1:0));
 return Object.freeze({
  revision:"b29-additive-role-plan.1",activation:"FORBIDDEN",requiredSchema:"051-strategy-history.sql",manifestDigest,
  roles:Object.freeze(roles.slice()),credentials:Object.freeze(credentials.map(c=>Object.freeze(c))),
  newObjects:Object.freeze(objects.map(o=>Object.freeze(o))),
  clusterCreateNoLogin:Object.freeze(roles.map(noLogin)),db:Object.freeze({ta_paper:Object.freeze(paper),ta_backtest:Object.freeze(backtest)})
 });
}

// Bind exact fixed SQL and credential-slot inventory to an install-only approval.
// No credential values are included: the separate protected role-bundle digest
// binds those immutable files. Sorted object keys make the digest portable.
export function stagedSplitRolePlanDigest(flags:SplitPaperFlags):string{
 const plan=buildStagedSplitRolePlan(flags);
 const canon=(v:unknown):unknown=>{
  if(Array.isArray(v))return v.map(canon);
  if(v!==null&&typeof v==="object")return Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,x])=>[k,canon(x)]));
  return v;
 };
 return createHash("sha256").update(JSON.stringify(canon(plan)),"utf8").digest("hex");
}
