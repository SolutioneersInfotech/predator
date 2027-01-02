// Deliberately staged, opt-in API composition. No runtime registration,
// process listener, live execution key, legacy database fallback or provider
// adapter is created here. Production startRuntime remains unchanged.
import express from "express";
import {randomUUID} from "node:crypto";
import type {IncomingMessage,Server} from "node:http";
import type {VerifiedIssuer} from "../session/login.js";
import {verifiedOidc} from "../session/oidc/issuer.js";
import {sessionRouter} from "../session/router.js";
import {createStreamFoundation} from "../session/streams.js";
import {bindSessionAccounts} from "../demo/profile.js";
import {demoRouter} from "../demo/router.js";
import {futuresRouter} from "../derivatives/api/router.js";
import {botRouter} from "../derivatives/api/bots.js";
import {picksRouter} from "../picks/router.js";
import {strategyDailyRouter} from "../strategyDaily/router.js";
import {createStagedApiIdentityPorts} from "./stagedApiIdentity.js";
import {createStagedApiDataPorts} from "./stagedApiDataPorts.js";
import {createPrivateTestnetClients,createStagedPrivateTestnetApi,type PrivateTestnetPeers} from "./testnetControlApi.js";
import {createStagedTestnetHttpRouter} from "./testnetControlHttp.js";
import {probeSplitPrivatePeer} from "./testnetControlUds.js";
import {crossUidPath,type CrossUidSocketName} from "./testnetCrossUidPath.js";
import {validateSplitApiProfile,type SplitConfigAttestation} from "./splitConfigAttestation.js";
import {mergeBindings} from "./config.js";
import {selfProfile} from "./selfProfile.js";
import {pendingInvitation,workspaceAccess} from "./workspaceAccess.js";
import {brokerConnections} from "../brokers/upstox/router.js";
import {marketRouter} from "./market.js";
import {intelligenceRouter} from "./intelligence.js";
import {validateInstalledApiNewsProfile} from "./installedApiNewsProfile.js";
import {astraRouter} from "./astra.js";
import {createStagedAstraTestnetPort} from "./astraTestnetPort.js";
import {deltaPublic,deltaPublicTransport} from "../marketData/delta/public.js";
import {testnetTickers} from "../marketData/delta/tickers.js";
import type {MarketDataProvider,PublicTickers} from "../marketData/public/provider.js";

type Identity=Awaited<ReturnType<typeof createStagedApiIdentityPorts>>;
type Data=Awaited<ReturnType<typeof createStagedApiDataPorts>>;
type Clients=ReturnType<typeof createPrivateTestnetClients>;
type APIProfile={uid:number;env:NodeJS.ProcessEnv};
type StagedOptions={mode:"staged-api.1";profile:APIProfile;attestation:SplitConfigAttestation;peers:PrivateTestnetPeers};
export type InstalledTickerMode="existing_delta_india_testnet_public"|"disabled";
const endpointNames={read:"control.sock",command:"command.sock",admission:"admission.sock",retirement:"retirement.sock",
 refresh:"refresh.sock",reveal:"reveal.sock",enroll:"enroll.sock",disconnect:"disconnect.sock"} as const satisfies Record<keyof Clients,CrossUidSocketName>;
const unavailable=()=>Error("Staged API unavailable");
const noStoreUnavailable=(_req:express.Request,res:express.Response)=>res.set("Cache-Control","no-store").status(503).json({
 code:"staged_capability_unavailable",status:503,message:"Capability unavailable in staged API.",retryable:false,correlationId:res.get("X-Correlation-Id"),issues:[]});
const exact=(v:unknown,expected:readonly string[])=>!!v&&typeof v==="object"&&
 Object.getPrototypeOf(v)===Object.prototype&&Reflect.ownKeys(v).length===expected.length&&
 expected.every(k=>Object.hasOwn(Object.getOwnPropertyDescriptors(v)[k]??{},"value"));
function validate(options:StagedOptions){
 if(!exact(options,["mode","profile","attestation","peers"])||options.mode!=="staged-api.1")throw unavailable();
 const {env,uid}=validateSplitApiProfile(options.profile,options.attestation);
 const kernel=options.attestation.services.find(s=>s.service==="kernel");
 const keys=Object.keys(endpointNames) as Array<keyof Clients>;
 if(!kernel||!exact(options.peers,keys))throw unavailable();
 const peers={} as PrivateTestnetPeers;
 let gid:number|undefined;
 for(const key of keys){
  const p=options.peers[key];
  if(!exact(p,["path","ownerUid","ca","cert","key","peerFingerprint256","crossUidCustody"])||
    p.path!==crossUidPath(endpointNames[key])||p.ownerUid!==kernel.configuredUid||
    !p.crossUidCustody||p.crossUidCustody.kernelUid!==kernel.configuredUid||p.crossUidCustody.apiUid!==uid||
    gid!==undefined&&p.crossUidCustody.socketGid!==gid||
    !Buffer.isBuffer(p.ca)||!p.ca.length||p.ca.length>65536||!Buffer.isBuffer(p.cert)||!p.cert.length||p.cert.length>65536||
    !Buffer.isBuffer(p.key)||!p.key.length||p.key.length>65536)throw unavailable();
  gid=p.crossUidCustody.socketGid;
  peers[key]={...p,ca:Buffer.from(p.ca),cert:Buffer.from(p.cert),key:Buffer.from(p.key),crossUidCustody:structuredClone(p.crossUidCustody)};
 }
 // Unsupported external read adapters are deliberately unavailable, even if
 // the operator has enabled their flag; reject mismatched activation instead
 // of returning false readiness for a configured but uncomposed capability.
 if([env.TA_DELTA_INDIA_PRODUCTION_READ,env.TA_GROWW_PRODUCTION_READ,env.TA_BREEZE_PRODUCTION_READ].some(v=>v!=="0"))throw unavailable();
 return {env,peers,keys};
}
// Trusted already-constructed internal component assembly. Local synthetic PG
// fixture supplies mocked kernel replies here, never alternate role credentials.
// Only the explicit public factory below builds actual private mTLS clients.
export function assembleStagedApi(env:Readonly<NodeJS.ProcessEnv>,identity:Identity,data:Data,clients:Clients,issuer:VerifiedIssuer,peerReady:()=>Promise<void>,request:typeof fetch=async()=>{throw unavailable();},source?:MarketDataProvider,clock=Date.now){
 return assemble(env,identity,data,clients,issuer,peerReady,"fixture_unverified",request,()=>{throw unavailable();},source,clock);
}
// The public legacy armed bit denotes protected configuration, never execution
// authority. Only the real pinned installed composition can use this shape.
export function installedLocalHealthConfiguration(configuration:Readonly<{configured:true;requestedArmed:boolean}>,verifiedPeers:boolean){
 if(!verifiedPeers||configuration.configured!==true||typeof configuration.requestedArmed!=="boolean")return {};
 return {execution:configuration.requestedArmed?"PAPER and Delta India TESTNET":"synthetic PAPER only",
  capabilities:{paper:true,backtest:true,testnet:{configured:true,armed:configuration.requestedArmed,environment:"india-testnet"}}};
}
async function assemble(env:Readonly<NodeJS.ProcessEnv>,identity:Identity,data:Data,clients:Clients,issuer:VerifiedIssuer,peerReady:()=>Promise<void>,transportStatus:"fixture_unverified"|"peer_tls_pinned",request:typeof fetch,connect?:Parameters<typeof brokerConnections>[5],fixtureSource?:MarketDataProvider,intelligenceNow=Date.now,approvedNewsEnv?:Readonly<NodeJS.ProcessEnv>,installedParity=false,tickers?:PublicTickers,installedHealth?:Readonly<{configured:true;requestedArmed:boolean}>,activeProof?:()=>boolean){
 const origin=env.TA_ORIGIN;
 let closed=false,ready=false,attached=false,checking:Promise<boolean>|undefined,closing:Promise<void>|undefined;
 let closeStreams=()=>{};
 // Existing router types historically expose Promise<void[]> close.
 // The staged owner actually closes every lane once; adapt the unused
 // return shape while retaining the real shared idempotent close.
 const closeIdentity=async():Promise<void[]>=>{await identity.close();return [];};
 const operational=()=>{try{return activeProof?activeProof()===true:true;}catch{return false;}};
 const requireActive=()=>{if(!operational())throw Error("unavailable");};
 const guardObject=<T extends object>(target:T,except:readonly string[]=[]):T=>activeProof?Object.fromEntries(Object.entries(target).map(([key,value])=>[key,typeof value==="function"&&!except.includes(key)?async(...args:unknown[])=>{requireActive();const result=await Reflect.apply(value,target,args);requireActive();return result;}:value])) as T:target;
 // Preserve already-authorized protective revocation (e.g. a newly created
 // callback token lost its active authority mid-commit). No new logout
 // request can enter during withdrawal. Session admission fences work itself.
 const baseAuth=guardObject(identity.auth,["issue","revoke","withSession","close"]);
 const auth={...identity.auth,...(activeProof?{
   issue:async(...args:Parameters<typeof identity.auth.issue>)=>{requireActive();return identity.auth.issue(...args);},
   async withSession<T>(token:string,expected:Parameters<typeof identity.auth.withSession>[1],fn:()=>Promise<T>,account?:string){
    requireActive();return identity.auth.withSession(token,expected,async()=>{requireActive();const result=await fn();requireActive();return result;},account);
   },
   read:baseAuth.read,readPassive:baseAuth.readPassive,switchTenant:baseAuth.switchTenant,tenants:baseAuth.tenants,accounts:baseAuth.accounts,capabilities:baseAuth.capabilities,authorize:baseAuth.authorize
 }:{}),close:closeIdentity};
 const baseDirectory=guardObject(identity.directory,["close"]),directory={...identity.directory,...(activeProof?{
  list:baseDirectory.list,profileGrants:baseDirectory.profileGrants,memberships:baseDirectory.memberships,profileControl:baseDirectory.profileControl,control:baseDirectory.control,
  selfDisplayName:baseDirectory.selfDisplayName,renameWorkspace:baseDirectory.renameWorkspace,activate:baseDirectory.activate,enroll:baseDirectory.enroll,health:baseDirectory.health
 }:{}),close:closeIdentity};
 const guardedIssuer:VerifiedIssuer=activeProof?{...issuer,exchange:async input=>{requireActive();const result=await issuer.exchange(input);requireActive();return result;}}:issuer;
 const guardedRequest:typeof fetch=activeProof?async(input,init)=>{requireActive();const result=await request(input,init);if(!operational()){await result.body?.cancel().catch(()=>{});throw Error("unavailable");}return result;}:request;
 const disposers:Array<()=>unknown>=[identity.close,data.close];if(tickers)disposers.push(()=>tickers.close());
 const verify=()=>checking??=(async()=>{
  if(closed)return false;
  try{
   const [a,b,c]=await Promise.allSettled([Promise.resolve().then(identity.verify),Promise.resolve().then(data.verify),Promise.resolve().then(peerReady)]);
   ready=!closed&&a.status==="fulfilled"&&a.value===true&&b.status==="fulfilled"&&b.value===true&&c.status==="fulfilled";return ready;
  }catch{ready=false;return false;}
 })().finally(()=>{checking=undefined;});
 const close=()=>{closed=true;ready=false;attached=false;closeStreams();return closing??=(async()=>{
  const pending=checking;if(pending)await pending.catch(()=>{});
  const outcomes=await Promise.allSettled(disposers.map(f=>Promise.resolve().then(f)));
  if(outcomes.some(r=>r.status==="rejected"))throw unavailable();
 })();};
 try{
  if(Object.keys(env).some(k=>/^TA_TESTNET_|^B(?:04|09|10|12|15)_/.test(k))||!origin||origin!=="https://tradeastra.solutioneers.in"||
    env.TA_OIDC_CLIENT_ID!==issuer.clientId||new URL(issuer.authorizationEndpoint).origin!==env.TA_OIDC_ISSUER||
    !env.TA_WORKSPACE_SECRET_KEY||env.TA_WORKSPACE_SECRET_KEY.length<32||
    Object.entries(env).some(([k,v])=>k!=="TA_WORKSPACE_SECRET_KEY"&&v===env.TA_WORKSPACE_SECRET_KEY)||
    [env.TA_DELTA_INDIA_PRODUCTION_READ,env.TA_GROWW_PRODUCTION_READ,env.TA_BREEZE_PRODUCTION_READ].some(v=>v==="1"))throw unavailable();
  if(!await verify())throw unavailable();
  const scope=async(s:{tenantId:string;userId:string})=>{
   const rows=mergeBindings([],await directory.list(undefined,undefined,s.tenantId,s.userId),
     await directory.memberships(undefined,undefined,s.tenantId,s.userId));
   return rows.find(b=>b.tenantId===s.tenantId&&b.memberId===s.userId);
  };
  const extension=express.Router();
  extension.use(async(_req,res,next)=>{
   const s=res.locals.session,b=await scope(s);
   if(!b)return res.sendStatus(403);
   bindSessionAccounts(s,b.accounts);next();
  });
  const authorizeOutput=async(token:string,session:Parameters<typeof auth.withSession>[1],accountId?:string)=>{
   try{await auth.withSession(token,session,async()=>{},accountId);return operational()&&!closed&&ready&&!checking;}catch{return false;}
  };
  const scoped=await demoRouter(env,auth,{replay:data.replay(),stores:{PAPER:data.demo("PAPER"),BACKTEST:data.demo("BACKTEST")},authorizePortfolio:authorizeOutput});
  disposers.push(scoped.close);
  const futures=futuresRouter(env,auth,mode=>data.futures(mode));disposers.push(futures.close);
  const bots=botRouter(env,auth,()=>data.futures("PAPER",4));disposers.push(bots.close);
  const picks=picksRouter(env,auth,directory,{store:data.futures("PAPER"),spot:data.spot(),intelligence:data.intelligence()});disposers.push(picks.close);
  const strategy=strategyDailyRouter(env,auth,data.strategy());disposers.push(strategy.close);
  // Use only the expressly separate workspace credential key; the dedicated
  // directory lane already fences scoped workspace_control operations. No
  // TESTNET key or store is present in this API process.
  const access=workspaceAccess(directory,auth,env.TA_WORKSPACE_SECRET_KEY,false,{},true);
  const connections=brokerConnections(env,origin,auth,guardedRequest,Date.now,connect,access,undefined,true);
  disposers.push(()=>connections.close());
  extension.use("/workspace-access",access.router);
  extension.use("/broker-connections",connections.router);
  // Public REST only. Final current authority is checked after the bounded
  // provider read; no DB session lock is held during provider I/O. Only the
  // separately validated installed API news envelope may add the existing
  // scoped entitlement/model configuration; absent rights still deny.
  const source=fixtureSource??deltaPublic("india-testnet",{...deltaPublicTransport(),fetch:guardedRequest,connect:()=>{throw unavailable();}});
  let technicalResearch:ReturnType<typeof intelligenceRouter>["research"]|undefined;
  try{
   const intelligence=intelligenceRouter(approvedNewsEnv??env,token=>auth.readPassive(token),source,guardedRequest,intelligenceNow,authorizeOutput);
   disposers.push(()=>intelligence.close());
   if(installedParity)technicalResearch=intelligence.research;
   extension.use("/market",intelligence.router);
  }catch(error){source.close();throw error;}
  const market=marketRouter(guardedRequest,Date.now,tickers,authorizeOutput);extension.use("/market",market);
  extension.use("/profile",selfProfile(directory,auth));
  extension.use("/notifications",picks.notifications.router);
  extension.use("/strategy-backtests",strategy.router);
  extension.use("/futures",futures.router);
  extension.use("/continuous",bots.router);
  extension.use("/expert-picks",picks.router);
  extension.use("/testnet",createStagedTestnetHttpRouter(clients,auth,origin,()=>operational()&&ready&&!closed&&!checking));
  // Installed parity may reuse only the existing exact entitlement-fenced
  // technical-only query; no model or news provider forwarded to Astra.
  // The existing fixed private read port owns
  // TESTNET projection authority and deadlines.
  const astra=astraRouter({},auth,bots.committed,undefined,async()=>{throw unavailable();},Date.now,undefined,{
   testnet:createStagedAstraTestnetPort(clients.read,auth,origin),authorizeOutput,...(technicalResearch?{technicalResearch:{read:technicalResearch,now:intelligenceNow}}:{})
  });
  disposers.push(()=>astra.close());extension.use("/copilot",astra.router);
  // Risk snapshots need a separate atomic source. Tickets require attachment.
  // Active legacy API also has no RiskStreamSource. Installed parity lets
  // the existing scoped stream router return its exact 403/410 contract;
  // neither path invents risk data from a watermark.
  if(!installedParity)extension.use("/snapshots",noStoreUnavailable);
  extension.use("/ws-tickets",(req,res,next)=>attached&&ready&&!closed?next():noStoreUnavailable(req,res));
  extension.use(scoped.router);
  const ingress=(req:IncomingMessage)=>req.socket.remoteAddress==="127.0.0.1"&&req.headers["x-forwarded-proto"]==="https"&&
   req.headers.host===new URL(origin).host&&!req.headers.forwarded&&!req.headers["x-forwarded-for"]&&!req.headers["x-forwarded-host"];
  // A successful periodic health recheck is not a revocation. Do not use
  // stale readiness to publish a frame: join the coalesced bounded check
  // before and after current session/account reads. The kernel also rechecks
  // each request, and the stream reauthorizes after reading every payload.
  const streamReady=async()=>{const pending=checking;if(pending&&!await pending)return false;return operational()&&ready&&!closed&&attached;};
  const readCurrent=async(token:string)=>{
   if(!await streamReady())return null;
   const session=await auth.readPassive(token);return await streamReady()?session:null;
  };
  const privateRead=createStagedPrivateTestnetApi(clients,auth,origin,()=>operational()&&ready&&!closed&&attached);
  const streams=createStreamFoundation({origin,ingress,maxClients:4,...(activeProof?{operational:()=>operational()&&ready&&!closed&&attached}:{}),readSession:readCurrent,
   authorize:async(token,requested)=>{
    if(requested.mode!=="PAPER"||!await streamReady())return false;
    const s=await readCurrent(token);if(!s||s.tenantId!==requested.tenantId)return false;
    const b=await scope(s);return !!b&&b.accounts.PAPER===requested.accountId&&await auth.authorize(token,requested)&&await streamReady();
   },delivery:{...(tickers?{select:market.select}:{}),committed:bots.committed,notifications:picks.notifications.changes,
    scopedWatermark:async(w,proof)=>{
     const result=await privateRead({token:proof.token,session:proof.session,origin:proof.origin,csrf:null,fetchSite:proof.fetchSite}).watchWatermark(w.accountId);
     if(typeof result!=="string")throw unavailable();return result;
    }}});
  closeStreams=()=>streams.close();
  const app=express();app.disable("x-powered-by");
  const exempt=(req:express.Request)=>req.path==="/health"||req.path==="/api/v1/session"&&req.method==="GET"&&!req.headers.cookie;
  const transient=(_req:express.Request,res:express.Response)=>res.set({"Cache-Control":"no-store","Retry-After":"1"}).status(503).json({code:"unavailable",status:503,message:"Service temporarily unavailable.",retryable:true,correlationId:res.get("X-Correlation-Id")??randomUUID(),issues:[]});
  app.use((req,res,next)=>{
   res.set("Cache-Control","no-store");
   if(!ingress(req))return res.sendStatus(403);
   if(activeProof&&!exempt(req)){
    if(!operational())return transient(req,res);
    // Recheck final disclosure after asynchronous local/provider reads or
    // already-admitted work. A completed durable effect is not rolled back
    // or replayed merely because its success response was withheld.
    const end=res.end.bind(res);
    res.end=((chunk?:any,encoding?:any,callback?:any)=>{
      if(!operational()){
       if(res.headersSent){res.destroy();return res;}
       res.statusCode=503;for(const name of ["Location","Set-Cookie","Content-Length","ETag"])res.removeHeader(name);
       res.setHeader("Cache-Control","no-store");res.setHeader("Retry-After","1");res.setHeader("Content-Type","application/json");
       return end(JSON.stringify({code:"unavailable",status:503,message:"Service temporarily unavailable.",retryable:true,correlationId:res.get("X-Correlation-Id")??randomUUID(),issues:[]}));
      }
      return end(chunk,encoding,callback);
    }) as typeof res.end;
   }
   if(req.path!=="/health"&&(!ready||closed||checking))return noStoreUnavailable(req,res);
   next();
  });
  // No application-level broker/worker/scanner/production health claim.
  app.get("/health",async(_req,res)=>{
   const available=await verify();
   if(!available)res.set("Retry-After","1");
   const configured=installedHealth?installedLocalHealthConfiguration(installedHealth,transportStatus==="peer_tls_pinned"&&available):{};
   res.status(available?200:503).json({status:available?"ready":"unavailable",...configured,scope:transportStatus==="fixture_unverified"?"staged_api_fixture":"staged_api",databaseRoles:available?"verified":"unavailable",
    privateTransport:available?transportStatus:"unavailable",live:false,productionActivated:!!activeProof&&transportStatus==="peer_tls_pinned"&&available&&operational(),executionHealth:"unverified"});
  });
  app.post("/api/v1/workspace-invitation",...pendingInvitation(origin));
  // Existing exact cross-site callbacks bind to current cookie, one-use state
  // and protected workspace record; they never issue an app session.
  app.get(connections.callback,connections.finish);
  app.get("/api/v1/broker-connections/kite/callback",connections.kiteFinish);
  app.get("/api/v1/broker-connections/fyers/callback",connections.fyersFinish);
  app.use("/api/v1",sessionRouter(origin,auth,streams,guardedIssuer,extension,operational));
  app.use(noStoreUnavailable);
  app.use((_err:unknown,req:express.Request,res:express.Response,_next:express.NextFunction)=>noStoreUnavailable(req,res));
  const attach=(server:Server)=>{
   if(closed||!ready||checking||attached||server.listening||server.listenerCount("upgrade")!==0||server.listeners("request").length!==1||server.listeners("request")[0]!==app)throw unavailable();
   streams.attach(server);attached=true;
  };
  return Object.freeze({app,verify,close,attach});
 }catch{await close().catch(()=>{});throw unavailable();}
}
// The deliberate staged entry uses exact API-only profile and sanitized
// attestation. It never accepts ambient process.env or a legacy role alias.
// No listener or production main() is registered by importing this module.
async function createRealStagedApiComposition(options:StagedOptions,installedNews?:unknown,installedTicker?:InstalledTickerMode,activeProof?:()=>boolean){
 let identity:Identity|undefined,data:Data|undefined,tickers:PublicTickers|undefined;
 try{
  const {env,peers,keys}=validate(options);
  const approvedNewsEnv=installedNews===undefined?undefined:validateInstalledApiNewsProfile(installedNews,env);
  if(installedTicker!==undefined&&installedTicker!=="existing_delta_india_testnet_public"&&installedTicker!=="disabled")throw unavailable();
  // Same existing public Delta INDIA TESTNET ticker adapter: bounded
  // display-only demand, current provider, no new account/key/market.
  if(installedTicker==="existing_delta_india_testnet_public")tickers=testnetTickers();
  const ready=async()=>{
   const results=await Promise.allSettled(keys.map(k=>probeSplitPrivatePeer(peers[k],endpointNames[k])));
   if(results.some(r=>r.status==="rejected"))throw unavailable();
  };
  await ready();
  const clients=createPrivateTestnetClients(peers);
  identity=await createStagedApiIdentityPorts(env);data=await createStagedApiDataPorts(env);
  const directory=identity.directory;
  let issuerReady=false;
  const issuerTransport:typeof fetch=activeProof?async(input,init)=>{if(issuerReady&&!activeProof())throw Error("unavailable");const result=await fetch(input,init);if(issuerReady&&!activeProof()){await result.body?.cancel().catch(()=>{});throw Error("unavailable");}return result;}:fetch;
  const issuer=await verifiedOidc(env,[],issuerTransport,async(iss,sub)=>{
   if(activeProof&&!activeProof())throw Error("unavailable");
   const row=(await directory.list(iss,sub))[0];if(row?.state==="revoked")throw unavailable();
   if(activeProof&&!activeProof())throw Error("unavailable");
   const result=row??await directory.enroll(iss,sub);
   if(activeProof&&!activeProof())throw Error("unavailable");return result;
  });issuerReady=true;
  const testnet=options.attestation.testnet;
  if(installedTicker!==undefined&&(testnet.configured!==true||typeof testnet.requestedArmed!=="boolean"))throw unavailable();
  const installedHealth=installedTicker===undefined?undefined:Object.freeze({configured:true as const,requestedArmed:testnet.requestedArmed});
  return await assemble(env,identity,data,clients,issuer,ready,"peer_tls_pinned",fetch,undefined,undefined,Date.now,approvedNewsEnv,installedTicker!==undefined,tickers,installedHealth,activeProof);
 }catch{
  tickers?.close();await Promise.allSettled([identity?.close(),data?.close()]);throw unavailable();
 }
}

export function createStagedApiComposition(options:StagedOptions){return createRealStagedApiComposition(options);}
// Only the distinct installed-role envelope selects this scoped config lane.
// Original staged options still reject arbitrary keys and no key is globally
// merged into the API config, broker, auth, or assistant.
export function createStagedApiCompositionWithInstalledNews(options:StagedOptions,newsProfile:unknown){
 if(newsProfile===undefined||newsProfile===null)throw unavailable();
 return createRealStagedApiComposition(options,newsProfile);
}

// New installed-only role path, explicit current public-market capability.
export function createInstalledApiComposition(options:StagedOptions,newsProfile:unknown,tickerMode:InstalledTickerMode,activeProof:()=>boolean){
 if((tickerMode!=="existing_delta_india_testnet_public"&&tickerMode!=="disabled")||typeof activeProof!=="function")throw unavailable();
 return createRealStagedApiComposition(options,newsProfile===null?undefined:newsProfile,tickerMode,activeProof);
}
// Owned synthetic fixture explicitly supplies mock public ticker/REST source.
// Never constructs a network transport, no broader privilege or real issuer.
export function assembleStagedApiWithInstalledTickerFixture(env:Readonly<NodeJS.ProcessEnv>,identity:Identity,data:Data,clients:Clients,issuer:VerifiedIssuer,peerReady:()=>Promise<void>,request:typeof fetch,ticker:PublicTickers,source?:MarketDataProvider,clock=Date.now,activeProof?:()=>boolean){
 return assemble(env,identity,data,clients,issuer,peerReady,"fixture_unverified",request,()=>{throw unavailable();},source,clock,undefined,true,ticker,undefined,activeProof);
}
