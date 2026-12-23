import {Client} from 'pg';
import {identityDirectory} from '../src/runtime/directory.ts';
import {configuration,validateStorage,mergeBindings} from "../src/runtime/config.ts";
import {verifiedOidc} from "../src/session/oidc/issuer.ts";
import {diagnosticFor,RuntimeDiagnosticError} from "../src/runtime/diagnostics.ts";
import {loadLocalEnvironment,protectedEnvPath} from "./local-env.mjs";

const file=protectedEnvPath(),report=[];
const ok=(name,detail)=>report.push({name,status:"ok",detail});
const fail=(name,error,stage="configuration")=>{const d=diagnosticFor(error,stage);report.push({name,status:"failed",code:d.code,action:d.action});};
function print(){
 for(const row of report){
  if(row.status==="ok")console.log("PASS "+row.name+" — "+row.detail);
  else if(row.status==="skipped")console.log("SKIP "+row.name+" — "+row.detail);
  else console.log("FAIL "+row.name+" ["+row.code+"] — "+row.action);
 }
 console.log(report.some(x=>x.status==="failed")?"Doctor found local startup blockers.":"Doctor found no local startup blockers.");
}

let values,loadFailure;
try{values=await loadLocalEnvironment(file);}catch(error){loadFailure=error;}
if(loadFailure){
 fail("Protected local configuration",loadFailure);print();process.exitCode=1;
}else if(!values){
 fail("Protected local configuration",new RuntimeDiagnosticError("CONFIGURATION_MISSING","Run npm run setup:local to create a user-protected configuration without overwriting the repository .env file."));
 print();process.exitCode=1;
}else{
 Object.assign(process.env,values);
 ok("Protected local configuration","Loaded without displaying or rewriting secret values.");
 let config;
 try{config=configuration(process.env);ok("Runtime configuration","Loopback-only PostgreSQL runtime and identity store is structurally valid.");}
 catch(error){fail("Runtime configuration",error);}

 if(config){try{const directory=process.env.TA_IDENTITY_STORE==='database'?identityDirectory(process.env):undefined;try{await directory?.health(true);await validateStorage(process.env,mergeBindings(config.bindings,directory?await directory.list():[]));}finally{await directory?.close();}ok("Storage and migrations","Restricted roles, current migrations and effective identity mappings validated.");
    if(process.env.TA_IDENTITY_STORE==='database'){for(const mode of ['paper','backtest']){const db=new Client({host:process.env.B03_HOST,port:Number(process.env.B03_PORT),database:'ta_'+mode,user:'postgres',password:process.env.B03_ADMIN_PASSWORD,connectionTimeoutMillis:3000});try{await db.connect();const result=await db.query("select enabled,expires_at>clock_timestamp() as fresh from ta.onboarding_policy where issuer=$1",[process.env.TA_OIDC_ISSUER]);if(!result.rows[0]?.enabled||!result.rows[0]?.fresh)throw new RuntimeDiagnosticError('ONBOARDING_POLICY_MISSING','Approve an unexpired issuer policy in both databases using db/scripts/configure-onboarding.mjs.');}finally{await db.end();}}ok('Issuer onboarding policy','Enabled, unexpired exact-issuer policy is present in both databases.');}}catch(error){fail("Storage and migrations",error,"database");}}
 else report.push({name:"Storage and migrations",status:"skipped",detail:"Resolve runtime configuration first."});

 try{
  if(!process.env.TA_OIDC_ISSUER||!process.env.TA_OIDC_CLIENT_ID)throw new RuntimeDiagnosticError("OIDC_CONFIGURATION_INVALID","Set the exact owner-approved HTTPS TA_OIDC_ISSUER and registered TA_OIDC_CLIENT_ID. Do not substitute a fixture identity.");
  await verifiedOidc(process.env,config?.bindings??[]);ok("OIDC discovery and client metadata","HTTPS issuer, registered client authentication type, RS256, code, and S256 metadata are compatible.");
 }catch(error){fail("OIDC discovery and client metadata",error,"oidc");}
 print();if(report.some(x=>x.status==="failed"))process.exitCode=1;
}
