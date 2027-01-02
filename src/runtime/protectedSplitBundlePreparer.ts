// Protected bundle projection only. No filesystem, DB, provider, service,
// host credential loading, key generation, or activation. The separately
// reviewed root-local preparer owns source/approval custody and new secrets.
import {createHash} from "node:crypto";
import {attestSplitConfiguration,validateSplitPaperProfile,splitPaperFlags,type SplitPaperFlags} from "./splitConfigAttestation.js";
import {buildStagedSplitRolePlan,stagedSplitRolePlanDigest} from "./stagedSplitRolePlan.js";
import {canonicalSplitSetup} from "./protectedSplitRoleInstallPlan.js";
import {decodeInstalledSplitProfile} from "./installedSplitService.js";
const unavailable=()=>Error("Protected split bundle projection unavailable");
function require(ok:unknown):asserts ok{if(!ok)throw unavailable();}
type RecordValue=Record<string,unknown>;
function plain(value:unknown):RecordValue{
 require(value&&typeof value==="object"&&!Array.isArray(value)&&Object.getPrototypeOf(value)===Object.prototype);
 const descriptors=Object.getOwnPropertyDescriptors(value);require(Reflect.ownKeys(descriptors).every(k=>typeof k==="string"&&"value" in descriptors[k as string]!&&descriptors[k as string]!.enumerable));
 return Object.fromEntries(Object.entries(descriptors).map(([k,v])=>[k,v.value]));
}
function exact(value:unknown,keys:readonly string[]){const r=plain(value);require(Object.keys(r).length===keys.length&&keys.every(k=>Object.hasOwn(r,k)));return r;}
const hex=(v:unknown,n=64):v is string=>typeof v==="string"&&new RegExp("^[a-f0-9]{"+n+"}$").test(v);
const id=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=1000&&v<=2147483647;
const token=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9_-]{32,256}$/.test(v);
const hash=(s:string)=>createHash("sha256").update(s,"utf8").digest("hex");
const common={TA_PROFILE:"gcp-loopback",TA_RUNTIME:"postgres",B03_HOST:"127.0.0.1",TA_IDENTITY_STORE:"database",TA_EXECUTION_MODE:"PAPER"} as const;
const prodFlags=["TA_DELTA_INDIA_PRODUCTION_READ","TA_GROWW_PRODUCTION_READ","TA_BREEZE_PRODUCTION_READ"] as const;
const apiFields=["PORT","TA_ORIGIN","TA_OIDC_ISSUER","TA_OIDC_CLIENT_ID","TA_OIDC_CLIENT_AUTH_METHOD",...prodFlags,...splitPaperFlags] as const;
const slots=["kernel","api-a","paper"] as const;
const helperDigestFields=["closureHelperDigest","bootstrapDigest","custodyHelperDigest","unitPolicyDigest"] as const;
const peerFields=["ca","cert","key","peerCert","ownFingerprint256","peerFingerprint256"] as const;
const roles=["kernel","api","paper"] as const;

// Inputs are protected explicit projections, never ambient env. This
// cannot establish that the asserted old values/zero rows/target are real;
// the fixed root operator must separately acquire actual current proof.
export function buildProtectedSplitBundle(input:unknown){
 try{
  const v=exact(input,["artifact","identities","legacy","newCredentials","peers"]);
  const a=exact(v.artifact,["release","artifactDigest","nodeDigest","entrypointDigest","supervisorFragmentDigest","unitFragments","stopSeconds",...helperDigestFields]);
  require(hex(a.release,40)&&["artifactDigest","nodeDigest","entrypointDigest","supervisorFragmentDigest",...helperDigestFields].every(k=>hex(a[k])));
  const units=exact(a.unitFragments,slots),stops=exact(a.stopSeconds,slots);
  require(slots.every(k=>hex(units[k])&&typeof stops[k]==="number"&&Number.isSafeInteger(stops[k])&&Number(stops[k])>=1&&Number(stops[k])<=20));
  const ids=exact(v.identities,["kernelUid","apiUid","paperUid","socketGid","paperGid"]);
  require(Object.values(ids).every(id)&&new Set([ids.kernelUid,ids.apiUid,ids.paperUid]).size===3&&ids.socketGid!==ids.paperGid);
  const legacy=exact(v.legacy,["shared","kernel","api","paper","workspace","newsConfigured","newsProfile","tickerMode","legacyRoleCredentials"]);
  const shared=exact(legacy.shared,[...Object.keys(common),"B03_PORT"]);
  require(Object.entries(common).every(([k,value])=>shared[k]===value)&&shared.B03_PORT==="5432");
  const kernel=exact(legacy.kernel,["TA_TESTNET_SECRET_KEY","TA_TESTNET_ARMED"]);
  require(kernel.TA_TESTNET_ARMED==="1"&&typeof kernel.TA_TESTNET_SECRET_KEY==="string");
  const workspace=exact(legacy.workspace,["paperEncryptedRows","backtestEncryptedRows","keyMode"]);
  // First adoption is deliberately zero-row only even with an existing
  // dedicated key: ciphertext compatibility requires separate review.
  require(workspace.paperEncryptedRows===0&&workspace.backtestEncryptedRows===0&&
    (workspace.keyMode==="independent"||workspace.keyMode==="legacy_testnet_fallback"));
  const rawApi=plain(legacy.api),clientAuth=rawApi.TA_OIDC_CLIENT_AUTH_METHOD;
  require(clientAuth==="none"||clientAuth==="client_secret_basic");
  const api=exact(rawApi,[...apiFields,...(clientAuth==="client_secret_basic"?["TA_OIDC_CLIENT_SECRET"]:[]),...(workspace.keyMode==="independent"?["TA_WORKSPACE_SECRET_KEY"]:[])]);
  require(api.PORT==="3000"&&prodFlags.every(k=>api[k]==="0"));
  const paper=exact(legacy.paper,splitPaperFlags);require(splitPaperFlags.every(k=>(paper[k]==="0"||paper[k]==="1")&&paper[k]===api[k]));
  const flags=Object.fromEntries(splitPaperFlags.map(k=>[k,paper[k]])) as SplitPaperFlags;
  const plan=buildStagedSplitRolePlan(flags),credentials=exact(v.newCredentials,["roleTokens","workspaceKey"]);
  const tokens=exact(credentials.roleTokens,plan.credentials.map(x=>x.key));
  const values=Object.values(tokens);require(values.every(token)&&new Set(values).size===values.length);
  require(Array.isArray(legacy.legacyRoleCredentials)&&legacy.legacyRoleCredentials.length>0&&legacy.legacyRoleCredentials.every(x=>typeof x==="string"&&x.length>=1));
  const old=legacy.legacyRoleCredentials as string[];
  require(values.every(x=>!old.includes(x as string)));
  if(workspace.keyMode==="legacy_testnet_fallback")require(token(credentials.workspaceKey)&&!old.includes(credentials.workspaceKey));
  else require(credentials.workspaceKey===null);
  const separateWorkspaceKey=workspace.keyMode==="independent"?api.TA_WORKSPACE_SECRET_KEY:credentials.workspaceKey;
  const roleEnv={kernel:{...shared,...kernel},api:{...shared,...api,TA_WORKSPACE_SECRET_KEY:separateWorkspaceKey},paper:{...shared,...paper}};
  for(const slot of plan.credentials)(roleEnv[slot.lane] as RecordValue)[slot.key]=tokens[slot.key];
  const profiles={kernel:{uid:ids.kernelUid,env:roleEnv.kernel},api:{uid:ids.apiUid,env:roleEnv.api},paper:{uid:ids.paperUid,env:roleEnv.paper}};
  const expected=attestSplitConfiguration(profiles);require(expected.testnet.requestedArmed===true);validateSplitPaperProfile(profiles.paper,expected);
  const peers=exact(v.peers,["kernel","api"]),kp=exact(peers.kernel,peerFields),ap=exact(peers.api,peerFields);
  require(kp.ca===ap.ca&&kp.cert===ap.peerCert&&ap.cert===kp.peerCert&&kp.ownFingerprint256===ap.peerFingerprint256&&ap.ownFingerprint256===kp.peerFingerprint256&&kp.key!==ap.key);
  require(typeof legacy.newsConfigured==="boolean"&&(legacy.newsConfigured?legacy.newsProfile!==null:legacy.newsProfile===null));
  if(legacy.newsConfigured){
   const news=exact(legacy.newsProfile,["revision","env"]);require(news.revision==="b29-api-news-profile.1");
   const key=plain(news.env).GEMINI_API_KEY;
   require(typeof key==="string"&&!Object.values(roleEnv.kernel).includes(key)&&!Object.values(roleEnv.api).includes(key)&&!Object.values(roleEnv.paper).includes(key)&&!old.includes(key));
  }
  require(legacy.tickerMode==="existing_delta_india_testnet_public"||legacy.tickerMode==="disabled");
  const files:Record<string,string>={};
  const emit=(name:string,value:unknown)=>{
   const raw=canonicalSplitSetup(value);
   // Current Python root canonicalizer uses ASCII escapes. Fail closed for
   // non-ASCII protected inputs instead of generating incompatible bytes.
   require(typeof raw==="string"&&/^[\x00-\x7f]+$/.test(raw)&&Buffer.byteLength(raw,"utf8")<=262144&&!Object.hasOwn(files,name));files[name]=raw;
  };
  for(const role of roles){
   const slot=role==="api"?"api-a":role,gid=role==="paper"?ids.paperGid:ids.socketGid;
   const profile=profiles[role];emit(role+".preflight.json",{revision:"b29-installed-role-preflight.1",role,release:a.release,gid,profile,expected});
   const envelope={revision:"b29-installed-role-envelope.1",slot,release:a.release,closureDigest:a.artifactDigest,gid,socketGid:ids.socketGid,profile,expected,
    ...(role==="paper"?{}:{peer:role==="kernel"?kp:ap}),...(role==="api"?{newsProfile:legacy.newsProfile,tickerMode:legacy.tickerMode}:{})};
   const filename=slot+(role==="paper"?".profile-template.json":".profile.json");emit(filename,envelope);
   if(role!=="paper")decodeInstalledSplitProfile(files[filename]!,slot);
   emit(slot+".selection-unbound.json",{revision:"b29-installed-role-selector.1",slot,release:a.release,closureDigest:a.artifactDigest,uid:profile.uid,gid,
    ...(role==="paper"?{}:{profileDigest:hash(files[filename]!)}),nodeDigest:a.nodeDigest,entrypointDigest:a.entrypointDigest,
    ...Object.fromEntries(helperDigestFields.map(k=>[k,a[k]])),unitFragmentDigest:units[slot],supervisorFragmentDigest:a.supervisorFragmentDigest,stopSeconds:stops[slot]});
  }
  const roleFiles=Object.fromEntries(Object.keys(files).sort().map(name=>[name,hash(files[name]!) ]));
  return Object.freeze({files:Object.freeze(files),roleFiles:Object.freeze(roleFiles),roleBundleDigest:hash(canonicalSplitSetup(roleFiles)),
   kernelSelectorTemplateDigest:roleFiles["kernel.selection-unbound.json"]!,rolePlanDigest:stagedSplitRolePlanDigest(flags),
   loginCount:plan.credentials.length,roleCount:plan.roles.length});
 }catch{throw unavailable();}
}
