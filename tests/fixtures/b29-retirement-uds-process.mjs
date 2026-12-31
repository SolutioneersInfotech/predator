// Synthetic retirement peer fixture only. No real broker/store/credentials.
import {randomUUID} from "node:crypto";
import {createRetirementDispatcher,retirementProtocol} from "../../src/runtime/testnetControlRetirement.ts";
import {startPrivateRetirementServer,createPrivateRetirementClient} from "../../src/runtime/testnetControlUds.ts";
import {TestnetCommandConflict} from "../../src/testnet/store.ts";
import {config,scopeA,scopeB,tokenA,tokenB,origin,csrf,id} from "./b29-read-uds-process.mjs";
export {scopeA,scopeB,tokenA,tokenB,origin,csrf,id};
export const base={id,revision:"1",generation:"1"};
export const retirementRequest=(action,input,extra={})=>({protocol:retirementProtocol,operation:"retirement",action,input,
 requestId:randomUUID(),sentAt:Date.now(),token:tokenA,sessionRevision:"1",origin,csrf,fetchSite:"same-origin",idempotencyKey:randomUUID(),...extra});
export const preview={id,disposition:"manual_close",token:"a".repeat(64),expiresAt:1700000000000,confirmedLots:"2"};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export function mockRetirement(){
 const receipts=new Map(),prepares=[],commits=[];
 let mode="normal",clock=Date.now,held=0,preflight=0,settled=0;
 const session=t=>{
   const scope=t===tokenA?scopeA:t===tokenB?scopeB:null;
   return scope?{tenantId:scope.tenantId,userId:scope.memberId,sessionRevision:"1",expiresAt:new Date(clock()+60000).toISOString(),
     csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]}:null;
 };
 const auth={readPassive:async token=>session(token),withSession:async(t,s,work)=>{
   if(mode==="revoked"||session(t)?.tenantId!==s.tenantId)throw Error("unauthorized");
   if(mode==="revoke-after-prepare"&&prepares.length>0)throw Error("unauthorized");
   held++;preflight++;try{return await work();}finally{held--;}
 }};
 const service={retirement:{async apply(scope,action,input,key,fence){
   const k=JSON.stringify([scope,key]),fingerprint=JSON.stringify([action,input]);
   const prior=receipts.get(k);
   if(prior)return fence(async()=>{
     if(!held)throw Error("fixture fence missing");
     if(prior.fingerprint!==fingerprint)throw new TestnetCommandConflict();
     return prior.result;
   });
   if(held)throw Error("fixture prepare must be outside session fence");
   prepares.push({scope,action,input,key});
   if(mode==="prepare-delay")await pause(1200);
   return fence(async()=>{
     if(!held)throw Error("fixture fence missing");
     const botId=input.id.toLowerCase();
     const p={...preview,id:botId,disposition:input.orderId||action==="discover"?"manual_close":"quarantine"};
     const result=action==="discover"?{...p,candidates:["77"],truncated:false}:action==="preview"?p:
       {id:botId,disposition:action==="confirm"?input.disposition:action};
     commits.push({scope,action,key});receipts.set(k,{fingerprint,result});
     if(mode==="commit-delay")await pause(1200);
     if(mode==="lost")throw Error("fixture private error after commit");
     if(mode==="bad")return {...result,rawCredential:"fixture private data"};
     return result;
   });
 }}};
 const dispatch=createRetirementDispatcher(service,auth,origin,()=>clock());
 return {dispatch:async(...args)=>{try{return await dispatch(...args);}finally{settled++;}},
  prepares:()=>prepares,commits:()=>commits,checks:()=>preflight,settled:()=>settled,
  mode:v=>{mode=v;},clock:v=>{clock=v;}};
}
const peer=(dir,own,remote)=>({...config(dir,own,remote),path:dir+"/retirement.sock"});
if(process.argv[2]==="retirement-kernel"){
 const f=mockRetirement(),server=await startPrivateRetirementServer(peer(process.argv[3],"kernel","api"),f.dispatch);
 process.on("message",async m=>{
   if(m==="close"){await server.close();process.disconnect();}
   else if(m==="state")process.send({prepares:f.prepares(),commits:f.commits(),settled:f.settled()});
   else if(["normal","revoked","prepare-delay","commit-delay","lost","bad"].includes(m)){f.mode(m);process.send({mode:m});}
 });
 process.send({ready:true,pid:process.pid});
}else if(process.argv[2]==="retirement-api"){
 const client=createPrivateRetirementClient(peer(process.argv[3],"api","kernel"));
 process.on("message",async m=>{
   if(m==="close"){process.disconnect();return;}
   try{process.send({result:await client(m)});}catch(error){process.send({error:error.message});}
 });
 process.send({ready:true,pid:process.pid});
}
