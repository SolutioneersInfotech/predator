// Reads only explicitly supplied systemd environment files, never developer.env or .env.
import {readFileSync,statSync} from 'node:fs';
import {parseEnv} from 'node:util';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const root=resolve(process.cwd());
const {configuration}=await import(pathToFileURL(root+'/dist/runtime/config.js'));
const {identityDirectory}=await import(pathToFileURL(root+'/dist/runtime/directory.js'));
const {validateRuntimeStorage}=await import(pathToFileURL(root+'/dist/runtime/storage-readiness.js'));
const {diagnosticFor}=await import(pathToFileURL(root+'/dist/runtime/diagnostics.js'));
const worker=process.argv.includes("--worker");
const files=process.argv.slice(2).filter(v=>v!=="--worker");
let directory;
try{
 if(!files.length)throw Error();
 const env={};
 for(const file of files){
  const stat=statSync(file);
  if(!stat.isFile()||(stat.mode&0o077))throw Error();
  Object.assign(env,parseEnv(readFileSync(file,'utf8')));
 }
 const config=configuration(env);
 directory=identityDirectory(env);
 await validateRuntimeStorage(env,config,directory,!worker);
 let testnetQuota;
 if(env.TA_TESTNET_SECRET_KEY){
  const {createPostgresTestnetStore,createTestnetPool}=await import(pathToFileURL(root+'/dist/testnet/store.js'));
  const store=createPostgresTestnetStore(createTestnetPool(env));
  try{testnetQuota=await store.requestMetrics();}finally{await store.close();}
 }
 console.log(JSON.stringify({ready:true,paper:true,testnetQuota,testnetConfigured:!!env.TA_TESTNET_SECRET_KEY,testnetArmed:env.TA_TESTNET_ARMED==='1',live:false}));
}catch(error){
 const issue=diagnosticFor(error,'database');
 console.error(JSON.stringify({ready:false,code:issue.code,action:issue.action}));
 process.exitCode=1;
}finally{await directory?.close();}
