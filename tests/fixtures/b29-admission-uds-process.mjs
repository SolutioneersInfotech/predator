// Synthetic private admission process. No live provider, credentials or runtime wiring.
import {randomUUID} from "node:crypto";
import assert from "node:assert/strict";
import {createAdmissionDispatcher,admissionProtocol} from "../../src/runtime/testnetControlAdmission.ts";
import {createPrivateAdmissionClient,startPrivateAdmissionServer} from "../../src/runtime/testnetControlUds.ts";
import {TestnetCommandConflict} from "../../src/testnet/store.ts";
import {config,scopeA,scopeB,tokenA,tokenB,origin,csrf,id,board} from "./b29-read-uds-process.mjs";
import {report} from "./b29-command-uds-process.mjs";
export {tokenA,tokenB,origin,csrf,id,scopeA,scopeB};
export const create={action:"create",instrumentId:"17",strategyId:"trend",frame:"5m",positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"3"};
export const admissionRequest=(command,extra={})=>({protocol:admissionProtocol,operation:"bot-admission",requestId:randomUUID(),sentAt:Date.now(),token:tokenA,sessionRevision:"1",origin,csrf,fetchSite:"same-origin",idempotencyKey:randomUUID(),command,...extra});
export function mockAdmission(){
 const receipts=new Map(),prepares=[],commits=[];
 let mode="normal",clock=Date.now,held=0;
 const session=t=>{const sc=t===tokenA?scopeA:t===tokenB?scopeB:null;return sc?{tenantId:sc.tenantId,userId:sc.memberId,sessionRevision:"1",expiresAt:new Date(clock()+60000).toISOString(),
 csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]}:null;};
 const auth={readPassive:async token=>session(token),withSession:async(token,expected,work)=>{
  if(mode==="revoked"||session(token)?.tenantId!==expected.tenantId)throw Error("unauthorized");
  held++;try{return await work();}finally{held--;}
 }};
 const service={async command(scope,command,key,identity,fence){
  assert.equal(held,0);
  const scoped=JSON.stringify([scope,key]),fingerprint=JSON.stringify(command),prior=receipts.get(scoped);
  if(!prior){prepares.push({scope,command,key});if(mode==="revoke-prep")mode="revoked";if(mode==="delay-prep")await new Promise(resolve=>setTimeout(resolve,1000));}
  const result=await fence(async()=>{
   assert.ok(held>0);
   if(prior){if(prior.fingerprint!==fingerprint)throw new TestnetCommandConflict();return prior.reply;}
   commits.push({scope,command,key,identity});
   const reply={bot:command.action==="create"?report(id,"stopped","1"):report(command.id.toLowerCase(),"running",String(BigInt(command.revision)+1n)),board};
   receipts.set(scoped,{fingerprint,reply});return reply;
  });
  if(mode==="lost")throw Error("private fixture loss");return result;
 }};
 return {dispatch:createAdmissionDispatcher(service,auth,origin,()=>clock()),prepares:()=>prepares,commits:()=>commits,mode:v=>{mode=v;},clock:v=>{clock=v;}};
}
const admissionConfig=(dir,own,peer)=>({...config(dir,own,peer),path:dir+"/admission.sock"});
if(process.argv[2]==="admission-kernel"){
 const f=mockAdmission(),server=await startPrivateAdmissionServer(admissionConfig(process.argv[3],"kernel","api"),f.dispatch);
 process.on("message",async m=>{
  if(m==="close"){await server.close();process.disconnect();}
  else if(m==="state")process.send({prepares:f.prepares(),commits:f.commits()});
  else if(["normal","revoked","revoke-prep","delay-prep","lost"].includes(m)){f.mode(m);process.send({mode:m});}
 });process.send({ready:true,pid:process.pid});
}else if(process.argv[2]==="admission-api"){
 const client=createPrivateAdmissionClient(admissionConfig(process.argv[3],"api","kernel"));
 process.on("message",async m=>{
  if(m==="close"){process.disconnect();return;}
  try{process.send({result:await client(m)});}catch(error){process.send({error:error.message});}
 });process.send({ready:true,pid:process.pid});
}
