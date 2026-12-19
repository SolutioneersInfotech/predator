import {randomBytes,randomUUID} from "node:crypto";
import {execFileSync,spawnSync} from "node:child_process";
import net from "node:net";
import readline from "node:readline/promises";
import {stdin,stdout} from "node:process";
import {fileURLToPath} from "node:url";
import {resolve} from "node:path";
import {allowedPermissions} from "../src/runtime/config.ts";
import {loadLocalEnvironment,protectedEnvPath,repairProtectedEnvironment,serializeLocalEnvironment,writeNewProtectedEnvironment} from "./local-env.mjs";

const root=resolve(fileURLToPath(new URL("..",import.meta.url))),envPath=protectedEnvPath();
const secretNames=["B03_ADMIN_PASSWORD","B03_PAPER_PASSWORD","B03_BACKTEST_PASSWORD",
 "B04_PAPER_PASSWORD","B04_BACKTEST_PASSWORD","B07_PAPER_PASSWORD","B07_BACKTEST_PASSWORD",
 "B08_PAPER_PASSWORD","B08_BACKTEST_PASSWORD","B09_BACKTEST_PASSWORD","B10_OPERATOR_PASSWORD",
 "B10_FORWARD_PASSWORD","B12_LINEAR_PAPER_PASSWORD","B12_LINEAR_BACKTEST_PASSWORD"];
const credential=n=>randomBytes(32).toString("base64url");

function askHidden(label){
 if(!stdin.isTTY||typeof stdin.setRawMode!=="function")return Promise.reject(Error("Interactive secret entry requires a terminal; use a protected environment file or rerun in an interactive terminal."));
 return new Promise((resolveValue,reject)=>{
  stdout.write(label);stdin.setEncoding("utf8");stdin.setRawMode(true);stdin.resume();let result="";
  const finish=(error)=>{stdin.off("data",onData);stdin.setRawMode(false);stdin.pause();stdout.write("\n");error?reject(error):resolveValue(result);};
  const onData=chunk=>{for(const char of chunk){if(char==="\u0003")return finish(Error("Setup cancelled"));if(char==="\r"||char==="\n")return finish();if(char==="\b"||char==="\u007f")result=result.slice(0,-1);else if(char>=" "&&char<="~")result+=char;}};
  stdin.on("data",onData);
 });
}

async function prompt(question,{defaultValue="",secret=false,required=false}={}){
 if(secret){for(;;){const answer=await askHidden(question+": ");if(answer||!required)return answer;stdout.write("A value is required.\n");}}
 const io=readline.createInterface({input:stdin,output:stdout});
 try{for(;;){const answer=(await io.question(question+(defaultValue?" ["+defaultValue+"]":"")+": ")).trim(),selected=answer||defaultValue;if(selected||!required)return selected;stdout.write("A value is required.\n");}}finally{io.close();}
}
async function confirm(question){return (await prompt(question+" (y/N)")).toLowerCase()==="y";}
async function freeLoopbackPort(port){return new Promise(resolveValue=>{const s=net.createServer();s.once("error",()=>resolveValue(false));s.listen(port,"127.0.0.1",()=>s.close(()=>resolveValue(true)));});}
function run(file,args,env,{quiet=false}={}){
 try{
  const result=spawnSync(file,args,{cwd:root,env,encoding:"utf8",windowsHide:true,stdio:quiet?["ignore","pipe","pipe"]:"inherit",maxBuffer:8*1024*1024});
  if(result.error||result.status!==0){
   if(quiet){const combined=String(result.stdout||"")+"\n"+String(result.stderr||""),state=combined.match(/failed \(([A-Z0-9]{5})\)/)?.[1];
    if(state==="28P01")stdout.write("PostgreSQL rejected the protected administrator credential [28P01]. Confirm the selected instance and password; no database was deleted.\n");
    else if(state==="3D000")stdout.write("The expected local database is unavailable [3D000]. Confirm the selected instance; no database was deleted.\n");
    else if(state==="CONFIG")stdout.write("The PostgreSQL instance is not compatible with the dedicated Predator setup, or a local configuration prerequisite is invalid [CONFIG]. Use a dedicated PostgreSQL 16 cluster containing only its standard databases and Predator databases; no other database is modified.\n");
    else stdout.write("Command failed safely: "+file+" "+args.join(" ")+". Output was suppressed to avoid leaking configuration; run npm run doctor for actionable checks.\n");
   }
   throw Error("LOCAL_COMMAND_FAILED");
  }
 }catch(error){if(error.message==="LOCAL_COMMAND_FAILED")throw error;throw Error("LOCAL_COMMAND_FAILED");}
}
function dockerAvailable(){try{execFileSync("docker",["info","--format","{{.ServerVersion}}"],{stdio:"ignore",windowsHide:true});return true;}catch{return false;}}
function volumeExists(){try{execFileSync("docker",["volume","inspect","tradeastra-b03_pgdata"],{stdio:"ignore",windowsHide:true});return true;}catch{return false;}}
function validateExisting(values){
 const missing=[...secretNames,"TA_LOCAL_POSTGRES_PROFILE","TA_OIDC_ISSUER","TA_OIDC_CLIENT_ID","TA_BINDINGS","B03_HOST","B03_PORT","PORT","TA_ORIGIN"].filter(k=>!values[k]);
 if(missing.length)throw Error("Existing protected configuration is incomplete. It was not changed. Missing keys: "+missing.join(", "));
 try{const parsed=JSON.parse(values.TA_BINDINGS);if(!Array.isArray(parsed)||!parsed.length)throw Error();}catch{throw Error("Existing protected TA_BINDINGS is invalid. No setup or database changes were made.");}
 if(values.B03_HOST!=="127.0.0.1"||!/^\d+$/.test(values.B03_PORT)||values.TA_LOCAL_POSTGRES_PROFILE!=="container"&&values.TA_LOCAL_POSTGRES_PROFILE!=="existing")throw Error("Existing configuration is not an approved loopback local profile; it was not changed.");
}

async function newConfiguration(){
 const profile=(await prompt("PostgreSQL source: [D] dedicated Docker container or [E] existing local PostgreSQL")).toLowerCase();
 const selected=profile==="d"||profile==="docker"?"container":profile==="e"||profile==="existing"?"existing":null;
 if(!selected)throw Error("Choose D for dedicated Docker PostgreSQL or E for an existing compatible local PostgreSQL instance.");
 if(selected==="existing")stdout.write("Compatible existing PostgreSQL means a dedicated PostgreSQL 16 cluster for Predator. Shared clusters with unrelated databases are rejected before role or database changes.\n");
 if(selected==="container"){
  if(!dockerAvailable())throw Error("Docker Desktop/Compose is unavailable. Start Docker or choose an existing local PostgreSQL instance.");
  if(volumeExists())throw Error("The dedicated TradeAstra PostgreSQL volume already exists but its protected credentials are unavailable. Restore the prior protected configuration or select Existing PostgreSQL and enter its current admin credential. The volume was not modified.");
 }
 let port=selected==="container"?"55439":"5432";
 port=await prompt("Loopback PostgreSQL port",{defaultValue:port,required:true});
 if(!/^\d+$/.test(port)||Number(port)<1||Number(port)>65535)throw Error("PostgreSQL port must be between 1 and 65535.");
 if(selected==="container"&&!await freeLoopbackPort(Number(port)))throw Error("Selected PostgreSQL port is already in use. Choose a free loopback port.");
 const values={TA_LOCAL_POSTGRES_PROFILE:selected,B03_HOST:"127.0.0.1",B03_PORT:port};
 for(const name of secretNames)values[name]=credential();
 if(selected==="existing")values.B03_ADMIN_PASSWORD=await prompt("Existing local PostgreSQL postgres administrator password",{secret:true,required:true});
 const issuer=await prompt("Exact HTTPS OIDC issuer",{defaultValue:"https://auth.solutioneers.in",required:true});
 let issuerUrl;try{issuerUrl=new URL(issuer);}catch{throw Error("OIDC issuer must be a valid HTTPS URL.");}
 if(issuerUrl.protocol!=="https:"||issuerUrl.username||issuerUrl.password||issuerUrl.search||issuerUrl.hash)throw Error("OIDC issuer must be an exact HTTPS issuer URL without credentials, query, or fragment.");
 const clientId=await prompt("Owner-registered OIDC client ID",{required:true});
 const confidential=await confirm("Is this OIDC client registered for client_secret_basic authentication?");
 const clientSecret=confidential?await prompt("Server-only OIDC client secret",{secret:true,required:true}):"";
 const subject=await prompt("Exact verified OIDC sub from the issuer owner record (never email/display name)",{required:true});
 if(subject!==subject.trim()||/[\u0000-\u001f\u007f]/.test(subject)||subject==="fixture")throw Error("Subject must be the exact non-fixture issuer sub without control characters.");
 const permissionsRaw=await prompt("Additional approved permissions (comma separated; blank means base catalog/account permissions only)");
 const permissions=permissionsRaw?permissionsRaw.split(",").map(x=>x.trim()).filter(Boolean):[];
 if(permissions.some(x=>!allowedPermissions.includes(x))||new Set(permissions).size!==permissions.length)throw Error("Permissions must be unique members of the approved permission list.");
 const tenantId=randomUUID(),memberId=randomUUID(),accounts={PAPER:randomUUID(),BACKTEST:randomUUID()};
 values.TA_RUNTIME="postgres";values.PORT="3000";values.TA_ORIGIN="http://127.0.0.1:3000";values.TA_EXECUTION_MODE="PAPER";
 values.TA_OIDC_ISSUER=issuerUrl.href.replace(/\/$/,"");values.TA_OIDC_CLIENT_ID=clientId;values.TA_OIDC_CLIENT_SECRET=clientSecret;
 values.TA_BINDINGS=JSON.stringify([{issuer:values.TA_OIDC_ISSUER,subject,tenantId,memberId,accounts,permissions}]);
 values.TA_ENABLE_LIVE="false";
 stdout.write("\nThe generated local accounts are synthetic USD PAPER/BACKTEST anchors. The issuer subject is used exactly as entered; no subject, login, credential, trading capability, or live identity is generated.\n");
 if(!await confirm("Confirm this subject is verified and approved, and approve idempotent membership plus synthetic-account provisioning?"))throw Error("Identity/account provisioning was not approved; no database changes were made.");
 return values;
}

async function main(){
 const current=await loadLocalEnvironment(envPath);let values;
 let isNew=!current;
 if(current){
  validateExisting(current);values=current;
  stdout.write("Using the existing protected local configuration; its values are preserved and its encoding is normalized.\n");
 }else values=await newConfiguration();
 values.B03_HOST="127.0.0.1";
 if(isNew)await writeNewProtectedEnvironment(envPath,serializeLocalEnvironment(values));
 else await repairProtectedEnvironment(envPath,values);
 const executionEnv={...process.env,...values};
 stdout.write((isNew?"Protected configuration created at ":"Using protected configuration at ")+envPath+". Secret values are not displayed.\n");
 if(!await confirm("Run safe, idempotent local role provisioning, migrations, and the approved identity/account provisioning now? Existing data will be retained; restricted role passwords will use this protected configuration.")){
  stdout.write("No database changes were made. Rerun npm run setup:local when ready.\n");return;
 }
 if(values.TA_LOCAL_POSTGRES_PROFILE==="container"){
  if(!dockerAvailable())throw Error("Docker Desktop/Compose is unavailable. No PostgreSQL setup commands were run.");
  if(isNew&&volumeExists())throw Error("The dedicated TradeAstra PostgreSQL volume appeared after configuration was prepared. It was not started or modified; recover its prior protected credentials before continuing.");
  run("docker",["compose","-p","tradeastra-b03","-f","compose.postgres.yml","up","-d","--wait"],executionEnv,{quiet:true});
 }
 run(process.execPath,["--import","tsx","db/scripts/admin.mjs","provision"],executionEnv,{quiet:true});
 run(process.execPath,["--import","tsx","db/scripts/admin.mjs","migrate"],executionEnv,{quiet:true});
 for(const script of ["provision-identity.mjs","provision-risk.mjs","provision-execution.mjs","provision-replay.mjs","provision-forward.mjs","provision-linear.mjs"])
  run(process.execPath,["--import","tsx","db/scripts/"+script],executionEnv,{quiet:true});
 const approvedEnv={...executionEnv,TA_PROVISION_NONFIXTURE:"1"};
 run(process.execPath,["--import","tsx","db/scripts/provision-runtime.mjs","--apply"],approvedEnv,{quiet:true});
 stdout.write("Local PostgreSQL roles and migrations are ready; exact non-fixture membership and synthetic accounts were provisioned idempotently. Run npm run doctor to check OIDC discovery and runtime readiness.\n");
}

main().catch(error=>{const message=error?.message||"";stdout.write("Local setup stopped: "+(message==="LOCAL_COMMAND_FAILED"?"a prerequisite command failed; its output was suppressed to protect credentials. Run npm run doctor and inspect configuration without printing secrets.":message)+"\n");process.exitCode=1;});

