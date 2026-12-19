import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {configuration,validateStorage} from './config.js';
import {continuousRuntime} from '../derivatives/continuous/runtime.js';
import {diagnosticFor} from './diagnostics.js';
export async function runWorker(env:NodeJS.ProcessEnv,signal:AbortSignal){
 const {bindings}=configuration(env);await validateStorage(env,bindings);
 const runtime=continuousRuntime(env);
 try{while(!signal.aborted){
  for(const b of bindings){
   if(signal.aborted)break;
   const scope={tenantId:b.tenantId,memberId:b.memberId,accountId:b.accounts.PAPER};
   const jobs=await runtime.list(scope);
   for(const job of jobs.filter(j=>j.started)){if(signal.aborted)break;await runtime.pass(scope,job.id,1);}
  }
  if(!signal.aborted)await delay(250,undefined,{signal}).catch(()=>{});
 }}finally{await runtime.close();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){const c=new AbortController();for(const s of ['SIGINT','SIGTERM'] as const)process.once(s,()=>c.abort());runWorker(process.env,c.signal).catch(error=>{const diagnostic=diagnosticFor(error,"worker");console.error('{"event":"runtime_worker_unavailable"}');process.stderr.write(JSON.stringify({code:diagnostic.code,action:diagnostic.action})+"\n");process.exitCode=1;});}
