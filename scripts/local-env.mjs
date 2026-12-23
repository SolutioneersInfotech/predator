import {execFileSync} from "node:child_process";
import {mkdir,readFile,chmod,open,rename,unlink} from "node:fs/promises";
import {homedir} from "node:os";
import {dirname,join,resolve} from "node:path";
import {randomUUID} from "node:crypto";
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
  const args=[path,"/inheritance:r","/remove:g","*S-1-1-0","*S-1-5-11","*S-1-5-32-545","/grant:r",account+(isDirectory?":(OI)(CI)F":":F")];
  try{execFileSync("icacls",args,{stdio:"ignore",windowsHide:true});}catch{throw Error("Could not apply current-user-only Windows ACLs to the protected local configuration");}
 }else await chmod(path,isDirectory?0o700:0o600);
}

export async function ensureProtectedDirectory(path){
 const directory=dirname(path);await mkdir(directory,{recursive:true,mode:0o700});await protectPath(directory,true);
}

function decodeLegacyValue(value){
 // dotenv expands \n and \r inside double quotes, even when those escapes
 // belonged to JSON.stringify's wrapper. Undo that transformation exactly.
 const restored=value.replace(/\\\n/g,"\\\\n").replace(/\n/g,"\\n").replace(/\\\r/g,"\\\\r").replace(/\r/g,"\\r");
 let decoded;try{decoded=JSON.parse('"'+restored+'"');}catch{return null;}
 const encoded=JSON.stringify(decoded).slice(1,-1).replace(/\\n/g,"\n").replace(/\\r/g,"\r");
 return encoded===value?decoded:null;
}

function decodeSingleQuotedValue(value){
 let result="";
 for(let i=0;i<value.length;i++){
  if(value[i]==="\\"&&(value[i+1]==="\\"||value[i+1]==="'")){result+=value[i+1];i++;}
  else result+=value[i];
 }
 return result;
}

export async function loadLocalEnvironment(path=protectedEnvPath()){
 let contents;
 try{contents=await readFile(path,"utf8");}catch(error){if(error.code==="ENOENT")return null;throw Error("Could not read the protected local configuration");}
 let values;
 try{values=dotenv.parse(contents);}catch{throw Error("Protected local configuration has invalid dotenv syntax");}
 // Older setup versions wrapped every value in JSON.stringify(). Decode only
 // lines written in that format and only when re-encoding proves an exact match.
 const lines=contents.replace(/\r\n?/g,"\n").split("\n");
 const legacyKeys=new Set(lines.map(line=>line.match(/^\s*(?:export\s+)?([\w.-]+)\s*=\s*\"/)?.[1]).filter(Boolean));
 for(const key of legacyKeys){const decoded=decodeLegacyValue(values[key]??"");if(decoded===null)throw Error("Protected local configuration contains a value that could not be safely recovered");values[key]=decoded;}
 const singleQuotedKeys=new Set(lines.map(line=>line.match(/^\s*(?:export\s+)?([\w.-]+)\s*=\s*'/)?.[1]).filter(Boolean));
 for(const key of singleQuotedKeys)values[key]=decodeSingleQuotedValue(values[key]??"");
 if(values.TA_BINDINGS){try{JSON.parse(values.TA_BINDINGS);}catch{throw Error("Protected local TA_BINDINGS is not valid JSON and could not be safely recovered");}}
 return values;
}

export function serializeLocalEnvironment(values){
 // dotenv's single-quoted form preserves JSON punctuation and backslashes;
 // double-quoted JSON.stringify output is not parsed back symmetrically.
 return Object.entries(values).map(([key,value])=>key+"='"+String(value??"").replace(/\\/g,"\\\\").replace(/'/g,"\\'")+"'").join("\n")+"\n";
}

async function writeProtectedFile(path,contents,{exclusive=false}={}){
 await ensureProtectedDirectory(path);
 if(exclusive){
  let handle;
  try{handle=await open(path,"wx",0o600);}catch(error){if(error.code==="EEXIST")throw Error("Protected local configuration already exists; it was left unchanged");throw Error("Could not create protected local configuration");}
  try{await handle.writeFile(contents,{encoding:"utf8"});await handle.sync();}finally{await handle.close();}
  await protectPath(path,false);return;
 }
 const temporary=path+".repair-"+randomUUID();let handle;
 try{
  handle=await open(temporary,"wx",0o600);await handle.writeFile(contents,{encoding:"utf8"});await handle.sync();await handle.close();handle=undefined;
  await protectPath(temporary,false);await rename(temporary,path);
 }catch{
  if(handle)await handle.close().catch(()=>{});
  await unlink(temporary).catch(()=>{});
  throw Error("Could not safely update the protected local configuration; the existing file was retained");
 }
}

export async function writeNewProtectedEnvironment(path,contents){
 await writeProtectedFile(path,contents,{exclusive:true});
}

export async function repairProtectedEnvironment(path,values){
 await writeProtectedFile(path,serializeLocalEnvironment(values));
}

export function environmentForChildren(values,{worker=false}={}){
 const child={...process.env};
 for(const key of Object.keys(child))if(/(?:PASSWORD|SECRET|TOKEN|API_KEY|MASTER_KEY|JWT_SECRET|SECRET_KEY|BINDINGS|CREDENTIAL|DATABASE_URL|MONGO_URI)$/i.test(key))delete child[key];
 const allowed=["TA_RUNTIME","PORT","TA_ORIGIN","TA_LOCAL_HTTPS_PROXY","TA_OIDC_ISSUER","TA_OIDC_CLIENT_ID","TA_OIDC_CLIENT_SECRET","TA_OIDC_ALLOWED_ORIGINS","TA_BINDINGS","TA_IDENTITY_STORE","TA_EXECUTION_MODE","TA_TESTNET_SECRET_KEY","TA_TESTNET_ARMED","B03_HOST","B03_PORT",
  "B04_PAPER_PASSWORD","B04_BACKTEST_PASSWORD","B15_PAPER_ONBOARDING_PASSWORD","B15_BACKTEST_ONBOARDING_PASSWORD","B09_BACKTEST_PASSWORD","B10_OPERATOR_PASSWORD","B10_FORWARD_PASSWORD","B12_LINEAR_PAPER_PASSWORD","B12_LINEAR_BACKTEST_PASSWORD"];
 for(const key of allowed)if(Object.hasOwn(values,key))child[key]=values[key];
 child.TRADEASTRA_LOCAL_ENV_LOADED="1";
 if(worker){delete child.B15_PAPER_ONBOARDING_PASSWORD;delete child.B15_BACKTEST_ONBOARDING_PASSWORD;delete child.TA_OIDC_CLIENT_ID;delete child.TA_OIDC_CLIENT_SECRET;delete child.TA_OIDC_ISSUER;delete child.TA_OIDC_ALLOWED_ORIGINS;}
 return child;
}
