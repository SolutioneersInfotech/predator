// Synthetic child processes only. No production imports/config/credentials.
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {X509Certificate,createHash,randomUUID} from "node:crypto";
import {createPrivateReadClient,startPrivateReadServer} from "../../src/runtime/testnetControlUds.ts";
import {createControlReadDispatcher,readProtocol} from "../../src/runtime/testnetControlReadV2.ts";
export const origin="https://workspace.invalid";
export const tokenA="A".repeat(43),tokenB="B".repeat(43),csrf="C".repeat(43);
export const scopeA={tenantId:"11111111-1111-4111-8111-111111111111",memberId:"22222222-2222-4222-8222-222222222222"};
export const scopeB={tenantId:"33333333-3333-4333-8333-333333333333",memberId:"44444444-4444-4444-8444-444444444444"};
export const id="55555555-5555-4555-8555-555555555555";
export const paperA="66666666-6666-4666-8666-666666666666",paperB="77777777-7777-4777-8777-777777777777";
const stamp="2026-01-01T00:00:00.000Z";
export const board={mode:"TESTNET",brokerState:"disconnected",strategies:[],frames:[],instruments:[],items:[]};
export const broker={provider:"delta-india",environment:"india-testnet",mode:"TESTNET",state:"disconnected",enrolled:false,accountHint:null,
  lastVerifiedAt:null,lastError:null,balances:[],positions:[],orders:[],fills:[],instruments:[],pnl:{unrealized:null,realized:null,currency:null}};
export const performance={mode:"TESTNET",observedAt:null,account:{state:"unavailable",byCurrency:[]},
  historicalRealized:{value:null,reason:"historical_account_evidence_unavailable"},bots:[]};
export const lifecycle={mode:"TESTNET",items:[]};
export const preview={mode:"TESTNET",id,revision:"1",generation:null,instrumentId:"fixture",symbol:"fixture",
  state:"stopped",previouslyRun:false,observedAt:null,snapshotFresh:false,positionLots:null,recordedLots:null,
  workingOrders:null,eligibility:"unavailable",action:null,blockers:["broker_refresh_required"],proof:null};
export const request=(operation,extra={})=>({protocol:readProtocol,requestId:randomUUID(),sentAt:Date.now(),
  token:tokenA,sessionRevision:"1",origin:null,csrf:null,fetchSite:null,operation,...extra});
export function fixture(){
 let mode="normal",calls=[];
 const session=t=>{
   const scope=t===tokenA?scopeA:t===tokenB?scopeB:null;
   return scope?{tenantId:scope.tenantId,userId:scope.memberId,sessionRevision:"1",
      expiresAt:new Date(Date.now()+60_000).toISOString(),csrfToken:csrf,permissions:["bot.manage","audit.read","account.read","stream.read"]}:null;
 };
 const auth={readPassive:async t=>session(t),withSession:async(t,expected,work,paperAccount)=>{
   if(mode==="revoked"||expected.tenantId!==session(t)?.tenantId||paperAccount!==undefined&&paperAccount!==(t===tokenA?paperA:paperB))throw Error("unauthorized");
   return work();
 }};
 const observe=async(op,scope,value,...args)=>{
   calls.push({op,scope,args});
   if(mode==="delay")await new Promise(resolve=>setTimeout(resolve,3000));
   if(mode==="raw-error")throw Error("fixture-secret-never-reflect");
   if(mode==="bad-result")return {rawCredential:"fixture-secret-never-reflect"};
   return value;
 };
 const service={board:s=>observe("board",s,board),performance:(s,flag)=>observe("performance",s,performance,flag),
   getStatus:(s,flag)=>observe("broker",s,broker,flag),
   monitoring:s=>observe("sync-health",s,{fresh:false,state:"disconnected",lastVerifiedAt:null,failures:0,retryAt:null}),
   executionArmed:()=>true,retirement:{list:(s,f)=>observe("lifecycle",s,lifecycle,f)},
   resumePreview:(s,b,identity)=>observe("resume-preview",s,preview,b,identity)};
 const store={watermark:s=>observe("watermark",s,createHash("sha256").update(JSON.stringify(s)).digest("hex")),
    botCount:s=>observe("bot-count",s,s.tenantId===scopeA.tenantId?2:3),
    proof:s=>observe("account-proof",s,s.tenantId===scopeA.tenantId?{generation:"1",stamp}:null)};
 const watch={canonicalPaperAnchor:async identity=>identity.tenantId===scopeA.tenantId&&identity.userId===scopeA.memberId?paperA:
    identity.tenantId===scopeB.tenantId&&identity.userId===scopeB.memberId?paperB:null,
   authorize:async(t,scope)=>scope.mode==="PAPER"&&scope.tenantId===session(t)?.tenantId&&scope.accountId===(t===tokenA?paperA:paperB)};
 return {dispatch:createControlReadDispatcher(service,store,auth,origin,Date.now,watch),calls:()=>calls,setMode(m){mode=m;}};
}
export function config(dir,own,peer){
 const cert=name=>readFileSync(join(dir,name+".crt"));
 return {path:join(dir,"control.sock"),ownerUid:process.getuid(),ca:Buffer.concat([cert("kernel"),cert("api"),cert("rogue")]),
    cert:cert(own),key:readFileSync(join(dir,own+".key")),peerFingerprint256:new X509Certificate(cert(peer)).fingerprint256};
}
if(process.argv[2]==="kernel"){
 const f=fixture(),server=await startPrivateReadServer(config(process.argv[3],"kernel","api"),f.dispatch);
 process.on("message",async message=>{
   if(message==="calls")process.send({calls:f.calls()});
   else if(message==="close"){await server.close();process.disconnect();}
   else if(["normal","revoked","delay","raw-error","bad-result"].includes(message)){f.setMode(message);process.send({mode:message});}
 });
 process.send({ready:true,pid:process.pid});
}else if(process.argv[2]==="api"){
 const client=createPrivateReadClient(config(process.argv[3],"api","kernel"));
 process.on("message",async message=>{
   if(message==="close"){process.disconnect();return;}
   try{process.send({result:await client(message)});}catch(error){process.send({error:error.message});}
 });
 process.send({ready:true,pid:process.pid});
}
