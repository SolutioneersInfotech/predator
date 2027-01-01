// Synthetic broker disconnect only; no provider or real account.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createDisconnectDispatcher,disconnectProtocol} from "../../src/runtime/testnetControlDisconnect.ts";
import {createStagedPrivateTestnetApi,PrivateTestnetApiError} from "../../src/runtime/testnetControlApi.ts";
import {startPrivateDisconnectServer,createPrivateDisconnectClient} from "../../src/runtime/testnetControlUds.ts";
import {config,scopeA,scopeB,tokenA,tokenB,origin,csrf,broker} from "./b29-read-uds-process.mjs";
export {scopeA,scopeB,tokenA,tokenB,origin,csrf};
export const secret="fixture-signing-secret-never-disclosed";
export const disconnectRequest=(extra={})=>({protocol:disconnectProtocol,operation:"broker-disconnect",requestId:randomUUID(),sentAt:Date.now(),token:tokenA,sessionRevision:"1",origin,csrf,fetchSite:"same-origin",input:{},...extra});
export function mockDisconnect(){
 let mode="normal",held=false,settled=0,commits=0,phase=0;const calls=[];
 const session=t=>{const scope=t===tokenA?scopeA:t===tokenB?scopeB:null;return scope?{tenantId:scope.tenantId,userId:scope.memberId,sessionRevision:"1",expiresAt:new Date(Date.now()+60000).toISOString(),csrfToken:csrf,permissions:[ "bot.manage","audit.read","account.read"]}:null;};
 const auth={readPassive:async t=>session(t),withSession:async(t,s,work)=>{
  phase++;
  if(mode==="revoked"||session(t)?.tenantId!==s.tenantId||mode==="revoke-after"&&phase===2||mode==="revoke-disclose"&&phase===3)throw Error("unauthorized");
  held=true;try{return await work();}finally{held=false;}
 }};
 const service={disconnect:async(scope,fence)=>{
  assert.equal(held,false);calls.push({scope});
  if(mode==="delay")await new Promise(r=>setTimeout(r,1200));
  if(mode==="error")throw Error(secret);
  const status={...broker};
  if(mode==="unfenced")return status;
  const result=await fence(async()=>{
   assert.equal(held,true);commits++;
   if(mode==="flag-after")mode="disabled";
   return mode==="bad"?{...status,lastError:secret}:status;
  });
  return mode==="substitute"?{...result,state:"connected"}:result;
 }};
 const dispatch=createDisconnectDispatcher(service,auth,origin,()=>mode!=="disabled");
 return {dispatch:async(...args)=>{try{return await dispatch(...args);}finally{settled++;}},calls:()=>calls,settled:()=>settled,commits:()=>commits,mode:v=>{mode=v;phase=0;}};
}
const peer=(dir,own,remote)=>({...config(dir,own,remote),path:dir+"/disconnect.sock"});
if(process.argv[2]==="disconnect-kernel"){
 const f=mockDisconnect(),server=await startPrivateDisconnectServer(peer(process.argv[3],"kernel","api"),f.dispatch);
 process.on("message",async m=>{
  if(m==="close"){await server.close();process.disconnect();}
  else if(m==="state")process.send({calls:f.calls(),settled:f.settled(),commits:f.commits()});
  else{f.mode(m);process.send({mode:m});}
 });process.send({ready:true,pid:process.pid});
}else if(process.argv[2]==="disconnect-api"){
 const client=createPrivateDisconnectClient(peer(process.argv[3],"api","kernel"));
 process.on("message",async m=>{
  if(m==="close"){process.disconnect();return;}
  try{
   if(m?.bound===true){
    const session=t=>{const scope=t===tokenA?scopeA:t===tokenB?scopeB:null;return scope?{tenantId:scope.tenantId,userId:scope.memberId,sessionRevision:"1",expiresAt:new Date(Date.now()+60000).toISOString(),csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]}:null;};
    const bind=createStagedPrivateTestnetApi({disconnect:client},{readPassive:async t=>session(t)},origin,()=>true);
    const value=await bind({token:m.token,session:session(m.expectedToken),origin,csrf,fetchSite:"same-origin"}).disconnect();
    process.send({result:{ok:true,value}});
   }else process.send({result:await client(m)});
  }catch(error){process.send(error instanceof PrivateTestnetApiError?{error:error.code}:{error:error.message});}
 });process.send({ready:true,pid:process.pid});
}
