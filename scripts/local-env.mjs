import {execFileSync} from "node:child_process";
import {mkdir,readFile,chmod,open} from "node:fs/promises";
import {homedir} from "node:os";
import {dirname,join,resolve} from "node:path";
import dotenv from "dotenv";

export function protectedEnvPath(){
 if(process.env.TRADEASTRA_LOCAL_ENV_FILE)return resolve(process.env.TRADEASTRA_LOCAL_ENV_FILE);
 if(process.platform==="win32")return join(process.env.LOCALAPPDATA||join(homedir(),"AppData","Local"),"TradeAstra","Predator","developer.env");
 return join(process.env.XDG_CONFIG_HOME||join(homedir(),".config"),"tradeastra","predator","developer.env");
}

export async function protectPath(path,isDirectory=false){
 if(process.platform==="win32"){
  const account=process.env.USERDOMAIN&&process.env.USERNAME?process.env.USERDOMAIN+"\\"+process.env.USERNAME:process.env.USERNAME;
  if(!account)throw Error("Could not resolve the current Windows account for environment-file protection");
  const args=[path,"/inheritance:r","/grant:r",account+(isDirectory?":(OI)(CI)F":":F")];
  try{execFileSync("icacls",args,{stdio:"ignore",windowsHide:true});}catch{throw Error("Could not apply current-user-only Windows ACLs to the protected local configuration");}
 }else await chmod(path,isDirectory?0o700:0o600);
}

export async function ensureProtectedDirectory(path){
 const directory=dirname(path);await mkdir(directory,{recursive:true,mode:0o700});await protectPath(directory,true);
}

export async function loadLocalEnvironment(path=protectedEnvPath()){
 let contents;
 try{contents=await readFile(path,"utf8");}catch(error){if(error.code==="ENOENT")return null;throw Error("Could not read the protected local configuration");}
 try{return dotenv.parse(contents);}catch{throw Error("Protected local configuration has invalid dotenv syntax");}
}

export async function writeNewProtectedEnvironment(path,contents){
 await ensureProtectedDirectory(path);
 let handle;
 try{handle=await open(path,"wx",0o600);}
 catch(error){if(error.code==="EEXIST")throw Error("Protected local configuration already exists; it was left unchanged");throw Error("Could not create protected local configuration");}
 try{await handle.writeFile(contents,{encoding:"utf8"});await handle.sync();}finally{await handle.close();}
 await protectPath(path,false);
}

export function environmentForChildren(values,{worker=false}={}){
 const child={...process.env};
 for(const key of Object.keys(child))if(/(?:PASSWORD|SECRET|TOKEN|API_KEY|MASTER_KEY|JWT_SECRET|BINDINGS|CREDENTIAL|DATABASE_URL|MONGO_URI)$/i.test(key))delete child[key];
 const allowed=["TA_RUNTIME","PORT","TA_ORIGIN","TA_LOCAL_HTTPS_PROXY","TA_OIDC_ISSUER","TA_OIDC_CLIENT_ID","TA_OIDC_CLIENT_SECRET","TA_OIDC_ALLOWED_ORIGINS","TA_BINDINGS","TA_EXECUTION_MODE","B03_HOST","B03_PORT",
  "B04_PAPER_PASSWORD","B04_BACKTEST_PASSWORD","B09_BACKTEST_PASSWORD","B10_OPERATOR_PASSWORD","B10_FORWARD_PASSWORD","B12_LINEAR_PAPER_PASSWORD","B12_LINEAR_BACKTEST_PASSWORD"];
 for(const key of allowed)if(Object.hasOwn(values,key))child[key]=values[key];
 child.TRADEASTRA_LOCAL_ENV_LOADED="1";
 if(worker){delete child.TA_OIDC_CLIENT_ID;delete child.TA_OIDC_CLIENT_SECRET;delete child.TA_OIDC_ISSUER;delete child.TA_OIDC_ALLOWED_ORIGINS;}
 return child;
}
