// Synthetic local command-only process. No service/store/provider imports beyond
// typed staged codec; this mock records only fixture state and receipts.
import {randomUUID} from "node:crypto";
import {createCommandDispatcher,commandProtocol} from "../../src/runtime/testnetControlCommand.ts";
import {createPrivateCommandClient,startPrivateCommandServer} from "../../src/runtime/testnetControlUds.ts";
import {TestnetCommandConflict} from "../../src/testnet/store.ts";
import {config,scopeA,scopeB,tokenA,tokenB,origin,csrf,id,board} from "./b29-read-uds-process.mjs";
export {tokenA,tokenB,origin,csrf,id,scopeA,scopeB};
export const commandRequest=(command,extra={})=>({protocol:commandProtocol,operation:"bot-lifecycle",requestId:randomUUID(),sentAt:Date.now(),
  token:tokenA,sessionRevision:"1",origin,csrf,fetchSite:"same-origin",idempotencyKey:randomUUID(),command,...extra});
export const report=(id,state="paused",revision="2")=>({id,state,revision,instrumentId:"17",symbol:"BTCUSD",strategyId:"trend",frame:"5m",
 positionSize:"1",maxPositionSize:"2",maxDailyLoss:"100",stopLossPct:"2",takeProfitPct:"3",leverage:"1",lastSignal:null,lastError:null,activity:[],orders:[],fills:[],pnl:{realized:null,unrealized:null}});
export function mockCommand(){
 const receipts=new Map(),calls=[],state=new Map();
 let mode="normal",clock=Date.now;
 const session=t=>{
   const sc=t===tokenA?scopeA:t===tokenB?scopeB:null;
   return sc?{tenantId:sc.tenantId,userId:sc.memberId,sessionRevision:"1",expiresAt:new Date(clock()+60000).toISOString(),
      csrfToken:csrf,permissions:["bot.manage","audit.read","account.read"]}:null;
 };
 let held=0;
 const auth={readPassive:async token=>session(token),withSession:async(token,expected,work)=>{
   if(mode==="revoked"||session(token)?.tenantId!==expected.tenantId)throw Error("unauthorized");
   held++;
   try{return await work();}finally{held--;}
 }};
 const service={async command(scope,command,key,identity){
   if(!held)throw Error("fixture authority missing");
   const scoped=JSON.stringify([scope,key]),fingerprint=JSON.stringify([command,identity]);
   const prior=receipts.get(scoped);
   if(prior){
     if(prior.fingerprint!==fingerprint)throw new TestnetCommandConflict();
     return prior.reply;
   }
   const revision=String((state.get(scope.memberId)??1)+1);state.set(scope.memberId,Number(revision));
   calls.push({scope,command,key,identity});
   const reply={bot:command.id?report(command.id.toLowerCase(),command.action==="resume"?"running":command.action==="stop"?"stopped":command.action==="emergency_stop"?"emergency_stopped":"paused",revision):null,board};
   receipts.set(scoped,{fingerprint,reply});
   if(mode==="delay")await new Promise(resolve=>setTimeout(resolve,3000));
   if(mode==="lost")throw Error("private fixture loss");
   if(mode==="bad")return {...reply,rawCredential:"private fixture"};
   return reply;
 }};
 return {dispatch:createCommandDispatcher(service,auth,origin,()=>clock()),calls:()=>calls,mode:v=>{mode=v;},clock:v=>{clock=v;}};
}
const commandConfig=(dir,own,peer)=>({...config(dir,own,peer),path:dir+"/command.sock"});
if(process.argv[2]==="command-kernel"){
 const f=mockCommand(),server=await startPrivateCommandServer(commandConfig(process.argv[3],"kernel","api"),f.dispatch);
 process.on("message",async m=>{
   if(m==="close"){await server.close();process.disconnect();}
   else if(m==="calls")process.send({calls:f.calls()});
   else if(["normal","revoked","delay","lost","bad"].includes(m)){f.mode(m);process.send({mode:m});}
 });
 process.send({ready:true,pid:process.pid});
}else if(process.argv[2]==="command-api"){
 const client=createPrivateCommandClient(commandConfig(process.argv[3],"api","kernel"));
 process.on("message",async m=>{
   if(m==="close"){process.disconnect();return;}
   try{process.send({result:await client(m)});}catch(error){process.send({error:error.message});}
 });
 process.send({ready:true,pid:process.pid});
}
