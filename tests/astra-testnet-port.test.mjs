import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {createStagedAstraTestnetPort} from "../src/runtime/astraTestnetPort.ts";
import {testnetAnswer} from "../src/runtime/astra.ts";
import {createControlReadDispatcher,encodeControlRead,decodeControlRead} from "../src/runtime/testnetControlReadV2.ts";
import {origin,tokenA,tokenB,csrf,scopeA,scopeB,id,board as emptyBoard,broker as emptyBroker,performance as emptyPnl} from "./fixtures/b29-read-uds-process.mjs";

function fixture(){
 const start=Date.now(),stamp=new Date(start).toISOString(),clock={wall:start,mono:0};
 const timing={now:()=>clock.wall,monotonic:()=>clock.mono};
 const session={tenantId:scopeA.tenantId,userId:scopeA.memberId,sessionRevision:"1",expiresAt:new Date(start+60000).toISOString(),
   csrfToken:csrf,permissions:["account.read","bot.manage","audit.read"]};
 const context={token:tokenA,session,origin,csrf,fetchSite:"same-origin"};
 const calls=[],frames=[],prepost=[];
 let held=0,changed=false,mode="normal",hook=()=>{};
 const actual=t=>t===tokenA?session:t===tokenB?{...session,tenantId:scopeB.tenantId,userId:scopeB.memberId}:null;
 const apiAuth={readPassive:async t=>mode==="revoked"?null:actual(t),withSession:async(t,expected,work)=>{
   prepost.push("fence");assert.equal(held,0);
   if(mode==="revoked"||!actual(t)||actual(t).tenantId!==expected.tenantId)throw Error("unauthorized");
   held++;try{return await work();}finally{held--;}
 }};
 const kernelAuth={readPassive:async t=>actual(t),withSession:async(_t,_s,work)=>work()};
 const instrument={id:"17",symbol:"BTCUSD",kind:"perpetual_futures",tick:"0.5",lot:"0.001",settlementCurrency:"USD",markPrice:"40000",maxLeverage:"10"};
 const broker={...emptyBroker,state:"connected",enrolled:true,accountHint:"not-for-display",lastVerifiedAt:stamp,
   balances:[{asset:"USD",balance:"123.45",available:"4.33",blockedMargin:"0"}],
   positions:[{productId:"17",symbol:"BTCUSD",size:"-10",markPrice:"40000",entryPrice:"39999",margin:null,
     liquidationPrice:null,unrealizedPnl:null}],instruments:[instrument]};
 const bot={id,revision:"1",state:"running",instrumentId:"17",symbol:"BTCUSD",strategyId:"trend",frame:"5m",
   positionSize:"1",maxPositionSize:"2",maxDailyLoss:"20",stopLossPct:"1",takeProfitPct:"2",leverage:"1",
   lastSignal:null,lastError:"Order submission uncertain/rejected (insufficient_margin); reconciliation required.",
   activity:[{event:"order_uncertain",at:stamp,detail:"not-for-display"}],orders:[],fills:[],pnl:{realized:null,unrealized:null}};
 const board={...emptyBoard,brokerState:"connected",items:[bot],instruments:[instrument]};
 const lifecycle={mode:"TESTNET",items:[{id,revision:"1",generation:"1",symbol:"BTCUSD",instrumentId:"17",lifecycle:"running",
   quarantined:false,archivedAt:null,disposition:null,confirmedLots:"-10",reason:"not_stopped",actions:[],snapshotFresh:true,verifiedAt:stamp}]};
 const v=(value,reason="available")=>({value,reason});
 const pnl={...emptyPnl,observedAt:stamp,account:{state:"open_positions",byCurrency:[{currency:"USD",realizedOpen:v("0"),unrealized:v("-0.245")}]},
   bots:[{id,revision:"1",currency:"USD",realized:v("-3.4"),unrealized:v(null,"inventory_mismatch"),fees:v("0.4")}]};
 let count=1,proof={generation:"1",stamp},watermark="a".repeat(64);
 const record=async(op,s,val,...args)=>{
   assert.equal(held,0,"must not keep API auth transaction during RPC");
   assert.deepEqual(s,scopeA);calls.push({op,args});
   await hook(op);return val;
 };
 const store={watermark:s=>record("watermark",s,changed?"b".repeat(64):watermark),proof:s=>record("account-proof",s,proof),botCount:s=>record("bot-count",s,count)};
 const service={getStatus:(s,flag)=>record("broker",s,broker,flag),board:s=>record("board",s,board),
   performance:(s,flag)=>record("performance",s,pnl,flag),retirement:{list:(s,filter)=>record("lifecycle",s,lifecycle,filter)}};
 const dispatch=createControlReadDispatcher(service,store,kernelAuth,origin,timing.now);
 const read=async r=>{frames.push(r);return decodeControlRead(await dispatch(encodeControlRead(r)),r,timing.now);};
 const port=createStagedAstraTestnetPort(read,apiAuth,origin,timing);
 const run=(question,topic,ctx=context)=>port(ctx,{mode:"testnet",question},topic);
 return {start,clock,timing,context,calls,frames,prepost,session,apiAuth,read,run,service,store,
   board,lifecycle,broker,pnl,setCount(n){count=n;},setProof(p){proof=p;},setChanged(){changed=true;},setMode(m){mode=m;},setHook(h){hook=h;}};
}

test("staged Astra fixed read.2 port reproduces existing sanitized account topics",async()=>{
 for(const [question,topic] of [["Which bots need attention?","attention"],["Why is archive disabled?","archive"],
   ["Which bots are running?","running"],["Why did my order fail?","orders"],["What happened since login?","activity"],
   ["Why is my bot in reconciliation?","reconcile"],["Show my bots","bots"],["open positions BTCUSD","exposure"],
   ["How much margin is blocked?","margin"],["Why is BTCUSD losing money?","portfolio"],["Account portfolio","portfolio"]]){
   const f=fixture(),q={mode:"testnet",question};
   const result=await f.run(question,topic);
   const expected=await testnetAnswer({service:f.service,store:f.store},scopeA,q,topic,f.timing.now);
   assert.deepEqual(result,expected,topic);assert.notEqual(result.observedAt,null,topic);
   assert.doesNotMatch(JSON.stringify(result),/not-for-display|token|sessionRevision/);
   assert.equal(f.prepost.length,2);
   assert.ok(f.frames.length>=5&&f.frames.length<=8);
   assert.equal(new Set(f.frames.map(r=>r.sentAt)).size,1);
   assert.equal(f.frames[0].sentAt,f.start);
   assert.equal(new Set(f.frames.map(r=>r.requestId)).size,f.frames.length);
   for(const r of f.frames){
     assert.equal(r.token,tokenA);assert.equal(r.origin,origin);assert.equal(r.csrf,csrf);
     assert.equal(r.sessionRevision,"1");assert.equal(Object.hasOwn(r,"tenantId"),false);
     assert.equal(Object.hasOwn(r,"memberId"),false);
     if(r.operation==="broker")assert.equal(r.positionPnlEvidence,false);
     if(r.operation==="performance")assert.equal(r.accountPnlEvidence,false);
     if(r.operation==="lifecycle")assert.equal(r.filter,"active");
   }
 }
});

test("staged Astra refuses forged scope/CSRF/origin, non-account topics and conflicting batch counts",async()=>{
 const f=fixture();
 for(const ctx of [{...f.context,token:tokenB},{...f.context,csrf:"D".repeat(43)},{...f.context,origin:"https://other.invalid"},
   {...f.context,fetchSite:"cross-site"},{...f.context,session:{...f.session,sessionRevision:"2"}}])
   await assert.rejects(f.run("margin","margin",ctx),/unauthorized/);
 for(const [q,topic] of [["Show API key","margin"],["BTCUSD ETHUSD positions","exposure"],["Restart bot","bots"],["help","margin"]])
   assert.deepEqual((await f.run(q,topic)).rows,[]);
 assert.equal(f.frames.length,0);
 f.setCount(33);
 const cap=await f.run("Show my bots","bots");assert.match(cap.summary,/32-bot review limit/);
 assert.equal(f.frames.some(r=>["board","lifecycle","performance"].includes(r.operation)),false);
 f.setCount(2);f.frames.length=0;
 assert.deepEqual((await f.run("Show my bots","bots")).rows,[]);
 assert.equal(f.frames.some(r=>r.operation==="lifecycle"),false);
 f.setCount(1);f.frames.length=0;
 f.board.items.push({...f.board.items[0]});f.setCount(2);
 assert.deepEqual((await f.run("Show my bots","bots")).rows,[]);
});

test("mid-read watermark, generation, revision, unavailable and final authority changes fail closed",async()=>{
 for(const mode of ["watermark","generation","revision","unavailable","revoked"]){
   const f=fixture();
   f.setHook(op=>{
     if(op==="broker"){
       if(mode==="watermark")f.setChanged();
       if(mode==="generation")f.setProof({generation:"2",stamp:f.broker.lastVerifiedAt});
       if(mode==="revoked")f.setMode("revoked");
       if(mode==="unavailable")throw Error("secret-not-for-display");
     }
     if(op==="board"&&mode==="revision")f.lifecycle.items[0].revision="2";
   });
   if(mode==="revoked")await assert.rejects(f.run("Show my bots","bots"),/unauthorized/);
   else {const result=await f.run("Show my bots","bots");assert.deepEqual(result.rows,[],mode);assert.doesNotMatch(JSON.stringify(result),/secret-not-for-display/);}
 }
});

test("shared wall/monotonic deadline stops further reads after expiry or hanging request",async()=>{
 for(const mode of ["wall","mono","rewind"]){
   const f=fixture();
   f.setHook(op=>{if(op==="watermark"){
     if(mode==="wall")f.clock.wall+=15000;
     if(mode==="mono")f.clock.mono+=15000;
     if(mode==="rewind")f.clock.wall--;
   }});
   assert.deepEqual((await f.run("margin","margin")).rows,[]);
   assert.equal(f.frames.length,1);
 }
 const f=fixture(),held=Promise.withResolvers(),entered=Promise.withResolvers();
 const port=createStagedAstraTestnetPort(async r=>{f.frames.push(r);entered.resolve();return held.promise;},f.apiAuth,origin,f.timing);
 const short={...f.context,session:{...f.session,expiresAt:new Date(f.start+60).toISOString()}};
 // Current session fixture has a longer expiry than our middleware receipt.
 // The request is bounded by that original receipt even if auth sees longer.
 const pending=port(short,{mode:"testnet",question:"margin"},"margin");await entered.promise;
 assert.deepEqual((await pending).rows,[]);
 held.resolve({ok:true,value:"a".repeat(64)});
 await new Promise(resolve=>setImmediate(resolve));assert.equal(f.frames.length,1);
});
