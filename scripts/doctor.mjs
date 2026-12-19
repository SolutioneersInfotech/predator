import {configuration,validateRestrictedRoles,validateMigrations,validateIdentityBindings} from "../src/runtime/config.ts";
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
 try{config=configuration(process.env);ok("Runtime configuration","Loopback-only PostgreSQL runtime and non-fixture bindings are structurally valid.");}
 catch(error){fail("Runtime configuration",error);}

 if(config){
  try{await validateRestrictedRoles(process.env,config.bindings);ok("Restricted role credentials","Restricted runtime roles connect and the scoped entitlement probe passes.");}
  catch(error){fail("Restricted role credentials",error,"database");}
  try{await validateMigrations(process.env);ok("Versioned migrations","Both local databases expose the required versioned runtime functions.");}
  catch(error){fail("Versioned migrations",error,"database");}
  try{await validateIdentityBindings(process.env,config.bindings);ok("Identity bindings and accounts","Exact non-fixture issuer/subject memberships and PAPER/BACKTEST grants are active.");}
  catch(error){fail("Identity bindings and accounts",error,"database");}
 }else for(const name of ["Restricted role credentials","Versioned migrations","Identity bindings and accounts"])report.push({name,status:"skipped",detail:"Resolve runtime configuration first."});

 try{
  if(!process.env.TA_OIDC_ISSUER||!process.env.TA_OIDC_CLIENT_ID)throw new RuntimeDiagnosticError("OIDC_CONFIGURATION_INVALID","Set the exact owner-approved HTTPS TA_OIDC_ISSUER and registered TA_OIDC_CLIENT_ID. Do not substitute a fixture identity.");
  await verifiedOidc(process.env,config?.bindings??[]);ok("OIDC discovery and client metadata","HTTPS issuer, registered client authentication type, RS256, code, and S256 metadata are compatible.");
 }catch(error){fail("OIDC discovery and client metadata",error,"oidc");}
 print();if(report.some(x=>x.status==="failed"))process.exitCode=1;
}
