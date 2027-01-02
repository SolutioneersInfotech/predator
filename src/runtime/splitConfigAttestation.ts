// Staged configuration validation only. No runtime composition, credential
// loading, network, database, service, ownership election, or activation.
export const splitConfigRevision="b29-split-config.3" as const;
const roles={
 kernel:{
  TA_TESTNET_KERNEL_PASSWORD:"ta_paper_testnet_kernel",
  TA_TESTNET_AUTHORITY_PASSWORD:"ta_paper_testnet_authority",
  TA_TESTNET_ATTESTATION_PASSWORD:"ta_paper_testnet_attestation",
  TA_TESTNET_SESSION_PASSWORD:"ta_paper_testnet_session"
 },
 api:{
  TA_API_PAPER_IDENTITY_PASSWORD:"ta_paper_api_identity",
  TA_API_BACKTEST_IDENTITY_PASSWORD:"ta_backtest_api_identity",
  TA_API_PAPER_ONBOARDING_PASSWORD:"ta_paper_api_onboarding",
  TA_API_BACKTEST_ONBOARDING_PASSWORD:"ta_backtest_api_onboarding",
  TA_API_PAPER_LINEAR_PASSWORD:"ta_paper_api_linear",
  TA_API_BACKTEST_LINEAR_PASSWORD:"ta_backtest_api_linear",
  TA_API_BACKTEST_REPLAY_PASSWORD:"ta_backtest_api_replay",
  TA_API_PAPER_OPERATOR_PASSWORD:"ta_paper_api_operator"
 },
 paper:{
  TA_PAPER_AUTHORITY_PASSWORD:"ta_paper_worker_identity",
  TA_PAPER_LINEAR_PASSWORD:"ta_paper_worker_linear"
 }
} as const;
const conditionalPaperRoles={
 TA_DELTA_POLL_PASSWORD:"ta_paper_poll",
 TA_SPOT_ADMISSION_PASSWORD:"ta_paper_spot_admission"
} as const;
export type SplitService=keyof typeof roles;
const services=["kernel","api","paper"] as const;
const common={TA_PROFILE:"gcp-loopback",TA_RUNTIME:"postgres",B03_HOST:"127.0.0.1",
 TA_IDENTITY_STORE:"database",TA_EXECUTION_MODE:"PAPER"} as const;
// These nonsecret flags control both PAPER/research production and API
// read/display availability. Divergent values could hide published results or
// advertise a disabled worker feature; validate the paired configuration.
export const splitPaperFlags=["TA_MARKET_PICKS","TA_INTELLIGENCE_PICKS","TA_ONCHAIN_SPOT_PICKS","TA_SYNTHETIC_PICKS","TA_STRATEGY_SIMULATION"] as const;
const flags={
 kernel:["TA_TESTNET_ARMED"],
 api:["TA_DELTA_INDIA_PRODUCTION_READ","TA_GROWW_PRODUCTION_READ","TA_BREEZE_PRODUCTION_READ",...splitPaperFlags],
 paper:splitPaperFlags
} as const;
const extra={
 kernel:["TA_TESTNET_SECRET_KEY"],
 api:["TA_WORKSPACE_SECRET_KEY","PORT","TA_ORIGIN","TA_OIDC_ISSUER","TA_OIDC_CLIENT_ID","TA_OIDC_CLIENT_AUTH_METHOD","TA_OIDC_CLIENT_SECRET"],
 paper:Object.keys(conditionalPaperRoles)
} as const;
type FailureCode="invalid_shape"|"unknown_field"|"missing_field"|"invalid_configuration"|"duplicate_identity"|"shared_secret";
export class SplitConfigError extends Error {
 constructor(readonly code:FailureCode){super("Split configuration rejected: "+code);this.name="SplitConfigError";}
}
const fail=(code:FailureCode):never=>{throw new SplitConfigError(code);};
function plain(value:unknown):Record<string,unknown>{
 if(!value||typeof value!=="object"||Array.isArray(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return fail("invalid_shape");
 // Do not invoke accessors or inspect their values. Unknown property names may
 // themselves be sensitive; diagnostics contain only fixed enum values.
 const ds=Object.getOwnPropertyDescriptors(value);
 if(Reflect.ownKeys(ds).some(k=>typeof k!=="string"||!("value" in ds[k as string]!)||!ds[k as string]!.enumerable))return fail("invalid_shape");
 return Object.fromEntries(Object.entries(ds).map(([k,v])=>[k,v.value]));
}
function field(env:Record<string,unknown>,name:string):string{
 if(!Object.hasOwn(env,name))return fail("missing_field");
 const value=env[name];
 if(typeof value!=="string"||!value||value.length>4096||value.trim()!==value||/[\x00-\x1f\x7f]/.test(value))return fail("invalid_configuration");
 return value;
}
const port=(v:string,min=1)=>/^[1-9]\d{0,4}$/.test(v)&&Number(v)>=min&&Number(v)<=65535;
export type SplitPaperFlags=Readonly<Record<(typeof splitPaperFlags)[number],"0"|"1">>;
type ServiceAttestation=Readonly<{service:SplitService;configuredUid:number;databaseRoles:readonly string[]}>;
export type SplitConfigAttestation=Readonly<{
 revision:typeof splitConfigRevision;
 status:"configuration_only";
 services:readonly ServiceAttestation[];
 paper:Readonly<{dbPort:string;flags:SplitPaperFlags}>;
 testnet:Readonly<{configured:true;requestedArmed:boolean;runtimeHealth:"unverified";physicalOwner:"unverified"}>;
 actualPrivileges:"unverified";
}>;

/**
 * Validate exact protected service environment maps, supplied by the future
 * trusted operator. Never pass ambient process.env: it contains unrelated
 * configuration and may conceal inherited administrator/loader capabilities.
 * The result is a sanitized configuration shape, not health or proof that
 * those roles/UIDs/keys exist or that the caller owns the host.
 */
function inspectProfile(service:SplitService,input:unknown,secrets:Set<string>,expectedFlags?:SplitPaperFlags){
  const profile=plain(input);
  if(Object.keys(profile).length!==2||!Object.hasOwn(profile,"uid")||!Object.hasOwn(profile,"env"))return fail("invalid_shape");
  const uid=profile.uid;
  if(typeof uid!=="number"||!Number.isSafeInteger(uid)||uid<1000||uid>2147483647)return fail("invalid_configuration");
  const env=plain(profile.env);
  const roleMap:Record<string,string>={...roles[service]};
  const allowed=new Set([...Object.keys(common),"B03_PORT",...Object.keys(roleMap),...flags[service],...extra[service]]);
  if(Object.keys(env).some(k=>!allowed.has(k)))return fail("unknown_field");
  for(const [key,value] of Object.entries(common))if(field(env,key)!==value)return fail("invalid_configuration");
  const p=field(env,"B03_PORT");if(!port(p))return fail("invalid_configuration");
  for(const key of flags[service])if(!["0","1"].includes(field(env,key)))return fail("invalid_configuration");
  if(expectedFlags)for(const key of splitPaperFlags)if(expectedFlags[key]!==field(env,key))return fail("invalid_configuration");
  const secret=(name:string,tokenOnly=false)=>{
   const value=field(env,name);
   if(value.length<32||tokenOnly&&!/^[A-Za-z0-9_-]{32,256}$/.test(value))return fail("invalid_configuration");
   if(secrets.has(value))return fail("shared_secret");secrets.add(value);
  };
  if(service==="kernel"){
   secret("TA_TESTNET_SECRET_KEY");
  }else if(service==="api"){
   secret("TA_WORKSPACE_SECRET_KEY");
   if(!port(field(env,"PORT"),1024)||field(env,"TA_ORIGIN")!=="https://tradeastra.solutioneers.in"||
      field(env,"TA_OIDC_ISSUER")!=="https://auth.solutioneers.in"||
      !/^[A-Za-z0-9._:-]{1,128}$/.test(field(env,"TA_OIDC_CLIENT_ID")))return fail("invalid_configuration");
   const clientAuth=field(env,"TA_OIDC_CLIENT_AUTH_METHOD");
   if(clientAuth==="client_secret_basic")secret("TA_OIDC_CLIENT_SECRET");
   else if(clientAuth!=="none"||Object.hasOwn(env,"TA_OIDC_CLIENT_SECRET"))return fail("invalid_configuration");
  }else{
   // The licensed scanner shares a fixed poll budget; no operator fallback.
   const poll=env.TA_MARKET_PICKS==="1"||env.TA_INTELLIGENCE_PICKS==="1";
   const spot=env.TA_ONCHAIN_SPOT_PICKS==="1";
   for(const [key,needed] of [["TA_DELTA_POLL_PASSWORD",poll],["TA_SPOT_ADMISSION_PASSWORD",spot]] as const){
    if(needed)roleMap[key]=conditionalPaperRoles[key];
    else if(Object.hasOwn(env,key))return fail("invalid_configuration");
   }
  }
  for(const key of Object.keys(roleMap))secret(key,Object.hasOwn(conditionalPaperRoles,key)||key==="TA_TESTNET_SESSION_PASSWORD"||service==="api");
  const summary=Object.freeze({service,configuredUid:uid,databaseRoles:Object.freeze(Object.values(roleMap))});
  const paired=service==="kernel"?undefined:Object.freeze(Object.fromEntries(splitPaperFlags.map(k=>[k,env[k]]))) as SplitPaperFlags;
  return {summary,dbPort:p,paired,armed:env.TA_TESTNET_ARMED==="1",env:Object.freeze(env as NodeJS.ProcessEnv)};
}
export function attestSplitConfiguration(input:unknown):SplitConfigAttestation{
 const root=plain(input);
 if(Object.keys(root).length!==services.length||services.some(s=>!Object.hasOwn(root,s)))return fail("invalid_shape");
 const secrets=new Set<string>();
 const kernel=inspectProfile("kernel",root.kernel,secrets),api=inspectProfile("api",root.api,secrets),paper=inspectProfile("paper",root.paper,secrets,api.paired);
 const summaries=[kernel.summary,api.summary,paper.summary];
 if(new Set(summaries.map(s=>s.configuredUid)).size!==3)return fail("duplicate_identity");
 if(kernel.dbPort!==api.dbPort||api.dbPort!==paper.dbPort||!paper.paired)return fail("invalid_configuration");
 return Object.freeze({revision:splitConfigRevision,status:"configuration_only",services:Object.freeze(summaries),
  paper:Object.freeze({dbPort:paper.dbPort,flags:paper.paired}),
  testnet:Object.freeze({configured:true,requestedArmed:kernel.armed,runtimeHealth:"unverified",physicalOwner:"unverified"}),actualPrivileges:"unverified"});
}
export function validateSplitPaperProfile(input:unknown,expected:SplitConfigAttestation){
 if(expected.revision!==splitConfigRevision||expected.status!=="configuration_only"||expected.actualPrivileges!=="unverified"||
 expected.testnet.configured!==true||expected.testnet.runtimeHealth!=="unverified"||expected.testnet.physicalOwner!=="unverified")return fail("invalid_configuration");
 const p=inspectProfile("paper",input,new Set<string>(),expected.paper.flags);
 const prior=expected.services.find(x=>x.service==="paper");
 if(!prior||prior.configuredUid!==p.summary.configuredUid||JSON.stringify(prior.databaseRoles)!==JSON.stringify(p.summary.databaseRoles)||p.dbPort!==expected.paper.dbPort||!p.paired)return fail("invalid_configuration");
 return Object.freeze({env:p.env,flags:p.paired});
}


// API receives only its own protected map plus the sanitized operator
// attestation. It must never receive the kernel or PAPER secrets.
export function validateSplitApiProfile(input:unknown,expected:SplitConfigAttestation){
 if(expected.revision!==splitConfigRevision||expected.status!=="configuration_only"||expected.actualPrivileges!=="unverified"||
 expected.testnet.configured!==true||expected.testnet.runtimeHealth!=="unverified"||expected.testnet.physicalOwner!=="unverified")return fail("invalid_configuration");
 const p=inspectProfile("api",input,new Set<string>(),expected.paper.flags);
 const prior=expected.services.find(x=>x.service==="api");
 if(!prior||prior.configuredUid!==p.summary.configuredUid||JSON.stringify(prior.databaseRoles)!==JSON.stringify(p.summary.databaseRoles)||p.dbPort!==expected.paper.dbPort||!p.paired)return fail("invalid_configuration");
 return Object.freeze({env:p.env,flags:p.paired,uid:p.summary.configuredUid});
}

// Staged protected loader seam. No process or I/O; verifies only this explicit
// kernel map against independently supplied sanitized configuration evidence.
export function validateSplitKernelProfile(input:unknown,expected:SplitConfigAttestation){
 if(expected.revision!==splitConfigRevision||expected.status!=="configuration_only"||expected.actualPrivileges!=="unverified"||
 expected.testnet.configured!==true||expected.testnet.runtimeHealth!=="unverified"||expected.testnet.physicalOwner!=="unverified")return fail("invalid_configuration");
 const p=inspectProfile("kernel",input,new Set<string>()),prior=expected.services.find(x=>x.service==="kernel");
 if(!prior||prior.configuredUid!==p.summary.configuredUid||JSON.stringify(prior.databaseRoles)!==JSON.stringify(p.summary.databaseRoles)||
  p.dbPort!==expected.paper.dbPort||p.armed!==expected.testnet.requestedArmed)return fail("invalid_configuration");
 return Object.freeze({env:p.env,uid:p.summary.configuredUid});
}
