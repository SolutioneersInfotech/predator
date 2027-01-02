// Self-owned native disposable PG16 only. No production role/DDL, external
// identity provider, user credentials, broker access or order actions.
import assert from "node:assert/strict";
import {randomBytes,randomUUID,createHash} from "node:crypto";
import {mkdtempSync,realpathSync,readFileSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {spawnSync} from "node:child_process";
import {createServer} from "node:net";
import {Client} from "pg";
import {verifier} from "../../db/scripts/admin.mjs";
import {createStagedApiIdentityPorts,stagedApiIdentityRoles} from "../../src/runtime/stagedApiIdentity.ts";
import {createStagedApiDataPorts,stagedApiDataRoles,apiDataReadWrappers,apiDataWrapperOwner} from "../../src/runtime/stagedApiDataPorts.ts";
import {assembleStagedApiWithInstalledTickerFixture} from "../../src/runtime/stagedApiComposition.ts";
import {futuresRouter} from "../../src/derivatives/api/router.ts";
import {bindSessionAccounts,experiment,draftTerms} from "../../src/demo/profile.ts";
import {syntheticExperiment} from "../../src/backtest/synthetic.ts";
import {createBacktest} from "../../src/backtest/engine.ts";
import {configHash,strategy as paperStrategy,policy as paperPolicy} from "../../src/paper/config.ts";
import {hash} from "../../src/backtest/manifest.ts";
import express from "express";
import {request as httpRequest,createServer as httpServer} from "node:http";
import {once} from "node:events";
import WebSocket from "ws";
import {rehearseIndependentCombinedServices} from "./b29-combined-service-handover.mjs";
import {serveHostCompositionHandoff} from "./b29-host-composition-handoff.mjs";
const bin=realpathSync(process.argv[2]??"");assert.equal(process.argv.length,3);
const root=realpathSync(new URL("../../",import.meta.url)),tmp=realpathSync(mkdtempSync(join(tmpdir(),"b29-api-identity-"))),data=join(tmp,"data");
const pw=()=>randomBytes(32).toString("hex"),adminPassword=pw();
const shellEnv={PATH:process.env.PATH??"/usr/bin:/bin",HOME:tmp,LANG:"C",...(process.env.LD_LIBRARY_PATH?{LD_LIBRARY_PATH:process.env.LD_LIBRARY_PATH}:{})};
function execute(program,args,env=shellEnv){const r=spawnSync(program,args,{cwd:root,env,stdio:"ignore",timeout:120000});if(r.status!==0)throw Error("Disposable fixture subprocess failed: "+program.split("/").pop());}
const port=await new Promise((done,reject)=>{const s=createServer();s.once("error",reject);s.listen(0,"127.0.0.1",()=>{const n=s.address().port;s.close(()=>done(n));});});
const config={host:"127.0.0.1",port,user:"postgres",password:adminPassword,ssl:false};
const env={B03_HOST:"127.0.0.1",B03_PORT:String(port),TA_IDENTITY_STORE:"database",...Object.fromEntries([...Object.values(stagedApiIdentityRoles),...Object.values(stagedApiDataRoles)].map(s=>[s.key,pw()]))};
let paper,back,ports,dataPorts,composition,started=false;const clients=[];
const denied=(c,q)=>assert.rejects(c.query(q),{code:"42501"});
try{
 writeFileSync(join(tmp,"pw"),adminPassword+"\n",{mode:0o600});
 execute(join(bin,"initdb"),["-D",data,"--auth=scram-sha-256","--username=postgres","--pwfile="+join(tmp,"pw"),"--no-locale"]);
 execute(join(bin,"pg_ctl"),["-D",data,"-l",join(tmp,"server.log"),"-o",`-h 127.0.0.1 -p ${port} -c unix_socket_directories='' -c shared_buffers=16MB -c max_connections=48`,"-w","start"]);started=true;
 const check=new Client({...config,database:"postgres"});await check.connect();try{assert.equal((await check.query("show data_directory")).rows[0].data_directory,data);}finally{await check.end();}
 execute(process.execPath,["--input-type=module","-e",'import {bootstrap} from "./deploy/gcp/bootstrap.mjs"; await bootstrap(process.argv[1]);',join(tmp,"roles")],{...shellEnv,B03_HOST:"127.0.0.1",B03_PORT:String(port),B03_ADMIN_USER:"postgres",B03_ADMIN_PASSWORD:adminPassword,TA_BOOTSTRAP:"fresh-dedicated-pg16"});
 paper=new Client({...config,database:"ta_paper"});back=new Client({...config,database:"ta_backtest"});await paper.connect();await back.connect();
 for(const db of [paper,back])assert.equal((await db.query("show data_directory")).rows[0].data_directory,data);
 await assert.rejects(createStagedApiIdentityPorts(env),/unavailable/);
 await assert.rejects(createStagedApiIdentityPorts({...env,B04_PAPER_PASSWORD:pw()}),/configuration/);
 await assert.rejects(createStagedApiIdentityPorts({...env,TA_TESTNET_SECRET_KEY:pw()}),/configuration/);
 await assert.rejects(createStagedApiIdentityPorts({...env,TA_API_BACKTEST_IDENTITY_PASSWORD:env.TA_API_PAPER_IDENTITY_PASSWORD}),/configuration/);
 for(const s of Object.values(stagedApiIdentityRoles)){
   const db=s.database==="ta_paper"?paper:back;
   await db.query(`create role ${s.role} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(env[s.key])}';
   grant connect on database ${s.database} to ${s.role};grant usage on schema ta to ${s.role};grant execute on function ${s.functions.join(",")} to ${s.role}`);
   if(s.sessionTable)await db.query(`grant select,insert,update,delete on ta.web_session to ${s.role}`);
   const raw=new Client({...config,database:s.database,user:s.role,password:env[s.key]});await raw.connect();clients.push(raw);
   for(const q of ["select * from ta.runtime_binding","select * from ta.member","select * from ta.account","select * from ta.account_grant","select * from ta.workspace_broker",
    "update ta.runtime_binding set state='ready'","set role ta_paper_identity","set role ta_paper_operator","set role ta_paper_onboarding"])
    await denied(raw,q);
   if(!s.sessionTable&&s.database==="ta_paper")await denied(raw,"select * from ta.web_session");
   if(!s.role.endsWith("_onboarding"))await denied(raw,"select ta.onboard_identity('x','y',null,false)");
   if(s.database==="ta_paper")await denied(raw,"select * from ta_testnet.broker_account");
   const foreign=new Client({...config,database:s.database==="ta_paper"?"ta_backtest":"ta_paper",user:s.role,password:env[s.key]});
   try{await assert.rejects(foreign.connect(),{code:"42501"});}finally{await foreign.end().catch(()=>{});}
 }
 // Separate wrapper owner has only the reviewed mixed-job function grants.
 await paper.query(`create role ${apiDataWrapperOwner} nologin noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication;
 grant usage on schema ta to ${apiDataWrapperOwner};
 grant execute on function ${apiDataReadWrappers.map(w=>w.target).join(",")} to ${apiDataWrapperOwner};
 alter default privileges for role ${apiDataWrapperOwner} revoke execute on functions from public;
 grant create on schema ta to ${apiDataWrapperOwner}`);
 for(const w of apiDataReadWrappers)await paper.query(`create function ta.${w.name}(op text,p jsonb) returns jsonb language plpgsql volatile security definer set search_path=pg_catalog,pg_temp as $body$${w.body}$body$;
 revoke all on function ${w.signature} from public;alter function ${w.signature} owner to ${apiDataWrapperOwner}`);
 await paper.query(`revoke create on schema ta from ${apiDataWrapperOwner}`);
 for(const s of Object.values(stagedApiDataRoles)){
   const db=s.database==="ta_paper"?paper:back;
   await db.query(`create role ${s.role} login noinherit nosuperuser nobypassrls nocreatedb nocreaterole noreplication password '${verifier(env[s.key])}';
   grant connect on database ${s.database} to ${s.role};grant usage on schema ta to ${s.role};grant select on ${s.tables.map(t=>"ta."+t).join(",")} to ${s.role};grant execute on function ${s.functions.join(",")} to ${s.role}`);
   for(const t of s.columns)await db.query(`grant select(${t.columns.join(",")}) on ta.${t.table} to ${s.role}`);
   const raw=new Client({...config,database:s.database,user:s.role,password:env[s.key]});await raw.connect();clients.push(raw);
   if(s.tables.includes("fill")){assert.deepEqual((await raw.query("select * from ta.fill")).rows,[]);await denied(raw,"update ta.fill set lots=1");}else await denied(raw,"select * from ta.fill");
   for(const q of ["select * from ta.account","select * from ta.runtime_binding","select * from ta.workspace_broker","select ta.linear_apply('deposit',null,1,'{}')","select ta.continuous_control('claim',null,null,'{}')","select ta.b10_claim(null)","set role ta_paper_operator","set role ta_paper_identity","set role "+apiDataWrapperOwner])await denied(raw,q);
   if(s.database==="ta_paper")for(const q of ["select * from ta.web_session","select * from ta_testnet.broker_account","select ta.market_picks('claim','{}')","select ta.intelligence_job('claim','{}')","select ta.onchain_spot_eval_job('claim','{}')","select ta.strategy_lab_daily_job('claim','{}')","select ta.notice_project('[]')"])await denied(raw,q);
   if(s.role==="ta_paper_api_linear"){
     for(const [fn,op] of [["api_market_picks","claim"],["api_lab_pick_scan","commit"],["api_intelligence_job","claim"],["api_strategy_lab_daily_job","commit"],["api_onchain_spot_eval_job","claim"],["api_expert_picks","publish"]])await denied(raw,`select ta.${fn}('${op}','{}')`);
   }
 }
 const issuer="https://fixture.invalid";
 for(const db of [paper,back]){
   await db.query(readFileSync(join(root,"integration/seed.sql"),"utf8"));
   await db.query("insert into ta.onboarding_policy values($1,true,clock_timestamp()+interval '1 hour',10,'synthetic-paper-v1')",[issuer]);
 }
 ports=await createStagedApiIdentityPorts(env);dataPorts=await createStagedApiDataPorts(env);
 assert.equal(await dataPorts.verify(),true);
 const a=await ports.directory.enroll(issuer,randomUUID()),b=await ports.directory.enroll(issuer,randomUUID());
 await paper.query("insert into ta.workspace_permission_profile(id,permissions,enabled) values('fixture-data-profile',array['picks.read','research.read','research.run','strategy.read','notifications.manageOwn'],true)");
 await paper.query("insert into ta.workspace_permission_assignment values($1,$2,'fixture-data-profile')",[a.tenantId,a.memberId]);
 const issued=await ports.auth.issue(a.issuer,a.subject,a.tenantId);
 const actor=mode=>({tenantId:a.tenantId,memberId:a.memberId,accountId:a.accounts[mode]});
 const p=dataPorts.futures("PAPER"),r=dataPorts.futures("BACKTEST");
 for(const [store,mode] of [[p,"PAPER"],[r,"BACKTEST"]]){
   assert.deepEqual(await store.api(actor(mode),"list",null),[]);
   await assert.rejects(store.api({...actor(mode),tenantId:b.tenantId},"list",null),e=>["42501","P0002"].includes(e.code));
   await assert.rejects(store.apply(actor(mode),randomUUID(),1,{op:"deposit",payload:{amount:"1"}}),{code:"42501"});
   await assert.rejects(store.continuous(actor(mode),"claim",null,null),{code:"42501"});
 }
 assert.deepEqual(await p.dashboard(actor("PAPER"),"snapshot",null),[]);
 assert.ok(Array.isArray(await p.marketSettings(actor("PAPER"),"list")));
 const pick=await p.picks(actor("PAPER"),"list");assert.ok(Array.isArray(pick.items));
 await assert.rejects(p.marketPicks(actor("PAPER"),"claim"),{code:"42501"});
 await assert.rejects(p.labReplay(actor("PAPER"),"claim"),{code:"42501"});
 await assert.rejects(p.picks(actor("PAPER"),"publish",[]),{code:"42501"});
 await assert.rejects(p.projectNotices(actor("PAPER"),[]),{code:"42501"});
 const strategy=dataPorts.strategy(),intelligence=dataPorts.intelligence(),spot=dataPorts.spot();
 assert.ok(await strategy.read());assert.ok(await intelligence.read());assert.ok(await spot.read());
 assert.equal(strategy.claim,undefined);assert.equal(intelligence.commit,undefined);assert.equal(spot.claim,undefined);
 // Exact legacy demo PAPER user preview and read, no forward worker or
 // TESTNET operator. Confirm requires additional valid draft; not needed
 // for this fixture's bounded read/command role proof.
 const demoPaper=dataPorts.demo("PAPER"),demoBack=dataPorts.demo("BACKTEST"),replay=dataPorts.replay();
 const previewId=randomUUID(),draft={name:"synthetic staged preview",...draftTerms},fingerprint=hash(draft);
 const saved=await demoPaper.command(actor("PAPER"),"previewBot",previewId,fingerprint,draft);
 assert.equal(saved.command_id,previewId);assert.deepEqual(await demoPaper.command(actor("PAPER"),"previewBot",previewId,fingerprint,draft),saved);
 const confirmId=randomUUID(),confirm={previewId,draftHash:fingerprint,revision:String(saved.version),configHash,params:paperStrategy.params,policy:paperPolicy};
 assert.equal((await demoPaper.command(actor("PAPER"),"confirmBot",confirmId,hash(confirm),confirm)).resource_id,confirmId);
 await assert.rejects(demoBack.command(actor("BACKTEST"),"previewBot",previewId,fingerprint,draft),{code:"42501"});
 // Actual B11 scoped synthetic replay enrollment through the existing engine
 // fixture and existing replay gate; no provider network or real order.
 const fixture=await syntheticExperiment(),runId=randomUUID(),principal={...actor("BACKTEST"),accountId:runId};
 assert.equal(fixture.events.length,735);
 const engine=await createBacktest(replay,principal,runId,runId,fixture.manifest,fixture.events,demoBack.enrollment(a.accounts.BACKTEST,experiment,hash(experiment)));
 const header=await demoBack.read(principal,"run",runId);assert.equal(header.state,"queued");
 const holder=randomUUID(),epoch=await replay.claim(principal,runId,holder);assert.ok(epoch);
 const advanced=await engine.advance(holder,epoch);assert.equal(advanced.done,false);assert.equal(advanced.cursor,1);
 assert.equal((await demoBack.read(principal,"run",runId)).cursor,1);
 let completed;for(let cursor=1;cursor<=fixture.events.length;cursor++){completed=await engine.advance(holder,epoch);if(completed.done)break;}
 assert.equal(completed?.done,true);assert.equal(completed.result.status,"complete");assert.ok(completed.result.history.length>0);
 assert.equal((await demoBack.read(principal,"run",runId)).cursor,fixture.events.length);
 const replayRaw=clients.find(c=>c.user===stagedApiDataRoles.backtestReplay.role);
 const bind=async scope=>replayRaw.query("select set_config('ta.tenant_id',$1,false),set_config('ta.account_id',$2,false),set_config('ta.member_id',$3,false)",[scope.tenantId,scope.accountId,scope.memberId]);
 await bind(principal);assert.ok((await replayRaw.query("select * from ta.fill")).rows.length>0);
 await bind({...principal,memberId:b.memberId});assert.deepEqual((await replayRaw.query("select * from ta.fill")).rows,[]);
 await bind({...principal,tenantId:b.tenantId});assert.deepEqual((await replayRaw.query("select * from ta.fill")).rows,[]);
 await denied(replayRaw,"select tx_id from ta.posting");
 await denied(replayRaw,"update ta.fill set lots=1");
 await back.query("create policy fixture_drift on ta.fill for select to public using(true)");
 try{await assert.rejects(dataPorts.verify(),/unavailable/);}finally{await back.query("drop policy fixture_drift on ta.fill");}
 // Real route through injected store and dedicated token authority; original
 // runtime does not mount it. Authentication is a synthetic current session.
 const app=express();app.use(async(req,res,next)=>{const s=await ports.auth.readPassive(issued.token);bindSessionAccounts(s,a.accounts);res.locals.session=s;res.locals.token=issued.token;next();});
 const futures=futuresRouter(env,ports.auth,mode=>dataPorts.futures(mode));app.use(futures.router);
 const server=await new Promise(resolve=>{const s=app.listen(0,"127.0.0.1",()=>resolve(s));});
 try{for(const mode of ["PAPER","BACKTEST"]){const response=await fetch("http://127.0.0.1:"+server.address().port+"/"+mode+"/resources");assert.equal(response.status,200);assert.ok(Array.isArray((await response.json()).items));}}
 finally{await new Promise(resolve=>server.close(resolve));await futures.close();}
 // Live role drift and wrapper tamper refuse before any next call.
 const role=stagedApiDataRoles.paperLinear.role;
 for(const [add,remove] of [
   [`grant execute on function ta.market_picks(text,jsonb) to ${role}`,`revoke execute on function ta.market_picks(text,jsonb) from ${role}`],
   [`grant select on ta.account to ${role}`,`revoke select on ta.account from ${role}`],
   ["alter function ta.api_market_picks(text,jsonb) security invoker","alter function ta.api_market_picks(text,jsonb) security definer"]
 ]){await paper.query(add);try{await assert.rejects(p.api(actor("PAPER"),"list",null),/unavailable/);await assert.rejects(createStagedApiDataPorts(env),/unavailable/);}finally{await paper.query(remove);}}
 assert.equal(await dataPorts.verify(),true);
 await p.close();await p.close();await strategy.close();await intelligence.close();await spot.close();

 // Rehearse the composed staged API through actual session-cookie/origin/
 // CSRF middleware and every dedicated data lane. Kernel transport here is
 // explicitly mocked; real split-UID mTLS is a separate hosted rehearsal.
 await dataPorts.close();await ports.close();
 ports=await createStagedApiIdentityPorts(env);dataPorts=await createStagedApiDataPorts(env);
 let intelligenceNow=Math.floor(Date.now()/300000)*300000+5000;
 const intelligenceProduct={provider:"delta-india",environment:"india-testnet",symbol:"BTCUSD",market:"crypto",kind:"perpetual",
  instrumentKey:"a".repeat(64),revision:"b".repeat(64),underlying:"BTC",historyEligible:true};
 const intelligenceGrant={...intelligenceProduct,tenantId:a.tenantId,memberId:a.memberId,newsName:"Bitcoin",newsDisplay:true,aiProcessing:false,aiProviders:[],
  analysis:true,retention:true,display:true,expiresAt:intelligenceNow+3600000,frames:["5m","1m","15m"]};
 // The explicit fixture-only assembly below supplies synthetic rights and a
 // fake news key. The actual split profile still rejects these fields.
 const stagedEnv={...env,TA_ORIGIN:"https://tradeastra.solutioneers.in",TA_OIDC_ISSUER:"https://auth.solutioneers.in",TA_OIDC_CLIENT_ID:"fixture-web",TA_WORKSPACE_SECRET_KEY:pw(),
  TA_MARKET_PICKS:"1",TA_INTELLIGENCE_PICKS:"1",TA_ONCHAIN_SPOT_PICKS:"1",TA_SYNTHETIC_PICKS:"1",TA_STRATEGY_SIMULATION:"1",
  TA_INTELLIGENCE_GRANTS:JSON.stringify([intelligenceGrant]),NEWS_API_KEY:pw(),TA_NEWS_DISCOVERY_PROVIDER:"newsapi",TA_NEWS_ANALYSIS_PROVIDER:"none",TA_INTELLIGENCE_AI_PER_HOUR:"0"};
 const health={fresh:false,state:"disconnected",lastVerifiedAt:null,failures:0,retryAt:null};
 const calls=[],watchCalls=[],astraCalls=[];let astraStamp,astraEntered,astraRelease,holdAstra=false;let available=true,marker="a".repeat(64),peerBarrier,peerEntered,releaseHealthy;
 const noMutation=async()=>{throw Error("Unexpected fixture mutation");};
 const clientsMock={read:async r=>{
  if(r.operation==="watch-watermark"){watchCalls.push(r);return {ok:true,value:marker};}
  if(["watermark","account-proof","broker"].includes(r.operation)){
   astraCalls.push(r);
   const current=await ports.auth.readPassive(r.token);
   assert.equal(Object.hasOwn(r,"tenantId"),false);assert.equal(Object.hasOwn(r,"memberId"),false);
   if(!current||current.tenantId!==a.tenantId||current.userId!==a.memberId)return {ok:false,code:"forbidden"};
   if(r.operation==="watermark")return {ok:true,value:"d".repeat(64)};
   if(r.operation==="account-proof")return {ok:true,value:{generation:"1",stamp:astraStamp}};
   if(holdAstra){astraEntered();await new Promise(resolve=>astraRelease=resolve);}
   return {ok:true,value:{provider:"delta-india",environment:"india-testnet",mode:"TESTNET",state:"connected",enrolled:true,accountHint:"fixture-opaque-not-for-display",
    lastVerifiedAt:astraStamp,lastError:null,balances:[{asset:"USD",balance:"123.45",available:"4.33",blockedMargin:"0"}],positions:[],orders:[],fills:[],
    instruments:[{id:"17",symbol:"BTCUSD",kind:"perpetual_futures",tick:"0.5",lot:"0.001",settlementCurrency:"USD",markPrice:"40000",maxLeverage:"10"}],
    pnl:{unrealized:null,realized:null,currency:null}}};
  }
  calls.push(r);assert.equal(r.operation,"sync-health");return {ok:true,value:health};},
  command:noMutation,admission:noMutation,retirement:noMutation,refresh:noMutation,reveal:noMutation,enroll:noMutation,disconnect:noMutation};
 let apiOperational=false,pauseExchange=false,exchangeEntered,exchangeRelease,pauseMutation=false,mutationEntered,mutationRelease;
 const issuerMock={clientId:"fixture-web",authorizationEndpoint:"https://auth.solutioneers.in/authorize",exchange:async()=>{
   if(pauseExchange){exchangeEntered();await new Promise(resolve=>exchangeRelease=resolve);}
   return {issuer:a.issuer,subject:a.subject,tenantId:a.tenantId};
 }};
 const fixtureIdentity={...ports,auth:{...ports.auth,async withSession(...args){
   if(pauseMutation){mutationEntered();await new Promise(resolve=>mutationRelease=resolve);}
   return ports.auth.withSession(...args);
 }}};
 // Every provider request stays in this deterministic mock. No live
 // credentials, browser exchange, WebSocket, quote or order reaches a venue.
 const providerCalls=[],fixtureSecret=pw(),fixtureToken=pw(),fixtureAccount="U1";
 let marketEntered,marketRelease,holdMarket=false;
 let intelligenceEntered,intelligenceRelease,holdIntelligence=false,discoveryCount=0,historyCount=0,newsCount=0,sourceClosed=false;
 const intelligenceSource={
  async discover(){discoveryCount++;return [intelligenceProduct];},
  resolve(key,revision){assert.equal(key,intelligenceProduct.instrumentKey);assert.equal(revision,intelligenceProduct.revision);return intelligenceProduct;},
  async history(product,frame,start,end){
   historyCount++;assert.equal(product,intelligenceProduct);
   if(holdIntelligence){intelligenceEntered();await new Promise(resolve=>intelligenceRelease=resolve);}
   const step=frame==="5m"?300000:60000;assert.equal(end-start,80*step);
   return {missing:[],candles:Array.from({length:80},(_,i)=>{const opensAt=start+i*step,price=String(100+i);
    return {product,resolution:frame,opensAt,closesAt:opensAt+step,availableAt:intelligenceNow,basis:"traded",finality:"closed_at_retrieval",open:price,low:price,high:price,close:price};})};
  },close(){sourceClosed=true;}
 };
 const providerMock=async(input,init)=>{
  const url=new URL(input),method=init?.method??"GET";providerCalls.push([url.origin,url.pathname,method]);
  assert.equal(init?.redirect,"error");
  if(url.hostname==="newsapi.org"){
   assert.equal(method,"GET");newsCount++;
   return Response.json({status:"ok",articles:[{title:"Bitcoin market update",source:{name:"Fixture publisher"},description:"Bitcoin prices advanced.",url:"https://publisher.invalid/story",publishedAt:new Date(intelligenceNow-60000).toISOString()}]});
  }
  if(url.origin==="https://api.upstox.com"){
   if(url.pathname==="/v2/login/authorization/token"){
    assert.equal(method,"POST");assert.equal(init.body.get("client_secret"),fixtureSecret);
    return Response.json({user_id:fixtureAccount,access_token:fixtureToken});
   }
   assert.equal(method,"GET");assert.equal(init.headers.Authorization,"Bearer "+fixtureToken);
   if(url.pathname==="/v2/user/profile")return Response.json({status:"success",data:{broker:"UPSTOX",user_id:fixtureAccount,is_active:true}});
   if(url.pathname==="/v2/instruments/search")return Response.json({status:"success",data:[{instrument_key:"NSE_EQ|INE002A01018",exchange:"NSE",segment:"NSE_EQ",isin:"INE002A01018",trading_symbol:"RELIANCE",instrument_type:"EQ",tick_size:"5",lot_size:"1"}],meta_data:{page:{page_number:1,total_pages:1}}});
  }
  if(url.origin==="https://cdn-ind.testnet.deltaex.org"){
   assert.equal(method,"GET");assert.equal(init.headers,undefined);
   if(url.pathname==="/v2/tickers")return Response.json({success:true,result:[{symbol:"BTCUSD",contract_type:"perpetual_futures",underlying_asset_symbol:"BTC",close:"100",timestamp:String((Date.now()-1000)*1000)}]});
   if(url.pathname==="/v2/history/candles"){
    if(holdMarket){marketEntered();await new Promise(resolve=>marketRelease=resolve);}
    return Response.json({success:true,result:[{time:Number(url.searchParams.get("start")),open:"100",high:"102",low:"99",close:"101",volume:"1"}]});
   }
  }
  throw Error("Unexpected fixture provider request");
 };
 // Pause only the fixture wrapper AFTER the actual dedicated PG projection.
 // This isolates the real revocation/read race without changing any database
 // grants, requests, or production code paths.
 let holdPortfolio=false,portfolioEntered,portfolioRelease;
 const fixtureData={...dataPorts,demo:mode=>{
  const store=dataPorts.demo(mode);
  if(mode!=="PAPER")return store;
  return {...store,read:async(...args)=>{
   const result=await store.read(...args);
   if(holdPortfolio&&args[1]==="paper"){
    portfolioEntered();await new Promise(resolve=>portfolioRelease=resolve);
   }
   return result;
  }};
 }};
 let tickerClosed=false;const tickerWatches=[];
 const tickerFixture={watch(symbols){assert.ok(symbols.length<=32&&symbols.every(s=>s==="BTCUSD"));tickerWatches.push([...symbols]);},
  latest(symbol){assert.equal(symbol,"BTCUSD");const at=Date.now();return {symbol,price:"101",at,sourceMicros:String(at*1000)};},
  status:()=>({connection:"connected",subscriptions:1,fresh:1}),close(){tickerClosed=true;}};
 composition=await assembleStagedApiWithInstalledTickerFixture(stagedEnv,fixtureIdentity,fixtureData,clientsMock,issuerMock,async()=>{if(peerBarrier){peerEntered?.();await peerBarrier;}if(!available)throw Error("fixture unavailable");},providerMock,tickerFixture,intelligenceSource,()=>intelligenceNow,()=>apiOperational);
 let composedServer=await new Promise(resolve=>{const s=composition.app.listen(0,"127.0.0.1",()=>resolve(s));});
 try{
  let base="http://127.0.0.1:"+composedServer.address().port;
  const ingress={Host:"tradeastra.solutioneers.in","X-Forwarded-Proto":"https"};
  // Node Fetch intentionally rewrites Host; use raw loopback HTTP to exercise
  // the exact HTTPS reverse-proxy ingress contract without changing it.
  const local=(path,options={})=>new Promise((resolve,reject)=>{
   const req=httpRequest(base+path,{method:options.method??"GET",headers:{...options.headers,...(options.body?{"Content-Length":Buffer.byteLength(options.body)}:{})}},res=>{
    const chunks=[];res.on("data",buf=>chunks.push(buf));res.once("end",()=>resolve(new Response(chunks.length?Buffer.concat(chunks):null,{status:res.statusCode,headers:res.headers})));
   });req.once("error",reject);req.end(options.body);
  });
  const anonymous=async path=>local(path,{headers:ingress});
  const cookie={...ingress,Cookie:"__Host-ta_session="+issued.token};
  const get=async(path,headers={})=>local(path,{headers:{...cookie,...headers}});
  const post=async(path,body,headers={})=>local(path,{method:"POST",headers:{...cookie,Origin:stagedEnv.TA_ORIGIN,"Content-Type":"application/json",...headers},body:JSON.stringify(body)});
  assert.equal((await local("/health")).status,403);
  assert.equal((await anonymous("/api/v1/session")).status,401);
  const readyResponse=await anonymous("/health");assert.equal(readyResponse.status,200);
  assert.deepEqual(await readyResponse.json(),{status:"ready",scope:"staged_api_fixture",databaseRoles:"verified",privateTransport:"fixture_unverified",live:false,productionActivated:false,executionHealth:"unverified"});
  assert.equal((await anonymous("/api/v1/auth/login")).status,503);
  assert.equal((await get("/api/v1/session")).status,503);
  const unavailableMutation=await post("/api/v1/profile",{displayName:"must not write"});assert.equal(unavailableMutation.status,503);
  apiOperational=true;
  const interruptedLogin=await anonymous("/api/v1/auth/login");assert.equal(interruptedLogin.status,303);
  const interruptedCookie=interruptedLogin.headers.get("set-cookie").split(";")[0],interruptedState=new URL(interruptedLogin.headers.get("location")).searchParams.get("state");
  pauseExchange=true;const enteredExchange=new Promise(resolve=>exchangeEntered=resolve);
  const interrupted=local("/api/v1/auth/callback?code=synthetic&state="+encodeURIComponent(interruptedState),{headers:{...ingress,Cookie:interruptedCookie}});
  await enteredExchange;apiOperational=false;exchangeRelease();pauseExchange=false;
  const heldLogin=await interrupted;assert.equal(heldLogin.status,503);assert.equal(heldLogin.headers.get("location"),null);assert.equal(heldLogin.headers.get("set-cookie"),null);
  apiOperational=true;
  // Existing one-use login/callback is exercised without external issuer.
  const login=await anonymous("/api/v1/auth/login");assert.equal(login.status,303);
  const loginCookie=login.headers.get("set-cookie").split(";")[0];
  const state=new URL(login.headers.get("location")).searchParams.get("state");assert.ok(state);
  const callbackPath="/api/v1/auth/callback?code=synthetic&state="+encodeURIComponent(state);
  const callback=await local(callbackPath,{headers:{...ingress,Cookie:loginCookie}});
  assert.equal(callback.status,303);
  const sessionCookie=callback.headers.get("set-cookie").match(/__Host-ta_session=[A-Za-z0-9_-]+/)?.[0];assert.ok(sessionCookie);
  const newSession=await local("/api/v1/session",{headers:{...ingress,Cookie:sessionCookie}});assert.equal(newSession.status,200);
  assert.equal((await newSession.json()).userId,a.memberId);
  assert.equal((await local(callbackPath,{headers:{...ingress,Cookie:loginCookie}})).status,400);
  const sessionResponse=await get("/api/v1/session");assert.equal(sessionResponse.status,200);
  const session=await sessionResponse.json(),csrf={"X-CSRF-Token":session.csrfToken};
  assert.equal(session.userId,a.memberId);assert.equal(session.tenantId,a.tenantId);assert.ok(session.permissions.includes("picks.read"));
  const profile=await get("/api/v1/profile");assert.equal(profile.status,200);
  assert.equal((await post("/api/v1/profile",{displayName:"Synthetic scoped API"})).status,403);
  assert.equal((await post("/api/v1/profile",{displayName:"Synthetic scoped API"},csrf)).status,200);
  assert.equal((await (await get("/api/v1/profile")).json()).displayName,"Synthetic scoped API");
  pauseMutation=true;const enteredMutation=new Promise(resolve=>mutationEntered=resolve);
  const interruptedMutation=post("/api/v1/profile",{displayName:"must not persist after withdrawal"},csrf);
  await enteredMutation;apiOperational=false;mutationRelease();pauseMutation=false;
  const heldMutation=await interruptedMutation;assert.equal(heldMutation.status,503);assert.equal((await heldMutation.json()).retryable,true);
  apiOperational=true;assert.equal((await (await get("/api/v1/profile")).json()).displayName,"Synthetic scoped API");
  for(const mode of ["PAPER","BACKTEST"]){
   const response=await get("/api/v1/futures/"+mode+"/resources");assert.equal(response.status,200);assert.ok(Array.isArray((await response.json()).items));
  }
  for(const path of ["/api/v1/strategy-backtests","/api/v1/expert-picks/intelligence","/api/v1/expert-picks/intelligence/spot"]){
   const response=await get(path,csrf);assert.equal(response.status,200,path);
   assert.equal(response.headers.get("cache-control")?.includes("no-store"),true);
  }
  const portfolioPath="/api/v1/modes/PAPER/accounts/"+a.accounts.PAPER+"/portfolio";
  const portfolioResponse=await get(portfolioPath);assert.equal(portfolioResponse.status,200);
  const portfolio=await portfolioResponse.json();
  assert.deepEqual(portfolio.scope,{tenantId:a.tenantId,accountId:a.accounts.PAPER,mode:"PAPER"});
  assert.ok(Array.isArray(portfolio.balances));
  assert.equal(portfolioResponse.headers.get("cache-control"),"no-store");
  assert.equal((await anonymous(portfolioPath)).status,401);
  assert.equal((await get(portfolioPath.replace(a.accounts.PAPER,b.accounts.PAPER))).status,404);
  const separate=await ports.auth.issue(a.issuer,a.subject,a.tenantId);
  const pendingPortfolioEntered=new Promise(resolve=>portfolioEntered=resolve);holdPortfolio=true;
  const pendingPortfolio=get(portfolioPath,{Cookie:"__Host-ta_session="+separate.token});
  await Promise.race([pendingPortfolioEntered,new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error("portfolio checkpoint unavailable")),5000);t.unref();})]);
  await ports.auth.revoke(separate.token,separate.session.csrfToken);
  portfolioRelease();holdPortfolio=false;
  const revokedPortfolio=await pendingPortfolio;assert.equal(revokedPortfolio.status,403);
  assert.equal(Object.hasOwn(await revokedPortfolio.json(),"balances"),false);
  // Neither production nor stage currently has a RiskStreamSource for
  // risk.decision snapshots. Do not infer a snapshot from the watch digest.
  assert.equal(providerCalls.length,0);assert.equal(calls.length,0);
  // Actual session/origin/CSRF HTTP and dedicated PAPER read path, plus
  // fixed private TESTNET read mock. No provider is eligible in this stage.
  const ask="/api/v1/copilot/ask",paperQuestion={mode:"paper",accountId:a.accounts.PAPER,provider:"synthetic-primary",question:"Show my bots"};
  assert.equal((await post(ask,paperQuestion)).status,403);
  assert.equal((await post(ask,{...paperQuestion,accountId:b.accounts.PAPER},csrf)).status,403);
  assert.equal((await post(ask,{...paperQuestion,tenantId:b.tenantId},csrf)).status,422);
  const paperAnswer=await post(ask,paperQuestion,csrf);assert.equal(paperAnswer.status,200);
  const paperBody=await paperAnswer.json();assert.equal(paperBody.source,"paper");assert.match(paperBody.summary,/Synthetic PAPER/);
  const forbidden=await post(ask,{mode:"testnet",question:"cancel all orders"},csrf);
  assert.equal(forbidden.status,200);assert.equal((await forbidden.json()).topic,"blocked");
  const noModel=await post(ask,{mode:"testnet",question:"cash tied",useAI:true},csrf);
  assert.equal(noModel.status,200);assert.equal((await noModel.json()).routing,"unavailable");
  const technical=await post(ask,{mode:"testnet",question:"Analyse BTCUSD weekly",research:true},csrf);
  assert.equal(technical.status,200);assert.equal((await technical.json()).rows.length,0);
  assert.equal(astraCalls.length,0);assert.equal(providerCalls.length,0);
  astraStamp=new Date().toISOString();
  const margin={mode:"testnet",question:"How much margin is blocked?"};
  const answer=await post(ask,margin,csrf);assert.equal(answer.status,200);
  const detail=await answer.json();assert.equal(detail.source,"testnet");assert.equal(detail.routing,"local");assert.equal(detail.observedAt,astraStamp);
  assert.equal(detail.rows.length,1);assert.match(detail.rows[0].value,/123.45/);
  assert.ok(!JSON.stringify(detail).includes("fixture-opaque-not-for-display"));
  assert.equal(answer.headers.get("cache-control"),"private, no-store");
  assert.deepEqual(astraCalls.map(r=>r.operation),["watermark","account-proof","broker","account-proof","watermark"]);
  assert.ok(astraCalls.every(r=>r.token===issued.token&&r.sessionRevision===session.sessionRevision));
  const foreignAstra=await ports.auth.issue(b.issuer,b.subject,b.tenantId);
  const otherAstra=await post(ask,margin,{Cookie:"__Host-ta_session="+foreignAstra.token,"X-CSRF-Token":foreignAstra.session.csrfToken});
  assert.ok([401,403].includes(otherAstra.status));assert.equal(Object.hasOwn(await otherAstra.json(),"rows"),false);
  const revokeAstra=await ports.auth.issue(a.issuer,a.subject,a.tenantId);
  const pendingAstraEntered=new Promise(resolve=>astraEntered=resolve);holdAstra=true;astraStamp=new Date().toISOString();
  const pendingAstra=post(ask,margin,{Cookie:"__Host-ta_session="+revokeAstra.token,"X-CSRF-Token":revokeAstra.session.csrfToken});
  await Promise.race([pendingAstraEntered,new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error("Astra checkpoint unavailable")),5000);t.unref();})]);
  await ports.auth.revoke(revokeAstra.token,revokeAstra.session.csrfToken);
  astraRelease();holdAstra=false;
  const revokedAstra=await pendingAstra;assert.ok([401,403].includes(revokedAstra.status));
  assert.equal(Object.hasOwn(await revokedAstra.json(),"rows"),false);
  assert.equal(providerCalls.length,0);assert.equal(calls.length,0);
  const access=await get("/api/v1/workspace-access");assert.equal(access.status,200);assert.equal((await access.json()).protectedStorage,true);
  assert.equal((await post("/api/v1/demo/paper/"+b.accounts.PAPER+"/advance",{},csrf)).status,404);
  assert.equal((await post("/api/v1/demo/paper/"+a.accounts.PAPER+"/advance",{},csrf)).status,503);
  const vault="/api/v1/workspace-access",brokers="/api/v1/broker-connections";
  const save={action:"save",previous:null,environment:"upstox-read",accountId:fixtureAccount,expires:Date.now()+3600000,consent:true,clientId:"fixture-app",secret:fixtureSecret};
  assert.equal((await anonymous(vault)).status,401);
  assert.equal((await post(vault,save)).status,403);
  assert.equal((await post(vault,{...save,environment:"india-production"},csrf)).status,403);
  assert.equal((await post(vault,save,csrf)).status,200);
  assert.equal((await post(vault,save,csrf)).status,409);
  const saved=(await (await get(vault)).json()).saved;
  assert.equal(saved.length,1);assert.equal(saved[0].environment,"upstox-read");
  const record=(await paper.query("select sealed,fingerprint,tenant_id,member_id from ta.workspace_broker where tenant_id=$1 and member_id=$2",[a.tenantId,a.memberId])).rows[0];
  assert.equal(record.tenant_id,a.tenantId);assert.equal(record.member_id,a.memberId);
  assert.ok(!record.sealed.includes(fixtureSecret)&&!record.fingerprint.includes(fixtureSecret));
  const bSession=await ports.auth.issue(b.issuer,b.subject,b.tenantId),other={Cookie:"__Host-ta_session="+bSession.token};
  assert.deepEqual((await (await get(vault,other)).json()).saved,[]);
  assert.equal((await post(vault,{action:"forget",environment:"upstox-read",previous:saved[0].revision},{...other,"X-CSRF-Token":bSession.session.csrfToken})).status,409);
  const directory=await (await get(brokers)).json();
  assert.ok(directory.items.every(i=>i.execution===false));
  assert.ok(!directory.items.some(i=>["india-production","groww-read","breeze-read"].includes(i.environment)));
  assert.ok(!JSON.stringify(directory).includes(fixtureSecret));assert.equal(providerCalls.length,0);
  assert.equal((await get(brokers+"/upstox/read?resource=search&query=RELIANCE")).status,403);
  const connect=await post(brokers+"/upstox/connect",{environment:"upstox-read"},csrf);
  assert.equal(connect.status,200);const authorize=new URL((await connect.json()).authorizationUrl);
  assert.equal(authorize.origin,"https://api.upstox.com");assert.equal(providerCalls.length,0);
  const brokerCallback=brokers+"/upstox/callback?code=fixture&state="+encodeURIComponent(authorize.searchParams.get("state"));
  assert.equal((await get(brokerCallback,other)).status,403);assert.equal(providerCalls.length,0);
  assert.equal((await get(brokerCallback)).status,303);assert.equal((await get(brokerCallback)).status,403);
  const path=brokers+"/upstox/read?resource=search&query=RELIANCE";
  const observation=await get(path);assert.equal(observation.status,200);
  assert.ok(!JSON.stringify(await observation.json()).includes(fixtureToken));
  assert.equal((await get(path,other)).status,403);
  assert.equal((await post(brokers+"/upstox/disconnect",{environment:"upstox-read"},csrf)).status,204);
  assert.equal((await get(path)).status,403);
  assert.equal((await post(vault,{action:"forget",environment:"upstox-read",previous:saved[0].revision},csrf)).status,200);
  assert.deepEqual((await (await get(vault)).json()).saved,[]);
  assert.equal((await paper.query("select count(*)::int as n from ta.workspace_broker where tenant_id=$1 and member_id=$2",[a.tenantId,a.memberId])).rows[0].n,0);
  assert.equal((await anonymous("/api/v1/market")).status,401);
  const market=await get("/api/v1/market?classification=v1");assert.equal(market.status,200);
  assert.equal((await market.json()).quotes[0].symbol,"BTCUSD");
  assert.equal((await get("/api/v1/market/intelligence")).status,422);
  const intelligencePath="/api/v1/market/intelligence?provider=delta-india&environment=india-testnet&symbol=BTCUSD&frame=5m&availability=v2";
  assert.equal((await anonymous(intelligencePath)).status,401);
  assert.equal((await get(intelligencePath,other)).status,403);
  assert.equal(discoveryCount+historyCount+newsCount,0);
  // Revoke another member while an authorized public market request waits.
  // No session DB transaction is retained during provider I/O; final fence
  // denies disclosure even though the bounded provider mock returned.
  let enterMarket;const marketWaiting=new Promise(resolve=>enterMarket=resolve);marketEntered=enterMarket;holdMarket=true;
  const pendingMarket=get("/api/v1/market?symbol=BTCUSD&frame=5m",other);
  await Promise.race([marketWaiting,new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error("market checkpoint unavailable")),5000);t.unref();})]);
  await ports.auth.revoke(bSession.token,bSession.session.csrfToken);marketRelease();
  assert.equal((await pendingMarket).status,403);holdMarket=false;
  assert.deepEqual(providerCalls.slice(0,3).map(x=>x.slice(1)),[["/v2/login/authorization/token","POST"],["/v2/user/profile","GET"],["/v2/instruments/search","GET"]]);
  const marketCalls=providerCalls.slice(3);
  assert.ok(marketCalls.every(x=>x[0]==="https://cdn-ind.testnet.deltaex.org"&&x[2]==="GET"));
  assert.equal(marketCalls.filter(x=>x[1]==="/v2/history/candles").length,1);
  assert.ok(marketCalls.filter(x=>x[1]==="/v2/tickers").length>=1&&marketCalls.filter(x=>x[1]==="/v2/tickers").length<=2);
  // Qualified synthetic technical and publisher evidence use the real
  // current dedicated session role, with no AI budget and no venue request.
  const intelligence=await get(intelligencePath);assert.equal(intelligence.status,200);
  const evidence=await intelligence.json();assert.equal(evidence.technicalState,"fresh");assert.equal(evidence.news.items[0].url,"https://publisher.invalid/story");
  assert.equal(newsCount,1);assert.equal(historyCount,1);
  assert.ok(!JSON.stringify(evidence).includes(stagedEnv.NEWS_API_KEY));
  // Installed Ask Astra reuses exact existing technical-only entitlement
  // path. No Gemini/news request, no model inference, no private IPC.
  const beforeChartNews=newsCount,beforeChartProvider=providerCalls.length,beforeChartIpc=astraCalls.length;
  const chart=await post(ask,{mode:"testnet",question:"Analyse BTCUSD on 5m",research:true},csrf);assert.equal(chart.status,200);
  const chartBody=await chart.json();assert.equal(chartBody.source,"testnet");assert.equal(chartBody.routing,"local");
  assert.equal(chartBody.rows.length,1);assert.match(chartBody.rows[0].label,/BTCUSD · 5m/);assert.match(chartBody.summary,/past price action, not a forecast/);
  assert.equal(newsCount,beforeChartNews);assert.equal(providerCalls.length,beforeChartProvider);assert.equal(astraCalls.length,beforeChartIpc);
  const chartForeign=await ports.auth.issue(b.issuer,b.subject,b.tenantId);
  const counts=[discoveryCount,historyCount,newsCount,providerCalls.length,astraCalls.length];
  const foreignChart=await post(ask,{mode:"testnet",question:"Analyse BTCUSD on 5m",research:true},{Cookie:"__Host-ta_session="+chartForeign.token,"X-CSRF-Token":chartForeign.session.csrfToken});
  assert.ok([401,403].includes(foreignChart.status));assert.equal(Object.hasOwn(await foreignChart.json(),"rows"),false);
  assert.deepEqual([discoveryCount,historyCount,newsCount,providerCalls.length,astraCalls.length],counts);
  const revokeChart=await ports.auth.issue(a.issuer,a.subject,a.tenantId);
  let enterChart;const waitingChart=new Promise(resolve=>enterChart=resolve);intelligenceEntered=enterChart;holdIntelligence=true;
  const pendingChart=post(ask,{mode:"testnet",question:"Analyse BTCUSD on 1m",research:true},{Cookie:"__Host-ta_session="+revokeChart.token,"X-CSRF-Token":revokeChart.session.csrfToken});
  await Promise.race([waitingChart,new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error("technical Astra checkpoint unavailable")),5000);t.unref();})]);
  await ports.auth.revoke(revokeChart.token,revokeChart.session.csrfToken);intelligenceRelease();holdIntelligence=false;
  const deniedChart=await pendingChart;assert.ok([401,403].includes(deniedChart.status));assert.equal(Object.hasOwn(await deniedChart.json(),"rows"),false);
  assert.equal(newsCount,beforeChartNews);assert.equal(historyCount,2);
  const oldIntelligenceNow=intelligenceNow;intelligenceNow=oldIntelligenceNow+3600001;
  try{
   const expired=await post(ask,{mode:"testnet",question:"Analyse BTCUSD on 5m",research:true},csrf);
   assert.equal(expired.status,403);assert.equal(Object.hasOwn(await expired.json(),"rows"),false);assert.equal(historyCount,2);assert.equal(newsCount,beforeChartNews);
  }finally{intelligenceNow=oldIntelligenceNow;}
  console.log("PASS installed Astra existing technical-only entitlement, no news/model/private IPC, foreign/revocation/expiry withholding");

  const otherSession=await ports.auth.issue(a.issuer,a.subject,a.tenantId);
  let enterIntelligence;const intelligenceWaiting=new Promise(resolve=>enterIntelligence=resolve);intelligenceEntered=enterIntelligence;holdIntelligence=true;
  const pendingIntelligence=get(intelligencePath.replace("frame=5m","frame=15m"),{Cookie:"__Host-ta_session="+otherSession.token});
  await Promise.race([intelligenceWaiting,new Promise((_,reject)=>{const t=setTimeout(()=>reject(Error("intelligence checkpoint unavailable")),5000);t.unref();})]);
  await ports.auth.revoke(otherSession.token,otherSession.session.csrfToken);intelligenceRelease();
  assert.equal((await pendingIntelligence).status,403);holdIntelligence=false;
  assert.equal(newsCount,1);assert.equal(historyCount,3);
  assert.equal((await post("/api/v1/ws-tickets",{},csrf)).status,503);
  const monitoring=await get("/api/v1/testnet/sync-health");
  assert.equal(monitoring.status,200);assert.deepEqual(await monitoring.json(),health);
  assert.equal(calls.length,1);assert.equal(calls[0].token,issued.token);assert.equal(calls[0].sessionRevision,session.sessionRevision);
  assert.equal(Object.hasOwn(calls[0],"tenantId"),false);assert.equal(Object.hasOwn(calls[0],"memberId"),false);
  assert.equal((await get("/api/v1/testnet/sync-health",{Origin:"https://other.invalid"})).status,403);
  assert.equal((await post("/api/v1/testnet/broker/refresh",{})).status,403);assert.equal(calls.length,1);
  // The existing server is already listening, and therefore cannot be
  // promoted to a staged socket owner. Attach only before listen.
  assert.throws(()=>composition.attach(composedServer),/Staged API unavailable/);
  await new Promise(resolve=>composedServer.close(resolve));
  composedServer=httpServer(composition.app);composition.attach(composedServer);
  assert.throws(()=>composition.attach(composedServer),/Staged API unavailable/);
  composedServer.listen(0,"127.0.0.1");await once(composedServer,"listening");
  base="http://127.0.0.1:"+composedServer.address().port;
  const unsupportedSnapshot=await post("/api/v1/snapshots",{subscription:{topic:"risk.decision",scope:{tenantId:a.tenantId,accountId:a.accounts.PAPER,mode:"PAPER"}}},csrf);
  assert.equal(unsupportedSnapshot.status,403);const rejectedSnapshot=await unsupportedSnapshot.json();assert.equal(rejectedSnapshot.code,"request_rejected");assert.equal(rejectedSnapshot.status,403);assert.equal(Object.hasOwn(rejectedSnapshot,"snapshotId"),false);
  const missingSnapshot=await get("/api/v1/snapshots/"+randomUUID());assert.equal(missingSnapshot.status,410);const expiredSnapshot=await missingSnapshot.json();assert.equal(expiredSnapshot.code,"request_rejected");assert.equal(expiredSnapshot.status,410);assert.equal(Object.hasOwn(expiredSnapshot,"items"),false);
  const nextTicket=async()=>{const response=await post("/api/v1/ws-tickets",{},csrf);assert.equal(response.status,200);return (await response.json()).ticket;};
  const boundedOnce=(target,event)=>once(target,event,{signal:AbortSignal.timeout(8000)});
  const wsOpen=async ticket=>{
   const ws=new WebSocket(base.replace("http:","ws:")+"/ws/v1","tradeastra.v1",{origin:stagedEnv.TA_ORIGIN,headers:{...cookie,"Sec-Fetch-Site":"same-origin"}});
   await boundedOnce(ws,"open");const msg=boundedOnce(ws,"message");ws.send(JSON.stringify({type:"authenticate",ticket}));return {ws,msg};
  };
  const beforeActive=await wsOpen(await nextTicket());assert.equal(JSON.parse(String((await beforeActive.msg)[0])).type,"authenticated");
  const operationalClosed=boundedOnce(beforeActive.ws,"close");apiOperational=false;
  assert.equal((await operationalClosed)[0],1013);assert.equal((await post("/api/v1/ws-tickets",{},csrf)).status,503);
  apiOperational=true;
  const ticket=await nextTicket(),{ws,msg}=await wsOpen(ticket);
  assert.equal(JSON.parse(String((await msg)[0])).type,"authenticated");
  const watch={type:"watch.v1",requestId:randomUUID(),scope:{tenantId:a.tenantId,accountId:a.accounts.PAPER,mode:"PAPER"},topic:"testnet.changed"};
  const first=boundedOnce(ws,"message");ws.send(JSON.stringify(watch));
  const firstFrame=JSON.parse(String((await first)[0]));assert.equal(firstFrame.type,"snapshot.v1");assert.equal(firstFrame.sequence,1);assert.equal(firstFrame.data,marker);
  assert.equal(watchCalls[0].operation,"watch-watermark");assert.equal(watchCalls[0].paperAccountId,a.accounts.PAPER);
  assert.equal(watchCalls[0].token,issued.token);assert.equal(watchCalls[0].sessionRevision,session.sessionRevision);assert.equal(watchCalls[0].csrf,null);
  assert.equal(Object.hasOwn(watchCalls[0],"tenantId"),false);assert.equal(Object.hasOwn(watchCalls[0],"memberId"),false);
  assert.ok(!JSON.stringify(firstFrame).includes(issued.token));
  // Deterministically hold a successful health check across a poll. An
  // ordinary verification pause must not falsely revoke the current socket.
  peerBarrier=new Promise(resolve=>{releaseHealthy=resolve;});
  const entered=new Promise(resolve=>{peerEntered=resolve;});const recheck=anonymous("/health");await entered;
  await new Promise(resolve=>setTimeout(resolve,1200));assert.equal(ws.readyState,WebSocket.OPEN);
  releaseHealthy();assert.equal((await recheck).status,200);releaseHealthy=undefined;peerBarrier=undefined;peerEntered=undefined;
  marker="b".repeat(64);const update=boundedOnce(ws,"message");const secondFrame=JSON.parse(String((await update)[0]));assert.equal(secondFrame.type,"update.v1");assert.equal(secondFrame.sequence,2);assert.equal(secondFrame.data,marker);
  // Reused ticket never identifies a second socket. A valid fresh ticket with
  // a foreign PAPER anchor must be rejected before any watermark operation.
  const replaySocket=new WebSocket(base.replace("http:","ws:")+"/ws/v1","tradeastra.v1",{origin:stagedEnv.TA_ORIGIN,headers:{...cookie,"Sec-Fetch-Site":"same-origin"}});
  await boundedOnce(replaySocket,"open");const replayClosed=boundedOnce(replaySocket,"close");replaySocket.send(JSON.stringify({type:"authenticate",ticket}));await replayClosed;
  const foreignStream=await wsOpen(await nextTicket());await foreignStream.msg;
  const foreignClosed=boundedOnce(foreignStream.ws,"close");foreignStream.ws.send(JSON.stringify({...watch,scope:{...watch.scope,accountId:b.accounts.PAPER}}));await foreignClosed;
  assert.ok(watchCalls.every(r=>r.paperAccountId===a.accounts.PAPER));
  // Exact existing display-only public market ticker selection, own scoped
  // authenticated PAPER session and bounded symbols. All quote/WS sources
  // in this fixture are synthetic mocks; no real Delta connection.
  const tickerSocket=await wsOpen(await nextTicket());await tickerSocket.msg;
  const tickerWatch={...watch,requestId:randomUUID(),topic:"market.tickers",symbols:["BTCUSD"]};
  const tickerFirst=boundedOnce(tickerSocket.ws,"message");tickerSocket.ws.send(JSON.stringify(tickerWatch));
  const tickerFrame=JSON.parse(String((await tickerFirst)[0]));
  assert.equal(tickerFrame.type,"snapshot.v1");assert.equal(tickerFrame.topic,"market.tickers");
  assert.equal(tickerFrame.data.source,"DELTA_INDIA_TESTNET");assert.equal(tickerFrame.data.displayOnly,true);
  assert.deepEqual(tickerFrame.scope,tickerWatch.scope);assert.equal(tickerFrame.data.quotes.length,1);
  assert.equal(tickerFrame.data.quotes[0].symbol,"BTCUSD");assert.equal(tickerFrame.data.quotes[0].price,"101");
  assert.equal(tickerFrame.data.quotes[0].transport,"websocket");assert.equal(tickerFrame.data.quotes[0].fresh,true);
  assert.ok(tickerWatches.some(rows=>rows.includes("BTCUSD")));
  const tickerWrong=await wsOpen(await nextTicket());await tickerWrong.msg;
  const tickerWrongClosed=boundedOnce(tickerWrong.ws,"close");tickerWrong.ws.send(JSON.stringify({...tickerWatch,requestId:randomUUID(),scope:{...tickerWatch.scope,accountId:b.accounts.PAPER}}));await tickerWrongClosed;
  const unknownTicker=await wsOpen(await nextTicket());await unknownTicker.msg;
  const unknownClosed=boundedOnce(unknownTicker.ws,"close");unknownTicker.ws.send(JSON.stringify({...tickerWatch,requestId:randomUUID(),symbols:["ETHUSD"]}));await unknownClosed;
  assert.ok(tickerWatches.every(rows=>rows.every(symbol=>symbol==="BTCUSD")));
  const tickerStopped=boundedOnce(tickerSocket.ws,"close");

  const stopped=boundedOnce(ws,"close");
  available=false;assert.equal((await anonymous("/health")).status,503);await stopped;await tickerStopped;
  assert.equal((await get("/api/v1/session")).status,503);assert.equal(calls.length,1);
  available=true;assert.equal((await anonymous("/health")).status,200);
  await paper.query("grant select on ta.account to "+stagedApiDataRoles.paperLinear.role);
  try{assert.equal((await anonymous("/health")).status,503);assert.equal((await get("/api/v1/testnet/sync-health")).status,503);assert.equal(calls.length,1);}
  finally{await paper.query("revoke select on ta.account from "+stagedApiDataRoles.paperLinear.role);}
  assert.equal((await anonymous("/health")).status,200);
  assert.equal((await post("/api/v1/session/revoke",{},csrf)).status,204);
  assert.equal((await get("/api/v1/testnet/sync-health")).status,401);assert.equal(calls.length,1);
  await composition.close();assert.equal(sourceClosed,true);assert.equal(tickerClosed,true);assert.equal(await composition.verify(),false);
  assert.equal((await anonymous("/health")).status,503);
 }finally{releaseHealthy?.();marketRelease?.();intelligenceRelease?.();portfolioRelease?.();astraRelease?.();await composition.close();await new Promise(resolve=>composedServer.close(resolve));}
 console.log("PASS installed API mock public ticker own-scope stream final reauth and exact unsupported snapshot contract (no real provider)");
 console.log("PASS installed continuing API authority pre-active denial queued callback/profile mutation withholding WS1013 fresh ticket recovery");
 console.log("PASS composed staged API with actual isolated cookie session, scoped data routers, mock kernel IPC, readiness/closed/role drift, scoped vault and qualified mock market intelligence routes");

 console.log("PASS disposable PG16 dedicated API data roles, read-only mixed-job wrappers, actual synthetic linear/PAPER stores and complete 735-event replay, routed resource list, no worker or TESTNET privilege");
 // Reuse only this self-owned cluster after closing the preceding composed
 // API and raw role probe pools. The new independent fixture installs only
 // the separately reviewed additional synthetic role lanes.
 await Promise.all(clients.map(c=>c.end()));clients.length=0;
 if(process.env.B29_HOSTED_NAMESPACE_COMPOSITION==="1")await serveHostCompositionHandoff({db:paper,root,data,port,env,account:a});
 else await rehearseIndependentCombinedServices({db:paper,root,data,port,env,account:a});
}finally{
 await composition?.close().catch(()=>{});await dataPorts?.close().catch(()=>{});await ports?.close().catch(()=>{});await Promise.allSettled(clients.map(c=>c.end()));await paper?.end().catch(()=>{});await back?.end().catch(()=>{});
 if(started)execute(join(bin,"pg_ctl"),["-D",data,"-m","immediate","-w","stop"]);rmSync(tmp,{recursive:true,force:true});
}
