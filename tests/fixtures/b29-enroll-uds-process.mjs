// Synthetic credentials only; no provider or real account.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createEnrollDispatcher,enrollProtocol} from "../../src/runtime/testnetControlEnroll.ts";
import {startPrivateEnrollServer,createPrivateEnrollClient} from "../../src/runtime/testnetControlUds.ts";
import {config,scopeA,scopeB,tokenA,tokenB,origin,csrf,broker} from "./b29-read-uds-process.mjs";
export {scopeA,scopeB,tokenA,tokenB,origin,csrf};
export const keyA="fixture-key-A-1234",secret="fixture-signing-secret-never-disclosed";
export const enrollRequest=(extra={})=>({protocol:enrollProtocol,operation:"broker-enroll",requestId:randomUUID(),sentAt:Date.now(),token:tokenA,sessionRevision:"1",origin,csrf,fetchSite:"same-origin",input:{provider:"delta-india",environment:"india-testnet",apiKey:keyA,apiSecret:secret},...extra});
export function mockEnroll(){
 let mode="normal",held=false,settled=0,commits=0,phase=0;const calls=[];
 const session=t=>{const scope=t===tokenA?scopeA:t===tokenB?scopeB:null;return scope?{tenantId:scope.tenantId,userId:scope.memberId,sessionRevision:"1",expiresAt:new Date(Date.now()+60000).toISOString(),csrfToken:csrf,permissions:[ "bot.manage","audit.read","account.read"]}:null;};
 const auth={readPassive:async t=>session(t),withSession:async(t,s,work)=>{
  phase++;
  if(mode==="revoked"||session(t)?.tenantId!==s.tenantId||mode==="revoke-after"&&phase===2||mode==="revoke-disclose"&&phase===3)throw Error("unauthorized");
  held=true;try{return await work();}finally{held=false;}
 }};
 const service={enroll:async(scope,input,fence)=>{
  assert.equal(held,false);assert.equal(input.apiSecret,secret);assert.equal(input.apiKey,keyA);calls.push({scope});
  if(mode==="delay")await new Promise(r=>setTimeout(r,1200));
  if(mode==="error")throw Error(secret);
  const status={...broker,state:"connected",enrolled:true,accountHint:scope.memberId===scopeB.memberId?"fixture-B":"fixture-A"};
  if(mode==="unfenced")return status;
  const result=await fence(async()=>{
   assert.equal(held,true);commits++;
   if(mode==="flag-after")mode="disabled";
   return mode==="bad"?{...status,lastError:secret}:status;
  });
  return mode==="substitute"?{...result,accountHint:"different"}:result;
 }};
 const dispatch=createEnrollDispatcher(service,auth,origin,()=>mode!=="disabled");
 return {dispatch:async(...args)=>{try{return await dispatch(...args);}finally{settled++;}},calls:()=>calls,settled:()=>settled,commits:()=>commits,mode:v=>{mode=v;phase=0;}};
}
const peer=(dir,own,remote)=>({...config(dir,own,remote),path:dir+"/enroll.sock"});
if(process.argv[2]==="enroll-kernel"){
 const f=mockEnroll(),server=await startPrivateEnrollServer(peer(process.argv[3],"kernel","api"),f.dispatch);
 process.on("message",async m=>{
  if(m==="close"){await server.close();process.disconnect();}
  else if(m==="state")process.send({calls:f.calls(),settled:f.settled(),commits:f.commits()});
  else{f.mode(m);process.send({mode:m});}
 });process.send({ready:true,pid:process.pid});
}else if(process.argv[2]==="enroll-api"){
 const client=createPrivateEnrollClient(peer(process.argv[3],"api","kernel"));
 process.on("message",async m=>{
  if(m==="close"){process.disconnect();return;}
  try{process.send({result:await client(m)});}catch(error){process.send({error:error.message});}
 });process.send({ready:true,pid:process.pid});
}
