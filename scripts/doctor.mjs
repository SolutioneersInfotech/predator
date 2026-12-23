import {validateRuntimeStorage} from '../src/runtime/storage-readiness.ts';
import {continuousRuntime} from '../src/derivatives/continuous/runtime.ts';
import {Client} from 'pg';
import {identityDirectory} from '../src/runtime/directory.ts';
import {configuration} from "../src/runtime/config.ts";
import {verifiedOidc} from "../src/session/oidc/issuer.ts";
import {diagnosticFor,RuntimeDiagnosticError} from "../src/runtime/diagnostics.ts";
import {environmentForChildren,loadLocalEnvironment,protectedEnvPath} from "./local-env.mjs";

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
 const apiEnv=environmentForChildren(values);
 const workerEnv=environmentForChildren(values,{worker:true});
 ok("Protected local configuration","Loaded without displaying or rewriting secret values.");

 for(const [name,env,enrollment] of [["API storage",apiEnv,true],["Worker storage",workerEnv,false]]){
  let directory;
  let worker;
  try{
   const config=configuration(env);
   directory=env.TA_IDENTITY_STORE==="database"?identityDirectory(env):undefined;
   const bindings=await validateRuntimeStorage(env,config,directory,enrollment);
   if(!enrollment){
    worker=continuousRuntime(env);
    for(const binding of bindings)await worker.list({tenantId:binding.tenantId,memberId:binding.memberId,accountId:binding.accounts.PAPER});
   }
   ok(name,enrollment?"Runtime roles and onboarding connections validated.":"Runtime roles and authorized bot discovery validated.");
  }catch(error){fail(name,error,"database");}
  finally{await Promise.all([worker?.close(),directory?.close()]);}
 }
 if(apiEnv.TA_IDENTITY_STORE==="database"){
  try{
   for(const mode of ["paper","backtest"]){
    const db=new Client({host:apiEnv.B03_HOST,port:Number(apiEnv.B03_PORT),database:"ta_"+mode,user:"postgres",password:values.B03_ADMIN_PASSWORD,connectionTimeoutMillis:3000,statement_timeout:3000});
    if(apiEnv.B03_HOST!=="127.0.0.1")throw new RuntimeDiagnosticError("CONFIGURATION_INVALID","Policy inspection requires loopback PostgreSQL.");
    try{
     await db.connect();
     const result=await db.query("select enabled,expires_at>clock_timestamp() as fresh from ta.onboarding_policy where issuer=$1",[apiEnv.TA_OIDC_ISSUER]);
     if(!result.rows[0]?.enabled||!result.rows[0]?.fresh)throw new RuntimeDiagnosticError("ONBOARDING_POLICY_MISSING","Approve an unexpired issuer policy in both databases with npm run approve:local-policy.");
    }finally{await db.end();}
   }
   ok("Issuer onboarding policy","Enabled and unexpired in both databases.");
  }catch(error){fail("Issuer onboarding policy",error,"database");}
 }

 try{
  if(!apiEnv.TA_OIDC_ISSUER||!apiEnv.TA_OIDC_CLIENT_ID)throw new RuntimeDiagnosticError("OIDC_CONFIGURATION_INVALID","Set the exact owner-approved HTTPS TA_OIDC_ISSUER and registered TA_OIDC_CLIENT_ID. Do not substitute a fixture identity.");
  await verifiedOidc(apiEnv,[],fetch,async()=>{throw Error("Doctor does not enroll identities");});ok("OIDC discovery and client metadata","HTTPS issuer, registered client authentication type, RS256, code, and S256 metadata are compatible.");
 }catch(error){fail("OIDC discovery and client metadata",error,"oidc");}
 print();if(report.some(x=>x.status==="failed"))process.exitCode=1;
}
