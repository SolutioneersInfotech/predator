import {astraRouter} from "./astra.js";
import {strategyDailyRouter} from "../strategyDaily/router.js";
import {selfProfile} from "./selfProfile.js";
import {pendingInvitation,workspaceAccess} from "./workspaceAccess.js";
import {brokerConnections} from "../brokers/upstox/router.js";
import {retailReadFlags} from "../brokers/india/retail.js";
import {intelligenceDiagnostics,intelligenceRouter} from "./intelligence.js";
import {loginStage} from '../session/loginDiagnostics.js';
import {testnetTickers} from "../marketData/delta/tickers.js";
import {marketRouter} from "./market.js";
import {validateRuntimeStorage} from './storage-readiness.js';
import {identityDirectory} from './directory.js';
import {diagnosticFor} from './diagnostics.js';
import express from 'express';
import {verifiedOidc} from '../session/oidc/issuer.js';
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {createSessionAuthority} from '../session/authority.js';
import {sessionRouter} from '../session/router.js';
import {createStreamFoundation} from '../session/streams.js';
import type {VerifiedIssuer} from '../session/login.js';
import {bindSessionAccounts} from '../demo/profile.js';
import {demoRouter} from '../demo/router.js';
import {futuresRouter} from '../derivatives/api/router.js';
import {botRouter} from '../derivatives/api/bots.js';
import {picksRouter} from '../picks/router.js';
import {createTestnetControlService} from '../testnet/service.js';
import {createPostgresTestnetStore,createTestnetPool} from '../testnet/store.js';
import {testnetRouter} from '../testnet/router.js';
import {configuration,permissionsForIdentity,mergeBindings,applyProfiles} from './config.js';
export async function startRuntime(env:NodeJS.ProcessEnv,issuer:VerifiedIssuer){
 const config=configuration(env);if(!issuer||!issuer.clientId||!issuer.authorizationEndpoint.startsWith('https://'))throw Error('Verified issuer integration required');
 const directory=env.TA_IDENTITY_STORE==='database'?identityDirectory(env):undefined;
 try{await validateRuntimeStorage(env,config,directory,true);}catch(error){await directory?.close();throw error;}
 const bindings=async(iss?:string,sub?:string,t?:string,u?:string)=>applyProfiles(mergeBindings(config.bindings.filter(b=>(!iss||b.issuer===iss)&&(!sub||b.subject===sub)&&(!t||b.tenantId===t)&&(!u||b.memberId===u)),
   directory?await directory.list(iss,sub,t,u):[],directory?await directory.memberships(iss,sub,t,u):[]),directory?await directory.profileGrants(t,u):[]);
 const auth=createSessionAuthority(env,true,[],{allowFixture:false,namedWorkspaces:!!directory,permissions:async r=>permissionsForIdentity(await bindings(r.issuer,r.subject),r)});
 const disposers:Array<()=>Promise<unknown>>=[()=>auth.close(),async()=>{await directory?.close();}];
 try{
 const scoped=await demoRouter(env,auth);disposers.push(()=>scoped.close());
 const futures=futuresRouter(env,auth);disposers.push(()=>futures.close());
 const bots=botRouter(env,auth);disposers.push(()=>bots.close());
 const picks=picksRouter(env,auth,directory);disposers.push(()=>picks.close());
 const strategyDaily=strategyDailyRouter(env,auth);disposers.push(()=>strategyDaily.close());
 let testnetClose:(()=>Promise<void>)|undefined;
 const extension=express.Router();
 extension.use(async(req,res,next)=>{const s=res.locals.session;const b=(await bindings(undefined,undefined,s.tenantId,s.userId)).find(b=>b.tenantId===s.tenantId&&b.memberId===s.userId);if(!b){
  if(req.path==="/market/intelligence")diagnose("binding_missing");
  return res.sendStatus(403);
 }bindSessionAccounts(s,b.accounts);next();});
 const access=directory&&config.origin.startsWith("https://")?workspaceAccess(directory,auth,env.TA_WORKSPACE_SECRET_KEY??env.TA_TESTNET_SECRET_KEY,env.TA_DELTA_INDIA_PRODUCTION_READ==="1",retailReadFlags(env)):undefined;
 if(access)extension.use("/workspace-access",access.router);
 if(directory)extension.use("/profile",selfProfile(directory,auth));
 const connections=brokerConnections(env,config.origin,auth,fetch,Date.now,undefined,access);disposers.push(async()=>connections.close());
 extension.use("/broker-connections",connections.router);
 const tickers=testnetTickers();
 disposers.push(async()=>tickers.close());
 const intelligence=intelligenceRouter(env,token=>auth.readPassive(token));
 disposers.push(async()=>intelligence.close());
 extension.use("/market",intelligence.router);
 const market=marketRouter(fetch,Date.now,tickers);
 extension.use("/market",market);
 const ingress=(req:import("node:http").IncomingMessage)=>!((env.TA_PROFILE==='gcp-loopback'&&(req.socket.remoteAddress!=='127.0.0.1'||req.headers['x-forwarded-proto']!=='https'))||req.headers.host!==new URL(config.origin).host||req.headers.forwarded||req.headers['x-forwarded-for']||req.headers['x-forwarded-host']);
 const delivery:import("../session/delivery.js").DeliverySource={select:market.select,committed:bots.committed,notifications:picks.notifications.changes};
 const streams=createStreamFoundation({origin:config.origin,ingress,readSession:auth.readPassive,
  authorize:async(token,scope)=>{
   const session=await auth.readPassive(token);
   if(!session||scope.mode!=="PAPER"||scope.tenantId!==session.tenantId)return false;
   const active=await bindings(undefined,undefined,session.tenantId,session.userId);
   return active.some(b=>b.tenantId===session.tenantId&&b.memberId===session.userId&&b.accounts.PAPER===scope.accountId)
    &&await auth.authorize(token,scope);
  },
  delivery});

 extension.use('/notifications',picks.notifications.router);
 extension.use('/strategy-backtests',strategyDaily.router);
 extension.use('/futures',futures.router);extension.use('/continuous',bots.router);extension.use('/expert-picks',picks.router);
 let reads:Parameters<typeof astraRouter>[3];
 if(env.TA_TESTNET_SECRET_KEY&&env.TA_TESTNET_SECRET_KEY.length>=32){
  const testnetStore=createPostgresTestnetStore(createTestnetPool(env),env);
  delivery.watermark=testnetStore.watermark;
  const service=createTestnetControlService(env,testnetStore);
  // A read-only capability surface. No command handlers, exchange refresh,
  // encrypted credentials, broker identifiers or keys enter the assistant.
  reads={service:{board:service.board,performance:service.performance,getStatus:service.getStatus,
   retirement:{list:service.retirement.list}},store:{
    watermark:testnetStore.watermark,
    botCount:async scope=>(await testnetStore.listBots(scope)).length,
    proof:async scope=>{
     const a=await testnetStore.getBroker(scope);
     if(!a?.venueUserId||a.tenantId!==scope.tenantId||a.memberId!==scope.memberId||
        a.state!=="connected"||a.lastError||a.snapshot?.sync?.riskVenueUserId!==a.venueUserId||
        !a.lastVerifiedAt||a.snapshot.lastVerifiedAt!==a.lastVerifiedAt)return null;
     return {generation:a.generation,stamp:a.lastVerifiedAt};
    }
   }};
  testnetClose=()=>{service.close();return testnetStore.close();};disposers.push(testnetClose);
  extension.use('/testnet',testnetRouter(service,auth,config.origin));
 }else{
  extension.use('/testnet',(_req,res)=>res.status(503).json({code:'testnet_unavailable',status:503,message:'TA_TESTNET_SECRET_KEY not configured.',retryable:false,correlationId:res.get('X-Correlation-Id'),issues:[]}));
 }
 const astra=astraRouter(env,auth,bots.committed,reads,fetch,Date.now,intelligence.research);
 disposers.push(async()=>astra.close());
 extension.use("/copilot",astra.router);
 // The continuous catalogue exposes the existing virtual broker/account registry.
 // Credential-backed fixture integrations are deliberately not mounted here.
 extension.use(scoped.router);
 const app=express();app.disable('x-powered-by');
 const diagnose=intelligenceDiagnostics();
 app.use((req,res,next)=>{
  res.set('Cache-Control','no-store');
  const selected=req.method==="GET"&&req.path==="/api/v1/market/intelligence";
  if(!ingress(req)){
   if(selected)diagnose("ingress_denied");
   return res.sendStatus(403);
  }
  if(selected)res.once("finish",()=>{
   if(res.statusCode===403&&!res.locals.session)diagnose("origin_denied");
  });
  next();
 });
 app.get('/health',(_,res)=>res.json({status:'ready',execution:env.TA_TESTNET_ARMED==='1'?'PAPER and Delta India TESTNET':'synthetic PAPER only',live:false,capabilities:{paper:true,backtest:true,testnet:{configured:!!env.TA_TESTNET_SECRET_KEY,armed:env.TA_TESTNET_ARMED==='1',environment:'india-testnet'}}}));
 if(access)app.post("/api/v1/workspace-invitation",...pendingInvitation(config.origin));
 app.get(connections.callback,connections.finish);
 app.get("/api/v1/broker-connections/kite/callback",connections.kiteFinish);
 app.get("/api/v1/broker-connections/fyers/callback",connections.fyersFinish);
 app.use('/api/v1',sessionRouter(config.origin,auth,streams,issuer,extension));
 app.use((_:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(503).json({code:'runtime_request_unavailable'}));
 const server=createServer(app);streams.attach(server);server.requestTimeout=30000;server.headersTimeout=10000;
 let closed:Promise<void>|undefined;
 const close=()=>closed??=(async()=>{astra.close();connections.close();tickers.close();streams.close();await new Promise<void>(r=>server.close(()=>r()));await Promise.all([auth.close(),scoped.close(),futures.close(),bots.close(),picks.close(),strategyDaily.close(),Promise.resolve().then(()=>intelligence.close()),testnetClose?.(),directory?.close()]);})();
 try{await new Promise<void>((r,j)=>{server.once('error',j);server.listen(config.port,'127.0.0.1',r);});}catch(e){await close();throw e;}
 return {origin:config.origin,close};
 }catch(error){await Promise.allSettled(disposers.map(f=>f()));throw error;}
}
export async function main(){let directory:ReturnType<typeof identityDirectory>|undefined;try{
 const config=configuration(process.env);
 directory=process.env.TA_IDENTITY_STORE==='database'?identityDirectory(process.env):undefined;
 const resolveIdentity=directory?async(iss:string,sub:string)=>{const persisted=(await directory!.list(iss,sub))[0];if(persisted?.state==='revoked')throw Error('Identity unavailable');const existing=config.bindings.filter(b=>b.issuer===iss&&b.subject===sub);if(existing.length===1)return existing[0]!;if(existing.length)throw Error('Ambiguous identity');loginStage('identity_enrollment');return directory!.enroll(iss,sub);}:undefined;
 const issuer=process.env.TA_ISSUER_MODULE?(await import(pathToFileURL(resolve(process.env.TA_ISSUER_MODULE)).href)).default as VerifiedIssuer:await verifiedOidc(process.env,config.bindings,fetch,resolveIdentity);
 const runtime=await startRuntime(process.env,issuer);
 let shutdown:Promise<void>|undefined;
 for(const signal of ['SIGTERM','SIGINT'] as const)process.once(signal,()=>{void(shutdown??=(async()=>{await runtime.close();await directory?.close();})());});
 console.info('{"event":"runtime_ready","live":false}');
 }catch(error){await directory?.close();const issue=diagnosticFor(error,'api');console.error('{"event":"runtime_start_rejected"}');process.stderr.write(JSON.stringify({code:issue.code,action:issue.action})+'\n');process.exitCode=1;}}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)void main();
