// Synthetic private transport; only fixture API identifiers, no signing secrets.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createRevealDispatcher,revealProtocol} from "../../src/runtime/testnetControlReveal.ts";
import {startPrivateRevealServer,createPrivateRevealClient} from "../../src/runtime/testnetControlUds.ts";
import {config,scopeA,scopeB,tokenA,tokenB,origin,csrf} from "./b29-read-uds-process.mjs";
export {scopeA,scopeB,tokenA,tokenB,origin,csrf};
export const revealRequest=(extra={})=>({protocol:revealProtocol,operation:"broker-reveal",requestId:randomUUID(),sentAt:Date.now(),token:tokenA,sessionRevision:"1",origin,csrf,fetchSite:"same-origin",input:{},...extra});
export const keyA="fixture-identifier-A",keyB="fixture-identifier-B",secret="fixture-signing-secret-never-disclosed";
export function mockReveal(){
 let mode="normal",held=false,settled=0,reads=0;const calls=[];
 const session=t=>{const scope=t===tokenA?scopeA:t===tokenB?scopeB:null;return scope?{tenantId:scope.tenantId,userId:scope.memberId,sessionRevision:"1",expiresAt:new Date(Date.now()+60000).toISOString(),csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]}:null;};
 const auth={readPassive:async t=>session(t),withSession:async(t,s,work)=>{
  if(mode==="revoked"||session(t)?.tenantId!==s.tenantId||mode==="revoke-after"&&calls.length)throw Error("unauthorized");
  held=true;try{return await work();}finally{held=false;}
 }};
 const service={revealApiKey:async(scope,fence)=>{
  assert.equal(held,false);calls.push({scope});
  if(mode==="delay")await new Promise(r=>setTimeout(r,1200));
  if(mode==="error")throw Error(secret);
  if(mode==="unfenced")return {apiKey:keyA};
  const result=await fence(async()=>{
   assert.equal(held,true);reads++;
   if(mode==="flag-after")mode="disabled";
   const apiKey=scope.memberId===scopeB.memberId?keyB:keyA;
   return mode==="bad"?{apiKey,apiSecret:secret}:{apiKey};
  });
  return mode==="substitute"?{apiKey:secret}:result;
 }};
 const dispatch=createRevealDispatcher(service,auth,origin,()=>mode!=="disabled");
 return {dispatch:async(...args)=>{try{return await dispatch(...args);}finally{settled++;}},calls:()=>calls,settled:()=>settled,reads:()=>reads,mode:v=>{mode=v;}};
}
const peer=(dir,own,remote)=>({...config(dir,own,remote),path:dir+"/reveal.sock"});
if(process.argv[2]==="reveal-kernel"){
 const f=mockReveal(),server=await startPrivateRevealServer(peer(process.argv[3],"kernel","api"),f.dispatch);
 process.on("message",async m=>{
  if(m==="close"){await server.close();process.disconnect();}
  else if(m==="state")process.send({calls:f.calls(),settled:f.settled(),reads:f.reads()});
  else{f.mode(m);process.send({mode:m});}
 });process.send({ready:true,pid:process.pid});
}else if(process.argv[2]==="reveal-api"){
 const client=createPrivateRevealClient(peer(process.argv[3],"api","kernel"));
 process.on("message",async m=>{
  if(m==="close"){process.disconnect();return;}
  try{process.send({result:await client(m)});}catch(error){process.send({error:error.message});}
 });process.send({ready:true,pid:process.pid});
}
