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
import {configuration,validateStorage,permissionsForIdentity} from './config.js';
import {RuntimeDiagnosticError,diagnosticFor} from './diagnostics.js';
export async function startRuntime(env:NodeJS.ProcessEnv,issuer:VerifiedIssuer,storageValidated=false){
 const config=configuration(env);if(!issuer||!issuer.clientId||!issuer.authorizationEndpoint.startsWith('https://'))throw Error('Verified issuer integration required');
 if(!storageValidated)await validateStorage(env,config.bindings);
 const auth=createSessionAuthority(env,false,[],{allowFixture:false,permissions:r=>permissionsForIdentity(config.bindings,r)});
 const disposers:Array<()=>Promise<unknown>>=[()=>auth.close()];
 try{
 const streams=createStreamFoundation({origin:config.origin,readSession:auth.readPassive,authorize:auth.authorize});
 const scoped=await demoRouter(env,auth);disposers.push(()=>scoped.close());
 const futures=futuresRouter(env,auth);disposers.push(()=>futures.close());
 const bots=botRouter(env,auth);disposers.push(()=>bots.close());
 const picks=picksRouter(env,auth);disposers.push(()=>picks.close());
 const extension=express.Router();
 extension.use((_,res,next)=>{const s=res.locals.session;const b=config.bindings.find(b=>b.tenantId===s.tenantId&&b.memberId===s.userId);if(!b)return res.sendStatus(403);bindSessionAccounts(s,b.accounts);next();});
 extension.use('/futures',futures.router);extension.use('/continuous',bots.router);extension.use('/expert-picks',picks.router);
 // The continuous catalogue exposes the existing virtual broker/account registry.
 // Credential-backed fixture integrations are deliberately not mounted here.
 extension.use(scoped.router);
 const app=express();app.disable('x-powered-by');
 app.use((req,res,next)=>{res.set('Cache-Control','no-store');if(req.headers.host!==new URL(config.origin).host||req.headers.forwarded||req.headers['x-forwarded-for']||req.headers['x-forwarded-host'])return res.sendStatus(403);next();});
 app.get('/health',(_,res)=>res.json({status:'ready',execution:'synthetic PAPER only',live:false}));
 app.use('/api/v1',sessionRouter(config.origin,auth,streams,issuer,extension));
 app.use((_:unknown,_req:express.Request,res:express.Response,_next:express.NextFunction)=>res.status(503).json({code:'runtime_request_unavailable'}));
 const server=createServer(app);server.requestTimeout=30000;server.headersTimeout=10000;
 let closed:Promise<void>|undefined;
 const close=()=>closed??=(async()=>{streams.close();await new Promise<void>(r=>server.close(()=>r()));await Promise.all([auth.close(),scoped.close(),futures.close(),bots.close(),picks.close()]);})();
 try{await new Promise<void>((r,j)=>{server.once('error',j);server.listen(config.port,'127.0.0.1',r);});}catch(e){await close();throw diagnosticFor(e,"api");}
 return {origin:config.origin,close};
 }catch(error){await Promise.allSettled(disposers.map(f=>f()));throw error;}
}
export async function main(){let stage:"configuration"|"database"|"oidc"|"api"="configuration";try{
 const config=configuration(process.env);
 stage="database";await validateStorage(process.env,config.bindings);
 stage="oidc";
 if(!process.env.TA_ISSUER_MODULE&&!process.env.TA_OIDC_CLIENT_ID)throw new RuntimeDiagnosticError("CONFIGURATION_MISSING","Set TA_OIDC_CLIENT_ID to the exact owner-registered local client; setup:local prompts for it.");
 const issuer=process.env.TA_ISSUER_MODULE?(await import(pathToFileURL(resolve(process.env.TA_ISSUER_MODULE)).href)).default as VerifiedIssuer:await verifiedOidc(process.env,config.bindings);
 stage="api";const runtime=await startRuntime(process.env,issuer,true);
 for(const signal of ['SIGTERM','SIGINT'] as const)process.once(signal,()=>void runtime.close());
 console.info('{"event":"runtime_ready","live":false}');
 }catch(error){const diagnostic=diagnosticFor(error,stage);console.error('{"event":"runtime_start_rejected"}');process.stderr.write(JSON.stringify({code:diagnostic.code,action:diagnostic.action})+"\n");process.exitCode=1;}}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)void main();
