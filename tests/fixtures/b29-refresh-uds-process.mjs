// Synthetic process transport only. No real credentials, DB or provider.
import {randomUUID} from "node:crypto";
import {createRefreshDispatcher,refreshProtocol} from "../../src/runtime/testnetControlRefresh.ts";
import {startPrivateRefreshServer,createPrivateRefreshClient} from "../../src/runtime/testnetControlUds.ts";
import {config,scopeA,scopeB,tokenA,tokenB,origin,csrf,broker} from "./b29-read-uds-process.mjs";
export {scopeA,scopeB,tokenA,tokenB,origin,csrf,broker};
export const refreshRequest=(extra={})=>({protocol:refreshProtocol,operation:"broker-refresh",requestId:randomUUID(),sentAt:Date.now(),
 token:tokenA,sessionRevision:"1",origin,csrf,fetchSite:"same-origin",input:{},positionPnlEvidence:false,...extra});
export function mockRefresh(){
 const calls=[];let mode="normal",held=false,settled=0,checks=0;
 const session=t=>{const scope=t===tokenA?scopeA:t===tokenB?scopeB:null;return scope?{tenantId:scope.tenantId,userId:scope.memberId,
   sessionRevision:"1",expiresAt:new Date(Date.now()+60000).toISOString(),csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]}:null;};
 const auth={readPassive:async t=>session(t),withSession:async(t,s,work)=>{
   if(mode==="revoked"||session(t)?.tenantId!==s.tenantId||mode==="revoke-after"&&calls.length)throw Error("unauthorized");
   held=true;checks++;try{return await work();}finally{held=false;}
 }};
 const service={refresh:async(scope,flag)=>{
   if(held)throw Error("authority lock held");calls.push({scope,flag});
   if(mode==="delay")await new Promise(r=>setTimeout(r,1200));
   if(mode==="error")throw Error("secret raw text");
   return mode==="bad"?{...broker,apiSecret:"secret raw text"}:broker;
 }};
 const dispatch=createRefreshDispatcher(service,auth,origin);
 return {dispatch:async(...args)=>{try{return await dispatch(...args);}finally{settled++;}},calls:()=>calls,settled:()=>settled,checks:()=>checks,mode:v=>{mode=v;}};
}
const peer=(dir,own,remote)=>({...config(dir,own,remote),path:dir+"/refresh.sock"});
if(process.argv[2]==="refresh-kernel"){
 const f=mockRefresh(),server=await startPrivateRefreshServer(peer(process.argv[3],"kernel","api"),f.dispatch);
 process.on("message",async m=>{
   if(m==="close"){await server.close();process.disconnect();}
   else if(m==="state")process.send({calls:f.calls(),settled:f.settled(),checks:f.checks()});
   else {f.mode(m);process.send({mode:m});}
 });process.send({ready:true,pid:process.pid});
}else if(process.argv[2]==="refresh-api"){
 const client=createPrivateRefreshClient(peer(process.argv[3],"api","kernel"));
 process.on("message",async m=>{
   if(m==="close"){process.disconnect();return;}
   try{process.send({result:await client(m)});}catch(error){process.send({error:error.message});}
 });process.send({ready:true,pid:process.pid});
}
