import {resumeLocalDatabase} from "./local-postgres.mjs";
import {spawn} from "node:child_process";
import {loadLocalEnvironment,protectedEnvPath,environmentForChildren} from "./local-env.mjs";

let values;
try{values=await loadLocalEnvironment();}catch{console.error("Local developer startup blocked [LOCAL_ENV_UNREADABLE]. Run npm run doctor; secret values are not shown.");process.exit(1);}
if(!values){console.error("Local developer configuration is missing. Run npm run setup:local, then npm run dev.");process.exit(1);}
try{await resumeLocalDatabase(values);}catch(error){
 const action=error.message==="LOCAL_DATABASE_CONFIGURATION"
  ?"Check B03_HOST, B03_PORT and the existing protected PostgreSQL configuration."
  :"Start the configured PostgreSQL instance. For an existing Compose installation, start Docker Desktop and retry. Run setup:local for a first installation.";
 console.error("Local developer startup blocked [DATABASE_UNREACHABLE]. "+action);
 process.exit(1);
}
const envFile=protectedEnvPath();
console.info("Starting the loopback TradeAstra API and PAPER worker under one supervisor.");
console.info("Configuration path: "+envFile+" (contents are not displayed).");

const children=[];let stopping=false,exitCode=0;
function stop(signal="SIGINT",code=0){
 if(stopping)return;stopping=true;exitCode=code;
 for(const child of children)if(child.exitCode===null&&!child.killed)try{child.kill(signal);}catch{}
 const timer=setTimeout(()=>{for(const child of children)if(child.exitCode===null)try{child.kill();}catch{}},8000);timer.unref();
}
for(const signal of ["SIGINT","SIGTERM"])process.once(signal,()=>stop(signal,0));

function launch(name,args,childEnv){
 const child=spawn(process.execPath,args,{cwd:process.cwd(),env:childEnv,stdio:"inherit",windowsHide:true});children.push(child);
 child.once("error",()=>{console.error(name+" could not start; stopping the other local process.");stop("SIGTERM",1);});
 child.once("exit",(code,signal)=>{
  if(!stopping){const status=1;console.error(name+" exited"+(signal?" after "+signal:" with code "+code)+"; stopping the other local process.");stop("SIGTERM",status);}
 });
}

launch("api",["--import","tsx","src/index.ts"],environmentForChildren(values));
launch("worker",["--import","tsx","src/runtime/worker.ts"],environmentForChildren(values,{worker:true}));
await new Promise(resolve=>{
 let completed=0;
 for(const child of children)child.once("exit",()=>{completed++;if(completed===children.length)resolve();});
});
process.exitCode=exitCode;
