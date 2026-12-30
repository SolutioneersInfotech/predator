import test from "node:test";
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {encodeControlRead,decodeControlRead,createControlReadDispatcher} from "../src/runtime/testnetControlRpc.ts";
const protocol="testnet-control-read.1",origin="https://workspace.invalid",id=randomUUID();
const token="A".repeat(43),csrf="B".repeat(43),revision="1";
const scope={tenantId:randomUUID(),memberId:randomUUID()};
const board={mode:"TESTNET",brokerState:"disconnected",strategies:[],frames:[],instruments:[],items:[]};
const performance={mode:"TESTNET",observedAt:null,account:{state:"unavailable",byCurrency:[]},
  historicalRealized:{value:null,reason:"historical_account_evidence_unavailable"},bots:[]};
const lifecycle={mode:"TESTNET",items:[]};
const preview={mode:"TESTNET",id,revision:"1",generation:null,instrumentId:"fixture",symbol:"fixture",
  state:"stopped",previouslyRun:false,observedAt:null,snapshotFresh:false,positionLots:null,recordedLots:null,
  workingOrders:null,eligibility:"unavailable",action:null,blockers:["broker_refresh_required"],proof:null};
const raw=value=>Buffer.from(JSON.stringify(value));
function fixture(){
  let clock=1_800_000_000_000,held=false,reads=0,fences=0;
  const calls=[];
  const session={tenantId:scope.tenantId,userId:scope.memberId,sessionRevision:revision,
    expiresAt:new Date(clock+60000).toISOString(),csrfToken:csrf,permissions:["bot.manage","account.read","audit.read"]};
  let passive=session,current=session,before=async()=>{},during=async()=>{},result=board,previewResult=preview;
  const now=()=>clock;
  const observe=async(op,sc,value,...args)=>{
    assert.equal(held,true);assert.deepEqual(sc,scope);calls.push([op,...args]);await during();return value;
  };
  const auth={
    readPassive:async t=>{reads++;return t===token?passive:null;},
    withSession:async(t,expected,work)=>{
      fences++;assert.equal(t,token);await before();
      if(!current||current.tenantId!==expected.tenantId||current.userId!==expected.userId||
        current.sessionRevision!==expected.sessionRevision||expected.permissions.some(p=>!current.permissions.includes(p)))
        throw Error("unauthorized");
      held=true;try{return await work();}finally{held=false;}
    }
  };
  const service={
    board:sc=>observe("board",sc,result),
    performance:sc=>observe("performance",sc,performance),
    retirement:{list:(sc,filter)=>observe("lifecycle",sc,lifecycle,filter)},
    resumePreview:(sc,bot,identity)=>observe("resume-preview",sc,previewResult,bot,identity)
  };
  const dispatch=createControlReadDispatcher(service,auth,origin,now);
  const make=(extra={})=>({protocol,requestId:randomUUID(),sentAt:now(),token,sessionRevision:revision,
    origin:null,csrf:null,fetchSite:null,operation:"board",...extra});
  // Synthetic byte transport copies both frames; no network or process privilege is implied.
  const call=async req=>decodeControlRead(Buffer.from(await dispatch(Buffer.from(encodeControlRead(req)))),req,now);
  return {dispatch,make,call,calls,session,now,reads:()=>reads,fences:()=>fences,
    passive:v=>passive=v,current:v=>current=v,before:v=>before=v,during:v=>during=v,result:v=>result=v,previewResult:v=>previewResult=v,
    advance:ms=>clock+=ms};
}
test("C2a exact read DTOs, token-derived scope, local transaction and resume proof identity",async()=>{
  const f=fixture();
  assert.deepEqual(await f.call(f.make()),{ok:true,value:board});
  assert.deepEqual(await f.call(f.make({operation:"performance",origin,fetchSite:"same-origin"})),{ok:true,value:performance});
  assert.deepEqual(await f.call(f.make({operation:"lifecycle",filter:"archived"})),{ok:true,value:lifecycle});
  assert.deepEqual(await f.call(f.make({operation:"resume-preview",id,csrf})),{ok:true,value:preview});
  assert.equal(f.fences(),4);
  assert.deepEqual(f.calls,[["board"],["performance"],["lifecycle","archived"],
    ["resume-preview",id,{sessionRevision:revision,sessionKey:createHash("sha256").update(token).digest("hex")}]]);
});
test("C2a rejects arbitrary scope, actions, broker/engine/maintenance ops, malformed or ambiguous frames",async()=>{
  const f=fixture(),req=f.make();
  const invalid=[
    {...req,tenantId:randomUUID()},{...req,memberId:randomUUID()},{...req,operation:"command"},
    ...["tickAll","reconcileOnStartup","maintenance","owner","gate","order","cancel","broker","refresh","enroll","reveal-key","archive"].map(operation=>({...req,operation})),
    {...req,operation:"lifecycle",filter:"other"},{...req,operation:"resume-preview",id:"not-uuid"},
    {...req,protocol:"testnet-control-read.2"},{...req,sentAt:1.5},{...req,token:"bad"},
    {...req,fetchSite:"bad"},{...req,token:undefined},{...req,sessionRevision:randomUUID()},{...req,sessionRevision:"01"}
  ];
  for(const v of invalid){
    assert.throws(()=>encodeControlRead(v));
    assert.deepEqual(JSON.parse((await f.dispatch(raw(v))).toString()),{protocol,requestId:null,ok:false,code:"invalid_request"});
  }
  for(const frame of [Buffer.from(""),Buffer.alloc(16385),Buffer.from([0xff]),Buffer.from(" "+JSON.stringify(req)),
    Buffer.from(JSON.stringify(req).replace('"operation":"board"','"operation":"board","operation":"board"'))]){
    assert.equal(JSON.parse((await f.dispatch(frame)).toString()).code,"invalid_request");
  }
  assert.equal(f.reads(),0);assert.equal(f.fences(),0);assert.deepEqual(f.calls,[]);
});
test("C2a rejects invalid token, missing grants, wrong revision, origin, cross-site and resume CSRF",async()=>{
  const f=fixture();
  const reject=async extra=>assert.deepEqual(await f.call(f.make(extra)),{ok:false,code:"forbidden"});
  await reject({token:"Z".repeat(43)});await reject({sessionRevision:"2"});
  await reject({origin:"https://other.invalid"});await reject({fetchSite:"cross-site"});
  await reject({operation:"resume-preview",id});await reject({csrf:"Z".repeat(43)});
  f.passive({...f.session,permissions:["bot.manage","account.read"]});await reject({});
  f.passive({...f.session,expiresAt:new Date(f.now()).toISOString()});await reject({});
  f.passive(null);await reject({});
  assert.equal(f.fences(),0);assert.deepEqual(f.calls,[]);
});
test("C2a injected authority seam must recheck revision/grant/revocation after passive read",async()=>{
  const f=fixture();
  for(const current of [null,{...f.session,sessionRevision:"2"},{...f.session,tenantId:randomUUID()},
    {...f.session,permissions:["bot.manage","account.read"]}]){
    f.current(current);
    assert.deepEqual(await f.call(f.make()),{ok:false,code:"forbidden"});
  }
  assert.equal(f.fences(),4);assert.deepEqual(f.calls,[]);
});
test("C2a expired before dispatch or after waiting on authority never processes operation; stale client response rejected",async()=>{
  const f=fixture(),req=f.make();
  f.advance(15001);
  assert.equal(JSON.parse((await f.dispatch(encodeControlRead(req))).toString()).code,"expired");
  assert.equal(f.reads(),0);
  const future=f.make({sentAt:f.now()+1});
  assert.equal(JSON.parse((await f.dispatch(encodeControlRead(future))).toString()).code,"expired");
  f.before(async()=>f.advance(15001));
  const mid=f.make();
  assert.equal(JSON.parse((await f.dispatch(encodeControlRead(mid))).toString()).code,"expired");
  assert.deepEqual(f.calls,[]);
  assert.throws(()=>decodeControlRead(raw({protocol,requestId:mid.requestId,ok:true,operation:"board",value:board}),mid,f.now),/expired/);
});
test("C2a bounded in-flight reads, errors and malformed response never leak raw values",async()=>{
  const f=fixture();let release;
  const gate=new Promise(resolve=>release=resolve);
  f.before(()=>gate);
  const pending=Array.from({length:4},()=>f.call(f.make()));
  assert.deepEqual(await f.call(f.make()),{ok:false,code:"busy"});
  release();assert.equal((await Promise.all(pending)).length,4);
  f.before(async()=>{});f.result({...board,rawCredential:"private-fixture"});
  let req=f.make(),reply=await f.dispatch(encodeControlRead(req));
  assert.equal(reply.includes("private-fixture"),false);
  assert.deepEqual(decodeControlRead(reply,req,f.now),{ok:false,code:"unavailable"});
  f.result({...board,strategies:Array(12000).fill({id:"x".repeat(64),label:"y".repeat(64)})});
  assert.deepEqual(await f.call(f.make()),{ok:false,code:"unavailable"});
  f.result(board);f.during(async()=>{throw Error("private-error-fixture")});
  req=f.make();reply=await f.dispatch(encodeControlRead(req));
  assert.equal(reply.includes("private-error-fixture"),false);
  assert.deepEqual(decodeControlRead(reply,req,f.now),{ok:false,code:"unavailable"});
  f.during(async()=>{});
  assert.deepEqual(await f.call(f.make()),{ok:true,value:board});
});
test("C2a client rejects unrelated, wrong-version, malformed, oversized, or invalid DTO replies",()=>{
  const f=fixture(),req=f.make(),reply={protocol,requestId:req.requestId,ok:true,operation:"board",value:board};
  for(const v of [{...reply,requestId:randomUUID()},{...reply,protocol:"testnet-control-read.2"},{...reply,operation:"performance"},
    {...reply,value:{...board,unknown:true}},{...reply,raw:"private"},{protocol,requestId:req.requestId,ok:false,code:"provider secret"}])
    assert.throws(()=>decodeControlRead(raw(v),req,f.now));
  assert.throws(()=>decodeControlRead(Buffer.alloc(1048577),req,f.now));
  assert.deepEqual(decodeControlRead(raw(reply),req,f.now),{ok:true,value:board});
});

test("C2a resume preview must identify exactly the requested bot on both sides",async()=>{
  const f=fixture(),req=f.make({operation:"resume-preview",id,csrf});
  const wrong={...preview,id:randomUUID()};
  f.previewResult(wrong);
  assert.deepEqual(await f.call(req),{ok:false,code:"unavailable"});
  assert.throws(()=>decodeControlRead(raw({protocol,requestId:req.requestId,ok:true,operation:"resume-preview",value:wrong}),req,f.now));
});
